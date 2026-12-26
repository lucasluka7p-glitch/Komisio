import {comparableText} from './labelled-text';
export const buyerKeys=['buyerLastName','buyerFirstName','buyerBirthDate','buyerBirthPlace','buyerBirthDepartment','buyerBirthCountry','buyerSex','buyerPersonType','deliveryAddress'];
export function clearBuyerFields(fields:Record<string,string>){return Object.fromEntries(Object.entries(fields).filter(([k])=>!buyerKeys.includes(k)));}
export function clearBuyerAnswers(fields:Record<string,string>){return Object.fromEntries(Object.entries(fields).filter(([k])=>!['civilite','nomNaissance','prenoms','prenom','nomUsage','dateNaissance','lieuNaissanceCommune','lieuNaissanceDepartement','lieuNaissancePays','neEtranger','nouveauType','typePersonne','raisonSociale','siret'].includes(k)&&!/^adresse|^coti|^acq/.test(k)));}
const nameTokens=(value:string)=>comparableText(value).split(/[^a-z0-9]+/).filter(Boolean);
const CIVILITY_TOKENS=new Set(['m','mr','mme','mlle','monsieur','madame','mademoiselle']);
/** Prénoms compatibles : identiques, ou même premier prénom et l'une des listes
 * (normalisée, tirets/accents/casse ignorés) incluse dans l'autre. « Jean » et
 * « Jean-Marc » désignent la même personne ; « Jean » et « Paul » non. */
export function compatibleGivenNames(a:string|undefined,b:string|undefined):boolean{
 const x=nameTokens(a||''),y=nameTokens(b||'');
 if(!x.length||!y.length)return false;
 if(x.join(' ')===y.join(' '))return true;
 if(x[0]!==y[0])return false;
 const [small,large]=x.length<=y.length?[x,y]:[y,x];
 return small.every(token=>large.includes(token));
}
function sameLastName(a:Record<string,string>,b:Record<string,string>):boolean{
 const left=[a.buyerLastName,a.nomUsage].filter((v):v is string=>!!v?.trim()).map(v=>nameTokens(v).join(' ')).filter(Boolean);
 const right=[b.buyerLastName,b.nomUsage].filter((v):v is string=>!!v?.trim()).map(v=>nameTokens(v).join(' ')).filter(Boolean);
 return left.some(x=>right.includes(x));
}
/** Retire du nom complet les jetons du nom de famille (et du nom d'usage). */
function givenTokensOfFullName(person:{buyerLastName?:string;nomUsage?:string},fullName:string):string[]|null{
 const tokens=nameTokens(fullName).filter(t=>!CIVILITY_TOKENS.has(t));
 for(const last of [person.buyerLastName,person.nomUsage]){
  const lastTokens=nameTokens(last||'');
  if(!lastTokens.length||!lastTokens.every(t=>tokens.includes(t)))continue;
  const rest=[...tokens];
  for(const t of lastTokens){const i=rest.indexOf(t);if(i>=0)rest.splice(i,1);}
  return rest;
 }
 return null;
}
export function matchesSaleBuyerFullName(buyer:{buyerLastName?:string;buyerFirstName?:string;nomUsage?:string},fullName:string):boolean{
 const tokens=new Set(nameTokens(fullName));
 const firstTokens=nameTokens(buyer.buyerFirstName||'');
 const lastTokens=nameTokens(buyer.buyerLastName||'');
 const usageTokens=nameTokens(buyer.nomUsage||'');
 if(!firstTokens.length||(!lastTokens.length&&!usageTokens.length))return false;
 const hasFirst=firstTokens.every(t=>tokens.has(t));
 const hasLast=lastTokens.length>0&&lastTokens.every(t=>tokens.has(t));
 const hasUsage=usageTokens.length>0&&usageTokens.every(t=>tokens.has(t));
 if(hasFirst&&(hasLast||hasUsage))return true;
 // Second prénom présent seulement sur la CNI (ou seulement sur la cession).
 if(!(hasLast||hasUsage))return false;
 const given=givenTokensOfFullName(buyer,fullName);
 return !!given&&compatibleGivenNames(buyer.buyerFirstName,given.join(' '));
}
/** La personne lue (nom + prénoms) correspond-elle à une identité écrite en un seul champ (C.1, vendeur) ? */
export function personMatchesIdentity(person:{buyerLastName?:string;buyerFirstName?:string;nomUsage?:string},identity:string|undefined|null):boolean{
 if(!identity?.trim()||!person.buyerFirstName?.trim())return false;
 const given=givenTokensOfFullName(person,identity);
 if(!given||!given.length)return false;
 return compatibleGivenNames(person.buyerFirstName,given.join(' '));
}
export function differentBuyer(current:Record<string,string>,incoming:Record<string,string>){
 if(incoming.saleBuyerFullName&&matchesSaleBuyerFullName(current,incoming.saleBuyerFullName))return false;
 if(current.saleBuyerFullName&&matchesSaleBuyerFullName(incoming,current.saleBuyerFullName))return false;
 if(!['buyerLastName','buyerFirstName'].every(k=>!!current[k]?.trim()&&!!incoming[k]?.trim()))return false;
 if(!compatibleGivenNames(current.buyerFirstName,incoming.buyerFirstName))return true;
 return !sameLastName(current,incoming);
}

