import {conversationalPacket} from './whatsapp-packet';
import {differentBuyer} from './buyer-evidence';
import {splitPostalTown} from './provider-inference';
import { comparableText, datesInText, splitLabelledText, textDate } from './labelled-text';
import { registrationNumber } from './vehicle-identifiers';
import { documentType, extractDocumentFields } from './document-extraction';
import {expandCompactProviderReview} from './whatsapp-review';

type Field={key:string;type:string;label?:string};
type Options={pendingFieldKey?:string|null;explicitEdit?:boolean;allowPromptedValue?:boolean};
export type IntakeResult={fields:Record<string,string>;ambiguousNames:boolean;recognised:boolean;replaceBuyer?:boolean};
// Conservative hints, not an exhaustive identity database. Ambiguous splits stay unfilled.
const givenNames=new Set(('adam adil adrien ahmed aicha alain alice aline ali amelia amine anas anissa anne anthony antoine arnaud arthur audrey aurelie axel ayoub aziz baptiste benjamin bilal bruno camille carla caroline cedric celia charles charlotte chloe christelle christophe clara clement coralie damien daniel david delphine didier dylan elodie emilie emma enzo eric etienne eva fabien farid fatima florence florent francois frederic gabriel gaetan gregory guillaume hakim hamza hassan helene hugo ibrahim ilias ilyes imad ines irene isabelle ismail issam jade jean jeanne jeremy jerome jessica joachim joel john jonathan joseph julie julien karim karine kevin laetitia laura laurent lea leo leon lina lisa loic lou louis louise luc lucas lucie ludovic maeva manon marc martin robert marie marina marine marion mathieu mathis matthieu maxime mehdi melanie melissa michael michel mohamed mohammed monique mourad nadia naima nabil nacer nathalie nicolas nina noah noemie nour olivier omar ophelie pascal patrice patrick paul pauline philippe pierre quentin rachid raphael rayan redouane remi richard romain sabine said salim salma samia samir samuel sandra sara sarah sebastien selim simon sofia sofiane sophie stephane stephanie sylvain sylvie taha tarik thibault thierry thomas timothee tom valentin valerie vanessa veronique virginie anais victor vincent walid william xavier yacine yanis yann yassine yohan younes youssef yves zacharie zineb zoe').split(' '));
const road=/\b(?:rue|r\.|avenue|av\.?|boulevard|bd\.?|chemin|ch\.|route|rte|impasse|imp\.|allee|allée|all\.|place|pl\.|square|sq\.|quai|cours|residence|résidence|res\.|rés\.|lotissement|lot\.|villa|passage|cite|cité|hameau|lieu[- ]?dit|sentier|esplanade|promenade|mail|parvis|faubourg|voie|street|road|straat|laan|weg)\b/i;
const numberedRoad=/\b\d{1,5}(?:\s*[-–]\s*\d{1,5})?(?:\s*(?:bis|ter|quater|[a-d]))?\s+(?:rue|r\.|avenue|av\.?|boulevard|bd\.?|chemin|ch\.|route|rte|impasse|imp\.|allee|allée|all\.|place|pl\.|square|sq\.|quai|cours|residence|résidence|res\.|rés\.|lotissement|lot\.|villa|passage|cite|cité|hameau|lieu[- ]?dit|sentier|esplanade|promenade|mail|parvis|faubourg|voie|street|road|straat|laan|weg)\b/i;
const nameValue=(value:string)=>{const clean=value.trim().replace(/^[,;:|·\s]+|[,;:|·.\s]+$/g,'').replace(/\s+/g,' ');return clean.length<=140&&/^[\p{L}][\p{L}\s'’-]*$/u.test(clean)&&!road.test(clean)&&!/^nom\b|^prenom\b|^adresse\b|^(?:nouveau|ancien) (?:titulaire|proprietaire)\b|^(?:personne|cotitulaire)\b|^(?:bonjour|salut|merci|ok|oui|non|je|tu|on|voici|voila|attends)\b|ignore|instructions?|systeme|https?/i.test(comparableText(clean))?clean:null;};
const cleanPlace=(value:string)=>{const clean=value.replace(/^[\s,;:|·.-]*(?:[àa]\s+)?/i,'').replace(/[\s,;:|·.]+$/g,'').trim();return clean.length<=200&&/^[\p{L}][\p{L}\d\s'’(),./-]*$/u.test(clean)&&!road.test(clean)&&!/^nom\b|^prenom\b|^adresse\b|^(?:nouveau|ancien) (?:titulaire|proprietaire)\b|^(?:personne|cotitulaire)\b|https?/i.test(comparableText(clean))?clean:null;};
function cleanAddress(value:string){const clean=value.replace(/\s+/g,' ').trim().replace(/^(\d{1,5})(?=\p{L})/u,'$1 ').replace(/\b(\d{5})(?=\p{L})/u,'$1 ').replace(/[;|·.]+$/g,'').trim();return clean.length>=5&&clean.length<=1000&&!/[<>{}]|https?:|(?:ignore|execute|systeme)\b/i.test(clean)?clean:null;}
export function splitName(value:string):{last:string;first:string}|null {
 const clean=nameValue(value);if(!clean)return null;
 const parts=clean.split(/\s+/);if(parts.length<2||parts.length>8)return null;
 const known=(s:string)=>s.split(/[\s-]+/).every(word=>givenNames.has(comparableText(word)));
 const upper=(s:string)=>s===s.toUpperCase()&&s!==s.toLowerCase();
 const candidates:{last:string;first:string;score:number}[]=[];
 for(let cut=1;cut<parts.length;cut++){
  const a=parts.slice(0,cut).join(' '),b=parts.slice(cut).join(' ');
  for(const [last,first] of [[a,b],[b,a]]){
   if(last.length>70||first.length>70)continue;
   const caseCue=upper(last)&&!upper(first),nameCue=known(first)&&!last.split(/[\s-]+/).some(word=>givenNames.has(comparableText(word)));
   if(caseCue||nameCue)candidates.push({last,first,score:caseCue?100:50+first.split(/[\s-]+/).length});
  }
 }
 candidates.sort((a,b)=>b.score-a.score);return candidates.length&&(!candidates[1]||candidates[0].score>candidates[1].score)?candidates[0]:null;
}
export function isWhatsAppIdentityText(value:string){return !!nameValue(value)&&!!splitName(value);}
const birthKeys=['buyerBirthDate','birthDate'],nameKeys=['buyerLastName','buyerFirstName','lastName','firstName'];
/** Conversational birth details still have an explicit owner. A partial date
 * about the former owner must never become the buyer's date of birth. */
function ownerBirthSections(input:string,pending?:string|null){
 const birthTopic=/\bdate de naissance\b/i.test(input)||birthKeys.includes(pending||'');
 let result=input.replace(/(^|\n)[ \t]*(?:la[ \t]+)?(date|lieu)[ \t]+de[ \t]+naissance\s+(?:(?:de\s+l['’]|du|de)\s*)?(ancien|nouveau)\s+(?:propri[ée]taire|titulaire)(?:[ \t]*(?::|=|c['’]est)[ \t]*|[ \t]+|(?=\r?$))(?:le[ \t]+)?/gimu,(_all,start,kind,owner)=>start+(owner.toLowerCase()==='ancien'?'Titulaire':'Acquéreur')+' :\n'+(kind.toLowerCase()==='date'?'Date':'Lieu')+' de naissance : ');
 if(birthTopic)result=result.replace(/(^|\n)\s*(?:du|de\s+l['’])\s*nouveau\s+(?:propri[ée]taire|titulaire)\s*(?::|c['’]est)[ \t]*(?:le[ \t]+)?/gimu,(_all,start)=>start+'Acquéreur :\nDate de naissance : ');
 return result;
}
/** Parse a reseller message into the service's fields. No document/financial action occurs here. */
export function parseWhatsAppIntake(text:string,definitions:Field[],current:Record<string,string>,options:Options={}):IntakeResult {
 const packet=conversationalPacket(text.slice(0,5000)),input=packet.text;
 const explicitBuyer=/(?:^|\n)\s*Acqu[ée]reur\s*:/i.test(input)||!!packet.choices.civilite&&datesInText(input).length===1;
 const allowed=new Set(definitions.map(field=>field.key)),fields:Record<string,string>={},disputed=new Set<string>();
 let ambiguousNames=false,recognised=false;
 const buyer=allowed.has('buyerLastName'),lastKey=buyer?'buyerLastName':'lastName',firstKey=buyer?'buyerFirstName':'firstName';
 const dateKey=buyer?'buyerBirthDate':'birthDate',placeKey=allowed.has('buyerBirthPlace')?'buyerBirthPlace':'birthPlace';
 const addressKey=allowed.has('deliveryAddress')?'deliveryAddress':allowed.has('holderAddress')?'holderAddress':'address';
 const put=(key:string,value:string|null,isExplicit=false)=>{
  if(!allowed.has(key)||!value?.trim()||disputed.has(key)||nameKeys.includes(key)&&value.length>70)return;
  recognised=true;
  // A new labelled correction is deliberate; inferred values only fill gaps.
  if(current[key]?.trim()&&comparableText(current[key])!==comparableText(value)&&!isExplicit&&!(explicitBuyer&&/^buyer|^deliveryAddress$/.test(key))&&!(options.explicitEdit&&options.pendingFieldKey===key))return;
  if(fields[key]&&comparableText(fields[key])!==comparableText(value)){delete fields[key];disputed.add(key);return;}
  fields[key]=value;
 };
 const kind=documentType(input),registrationDocument=kind==='registration';
 if(registrationDocument){const extracted=extractDocumentFields(input,'registration');for(const [key,value] of Object.entries(extracted.fields))put(key,value);}
 else {
  const plate=registrationNumber(input);if(plate)put('registration',plate);
  const vins=[...new Set(input.toUpperCase().match(/\b[A-HJ-NPR-Z0-9]{17}\b/g)||[])];if(vins.length===1&&/[A-Z]/.test(vins[0])&&/\d/.test(vins[0]))put('vin',vins[0]);
  const formulas=[...new Set(input.toUpperCase().match(/\b[12]\d{3}[A-Z]{2}\d{5}\b/g)||[])];if(formulas.length===1)put('formulaNumber',formulas[0]);
 }
 const chunks:string[]=[],unlabelled:string[]=[],holderUnlabelled:string[]=[];
 for(const line of splitLabelledText(ownerBirthSections(input,options.pendingFieldKey)).split('\n').map(value=>value.trim()).filter(Boolean)){
  if(chunks.length&&/^(?:adresse|domicile|livraison)[^:]*:/i.test(chunks[chunks.length-1])&&!/[:=]/.test(line)&&(/\b\d{5}\b/.test(line)||/^\d{4,5}(?:\s|[A-Z]{2}\b)/.test(line)))chunks[chunks.length-1]+=' '+line;
  else if(chunks.length&&/^(?:date|lieu) de naissance\s*:\s*$/i.test(chunks[chunks.length-1])&&!/[:=]/.test(line))chunks[chunks.length-1]+=' '+line;
  else if(chunks.length&&/^date de naissance\s*:/i.test(chunks[chunks.length-1])&&/^[àa]\s+\p{L}/iu.test(line))chunks[chunks.length-1]+=' '+line;
  else chunks.push(line);
 }
 // A separately labelled town/postcode is part of the same delivery address.
 const towns=chunks.map(chunk=>/^(?:ville|commune)\s*[:=]\s*(.+)$/i.exec(chunk)?.[1]).filter((v):v is string=>!!v).map(splitPostalTown).filter((v):v is NonNullable<typeof v>=>!!v);
 if(towns.length===1)for(let i=0;i<chunks.length;i++)if(/^(?:adresse|domicile|livraison)[^:]*:/i.test(chunks[i])&&!/\b\d{5}\b/.test(chunks[i]))chunks[i]+=', '+towns[0].codePostal+' '+towns[0].ville;
 let labelledIdentity=false,identityScope: 'buyer'|'holder'|'seller'|'co'|null=registrationDocument?'holder':null;
 const dateParts=(value:string,explicitDate:boolean)=>{
  const dates=datesInText(value);if(!dates.length)return;
  put(dateKey,dates[0].value,explicitDate);
  const rest=value.slice(dates[0].end);const location=cleanPlace(rest);if(location)put(placeKey,location,explicitDate);
 };
 for(const chunk of chunks){
  const match=chunk.match(/^([^:=]{1,80})\s*[:=]\s*([\s\S]*)$/);
  if(!match){if(identityScope==='holder')holderUnlabelled.push(chunk);else if(identityScope!=='seller'&&identityScope!=='co')unlabelled.push(chunk);continue;}
  const key=comparableText(match[1]),value=match[2].trim();
  if(/^identite (?:(?:de l'|du )?(?:ancien|nouveau) (?:titulaire|proprietaire)|(?:de l')?acquereur)$/.test(key)){
   if(/ancien/.test(key)){identityScope='holder';put('holderIdentity',nameValue(value),true);}
   else {
    identityScope='buyer';labelledIdentity=true;
    // An explicit full-identity label uses the dossier's surname/first-name
    // order. Unknown first names must not be discarded by our name hints.
    const clean=nameValue(value),parts=clean?.split(/\s+/),company=/\b(?:SASU|SAS|SARL|EURL|SCI|SNC|SELARL|SOCIETE|ASSOCIATION)\b/i.test(comparableText(value));
    const names=!company&&(splitName(value)||parts?.length===2&&{last:parts[0],first:parts[1]});
    if(names){put(lastKey,names.last,true);put(firstKey,names.first,true);}else if(value&&!company)ambiguousNames=true;
   }
   continue;
  }
  if(/^co[- ]?titulaire$/.test(key)){identityScope='co';continue;}
  if(/^(?:acquereur|acheteur)$/.test(key)){identityScope='buyer';const names=splitName(value);if(names){put(lastKey,names.last,true);put(firstKey,names.first,true);}else if(value)unlabelled.push(value);continue;}
  if(/^(?:titulaire|identite du titulaire|vendeur)$/.test(key)){identityScope=key==='vendeur'?'seller':'holder';if(identityScope==='holder')put('holderIdentity',nameValue(value)||value.slice(0,500),true);continue;}
  const ownBuyerLabel=/acquereur/.test(key);if(ownBuyerLabel)identityScope='buyer';const personalAllowed=(!registrationDocument||identityScope==='buyer'||ownBuyerLabel)&&(!identityScope||identityScope==='buyer'||ownBuyerLabel);
  if(/^nom(?:s)?(?: de famille| de naissance)?(?: de l'?acquereur)?$/.test(key)){
   if(personalAllowed){labelledIdentity=true;const dates=datesInText(value);const clean=dates.length?value.slice(0,dates[0].start):value;put(lastKey,nameValue(clean),true);if(dates.length)unlabelled.push(value.slice(dates[0].start));}continue;
  }
  if(/^prenoms?(?:\(s\))?(?: de l'?acquereur)?$/.test(key)){
   if(personalAllowed){labelledIdentity=true;const dates=datesInText(value);const clean=dates.length?value.slice(0,dates[0].start):value;put(firstKey,nameValue(clean),true);if(dates.length)unlabelled.push(value.slice(dates[0].start));}continue;
  }
  if(/^(?:date de naissance(?: de l'?acquereur)?|ne(?:e|\(e\))? le|naissance|date)$/.test(key)){if(personalAllowed)dateParts(value,true);continue;}
  if(/^(?:lieu(?: de naissance(?: de l'?acquereur)?)?|ne(?:e|\(e\))? a)$/.test(key)){
   if(personalAllowed){if(datesInText(value).length)dateParts(value,true);else put(placeKey,cleanPlace(value),true);}continue;
  }
  if(/^(?:adresse|domicile|livraison)/.test(key)){
   const addressTarget=/titulaire/.test(key)||identityScope==='holder'?'holderAddress':addressKey;
   if(identityScope!=='seller'&&identityScope!=='co')put(addressTarget,cleanAddress(value),true);continue;
  }
  if(/^(?:plaque(?: d'?immatriculation)?|immatriculation)$/.test(key)){put('registration',registrationNumber(value),true);continue;}
  if(/^(?:vin|numero (?:de )?(?:vin|serie))$/.test(key)){const vin=value.trim().toUpperCase();if(/^[A-HJ-NPR-Z0-9]{17}$/.test(vin))put('vin',vin,true);continue;}
  if(/^(?:formule|numero (?:de )?formule)$/.test(key)){if(/^[12]\d{3}[A-Z]{2}\d{5}$/i.test(value))put('formulaNumber',value.toUpperCase(),true);continue;}
  if(/^(?:kilometrage|km)$/.test(key)){const mileage=value.replace(/\s|km\b/gi,'');if(/^\d{1,8}$/.test(mileage))put('mileage',mileage,true);continue;}
  const definition=definitions.find(field=>comparableText(field.label||field.key)===key||comparableText(field.key)===key);
  if(definition&&!nameKeys.includes(definition.key)&&!birthKeys.includes(definition.key))put(definition.key,definition.type==='date'?textDate(value):value.slice(0,500),true);
 }
 const holderFree=holderUnlabelled.join('\n'),holderStreet=holderFree.match(numberedRoad);
 if(holderStreet)put('holderAddress',cleanAddress(holderFree.slice(holderStreet.index)));
 const free=unlabelled.join('\n');
 // Only a recognisable street starts an unlabelled address; a city after birth is not delivery.
 const unnumberedRoadPostal=/\b\d{5}\b/.test(free)?free.match(road):null;
 const street=free.match(numberedRoad)||unnumberedRoadPostal;
 let identityText=street?free.slice(0,street.index):free;
 if(street&&identityScope!=='seller'){
  const candidateAddr=free.slice(street.index);
  put(identityScope==='holder'?'holderAddress':addressKey,cleanAddress(candidateAddr),/\b\d{5}\b/.test(candidateAddr));
 }
 const possibleNames=identityText.slice(0,datesInText(identityText)[0]?.start??identityText.length).split('\n').filter(line=>!!nameValue(line)&&!registrationNumber(line)).join(' ');
 const identifiableNames=!!splitName(possibleNames)&&allowed.has(lastKey)&&allowed.has(firstKey);
 const personalPacket=!!possibleNames&&!!street&&datesInText(identityText).length===1;
 const identityContext=!registrationDocument&&identityScope!=='holder'&&identityScope!=='seller'&&(labelledIdentity||nameKeys.includes(options.pendingFieldKey||'')||birthKeys.includes(options.pendingFieldKey||'')||options.pendingFieldKey===placeKey||identityScope==='buyer'||identifiableNames||personalPacket);
 const dates=datesInText(identityText);
 if(identityContext&&dates.length){
  put(dateKey,dates[0].value);
  const location=cleanPlace(identityText.slice(dates[0].end).replace(/\n/g,' '));if(location)put(placeKey,location);
  identityText=identityText.slice(0,dates[0].start).replace(/\b(?:ne(?:e)? le|date de naissance)\s*$/i,'').trim();
 }
 if(identityContext){
  const nameLines=identityText.split('\n').map(line=>line.replace(/^[,;|·\s]+|[,;|·\s]+$/g,'').trim()).filter(line=>!!nameValue(line)&&!registrationNumber(line));
  const names=splitName(nameLines.join(' '));
  if(names){put(lastKey,names.last);put(firstKey,names.first);}
  // Une commune demandée (ex. « Saint-Étienne ») n'est pas une ambiguïté nom/prénom.
  else if(options.pendingFieldKey!==placeKey&&nameLines.length&&((dates.length||street||nameLines.length>1||nameLines[0]?.split(/[\s-]+/).length>1&&nameLines[0].split(/[\s-]+/).some(word=>givenNames.has(comparableText(word))))&&!fields[lastKey]&&!fields[firstKey]))ambiguousNames=true;
 }
 const pending=definitions.find(field=>field.key===options.pendingFieldKey);
 if(!Object.keys(fields).length&&!ambiguousNames&&pending&&options.allowPromptedValue!==false){
  const raw=input.replace(/[\r\n]+/g,' ').trim();
  const composite=/:|=|\n/.test(input)||datesInText(input).length>0&&pending.type!=='date'||road.test(input)&&nameKeys.includes(pending.key);
  let value:string|null=null;
  if(nameKeys.includes(pending.key)){if(!composite)value=nameValue(raw);}
  else if(pending.type==='date')value=textDate(raw);
  else if(pending.key==='registration')value=registrationNumber(raw);
  else if(pending.key==='vin')value=/^[A-HJ-NPR-Z0-9]{17}$/i.test(raw)?raw.toUpperCase():null;
  else if(pending.key==='formulaNumber')value=/^[12]\d{3}[A-Z]{2}\d{5}$/i.test(raw)?raw.toUpperCase():null;
  else if(/Address$|^address$/.test(pending.key))value=cleanAddress(raw);
  else if(/BirthPlace$|^birthPlace$/.test(pending.key))value=cleanPlace(raw);
  else if(pending.key==='mileage'||pending.type==='number'){const number=raw.replace(/\s|km\b/gi,'');if(/^\d{1,8}$/.test(number))value=number;}
  else if(!composite)value=raw.slice(0,500);
  put(pending.key,value,true);
 }
 return {fields,ambiguousNames,recognised,...(buyer&&differentBuyer(current,fields)?{replaceBuyer:true}:{})};
}
/** Recover only obvious legacy all-in-one values; never overwrite another valid manual value. */
export function repairCompositeMessageFields(current:Record<string,string>,definitions:Field[]){
 const repairs:Record<string,string>={};
 const misplaced=current.holderIdentity;
 if(misplaced&&/^(?:monsieur|madame)\s*·\s*(?:particulier|personne physique)\s*[-–:]/i.test(misplaced)&&definitions.some(f=>f.key==='buyerLastName')){
  const recovered=parseWhatsAppIntake(expandCompactProviderReview('Nouveau titulaire : '+misplaced),definitions,current,{allowPromptedValue:false}).fields;
  if(recovered.buyerLastName&&recovered.buyerFirstName&&!current.buyerLastName&&!current.buyerFirstName){Object.assign(repairs,recovered);repairs.holderIdentity='';}
 }
 for(const key of nameKeys){
  const raw=current[key];if(!raw||!/(?:nom|pr[ée]nom)\s*[:=]/i.test(raw)||!/(?:adresse|naissance)\s*[:=]|\b\d{2}[.\/-]\d{2}[.\/-]\d{4}\b|nom[\s\S]*pr[ée]nom\s*[:=]/i.test(raw))continue;
  const parsed=parseWhatsAppIntake(raw,definitions,{}, {pendingFieldKey:key});
  if(!parsed.fields[key]||comparableText(parsed.fields[key])===comparableText(raw)||Object.keys(parsed.fields).length<2)continue;
  repairs[key]=parsed.fields[key];
  for(const [other,value] of Object.entries(parsed.fields))if(!current[other]?.trim())repairs[other]=value;
 }
 for(const field of definitions){if(field.type!=='date'||!current[field.key])continue;const raw=current[field.key].trim();const date=textDate(raw);if(date&&datesInText(raw).length===1&&/^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[ /.\-]\d{1,2}[ /.\-]\d{4})$/.test(raw)&&date!==raw)repairs[field.key]=date;}
 return repairs;
}
