import {resolveStrictSiretFields} from './siren-resolution';
import {registrationOcrGuard} from '../siv24-guardrails';
import {saleGivenNames} from '../sale-given-names';
import {purchaseProfessional} from '../purchase-declaration';
import {includedDocument} from '../document-matching';
import {providerCanonicalKey,mergeProviderSources,providerVehicleIssues} from '../provider-sources';
import {criticalReadingIssues,criticalReadingMessage,formerOwnerTypeDecision} from '../provider-arbitration';
import {previousHolderIdentityDocuments,clearPreviousHolderBuyerValues} from '../buyer-evidence';
export {providerCanonicalKey,mergeProviderSources,providerVehicleIssues} from '../provider-sources';
import {isWhatsAppIdentityText} from '../whatsapp-intake';
import {expandCompactProviderReview} from '../whatsapp-review';
import {explicitCountry} from '../provider-inference';
import {conversationalPacket} from '../whatsapp-packet';
import type {Prisma} from '@prisma/client';
import {createHash} from 'node:crypto';
import {preparePresidentSiv,presidentSivOverrideKeys,PRESIDENTSIV_SERVICE_MAP,type PresidentSivPrepared,type PresidentSivField} from '../presidentsiv';
import {comparableText,textDate} from '../labelled-text';
import {canonicalBirthCommuneInput} from '../birth-commune';
import {defaultCoHolderValue} from '../whatsapp-cotitulaire';
const messageDefinitions=[
 {key:'registration',label:'Plaque',type:'text'},{key:'vin',label:'VIN',type:'text'},{key:'formulaNumber',label:'Numéro de formule',type:'text'},
 {key:'holderIdentity',label:'Titulaire',type:'text'},{key:'buyerLastName',label:'Nom de l’acquéreur',type:'text'},{key:'buyerFirstName',label:'Prénom de l’acquéreur',type:'text'},
 {key:'buyerBirthDate',label:'Date de naissance',type:'date'},{key:'buyerBirthPlace',label:'Lieu de naissance',type:'text'},{key:'deliveryAddress',label:'Adresse',type:'text'},
];
export function providerMessageDefinitions(serviceId:string){
 const keys=presidentSivOverrideKeys(serviceId),canonical=new Set(keys.map(providerCanonicalKey));
 if(keys.includes('adresseLigne1'))canonical.add('deliveryAddress');
 return messageDefinitions.filter(f=>canonical.has(f.key));
}
const buyerTypeLabels=new Set(['nouveau titulaire','nouveautype','type du nouveau titulaire','typepersonne','type du titulaire ww','acquereurtype',"type d'acquereur","type de l'acquereur",'statut acquereur',"statut de l'acquereur",'statut du nouveau titulaire']);
/** Assign short replies to missing form choices before parsing personal data. */
export function expandProviderShortReply(text:string,prepared:PresidentSivPrepared,pending?:string|null){
 text=expandCompactProviderReview(text);
 let parts=text.split(/\r?\n|\s+[-–—·|]\s+|;\s*|,\s+/u).map(v=>v.trim()).filter(Boolean);
 const compact=/^(.+?)\s+(particulier|soci[ée]t[ée]|personne physique|personne morale)\s+(.+)$/i.exec(text.trim());
 if(parts.length===1&&compact&&explicitCountry(compact[1]))parts=compact.slice(1);
 const missing=new Set(prepared.missing),controls:string[]=[],remaining:string[]=[];let oldType=false;
 const personKeys=['ancienType','nouveauType','typePersonne','acquereurType','ecraType','cotitulaireKind'];
 for(const part of parts){
  if(/[:=]/.test(part)){remaining.push(part);continue;}
  const country=['nomNaissance','prenoms','prenom','acqNom','acqPrenom'].includes(pending||'')?null:explicitCountry(part);
  if(country){
   const targets=['','ecra','coti'].map(prefix=>({country:prefix?prefix+'LieuNaissancePays':'lieuNaissancePays',foreign:prefix?prefix+'NeEtranger':'neEtranger'}));
   const target=targets.find(t=>pending===t.country||pending===t.foreign)||targets.find(t=>missing.has(t.country)||missing.has(t.foreign))||targets.find(t=>prepared.fields.some(f=>f.key===t.country&&f.value===country||f.key===t.foreign&&f.value==='false'&&country==='France')||prepared.issues.some(issue=>/pays de naissance/.test(issue))&&prepared.fields.some(f=>f.key===t.foreign));
   if(target){controls.push(target.country+' : '+country,target.foreign+' : '+(country==='France'?'false':'true'));continue;}
  }
  const type=/^(?:(?:un|une|le|la)\s+)?(?:particulier|soci[ée]t[ée]|entreprise|professionnel(?:le)?|pro|personne physique|personne morale|physique|morale)[.!]?$/i.test(part)?providerReplyValue({type:'select',options:[{value:'PHYSIQUE',label:'Personne physique'},{value:'MORALE',label:'Personne morale'}]},part):null;
  const candidates=pending&&personKeys.includes(pending)?[pending]:personKeys.filter(key=>missing.has(key));
  if(type){
   if(candidates.length===1){controls.push(candidates[0]+' : '+type);oldType=candidates[0]==='ancienType';}
   else controls.push('Choix de personne à préciser : '+part);
   continue;
  }
  const civilites=prepared.fields.filter(f=>['civilite','acqSexe','ecraCivilite','cotiCivilite'].includes(f.key)&&(missing.has(f.key)||f.key===pending));
  const civilite=civilites.find(f=>f.key===pending)||(civilites.length===1?civilites[0]:undefined),choice=civilite&&providerReplyValue(civilite,part.replace(/[.!]$/,''));
  if(civilite&&choice){controls.push(civilite.key+' : '+choice);continue;}
  if(missing.has('cotitulaireKind')&&/^(?:aucun(?: cotitulaire)?|sans cotitulaire|pas de cotitulaire)$/i.test(part)){controls.push('cotitulaireKind : absent');continue;}
  remaining.push(part);
 }
 const identities=prepared.fields.filter(f=>['nomNaissance','prenoms','prenom','acqNom','acqPrenom'].includes(f.key));
 const buyerKnown=identities.length>=2&&identities.every(f=>!!f.value);
 if(missing.has('ancienNom')&&remaining.length===1&&!/[:=]/.test(remaining[0])&&(oldType||buyerKnown)&&isWhatsAppIdentityText(remaining[0])){controls.push('ancienNom : '+remaining[0]);remaining.length=0;}
 return controls.length?[...remaining,...controls].join('\n'):text;
}
function ecraSections(text:string){
 let ecra=false;const buyer:string[]=[],supplier:string[]=[];
 const aliases:Record<string,string>={type:'ecraType',statut:'ecraType',civilite:'ecraCivilite',sexe:'ecraCivilite',nom:'ecraNomNaissance','nom de naissance':'ecraNomNaissance',prenom:'ecraPrenoms',prenoms:'ecraPrenoms','prenom(s)':'ecraPrenoms','nom d’usage':'ecraNomUsage',"nom d'usage":'ecraNomUsage','date de naissance':'ecraDateNaissance','lieu de naissance':'ecraLieuNaissanceCommune','commune de naissance':'ecraLieuNaissanceCommune','pays de naissance':'ecraLieuNaissancePays','departement de naissance':'ecraLieuNaissanceDepartement','lieu de naissance france ou etranger':'ecraNeEtranger','raison sociale':'ecraRaisonSociale',siret:'ecraSiret'};
 for(const line of text.split(/\r?\n/)){
  const match=/^([^:=]{1,100})\s*[:=]\s*([\s\S]*)$/.exec(line.trim()),label=comparableText(match?.[1]||line.trim());
  if(/^(?:cession|acquereur|titulaire) a ecraser$|^ancien acquereur$/.test(label)){ecra=true;if(match?.[2])supplier.push('ecraType : '+match[2]);continue;}
  if(/^(?:nouveau (?:proprietaire|titulaire)|acquereur|acheteur|identite acquereur)$/.test(label))ecra=false;
  if(ecra){if(match&&aliases[label])supplier.push(aliases[label]+' : '+match[2]);}
  else{buyer.push(line);supplier.push(line);}
 }
 return {buyer:buyer.join('\n'),supplier:supplier.join('\n')};
}
export function providerCanonicalText(text:string,prepared:PresidentSivPrepared,pending?:string|null){
 text=expandProviderShortReply(text,prepared,pending);
 if(prepared.demarcheType==='ECRA')text=ecraSections(text).buyer;
 return text.split(/\r?\n|;\s*(?=[\p{L}][\p{L}\s'’()-]{0,70}[:=])/u).map(chunk=>{
  const match=/^([^:=]{1,100})\s*[:=]\s*([\s\S]*)$/.exec(chunk.trim());if(!match)return chunk;
  const label=comparableText(match[1]),field=prepared.fields.find(f=>f.type==='select'&&(comparableText(f.key)===label||comparableText(f.label)===label));
  const newRole=buyerTypeLabels.has(label)||field&&['nouveauType','typePersonne','acquereurType'].includes(field.key);
  const person={type:'select',options:[{value:'PHYSIQUE',label:'Personne physique'},{value:'MORALE',label:'Personne morale'}]};
  if(newRole)return 'Acquéreur :'+(providerReplyValue(person,match[2])===null?' '+match[2]:'');
  // These are choices in the supplier form, not an ordinary "titulaire: NAME"
  // statement that may change the following identity section's role.
  if(label==='ancien titulaire')return providerReplyValue(person,match[2])===null?'Titulaire : '+match[2]:'';
  if(field&&providerReplyValue(field,match[2])!==null||['cotitulaire','civilite','sexe','pays de naissance','departement de naissance'].includes(label))return '';
  return chunk;
 }).join('\n');
}
export function providerAnswers(state:unknown):Record<string,string>{
 const value=(state as {providerAnswers?:unknown}|null)?.providerAnswers;
 return value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).filter((entry):entry is [string,string]=>typeof entry[1]==='string')):{};
}
/** Keep the exact same document facts for intake checks and the final dispatch. */
const sorted=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))):value;
export function providerSourceSignature(source:Record<string,string>,answers:Record<string,string>,files:{fieldKey?:string|null;extraction:unknown}[]){
 const evidence=files.filter(includedDocument).map(f=>{const e=(f.extraction||{}) as Record<string,unknown>;return JSON.stringify({digest:e.digest,fields:sorted(e.providerFields),conflicts:e.providerConflicts});}).sort();
 return createHash('sha256').update(JSON.stringify({source:sorted(source),answers:sorted(answers),evidence})).digest('hex');
}
export function resolvedProviderAnswers(state:unknown,source:Record<string,string>,files:{fieldKey?:string|null;extraction:unknown}[]){
 const answers=providerAnswers(state),geo=(state as {geography?:{sourceSignature?:string;values?:unknown}}|null)?.geography;
 const values=geo?.sourceSignature===providerSourceSignature(source,answers,files)&&geo.values&&typeof geo.values==='object'&&!Array.isArray(geo.values)?Object.fromEntries(Object.entries(geo.values).filter((e):e is [string,string]=>typeof e[1]==='string')):{};
 return {...values,...answers};
}
export async function prepareWhatsAppProvider(tx:Prisma.TransactionClient,draft:{id:string;number:number;serviceId:string;customerName:string;fields:unknown;ocrState:unknown;version?:number}){
 const workflow=await tx.workflowSettings.findUnique({where:{id:'platform'}});
 if(workflow?.processingDestination!=='PRESIDENTSIV'||!Object.hasOwn(PRESIDENTSIV_SERVICE_MAP,draft.serviceId))return null;
 const files=await tx.whatsAppFile.findMany({where:{draftId:draft.id},orderBy:{createdAt:'asc'},select:{extraction:true,fieldKey:true,detectedKeys:true,ocrStatus:true}});
 const draftFields={...((draft.fields||{}) as Record<string,string>)};
 const automatic=(draft.ocrState as {automatic?:Record<string,string>}|null)?.automatic;
 const excludedIdentities=[...previousHolderIdentityDocuments(files.filter(includedDocument),draftFields)];
 const values=mergeProviderSources(clearPreviousHolderBuyerValues(draftFields,automatic,excludedIdentities),files,{automatic});
 const saved=resolvedProviderAnswers(draft.ocrState,values,files);
 const dealer=['carte-grise','carte-grise-sans-ct'].includes(draft.serviceId)?purchaseProfessional(files,{registration:saved.immatriculation||values.registration,vin:saved.vin||values.vin}):null;
 const useDealer=dealer&&(!saved.ancienNom||comparableText(saved.ancienNom)===comparableText(dealer.name))&&(!saved.ancienType||saved.ancienType==='MORALE');
 const resolvedOverrides:Record<string,string>={...(useDealer?{ancienNom:dealer.name,ancienType:'MORALE',...(dealer.siret?{ancienSiret:dealer.siret}:{})}:{}),...saved};
 const service=await tx.service.findUnique({where:{id:draft.serviceId},select:{name:true}});
 if(['carte-grise','carte-grise-sans-ct'].includes(draft.serviceId)&&(saved.nouveauType??values.buyerPersonType)!=='MORALE'&&!(draft.ocrState as {givenNamesEdited?:boolean}|null)?.givenNamesEdited){
   const names=saleGivenNames({
     buyerLastName:saved.nomNaissance??values.buyerLastName,
     buyerFirstName:saved.prenoms??values.buyerFirstName,
     buyerBirthDate:saved.dateNaissance??values.buyerBirthDate,
     registration:saved.immatriculation??values.registration,vin:saved.vin??values.vin,
   },files);
   if(names)resolvedOverrides.prenoms=names;
 }
 // SIREN (9 chiffres) issu d'un document ou d'une ancienne réponse : SIRET 14 chiffres du siège pour les champs SIV24 stricts.
 const resolvedSource=await resolveStrictSiretFields(values);
 if(resolvedSource.changed.length)Object.assign(values,resolvedSource.values);
 const resolvedAnswers=await resolveStrictSiretFields(resolvedOverrides);
 if(resolvedAnswers.changed.length)Object.assign(resolvedOverrides,resolvedAnswers.values);
 let prepared=preparePresidentSiv({...draft,serviceName:service?.name,fields:values},resolvedOverrides);
 // Cotitulaire : « sans cotitulaire » par défaut, sauf indice ou doute réel (documents, réponses, messages).
 const coHolderDefault=defaultCoHolderValue(prepared.fields,{files,values,answers:saved,ocrState:draft.ocrState});
 if(coHolderDefault&&!resolvedOverrides.cotitulaireKind){
  resolvedOverrides.cotitulaireKind=coHolderDefault;
  prepared=preparePresidentSiv({...draft,serviceName:service?.name,fields:values},resolvedOverrides);
 }
 const geo=(draft.ocrState as {geography?:{sourceSignature?:string;issues?:string[]}})?.geography;
 prepared.issues.push(...providerVehicleIssues(files,resolvedOverrides.immatriculation||values.registration));
 if(prepared.unsupportedReason)prepared.issues.push(prepared.unsupportedReason);
 if(geo?.sourceSignature===providerSourceSignature(values,providerAnswers(draft.ocrState),files)&&Array.isArray(geo.issues))prepared.issues.push(...geo.issues.filter((v):v is string=>typeof v==='string'));
 const ocrManualConfirmed=typeof draft.version==='number'&&(draft.ocrState as {ocrManualConfirmedVersion?:number}|null)?.ocrManualConfirmedVersion===draft.version;
 const answersForReview=providerAnswers(draft.ocrState);
 const typeDecision=formerOwnerTypeDecision(files);
 if(typeDecision?.kind==='conflict'&&!saved.ancienType&&!prepared.manualReview){
  prepared.manualReview='⚠️ Ancien titulaire à confirmer : la carte grise indique une personne physique'+(typeDecision.physique?' ('+typeDecision.physique+')':'')+' alors que la cession indique une personne morale'+(typeDecision.morale?' ('+typeDecision.morale+')':'')+' avec SIRET '+typeDecision.siret+'. Indiquez « Ancien titulaire : personne physique » ou « Ancien titulaire : personne morale ».';
 }
 const criticalConfirmed=(draft.ocrState as {criticalConflictsConfirmedVersion?:number}|null)?.criticalConflictsConfirmedVersion===draft.version;
 const settled={vin:criticalConfirmed||!!(answersForReview.vin||answersForReview.numeroSerie||answersForReview.confirmerNumeroSerie),holderIdentity:criticalConfirmed||!!answersForReview.ancienNom};
 const critical=criticalReadingIssues(files,settled);
 if(critical.length&&!prepared.manualReview)prepared.manualReview=criticalReadingMessage(critical);
 (prepared as {criticalReadingConfirmationRequired?:boolean}).criticalReadingConfirmationRequired=critical.length>0;
 const ocrGuard=registrationOcrGuard(files,ocrManualConfirmed);
 if(ocrGuard.blocked&&!prepared.manualReview)prepared.manualReview=ocrGuard.message||undefined;
 return {...prepared,sourceFields:values,resolvedOverrides,purchaseProfessional:dealer,registeredHolder:values.holderIdentity||'',ocrManualConfirmationRequired:ocrGuard.requiresConfirmation};
}
export function providerCustomerName(prepared:PresidentSivPrepared,number:number){
 const values=Object.fromEntries(prepared.fields.map(f=>[f.key,f.value]));
 const name=values.raisonSociale||values.acqRaisonSociale||[values.nomNaissance||values.acqNom,values.prenoms||values.prenom||values.acqPrenom].filter(Boolean).join(' ')||values.nomPrenom||values.titulaireNom||values.identiteTitulaire||values.nomOuRaisonSociale||values.immatriculation||`Dossier ${number}`;
 return name.replace(/[\p{Cf}\u0000-\u001f\u007f]/gu,' ').replace(/\s+/g,' ').trim().slice(0,150);
}
/** Labels can complete several fields and conditional branches in one message.
 * Free text is only assigned to a single field after that field was requested. */
