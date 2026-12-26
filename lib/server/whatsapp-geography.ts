import {Prisma} from '@prisma/client';
import {db,serializable} from './db';
import {preparePresidentSiv,presidentSivOverrideKeys} from '../presidentsiv';
import {providerAnswers,mergeProviderSources,providerSourceSignature} from './whatsapp-provider';
import {departmentFromInput,birthCommune,birthDepartmentFromCommune,birthReference,addressCommune,communesByPostcode,geographicName,suggestBirthCommunes} from './french-geography';
import {splitBirthCommuneInput,BIRTH_COMMUNE_EXAMPLE} from '../birth-commune';

type RecordState=Record<string,Prisma.JsonValue>;
/** Recover only the same person's previously supplied commune for the same
 * vehicle and reseller conversation. A department is never a commune. */
async function previousBirthplace(draft:{id:string;userId:string;bindingId:string;serviceId:string},fields:Record<string,string>){
 if(!['carte-grise','carte-grise-sans-ct'].includes(draft.serviceId)||!['registration','vin','buyerLastName','buyerFirstName','buyerBirthDate'].every(k=>fields[k]?.trim()))return null;
 const rows=await db.whatsAppDraft.findMany({where:{userId:draft.userId,bindingId:draft.bindingId,id:{not:draft.id},serviceId:{in:['carte-grise','carte-grise-sans-ct']},status:{in:['OPEN','SUBMITTED']},AND:[{fields:{path:['registration'],equals:fields.registration}},{fields:{path:['vin'],equals:fields.vin}}]},orderBy:{updatedAt:'desc'},take:20});
 const candidates=new Map<string,{place:string;draftId:string}>();
 for(const row of rows){const f=row.fields as Record<string,string>;
  if(!['buyerLastName','buyerFirstName','buyerBirthDate'].every(k=>geographicName(f[k]||'')===geographicName(fields[k])))continue;
  const place=f.buyerBirthPlace?.trim();if(place&&!(await departmentFromInput(place)))candidates.set(geographicName(place),{place,draftId:row.id});
 }
 return candidates.size===1?[...candidates.values()][0]:null;
}
export async function enrichWhatsAppGeography(id:string,actorId?:string){
 const draft=await db.whatsAppDraft.findUnique({where:{id},include:{files:{select:{extraction:true,fieldKey:true}}}});
 if(!draft||draft.status!=='OPEN')return false;
 const workflow=await db.workflowSettings.findUnique({where:{id:'platform'}});if(workflow?.processingDestination!=='PRESIDENTSIV')return false;
 const allowed=presidentSivOverrideKeys(draft.serviceId);if(!allowed.length)return false;
 const original=draft.fields as Record<string,string>,fields={...original},answers=providerAnswers(draft.ocrState),manual={...answers},state=(draft.ocrState||{}) as RecordState;
 const initialSource=mergeProviderSources(fields,draft.files),signature=providerSourceSignature(initialSource,answers,draft.files);
 const previousGeo=state.geography as {sourceSignature?:string;retryAfter?:number}|undefined;
 if(previousGeo?.sourceSignature===signature&&(!previousGeo.retryAfter||previousGeo.retryAfter>Date.now()))return false;
 const suggestions:Record<string,string>={},issues:string[]=[];let recoveredFrom:string|null=null,retryAfter:number|undefined;
 const country=manual.neEtranger,sourceCountry=initialSource[draft.serviceId==='ww'?'holderBirthCountry':'buyerBirthCountry'];
 if(allowed.includes('lieuNaissanceCommune')&&country!=='true'&&(!sourceCountry||/^(?:france|fr|fra)$/i.test(sourceCountry)||country==='false')){
  let place=manual.lieuNaissanceCommune||initialSource[draft.serviceId==='ww'?'holderBirthPlace':'buyerBirthPlace']||'';
  let department=await departmentFromInput(manual.lieuNaissanceDepartement||initialSource[draft.serviceId==='ww'?'holderBirthDepartment':'buyerBirthDepartment']||'');
  if(department&&manual.lieuNaissanceDepartement)manual.lieuNaissanceDepartement=department;
  const reference=place?await birthReference(place):{available:true,candidates:[]};
  if(!reference.available)retryAfter=Date.now()+30000;
  const misplaced=place&&reference.available&&!reference.candidates.length?await departmentFromInput(place):null;
  if(place&&country==='false'&&reference.available&&!reference.candidates.length&&!misplaced){
   // Dès le 1er rejet : proposer des communes proches (référence officielle ou table locale), sinon un exemple de saisie.
   const close=await suggestBirthCommunes(place);
   issues.push('Commune de naissance : « '+place+' » n’a pas été retrouvée en France. '+(close.length?'Vouliez-vous dire : '+close.map(c=>c.nom+' ('+c.codeDepartement+')').join(', ')+' ? Répondez avec la commune exacte, ou avec la commune et son département, ex. '+close[0].nom+' ('+close[0].codeDepartement+').':'Vérifiez l’orthographe et répondez avec le '+BIRTH_COMMUNE_EXAMPLE[0].toLowerCase()+BIRTH_COMMUNE_EXAMPLE.slice(1)+'.')+' Si la naissance a eu lieu à l’étranger, indiquez le pays.');
  }
  if(misplaced){
   department=department||misplaced;manual.lieuNaissanceCommune='';
   if(geographicName(fields.buyerBirthPlace||'')===geographicName(place))fields.buyerBirthPlace='';place='';
  }
  if(!place){const previous=await previousBirthplace(draft,{...initialSource,...fields});if(previous){place=previous.place;recoveredFrom=previous.draftId;}}
  const town=place?await birthCommune(place,department||undefined):null;
  // Département absent : déduire depuis la commune française uniquement si elle n'appartient qu'à un seul département.
  // Un département déjà saisi ou lu (department) n'est jamais remplacé.
  const knownDepartment=!!(manual.lieuNaissanceDepartement||initialSource[draft.serviceId==='ww'?'holderBirthDepartment':'buyerBirthDepartment']||'').trim();
  const deduced=!town&&!department&&!knownDepartment&&place?await birthDepartmentFromCommune(place):null;
  // Département indiqué dans la saisie elle-même (« Saint-Denis 93 », « Mulhouse 68100 ») : utilisé seulement s'il n'est pas déjà connu.
  const hinted=place&&!department&&!knownDepartment?splitBirthCommuneInput(place).department:null;
  const hintedDepartment=hinted&&!deduced&&(!reference.candidates.length||reference.candidates.some(c=>c.codeDepartement===hinted))?hinted:null;
  if(hintedDepartment)department=hintedDepartment;
  // Homonymes : lister dès maintenant les départements possibles pour éviter une boucle de rejets.
  const homonymDepartments=[...new Set(reference.candidates.map(c=>c.codeDepartement))];
  if(place&&!town&&!department&&!deduced&&!knownDepartment&&homonymDepartments.length>1){
   const name=splitBirthCommuneInput(place).commune;
   issues.push('Commune de naissance : plusieurs communes s’appellent « '+name+' ». Précisez le département : '+homonymDepartments.map(d=>name+' ('+d+')').join(' ou ')+'. Répondez avec le département (ex. '+homonymDepartments[0]+') ou « '+name+' ('+homonymDepartments[0]+') ».');
  }
  if(!town&&department&&reference.candidates.length&&!reference.candidates.some(c=>c.codeDepartement===department)){const name=splitBirthCommuneInput(place).commune,deps=[...new Set(reference.candidates.map(c=>c.codeDepartement))];issues.push('Département de naissance : cette commune correspond au '+deps.join(' ou ')+'. Répondez avec le bon département, par exemple « '+name+' ('+deps[0]+') ».');}
  if(!town&&department===hintedDepartment&&hintedDepartment){const hintedTown=await birthCommune(place,hintedDepartment);if(hintedTown){suggestions.lieuNaissanceCommune=hintedTown.nom;suggestions.lieuNaissanceDepartement=hintedTown.codeDepartement;suggestions.neEtranger='false';suggestions.lieuNaissancePays='France';}}
  if(town){
   suggestions.lieuNaissanceCommune=town.nom;suggestions.lieuNaissanceDepartement=town.codeDepartement;suggestions.neEtranger='false';suggestions.lieuNaissancePays='France';
   if(Object.hasOwn(manual,'lieuNaissanceCommune'))manual.lieuNaissanceCommune=town.nom;
   if(fields.buyerBirthPlace&&geographicName(fields.buyerBirthPlace.replace(/\s*\([^)]*\)\s*$/,''))===geographicName(town.nom)||recoveredFrom)fields.buyerBirthPlace=town.nom;
  }else if(department){suggestions.lieuNaissanceDepartement=department;suggestions.neEtranger='false';}
  else if(deduced){suggestions.lieuNaissanceDepartement=deduced;suggestions.neEtranger='false';if(!suggestions.lieuNaissancePays)suggestions.lieuNaissancePays='France';}
 }
 const initialPrepared=preparePresidentSiv({...draft,fields:initialSource},manual),scopedValues=Object.fromEntries(initialPrepared.fields.map(f=>[f.key,f.value]));
 for(const prefix of ['coti',...(draft.serviceId==='ecrasement-carte-grise'?['ecra']:[])]){
  const key=(s:string)=>prefix+s[0].toUpperCase()+s.slice(1),place=scopedValues[key('lieuNaissanceCommune')],country=scopedValues[key('lieuNaissancePays')];
  if(!place||scopedValues[key('neEtranger')]==='true'||country&&!/^(?:france|fr|fra)$/i.test(country))continue;
  const department=await departmentFromInput(scopedValues[key('lieuNaissanceDepartement')]||''),town=await birthCommune(place,department||undefined);
  const knownDepartment=!!(scopedValues[key('lieuNaissanceDepartement')]||'').trim();
  const deduced=!town&&!department&&!knownDepartment?await birthDepartmentFromCommune(place):null;
  if(deduced){suggestions[key('lieuNaissanceDepartement')]=deduced;suggestions[key('neEtranger')]='false';suggestions[key('lieuNaissancePays')]='France';}
  if(town){
   suggestions[key('lieuNaissanceCommune')]=town.nom;suggestions[key('lieuNaissanceDepartement')]=town.codeDepartement;suggestions[key('neEtranger')]='false';suggestions[key('lieuNaissancePays')]='France';
   if(manual[key('lieuNaissanceCommune')])manual[key('lieuNaissanceCommune')]=town.nom;
  }
 }
 const source=mergeProviderSources(fields,draft.files),prepared=preparePresidentSiv({...draft,fields:source},{...suggestions,...manual});
 const values=Object.fromEntries(prepared.fields.map(f=>[f.key,f.value]));
 if(allowed.includes('adresseVille')&&values.adresseCodePostal&&!values.adresseVille){
  const rows=await communesByPostcode(values.adresseCodePostal);
  const names=[...new Set(rows.map(r=>r.nom.toUpperCase()))];
  if(names.length===1)suggestions.adresseVille=names[0];
 }
 if(allowed.includes('adresseVille')&&values.adresseVille&&values.adresseCodePostal){
  const town=await addressCommune(values.adresseVille,values.adresseCodePostal);
  if(town){
   suggestions.adresseVille=town.nom.toUpperCase();
   if(manual.adresseVille){
    if(/\b\d{5}\b/.test(manual.adresseVille)&&!manual.adresseCodePostal)manual.adresseCodePostal=values.adresseCodePostal;
    manual.adresseVille=town.nom.toUpperCase();
   }
  }
 }
 // Complete a legacy street-only field from the explicitly supplied town and
 // postcode. Never replace a full address or borrow the old holder's address.
 if(draft.serviceId!=='ww'&&fields.deliveryAddress&&!/\b\d{5}\b/.test(fields.deliveryAddress)&&values.adresseLigne1===fields.deliveryAddress&&/^\d{5}$/.test(values.adresseCodePostal||'')&&values.adresseVille){
  fields.deliveryAddress=fields.deliveryAddress+', '+values.adresseCodePostal+' '+(suggestions.adresseVille||values.adresseVille);
 }
 const fieldChanges=JSON.stringify(fields)!==JSON.stringify(original),manualChanges=JSON.stringify(manual)!==JSON.stringify(answers);
 if(!Object.keys(suggestions).length&&!fieldChanges&&!manualChanges&&!issues.length)return false;
 const geo={sourceSignature:providerSourceSignature(mergeProviderSources(fields,draft.files),manual,draft.files),values:suggestions,issues,source:'https://geo.api.gouv.fr',...(retryAfter?{retryAfter}:{}),...(recoveredFrom?{recoveredFrom}:{})};
 return serializable(async tx=>{
  const updated=await tx.whatsAppDraft.updateMany({where:{id,status:'OPEN',version:draft.version},data:{fields,ocrState:{...state,providerAnswers:manual,geography:geo},version:{increment:1},reviewedVersion:null,reviewSnapshot:Prisma.DbNull}});
  if(updated.count)await tx.auditLog.create({data:{actorId:actorId||draft.userId,action:'WHATSAPP_GEOGRAPHY_ENRICHED',targetId:id,details:{keys:Object.keys(suggestions),recoveredFrom}}});
  return !!updated.count;
 });
}
export async function normalizedGeographyReply(key:string|null,text:string){
 if(!key||/\n|[:=]/.test(text)||text.length>100)return null;
 const co=key.startsWith('coti'),departmentKey=co?'cotiLieuNaissanceDepartement':'lieuNaissanceDepartement',countryKey=co?'cotiNeEtranger':'neEtranger';
 if(key===departmentKey){
  const department=await departmentFromInput(text);return department?{[departmentKey]:department,[countryKey]:'false'}:null;
 }
 if(key==='lieuNaissanceCommune'||key==='cotiLieuNaissanceCommune'){
  if(/^\d{5}$/.test(text.trim())){const rows=await communesByPostcode(text.trim());if(rows.length===1)return {[key]:rows[0].nom,[departmentKey]:rows[0].codeDepartement,[countryKey]:'false'};}
  if(await birthCommune(text))return null;
  const department=await departmentFromInput(text);
  if(department)return {[departmentKey]:department,[countryKey]:'false'};
 }
 return null;
}
