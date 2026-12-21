import { includedDocument } from './document-matching';
import { registrationNumber } from './vehicle-identifiers';

type ReceiptFile = { fieldKey?: string | null; extraction: unknown };
export function purchaseProfessional(files: ReceiptFile[], selected: { registration?: string; vin?: string }) {
  const plate = registrationNumber(selected.registration || ''), vin = selected.vin?.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  // Require both references on the current dossier before proposing the dealer.
  if (!plate || !vin || !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return null;
  if(files.filter(includedDocument).some(file=>{
    const conflicts=(file.extraction as {providerConflicts?:string[]}|null)?.providerConflicts;
    return conflicts?.some(key=>key.startsWith('purchase'));
  }))return null;
  const found = files.filter(includedDocument).flatMap(file => {
    const doc = file.extraction as { purchaseEvidence?: { name:string;siret:string;registration:string;vin:string }[]; providerConflicts?: string[] } | null;
    if (!Array.isArray(doc?.purchaseEvidence) || doc.providerConflicts?.some(key => key.startsWith('purchase'))) return [];
    return doc.purchaseEvidence.filter(row => row?.name && registrationNumber(row.registration || '') === plate && row.vin === vin)
      .map(row => ({name:row.name,siret:/^\d{14}$/.test(row.siret || '')?row.siret:''}));
  });
  const distinct = new Set(found.map(row => row.name.trim().replace(/\s+/g,' ').toUpperCase()));
  const ids = new Set(found.map(row => row.siret).filter(Boolean));
  if (distinct.size !== 1 || ids.size > 1) return null;
  return { name: found[0].name, siret: [...ids][0] || '' };
}