export function parseProviderMessage(order:{number:number;serviceId:string;customerName:string},source:Record<string,string>,answers:Record<string,string>,text:string,canonical:Record<string,string>,pending:string|null,allowPromptedValue:boolean){
 if(allowPromptedValue)text=expandProviderShortReply(text,preparePresidentSiv({...order,fields:{...source,...canonical}},answers),pending);
 if(order.serviceId==='ecrasement-carte-grise')text=ecraSections(text).supplier;
 const values:Record<string,string>={},allowed=new Set(presidentSivOverrideKeys(order.serviceId));
 const base={...source,...canonical},packet=conversationalPacket(text);
 const country=allowPromptedValue&&['neEtranger','lieuNaissancePays'].includes(pending||'')&&!/\n/.test(text)?explicitCountry(text):null;
 if(country){values.lieuNaissancePays=country;values.neEtranger=country==='France'?'false':'true';}
 if(allowPromptedValue){if(packet.choices.civilite)values[order.serviceId==='cession'?'acqSexe':'civilite']=order.serviceId==='cession'?(packet.choices.civilite==='M'?'H':'F'):packet.choices.civilite;
 if(packet.choices.cotitulaireKind)values.cotitulaireKind=packet.choices.cotitulaireKind;
 if(packet.choices.personType)values[order.serviceId==='ww'?'typePersonne':order.serviceId==='cession'?'acquereurType':'nouveauType']=packet.choices.personType;}
 // A stated former-owner birth date establishes a natural person without
 // inventing a day for a partial month/year or assigning it to the buyer.
 const oldBirth=/(?:^|\n)\s*(?:la\s+)?date\s+de\s+naissance\s+(?:de\s+l['’]|du)\s*ancien\s+(?:propri[ée]taire|titulaire)\s*(?::|c['’]est)\s*(?:le\s+)?([^\n]+)/imu.exec(text)?.[1];
 const partial=oldBirth?.match(/^(?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)[ \t]+((?:19|20)\d{2})\b/i);
 const validOldBirth=oldBirth&&(!!textDate(oldBirth.trim())||partial&&Number(partial[1])<=new Date().getUTCFullYear());
 if(allowed.has('ancienType')&&!answers.ancienType&&!base.holderPersonType&&base.holderIdentity&&validOldBirth&&!/\b(?:SASU|SAS|SARL|EURL|SCI|SNC|SELARL|SOCIETE|ASSOCIATION)\b/i.test(base.holderIdentity))values.ancienType='PHYSIQUE';
 const shortConfirmation=/^(monsieur|madame)\s*[,;]?\s+(?:sans|aucun)\s+cotitulaire[.!]?$/i.exec(text.trim());
 if(allowPromptedValue&&shortConfirmation&&['civilite','cotitulaireKind'].includes(pending||'')&&allowed.has('civilite')&&allowed.has('cotitulaireKind')){
  values.civilite=shortConfirmation[1].toLowerCase()==='monsieur'?'M':'MME';values.cotitulaireKind='absent';
 }
 if(order.serviceId==='ww'&&canonical.deliveryAddress)base.holderAddress=canonical.deliveryAddress;
 for(const key of allowed){const alias=providerCanonicalKey(key);if(alias&&canonical[alias])values[key]=canonical[alias];}
 // Let the shared adapter split an explicit delivery address and birth place.
 const automatic=preparePresidentSiv({...order,fields:base});
 for(const f of automatic.fields)if((canonical.deliveryAddress&&f.key.startsWith('adresse')||canonical.buyerBirthPlace&&['lieuNaissanceCommune','lieuNaissanceDepartement','lieuNaissancePays','neEtranger'].includes(f.key))&&f.value)values[f.key]=f.value;
 if(canonical.buyerBirthPlace){const m=canonical.buyerBirthPlace.match(/^(.*?)\s*\((0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])\)$/i);if(m){values.lieuNaissanceCommune=m[1].trim();values.lieuNaissanceDepartement=m[2].toUpperCase();values.neEtranger='false';}}
 const chunks=text.replace(/\p{Cf}/gu,'').split(/\r?\n|;\s*(?=[\p{L}][\p{L}\s'’()-]{0,70}[:=])/u);
 for(let pass=0;pass<2;pass++)for(const chunk of chunks){
  const match=/^([^:=]{1,100})\s*[:=]\s*([\s\S]*)$/.exec(chunk.trim());if(!match)continue;
  const prepared=preparePresidentSiv({...order,fields:base},{...answers,...values}),label=comparableText(match[1]);
  if(buyerTypeLabels.has(label)){
   const key=order.serviceId==='ww'?'typePersonne':order.serviceId==='cession'?'acquereurType':'nouveauType';
   const value=providerReplyValue({type:'select',options:[{value:'PHYSIQUE',label:'Personne physique'},{value:'MORALE',label:'Personne morale'}]},match[2]);
   if(allowed.has(key)&&value){values[key]=value;continue;}
  }
  if(label==='pays de naissance'&&allowed.has('lieuNaissancePays')&&/^[\p{L}][\p{L}\s'’-]{1,100}$/u.test(match[2].trim())){values.lieuNaissancePays=match[2].trim();values.neEtranger=/^(?:france|fr|fra)$/i.test(match[2].trim())?'false':'true';continue;}
  if(label==='departement de naissance'&&allowed.has('lieuNaissanceDepartement')&&/^(?:0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])$/i.test(match[2].trim())){values.lieuNaissanceDepartement=match[2].trim().toUpperCase();values.neEtranger='false';continue;}
  // Ancien libellé conservé pour les corrections écrites avec l’ancienne formulation.
  if((label==='type de la cession a ecraser'||label==='ancien acquereur a ecraser')&&allowed.has('ecraType')){const person={type:'select',options:[{value:'PHYSIQUE',label:'Personne physique'},{value:'MORALE',label:'Personne morale'}]};const value=providerReplyValue(person,match[2])??providerReplyValue(person,match[2].replace(/^\s*particulier\s+ou\s+soci[ée]t[ée]\s*[:=]\s*/i,''));if(value)values.ecraType=value;continue;}
  const aliases:Record<string,string>={'ancien titulaire':'ancienType','nouveau titulaire':order.serviceId==='ww'?'typePersonne':order.serviceId==='cession'?'acquereurType':'nouveauType',cotitulaire:'cotitulaireKind',sexe:order.serviceId==='cession'?'acqSexe':'civilite','pays de naissance':'lieuNaissancePays','departement de naissance':'lieuNaissanceDepartement','raison sociale':'raisonSociale',siret:'siret','date du ci':prepared.fields.some(f=>f.key==='dateEmissionCertificat')?'dateEmissionCertificat':order.serviceId==='cession'?'dateCI':'dateCi'};
  const fields=prepared.fields.filter(f=>comparableText(f.key)===label||comparableText(f.label)===label||f.key===aliases[label]);if(fields.length!==1)continue;
  const f=fields[0],v=providerReplyValue(f,match[2]);if(v!==null&&v)values[f.key]=f.type==='date'?textDate(v)||v:v;
 }
 if(!Object.keys(values).length&&!Object.keys(canonical).length&&allowPromptedValue&&pending&&!/\n|[:=]/.test(text)){
  const f=preparePresidentSiv({...order,fields:base},answers).fields.find(f=>f.key===pending);
  if(f){const v=providerReplyValue(f,text);if(v!==null&&v)values[f.key]=f.type==='date'?textDate(v)||v:v;}
 }
 // Commune de naissance : abréviations (St/Ste), préfixes « né à » et département final (« Saint-Denis 93 », « Mulhouse 68100 »).
 for(const key of ['lieuNaissanceCommune','cotiLieuNaissanceCommune','ecraLieuNaissanceCommune']){
  const raw=values[key];if(!raw||!allowed.has(key))continue;
  const canonical=canonicalBirthCommuneInput(raw);
  if(!canonical.commune)continue;
  values[key]=canonical.stored;
  const deptKey=key.replace(/lieuNaissanceCommune$/,'lieuNaissanceDepartement'),foreignKey=key.replace(/lieuNaissanceCommune$/,'neEtranger');
  if(canonical.department&&allowed.has(deptKey)&&!values[deptKey]&&!answers[deptKey]){values[deptKey]=canonical.department;if(allowed.has(foreignKey)&&!values[foreignKey]&&!answers[foreignKey])values[foreignKey]='false';}
 }
 return Object.fromEntries(Object.entries(values).filter(([key,value])=>allowed.has(key)&&value!==answers[key]));
}
const completionGroups:[string[],string][]=[
 [['civilite'],'Monsieur ou Madame'],[['adresseLigne1','adresseCodePostal','adresseVille'],'adresse complète (rue, code postal, ville)'],
 [['cotitulaireKind'],'avec ou sans cotitulaire'],[['neEtranger','lieuNaissancePays'],'pays de naissance'],[['nouveauType','typePersonne','acquereurType'],'particulier ou société'],
];
export function nextProviderField(prepared:PresidentSivPrepared|null){
 const issue=prepared?.fields.find(f=>prepared.issues.some(issue=>issue.startsWith(f.label+' :')));if(issue)return issue;
 for(const [keys] of completionGroups){const field=keys.flatMap(key=>prepared?.fields.filter(f=>f.key===key&&prepared.missing.includes(key))||[])[0];if(field)return field;}
 const alternative=prepared?.fields.find(f=>['dateEmissionCertificat','dateCi','dateCI'].includes(f.key)&&prepared.missing.includes(f.key));
 if(alternative&&prepared?.missing.some(k=>k==='numeroFormule'||k==='numeroFormuleCI'))return alternative;
 return prepared?.fields.find(f=>prepared.missing.includes(f.key))||prepared?.fields.find(f=>prepared.issues.some(issue=>issue.startsWith(f.label+' :')))||null;
}
export function providerFieldPrompt(field:PresidentSivField){
 if(/lieunaissancedepartement$/i.test(field.key))return `👉 ${field.label} : nom ou code (ex. Puy-de-Dôme ou 63).`;
 if(/lieunaissancecommune$/i.test(field.key))return `👉 ${field.label} : la ville (ex. Clermont-Ferrand).`;
 return `👉 ${field.label}${field.type==='date'?' (JJ/MM/AAAA)':''}${field.options?' ?\n'+field.options.map((o,i)=>`${i+1}. ${o.label}`).join('\n')+'\nRépondez avec le numéro ou le libellé.':'.'}`;
}
export function providerCompletionPrompt(prepared:PresidentSivPrepared|null){
 if(!prepared)return '';
 const vehicleConflict=prepared.issues.find(issue=>issue.startsWith('Pièces de plusieurs véhicules :'));
 if(vehicleConflict)return '⚠️ '+vehicleConflict+'\nEnvoyez les pièces d’un seul véhicule par dossier.\n/pieces pour les voir · /classer 1 hors dossier pour écarter une pièce sans la supprimer.';
 if(prepared.issues.length){const field=nextProviderField(prepared);return '⚠️ '+prepared.issues[0]+(field?'\n'+providerFieldPrompt(field):'');}
 const missing=new Set(prepared.missing),parts:string[]=[];
 const add=(keys:string[],label:string)=>{if(keys.some(k=>missing.has(k))){parts.push(label);keys.forEach(k=>missing.delete(k));}};
 for(const [keys,label] of completionGroups)add(keys,label);
 if([...missing].some(k=>['dateEmissionCertificat','dateCi','dateCI'].includes(k))&&[...missing].some(k=>['numeroFormule','numeroFormuleCI'].includes(k))){parts.push('numéro de formule ou date du CI');['dateEmissionCertificat','dateCi','dateCI','numeroFormule','numeroFormuleCI'].forEach(k=>missing.delete(k));}
 for(const key of missing){const field=prepared.fields.find(f=>f.key===key);if(field)parts.push(field.label+(field.type==='date'?' (JJ/MM/AAAA)':''));}
 return parts.length?'👉 Envoyez en un seul message : '+parts.join(' · ')+'.':'';
}
export function providerReplyValue(field:{type:string;options?:{value:string;label:string}[]},input:string){
 const v=input.trim().replace(/[.!]+$/,'').trim(),normal=v.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 if(field.type!=='select')return v;
 const options=field.options||[],index=/^[1-9]\d*$/.test(v)?Number(v)-1:-1;
 if(index>=0&&options[index])return options[index].value;
 const keys=new Set(options.map(o=>o.value));
 const alias=keys.has('MME')&&/^(f|femme|feminin|mme|madame)$/.test(normal)?'MME':keys.has('M')&&/^(h|homme|masculin|monsieur)$/.test(normal)?'M':keys.has('H')&&/^(m|homme|masculin|monsieur)$/.test(normal)?'H':keys.has('F')&&/^(femme|feminin|madame)$/.test(normal)?'F':keys.has('false')&&/^(non|france|ne en france|nee en france)$/.test(normal)?'false':keys.has('true')&&/^(oui|etranger|etrangere|a l'etranger|a l’étranger)$/.test(normal)?'true':/^(?:(?:un|une|le|la)\s+)?(?:particulier|personne physique|physique)$/.test(normal)?'PHYSIQUE':/^(?:(?:un|une|le|la)\s+)?(?:societe|entreprise|professionnel|professionnelle|pro|personne morale|morale)$/.test(normal)?'MORALE':/^(aucun(?: cotitulaire)?|aucune|non|sans cotitulaire|pas de cotitulaire|seul)$/.test(normal)?'absent':null;
 return options.find(o=>o.value===alias||o.value.toLowerCase()===normal||o.label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()===normal)?.value||null;
}
