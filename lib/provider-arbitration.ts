import {includedDocument} from './document-matching';
import {withoutPreviousHolderBuyerFields,clearPreviousHolderBuyerValues} from './buyer-evidence';

export type SourceFile = {fieldKey?:string|null;extraction:unknown};
type Shape = {
  confidence?: number;
  fields?: Record<string,string>;
  providerFields?: Record<string,string>;
  providerConflicts?: string[];
  conflicts?: string[];
  providerConfidence?: Record<string,number>;
  fieldConfidence?: Record<string,number>;
  documents?: {type?:string}[];
};
const shape=(file:SourceFile)=>(file.extraction&&typeof file.extraction==='object'?file.extraction:{}) as Shape;
const types=(file:SourceFile)=>Array.isArray(shape(file).documents)?shape(file).documents!.map(d=>d?.type||''):[];
export const isRegistrationSource=(file:SourceFile)=>file.fieldKey==='registration_certificate'||types(file).includes('registration');
export const isSaleSource=(file:SourceFile)=>!isRegistrationSource(file)&&(file.fieldKey==='sale_certificate'||types(file).includes('sale'));
export function sourceValue(file:SourceFile,key:string):string{
 const e=shape(file);
 for(const record of [e.providerFields,e.fields]){
  const v=record&&typeof record==='object'?record[key]:undefined;
  if(typeof v==='string'&&v.trim())return v.trim();
 }
 return '';
}
export function sourceConfidence(file:SourceFile,key:string):number|null{
 const e=shape(file);
 for(const c of [e.providerConfidence?.[key],e.fieldConfidence?.[key],e.confidence])if(typeof c==='number'&&Number.isFinite(c))return c;
 return null;
}
const norm=(v:string)=>v.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[’‘]/g,"'").toUpperCase().replace(/\s+/g,' ').trim();
const tokens=(v:string)=>norm(v).split(/[^A-Z0-9]+/).filter(Boolean);
export function compatibleOwnerNames(a:string,b:string):boolean{
 const x=tokens(a),y=tokens(b);
 const [small,large]=x.length<=y.length?[x,y]:[y,x];
 return small.length>0&&small.every(t=>large.includes(t));
}
export const validCompanyId=(v:string|undefined|null)=>/^(?:\d{9}|\d{14})$/.test((v||'').replace(/\D/g,''));
const fileConflict=(file:SourceFile,key:string)=>!!(shape(file).providerConflicts?.includes(key)||shape(file).conflicts?.includes(key));

export type FormerOwnerTypeDecision =
 | {kind:'morale';siret:string;identity:string}
 | {kind:'conflict';physique:string;morale:string;siret:string}
 | null;

/** P1 : un PHYSIQUE purement heuristique de la carte grise (confiance < 90, sans
 * signal fort) ne doit pas écraser un MORALE + SIRET fiable de la cession.
 * Deux signaux forts contradictoires sont signalés au lieu d'être tranchés. */
export function formerOwnerTypeDecision(files:SourceFile[]):FormerOwnerTypeDecision{
 const included=files.filter(includedDocument);
 const regs=included.filter(isRegistrationSource);
 const sales=included.filter(isSaleSource);
 const moraleSales=sales.filter(f=>sourceValue(f,'holderPersonType')==='MORALE'&&validCompanyId(sourceValue(f,'holderSiret'))&&!fileConflict(f,'holderPersonType')&&!fileConflict(f,'holderSiret'));
 if(!moraleSales.length)return null;
 const sale=moraleSales[0];
 const saleIdentity=sourceValue(sale,'holderIdentity');
 const siret=sourceValue(sale,'holderSiret').replace(/\D/g,'');
 // La carte grise porte elle-même un SIRET : signal MORALE déjà cohérent.
 if(regs.some(f=>validCompanyId(sourceValue(f,'holderSiret'))))return null;
 const regTypes=regs.filter(f=>sourceValue(f,'holderPersonType'));
 if(regs.some(f=>sourceValue(f,'holderPersonType')==='MORALE'))return null;
 const physiqueRegs=regTypes.filter(f=>sourceValue(f,'holderPersonType')==='PHYSIQUE');
 if(!physiqueRegs.length&&regTypes.length)return null;
 // Titulaires différents entre carte grise et cession : la carte grise fiable reste prioritaire.
 const regOwners=regs.map(f=>sourceValue(f,'holderIdentity')).filter(Boolean);
 if(saleIdentity&&regOwners.length&&regOwners.every(owner=>!compatibleOwnerNames(owner,saleIdentity)))return null;
 if(!physiqueRegs.length){
  // Aucun type sur la carte grise : rien à arbitrer, la fusion ordinaire complète.
  return null;
 }
 const strongPhysique=physiqueRegs.some(f=>(sourceConfidence(f,'holderPersonType')??75)>=90)
  || sales.some(f=>sourceValue(f,'holderPersonType')==='PHYSIQUE'&&(!saleIdentity||!sourceValue(f,'holderIdentity')||compatibleOwnerNames(sourceValue(f,'holderIdentity'),saleIdentity))&&f!==sale);
 if(strongPhysique)return {kind:'conflict',physique:regOwners[0]||saleIdentity,morale:saleIdentity,siret};
 return {kind:'morale',siret,identity:saleIdentity};
}

