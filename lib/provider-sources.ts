import {includedDocument,supportingDocument} from './document-matching';
import {registrationNumber} from './vehicle-identifiers';
import {differentBuyer,buyerKeys} from './buyer-evidence';
import {prepareSourceFiles,formerOwnerTypeDecision,sourceValue,isRegistrationSource} from './provider-arbitration';
import {providerOcrFieldKeys} from './document-extraction';

const SINGLE_CHAR_ALLOWED_KEYS = new Set([
  'buyerSex',
  'holderSex',
  'oldCoHolderCount',
  'placesAssises',
  'placesDebout',
  'fiscalPower',
]);
const REGISTRATION_AUTHORITY_KEYS = new Set([
  'registration',
  'vin',
  'formulaNumber',
  'holderIdentity',
  'holderAddress',
  'holderPersonType',
  'holderSiret',
  'certificateIssueDate',
  'firstRegistration',
  'fiscalPower',
  'oldCoHolderCount',
  'marque',
  'nomCommercial',
  'tvv',
  'categorieCe',
  'genreNational',
  'energie',
  'carrosserieCe',
  'carrosserieNational',
  'cylindree',
  'puissanceNette',
  'ptTechnique',
  'ptac',
  'ptra',
  'ptEnService',
  'ptav',
  'placesAssises',
  'placesDebout',
  'numeroReception',
  'niveauSonore',
  'vitesseMoteur',
  'co2',
]);
const IDENTITY_AUTHORITY_KEYS = new Set([
  'buyerLastName',
  'buyerFirstName',
  'buyerBirthDate',
  'buyerBirthPlace',
  'buyerBirthDepartment',
  'buyerBirthCountry',
  'buyerSex',
  'buyerPersonType',
  'lastName',
  'firstName',
  'birthDate',
  'holderSex',
  'holderBirthPlace',
  'holderBirthDepartment',
  'holderBirthCountry',
]);
const MIN_CONFIDENCE = 50;

const comparable = (v: string) =>
  v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'").toUpperCase().replace(/\s+/g, ' ').trim();

type ExtractionShape = {
  confidence?: number;
  providerFields?: Record<string, string>;
  providerConflicts?: string[];
  providerConfidence?: Record<string, number>;
  fieldConfidence?: Record<string, number>;
  documents?: { type?: string }[];
};

type CandidateEntry = {
  value: string;
  normalized: string;
  confidence: number;
  score: number;
  isAuthoritativeRegistration: boolean;
};

function sourceAuthorityBonus(key: string, fieldKey: string | null | undefined, docTypes: string[]): number {
  const isReg = fieldKey === 'registration_certificate' || docTypes.includes('registration');
  const isId = fieldKey === 'buyer_identity' || fieldKey === 'holder_identity' || docTypes.includes('identity');
  const isSale = fieldKey === 'sale_certificate' || docTypes.includes('sale');
  if (REGISTRATION_AUTHORITY_KEYS.has(key)) {
    if (isReg) return 25;
    if (isSale) return 10;
    return 0;
  }
  if (IDENTITY_AUTHORITY_KEYS.has(key)) {
    if (isId) return 20;
    if (isSale) return 10;
    return 0;
  }
  return isReg ? 10 : isId ? 10 : isSale ? 5 : 0;
}

function isUsableValue(key: string, value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (!SINGLE_CHAR_ALLOWED_KEYS.has(key) && trimmed.length < 2) return false;
  return true;
}

type SourceFile = {fieldKey?:string|null;extraction:unknown};
const FORMER_OWNER_KEYS = ['holderIdentity','holderPersonType','holderSiret'] as const;
const ownerTokens = (value:string) => comparable(value).split(/[^A-Z0-9]+/).filter(Boolean);
function compatibleOwners(a:string,b:string):boolean {
 const x=ownerTokens(a),y=ownerTokens(b);
 const [small,large]=x.length<=y.length?[x,y]:[y,x];
 return small.length>0&&small.every(token=>large.includes(token));
}

/** A reliable C.1 on the registration certificate wins over the former owner
 * written on a sale certificate. The sale only completes missing information. */
