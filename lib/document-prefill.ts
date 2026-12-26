import type { DocumentRole } from './document-extraction';
import {includedDocument,supportingDocument} from './document-matching';
import {differentBuyer,buyerKeys,withoutPreviousHolderBuyerFields} from './buyer-evidence';
export const OCR_VERSION = 24;
export function identityRoleForDocuments(keys: string[]): DocumentRole {
  const roles = keys.filter(key => ['buyer_identity', 'holder_identity', 'requester_identity'].includes(key));
  return roles.length === 1 ? roles[0] as DocumentRole : 'unknown';
}
export type OcrState = { providerAnswers?: Record<string,string>; automatic?: Record<string, string>; conflicts?: string[]; priorities?: Record<string, number>; providerRejections?: { fieldKey: string; count: number } };
export type OcrMergeOptions = { sourceFieldKey?: string | null; allowSupportingOverride?: boolean };
export function isSupportingDocumentSource(fieldKey?: string | null): boolean {
  return fieldKey === supportingDocument.key;
}
export function ocrFieldPriorities(fields:Record<string,string>,confidence:Record<string,number>,types:string[]){
  const priorities:Record<string,number>={};
  for(const key of Object.keys(confidence))priorities[key]=(confidence[key]>=99&&/BirthDate$|^birthDate$/.test(key))||(types.includes('registration')&&confidence[key]>=90&&['registration','vin','formulaNumber','holderIdentity','holderAddress'].includes(key))?3:confidence[key]>=85?2:confidence[key]>=65?1:0;
  // An ancillary receipt must not replace the vehicle shown on the certificate.
  if (!types.includes('registration') && (types.includes('provisional_registration') || types.includes('vehicle_record') || types.includes('sale'))) {
    for (const key of ['registration','vin','formulaNumber']) if (key in priorities) priorities[key] = 0;
  }
  // The registration certificate's C.1 is the primary former-owner source.
  if ('holderIdentity' in priorities) {
    if (types.includes('registration')) {
      if (confidence.holderIdentity >= 90) priorities.holderIdentity = 3;
      else if (confidence.holderIdentity >= 65) priorities.holderIdentity = 2;
    } else if (types.includes('sale')) {
      priorities.holderIdentity = Math.min(priorities.holderIdentity, 1);
    }
  }
  const partialSale=types.includes('sale')&&(!fields.buyerLastName||!fields.buyerFirstName);
  // A form containing only one name does not contradict a complete identity.
  if(partialSale)for(const key of ['buyerLastName','buyerFirstName'])if(key in priorities)priorities[key]=0;
  if('holderAddress' in priorities)priorities.holderAddress+=(types.includes('identity')?2:1)*10;
  if('deliveryAddress' in priorities)priorities.deliveryAddress+=(types.includes('sale')?(partialSale?1:3):2)*10;
  return priorities;
}
const comparable = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'").toUpperCase().replace(/\s+/g, ' ').trim();
const vehicleKeys = ['registration', 'vin', 'formulaNumber'];
const identifier = (v: string) => comparable(v).replace(/[\s‐‑‒–—−-]/g, '');
export function mergeOcrSuggestions(existing: Record<string, string>, state: OcrState, suggested: Record<string, string>, disputed: string[] = [], incomingPriorities: Record<string, number> = {}, options?: OcrMergeOptions) {
  const fields = { ...existing }, automatic = { ...state.automatic }, priorities = { ...state.priorities }, conflicts = new Set(state.conflicts || []);
  const protectExistingFromSupporting = isSupportingDocumentSource(options?.sourceFieldKey) && !options?.allowSupportingOverride;
  // Compare the vehicle before merging individual fields. A receipt for B
  // must never supply the missing VIN for A, regardless of attachment order.
  const mismatches = vehicleKeys.filter(key => fields[key]?.trim() && suggested[key]?.trim() &&
    identifier(fields[key]) !== identifier(suggested[key]));
  const keepCurrent = (protectExistingFromSupporting && mismatches.length > 0) || mismatches.some(key => fields[key] !== automatic[key] ||
    (priorities[key] || 0) > (incomingPriorities[key] || 0));
  const tied = !protectExistingFromSupporting && mismatches.some(key => (priorities[key] || 0) === (incomingPriorities[key] || 0));
  if (mismatches.length && !keepCurrent) {
    for (const key of vehicleKeys) {
      if (!fields[key] || fields[key] !== automatic[key]) continue;
      if (suggested[key] && identifier(fields[key]) === identifier(suggested[key])) continue;
      delete fields[key];
      delete automatic[key];
      if (tied) conflicts.add(key);
      else delete priorities[key];
    }
  }
  for (const key of disputed) {
    if (protectExistingFromSupporting && fields[key]?.trim()) continue;
    if (keepCurrent && vehicleKeys.includes(key)) continue;
    if((incomingPriorities[key]||0)<(priorities[key]||0))continue;
    if (!fields[key] || automatic[key] === fields[key]) { delete fields[key]; delete automatic[key]; conflicts.add(key); }
  }
  for (const [key, value] of Object.entries(suggested)) {
    if (vehicleKeys.includes(key) && (keepCurrent || (tied && !fields[key]))) continue;
    const rawPriority = incomingPriorities[key] || 0;
    const priority = protectExistingFromSupporting ? 0 : rawPriority;
    const previousPriority = priorities[key] || 0;
    if (!value.trim() || (conflicts.has(key) && priority <= previousPriority)) continue;
    if (!fields[key]?.trim()) { fields[key] = value; automatic[key] = value; priorities[key] = priority; conflicts.delete(key); continue; }
    // A supplementary justificatif (supporting_document) must never overwrite, clear,
    // or flag as conflicting any already-extracted or validated identity/vehicle field
    // unless explicitly requested via allowSupportingOverride.
    if (protectExistingFromSupporting) continue;
    if (comparable(fields[key]) === comparable(value) ||
        (vehicleKeys.includes(key) && identifier(fields[key]) === identifier(value))) {
      priorities[key] = Math.max(priority, previousPriority); continue;
    }
    if (automatic[key] === fields[key]) {
      if (priority > previousPriority) { fields[key] = value; automatic[key] = value; priorities[key] = priority; }
      else if (priority === previousPriority) { delete fields[key]; delete automatic[key]; conflicts.add(key); }
    }
    // Explicitly typed or reviewed values are never silently replaced by OCR.
  }
  return { fields, state: { ...state, automatic, priorities, conflicts: [...conflicts] } };
}
/** Reclassifying a piece removes only OCR suggestions, preserving typed values. */
export function rebuildOcrSuggestions(existing:Record<string,string>,state:OcrState,files:{fieldKey?:string|null;extraction:unknown}[]){
 const fields={...existing};
 for(const [key,value] of Object.entries(state.automatic||{}))if(fields[key]===value)delete fields[key];
 let rebuilt={fields,state:{...state,automatic:{},priorities:{},conflicts:[]} as OcrState};
 const included = withoutPreviousHolderBuyerFields(files.filter(includedDocument)).files;
 const ordered = [
   ...included.filter(file => !isSupportingDocumentSource(file.fieldKey)),
   ...included.filter(file => isSupportingDocumentSource(file.fieldKey)),
 ];
 for(const file of ordered){
  const extraction=(file.extraction||{}) as {fields?:Record<string,string>;fieldConfidence?:Record<string,number>;conflicts?:string[];documents?:{type:string}[]};
  const sameBuyer=!differentBuyer(rebuilt.fields,extraction.fields||{});
  const rawFields=extraction.fields||{};
  const confMap=extraction.fieldConfidence||{};
  const filteredFields=Object.fromEntries(Object.entries(rawFields).filter(([key,val])=>{if(typeof val!=='string'||val.trim().length<2&&key!=='fiscalPower')return false;const c=confMap[key];if(typeof c==='number'&&c<50)return false;return true;}));
  const suggestions=sameBuyer?filteredFields:Object.fromEntries(Object.entries(filteredFields).filter(([key])=>!buyerKeys.includes(key)));
  rebuilt=mergeOcrSuggestions(rebuilt.fields,rebuilt.state,suggestions,(extraction.conflicts||[]).filter(key=>sameBuyer||!buyerKeys.includes(key)),ocrFieldPriorities(extraction.fields||{},extraction.fieldConfidence||{},(extraction.documents||[]).map(d=>d.type)),{sourceFieldKey:file.fieldKey});
 }
 return rebuilt;
}