export type CriticalReadingIssue = {
 key:'vin'|'holderIdentity';
 label:string;
 kind:'conflict'|'borderline';
 values:{value:string;source:string}[];
};
/** Seuil « lecture fiable » déjà utilisé pour la priorité de la carte grise (90). */
/** En dessous de 85, la lecture n'atteint pas la priorité « fiable » (ocrFieldPriorities).
 * Gemini (92 en mode always, 88 au plus en secours) et la carte grise >= 90 restent au-dessus. */
export const CRITICAL_READING_CONFIDENCE=85;
const sourceLabel=(file:SourceFile)=>isRegistrationSource(file)?'carte grise':isSaleSource(file)?'certificat de cession':file.fieldKey==='supporting_document'?'pièce complémentaire':'autre pièce';
const vinNorm=(v:string)=>norm(v).replace(/[^A-Z0-9]/g,'');

/** P1 : lectures concurrentes divergentes ou confiance limite sur le VIN ou C.1. */
export function criticalReadingIssues(files:SourceFile[],settled:{vin?:boolean;holderIdentity?:boolean}={}):CriticalReadingIssue[]{
 const included=files.filter(includedDocument).filter(f=>f.fieldKey!=='supporting_document');
 const issues:CriticalReadingIssue[]=[];
 for(const key of ['vin','holderIdentity'] as const){
  const readings=included.flatMap(file=>{
   const value=sourceValue(file,key);
   if(!value)return [];
   const confidence=sourceConfidence(file,key);
   if(confidence!==null&&confidence<50)return [];
   return [{value,normalized:key==='vin'?vinNorm(value):norm(value),confidence,file,conflict:fileConflict(file,key)}];
  });
  const label=key==='vin'?'VIN':'ancien titulaire (C.1)';
  const distinct:typeof readings=[];
  for(const r of readings){
   const same=distinct.find(d=>d.normalized===r.normalized||(key==='holderIdentity'&&compatibleOwnerNames(d.value,r.value)));
   if(!same)distinct.push(r);
   else if(r.value.length>same.value.length)same.value=r.value;
  }
  const internalConflict=readings.some(r=>r.conflict)||included.some(f=>fileConflict(f,key)&&!sourceValue(f,key));
  if(distinct.length>1||internalConflict){
   // Une correction ou une confirmation explicite du revendeur tranche.
   if(settled[key])continue;
   issues.push({key,label,kind:'conflict',values:(distinct.length?distinct:readings).map(r=>({value:r.value,source:sourceLabel(r.file)}))});
   continue;
  }
  if(distinct.length===1){
   const agreeing=readings.filter(r=>r.normalized===distinct[0].normalized||(key==='holderIdentity'&&compatibleOwnerNames(r.value,distinct[0].value)));
   const known=agreeing.map(r=>r.confidence).filter((c):c is number=>c!==null);
   if(!settled[key]&&known.length&&Math.max(...known)<CRITICAL_READING_CONFIDENCE)issues.push({key,label,kind:'borderline',values:[{value:distinct[0].value,source:sourceLabel(distinct[0].file)}]});
  }
 }
 return issues;
}

export function criticalReadingMessage(issues:CriticalReadingIssue[]):string{
 if(!issues.length)return '';
 const lines=['⚠️ Vérification avant envoi SIV24 :'];
 for(const issue of issues){
  if(issue.kind==='conflict')lines.push('• '+issue.label+' : lectures différentes → '+issue.values.map(v=>v.value+' ('+v.source+')').join(' / ')+'.');
  else lines.push('• '+issue.label+' : lecture peu sûre → '+issue.values[0].value+' ('+issue.values[0].source+'), à vérifier.');
 }
 lines.push('Corrigez si besoin (« modifier vin … » ou « modifier titulaire … ») puis répondez valider pour confirmer.');
 return lines.join('\n');
}

export function prepareSourceFiles<T extends SourceFile>(fields:Record<string,string>,files:T[],automatic?:Record<string,string>){
 const cleaned=withoutPreviousHolderBuyerFields(files,fields);
 const excluded=[...cleaned.excluded];
 const values=clearPreviousHolderBuyerValues(fields,automatic,excluded);
 return {files:cleaned.files,values,excludedCount:excluded.length};
}