function prioritizeRegistrationOwner(files:SourceFile[]):SourceFile[] {
 const shape=(file:SourceFile)=>(file.extraction||{}) as ExtractionShape;
 const types=(file:SourceFile)=>Array.isArray(shape(file).documents)?shape(file).documents!.map(d=>d?.type||''):[];
 const isReg=(file:SourceFile)=>file.fieldKey==='registration_certificate'||types(file).includes('registration');
 const isSale=(file:SourceFile)=>!isReg(file)&&(file.fieldKey==='sale_certificate'||types(file).includes('sale'));
 const confidence=(file:SourceFile,key:string)=>{
  const e=shape(file),c=e.providerConfidence?.[key]??e.fieldConfidence?.[key]??e.confidence;
  return typeof c==='number'&&Number.isFinite(c)?c:75;
 };
 const registrations=files.filter(file=>isReg(file)&&file.fieldKey!==supportingDocument.key);
 const reliable=(file:SourceFile,key:string)=>{
  const e=shape(file),value=e.providerFields?.[key];
  return typeof value==='string'&&!!value.trim()&&confidence(file,key)>=90&&!e.providerConflicts?.includes(key);
 };
 const owners=registrations.filter(file=>reliable(file,'holderIdentity'));
 if(!files.some(isSale)||(!owners.length&&!registrations.some(file=>FORMER_OWNER_KEYS.some(key=>reliable(file,key)))))return files;
 return files.map(file=>{
  if(!isSale(file))return file;
  const e=shape(file);
  const provider={...(e.providerFields||{})};
  let conflicts=[...(e.providerConflicts||[])];
  const saleOwner=provider.holderIdentity;
  const differentOwner=!!saleOwner&&owners.length>0&&owners.every(reg=>!compatibleOwners(shape(reg).providerFields!.holderIdentity,saleOwner));
  for(const key of FORMER_OWNER_KEYS){
   const registrationProvides=registrations.some(reg=>reliable(reg,key));
   // P1 : un PHYSIQUE heuristique (< 90) de la carte grise ne retire pas le MORALE + SIRET de la cession.
   const saleMorale=provider.holderPersonType==='MORALE'&&/^(?:\d{9}|\d{14})$/.test((provider.holderSiret||'').replace(/\D/g,''));
   const heuristicPhysiqueOnly=key!=='holderIdentity'&&saleMorale&&!differentOwner
    &&!registrations.some(reg=>shape(reg).providerFields?.holderPersonType==='MORALE'||!!shape(reg).providerFields?.holderSiret);
   if(heuristicPhysiqueOnly)continue;
   if(registrationProvides||(differentOwner&&key!=='holderIdentity')){
    delete provider[key];
    conflicts=conflicts.filter(k=>k!==key);
   }
  }
  return {...file,extraction:{...e,providerFields:provider,providerConflicts:conflicts}};
 });
}