type EvidenceFile={fieldKey?:string|null;extraction:unknown};
type EvidenceShape={fields?:Record<string,string>;providerFields?:Record<string,string>;documents?:{type?:string}[]};
const shapeOf=(file:EvidenceFile)=>(file.extraction&&typeof file.extraction==='object'?file.extraction:{}) as EvidenceShape;
const docTypes=(file:EvidenceFile)=>{const d=shapeOf(file).documents;return Array.isArray(d)?d.map(x=>x?.type||''):[];};
const pick=(file:EvidenceFile,key:string)=>{
 const e=shapeOf(file);
 for(const source of [e.providerFields,e.fields]){const v=source&&typeof source==='object'?source[key]:undefined;if(typeof v==='string'&&v.trim())return v.trim();}
 return '';
};
const isRegistration=(file:EvidenceFile)=>file.fieldKey==='registration_certificate'||docTypes(file).includes('registration');
const isSale=(file:EvidenceFile)=>!isRegistration(file)&&(file.fieldKey==='sale_certificate'||docTypes(file).includes('sale'));
/** CNI rangée par défaut comme pièce d'identité de l'acquéreur. */
export function isBuyerIdentityDocument(file:EvidenceFile):boolean{
 if(file.fieldKey==='holder_identity'||file.fieldKey==='requester_identity')return false;
 if(isRegistration(file)||isSale(file))return false;
 return file.fieldKey==='buyer_identity'||docTypes(file).includes('identity');
}
function identityPerson(file:EvidenceFile){
 return {buyerLastName:pick(file,'buyerLastName')||pick(file,'lastName'),buyerFirstName:pick(file,'buyerFirstName')||pick(file,'firstName'),nomUsage:pick(file,'nomUsage')};
}
/** CNI classée « buyer_identity » qui est en réalité celle de l'ancien titulaire
 * (C.1 de la carte grise ou vendeur de la cession) et pas celle de l'acquéreur.
 * `current` ne sert que pour l'ancien titulaire déjà connu ; l'acquéreur courant
 * peut provenir de la CNI elle-même et n'est donc pas une preuve indépendante. */
export function previousHolderIdentityDocuments<T extends EvidenceFile>(files:T[],current:Record<string,string>={}):Set<T>{
 const excluded=new Set<T>();
 const included=files.filter(f=>f.fieldKey!=='excluded_document');
 const formerOwners=included.filter(f=>isRegistration(f)||isSale(f)).map(f=>pick(f,'holderIdentity')).filter(Boolean);
 if(current.holderIdentity?.trim())formerOwners.push(current.holderIdentity);
 if(!formerOwners.length)return excluded;
 const saleBuyers=included.filter(isSale).map(f=>({buyerLastName:pick(f,'buyerLastName'),buyerFirstName:pick(f,'buyerFirstName'),saleBuyerFullName:pick(f,'saleBuyerFullName')}))
  .filter(b=>(b.buyerLastName&&b.buyerFirstName)||b.saleBuyerFullName);
 for(const file of included){
  if(!isBuyerIdentityDocument(file))continue;
  const person=identityPerson(file);
  if(!person.buyerLastName||!person.buyerFirstName)continue;
  if(!formerOwners.some(owner=>personMatchesIdentity(person,owner)))continue;
  const isSaleBuyer=saleBuyers.some(buyer=>{
   if(buyer.buyerLastName&&buyer.buyerFirstName&&!differentBuyer(person,buyer))return true;
   return !!buyer.saleBuyerFullName&&matchesSaleBuyerFullName(person,buyer.saleBuyerFullName);
  });
  if(isSaleBuyer)continue;
  excluded.add(file);
 }
 return excluded;
}
export function stripBuyerEvidence<T extends EvidenceFile>(file:T):T{
 const e=shapeOf(file) as Record<string,unknown>;
 const drop=(record:unknown)=>record&&typeof record==='object'&&!Array.isArray(record)?Object.fromEntries(Object.entries(record as Record<string,unknown>).filter(([k])=>!buyerKeys.includes(k))):record;
 const next:Record<string,unknown>={...e};
 if(e.fields)next.fields=drop(e.fields);
 if(e.providerFields)next.providerFields=drop(e.providerFields);
 if(Array.isArray(e.conflicts))next.conflicts=(e.conflicts as unknown[]).filter(k=>typeof k!=='string'||!buyerKeys.includes(k));
 if(Array.isArray((e as {providerConflicts?:unknown}).providerConflicts))next.providerConflicts=((e as {providerConflicts:unknown[]}).providerConflicts).filter(k=>typeof k!=='string'||!buyerKeys.includes(k));
 return {...file,extraction:next};
}
/** Retire les champs acquéreur issus d'une CNI de l'ancien titulaire, sauf valeur saisie par le revendeur. */
export function withoutPreviousHolderBuyerFields<T extends EvidenceFile>(files:T[],current:Record<string,string>={}):{files:T[];excluded:Set<T>}{
 const excluded=previousHolderIdentityDocuments(files,current);
 if(!excluded.size)return {files,excluded};
 return {files:files.map(f=>excluded.has(f)?stripBuyerEvidence(f):f),excluded};
}
export function clearPreviousHolderBuyerValues(values:Record<string,string>,automatic:Record<string,string>|undefined,excluded:EvidenceFile[]):Record<string,string>{
 if(!excluded.length)return values;
 const next={...values};
 for(const key of buyerKeys){
  const value=next[key];
  if(!value?.trim())continue;
  const fromExcluded=excluded.some(file=>[pick(file,key)].some(v=>v&&comparableText(v)===comparableText(value)));
  const isAutomatic=!!automatic&&automatic[key]===value;
  if(fromExcluded&&(isAutomatic||!automatic))delete next[key];
 }
 return next;
}