function applyProviderFiles(values:Record<string,string>,files:{fieldKey?:string|null;extraction:unknown}[],protectExisting:boolean){
 const candidates=new Map<string,CandidateEntry[]>();
 const conflictMaxScore=new Map<string,number>();
 for(const file of files){
  const e=(file.extraction||{}) as ExtractionShape;
  const docTypes=Array.isArray(e.documents)?e.documents.map(d=>d?.type||'').filter(Boolean):[];
  const isReg=file.fieldKey==='registration_certificate'||docTypes.includes('registration');
  const ignored=e.providerFields&&typeof e.providerFields==='object'&&differentBuyer(values,e.providerFields as Record<string,string>);
  if(Array.isArray(e.providerConflicts)){
   for(const k of e.providerConflicts){
    if(typeof k!=='string'||(ignored&&buyerKeys.includes(k))||(protectExisting&&values[k]?.trim()))continue;
    const rawConf=e.providerConfidence?.[k]??e.fieldConfidence?.[k]??e.confidence;
    const conf=typeof rawConf==='number'&&Number.isFinite(rawConf)?rawConf:75;
    if(conf<MIN_CONFIDENCE)continue;
    const score=conf+sourceAuthorityBonus(k,file.fieldKey,docTypes);
    conflictMaxScore.set(k,Math.max(conflictMaxScore.get(k)??-1,score));
   }
  }
  if(e.providerFields&&typeof e.providerFields==='object'&&!Array.isArray(e.providerFields)){
   for(const [k,v] of Object.entries(e.providerFields)){
    if(k==='saleBuyerFullName'||k.startsWith('purchase')||(ignored&&buyerKeys.includes(k)))continue;
    if(!(providerOcrFieldKeys as readonly string[]).includes(k)||typeof v!=='string'||!isUsableValue(k,v))continue;
    if(protectExisting&&values[k]?.trim())continue;
    const rawConf=e.providerConfidence?.[k]??e.fieldConfidence?.[k]??e.confidence;
    const conf=typeof rawConf==='number'&&Number.isFinite(rawConf)?rawConf:75;
    if(conf<MIN_CONFIDENCE)continue;
    const score=conf+sourceAuthorityBonus(k,file.fieldKey,docTypes);
    const list=candidates.get(k)||[];
    list.push({value:v.trim(),normalized:comparable(v),confidence:conf,score,isAuthoritativeRegistration:isReg&&REGISTRATION_AUTHORITY_KEYS.has(k)});
    candidates.set(k,list);
   }
  }
 }
 for(const [k,list] of candidates){
  if(values[k]?.trim()||!list.length)continue;
  // Deduplicate identical normalized spellings, keeping highest score per distinct value.
  const byNorm=new Map<string,CandidateEntry>();
  for(const entry of list){
   const prev=byNorm.get(entry.normalized);
   if(!prev||entry.score>prev.score||(entry.score===prev.score&&entry.value.length>prev.value.length)){
    byNorm.set(entry.normalized,entry);
   }
  }
  const ranked=[...byNorm.values()].sort((a,b)=>b.score-a.score||b.confidence-a.confidence);
  const best=ranked[0];
  const conflictScore=conflictMaxScore.get(k)??-1;
  // A high-confidence authoritative registration reading (>= 90%) or a strictly
  // higher-scored source wins over weaker/secondary conflicts instead of discarding.
  if(ranked.length===1){
   if(conflictScore<0||best.score>conflictScore||(best.isAuthoritativeRegistration&&best.confidence>=90)){
    values[k]=best.value;
   }
   continue;
  }
  const runnerUp=ranked[1];
  if(best.score>runnerUp.score&&best.score>=conflictScore){
   values[k]=best.value;
  }else if(best.isAuthoritativeRegistration&&best.confidence>=90&&!runnerUp.isAuthoritativeRegistration){
   values[k]=best.value;
  }else if(best.confidence>=85&&best.confidence>runnerUp.confidence){
   values[k]=best.value;
  }
 }
}
export function mergeProviderSources(fields:unknown,files:{fieldKey?:string|null;extraction:unknown}[],options?:{allowSupportingOverride?:boolean;automatic?:Record<string,string>}){
 const prepared=prepareSourceFiles((fields||{}) as Record<string,string>,files,options?.automatic);
 files=prepared.files;
 const values={...prepared.values};
 const included=prioritizeRegistrationOwner(files.filter(includedDocument));
 if(options?.allowSupportingOverride){
  applyProviderFiles(values,included,false);
  applyFormerOwnerTypeDecision(values,included);
  return values;
 }
 const primary=included.filter(file=>file.fieldKey!==supportingDocument.key);
 const supporting=included.filter(file=>file.fieldKey===supportingDocument.key);
 applyProviderFiles(values,primary,false);
 applyProviderFiles(values,supporting,true);
 applyFormerOwnerTypeDecision(values,included);
 return values;
}
function applyFormerOwnerTypeDecision(values:Record<string,string>,files:SourceFile[]){
 const decision=formerOwnerTypeDecision(files);
 if(!decision)return;
 if(decision.kind==='morale'){
  values.holderPersonType='MORALE';
  if(!values.holderSiret?.trim())values.holderSiret=decision.siret;
  if(!values.holderIdentity?.trim()&&decision.identity)values.holderIdentity=decision.identity;
  // La raison sociale de la cession remplace un nom heuristique seulement si le nom retenu est absent.
  return;
 }
 // Deux signaux forts contradictoires : ne pas forcer PHYSIQUE, le conflit est signalé au récapitulatif.
 if(values.holderPersonType==='PHYSIQUE')delete values.holderPersonType;
}
export function providerVehicleIssues(files:{fieldKey?:string|null;extraction:unknown}[],selected?:string){
 const plates=new Set<string>(),pieces=new Map<string,Set<number>>();
 const chosen=selected&&registrationNumber(selected);if(chosen)plates.add(chosen);
 for(const [index,file] of files.entries()){
  if(!includedDocument(file))continue;
  const extraction=(file.extraction||{}) as {fields?:Record<string,string>;providerFields?:Record<string,string>};
  for(const value of [extraction.fields?.registration,extraction.providerFields?.registration,extraction.providerFields?.recordedRegistration]){
   const plate=value&&registrationNumber(value);if(plate){plates.add(plate);const ids=pieces.get(plate)||new Set<number>();ids.add(index+1);pieces.set(plate,ids);}
  }
 }
 return plates.size>1?['Pièces de plusieurs véhicules : '+[...plates].map(plate=>plate+(pieces.has(plate)?' (pièce '+[...pieces.get(plate)!].join(', ')+')':' (information saisie)')).join(' · ')+'.']:[];
}
export function providerCanonicalKey(key:string){
 const aliases:Record<string,string>={immatriculation:'registration',vin:'vin',numeroSerie:'vin',confirmerNumeroSerie:'vin',titulaireNom:'holderIdentity',identiteTitulaire:'holderIdentity',nomOuRaisonSociale:'holderIdentity',numeroFormule:'formulaNumber',numeroFormuleCI:'formulaNumber',ancienNom:'holderIdentity',champIdentite:'holderIdentity',identiteProfessionnel:'holderIdentity',nomPrenom:'holderIdentity',nomNaissance:'buyerLastName',acqNom:'buyerLastName',prenoms:'buyerFirstName',prenom:'buyerFirstName',acqPrenom:'buyerFirstName',dateNaissance:'buyerBirthDate',lieuNaissanceCommune:'buyerBirthPlace'};
 return aliases[key]||null;
}
