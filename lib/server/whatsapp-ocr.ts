import {recordSignal} from './operations-signals';
import {differentBuyer,buyerKeys} from '../buyer-evidence';
import { Prisma, type Service } from '@prisma/client';
import { z } from 'zod';
import { extractDocument, type OcrDocument } from './document-ocr';
import { db, serializable } from './db';
import { loadFile } from './storage';
import { HttpError } from './http';
import { documentDefinition, fieldDefinition } from './validation';
import { documentMimeAccepted, documentMatches, supportingDocument,includedDocument,excludedDocument } from '../document-matching';
import { identityRoleForDocuments, mergeOcrSuggestions, ocrFieldPriorities, OCR_VERSION, type OcrState } from '../document-prefill';
import { createHash } from 'node:crypto';
import { providerOcrFieldKeys, type DocumentRole } from '../document-extraction';
import { registrationNumber } from '../vehicle-identifiers';

export function ocrContext(service: Service, fieldKey?: string | null) {
  const definitions = z.array(documentDefinition).parse(service.requiredDocuments);
  const identityRole = identityRoleForDocuments(definitions.map(v => v.key));
  const role: DocumentRole = fieldKey === 'registration_certificate' ? 'registration' : ['buyer_identity', 'holder_identity', 'requester_identity'].includes(fieldKey || '') ? fieldKey as DocumentRole : 'unknown';
  return { role, identityRole, key: service.id + ':' + role + ':' + identityRole, definitions };
}
export async function analyzeWhatsAppFile(draftId: string | null, service: Service, bytes: Uint8Array, mimeType: string, fileName: string, hint?: string | null, run?: string, localOnly=false, preliminaryGeminiFirst=false) {
  const started=Date.now();
  const context = ocrContext(service, hint), digest = createHash('sha256').update(bytes).digest('hex');
  const cached = draftId && await db.whatsAppFile.findFirst({ where: { draftId, fieldKey:{not:excludedDocument.key}, ocrStatus: { in: ['DONE', 'MANUAL_REQUIRED'] }, AND: [{ extraction: { path: ['completed'], equals: true } }, { extraction: { path: ['version'], equals: OCR_VERSION } }, { extraction: { path: ['digest'], equals: digest } }, { extraction: { path: ['context'], equals: context.key } }, ...(run ? [{ extraction: { path: ['run'], equals: run } }] : [])] } });
  if (cached) return { fieldKey: cached.fieldKey, detectedKeys: cached.detectedKeys, fields: ((cached.extraction as Prisma.JsonObject).fields || {}) as Record<string, string>, conflicts: ((cached.extraction as Prisma.JsonObject).conflicts || []) as string[], warnings: cached.warnings as string[], ocrStatus: cached.ocrStatus, extraction: cached.extraction as Prisma.InputJsonObject };
  let fields: Record<string, string> = {}, fieldConfidence:Record<string,number>={}, conflicts: string[] = [], providerFields:Record<string,string>={},providerConflicts:string[]=[],providerConfidence:Record<string,number>={},warnings: string[] = [], documents: OcrDocument[] = [], ocrStatus = 'DONE', completed = false, visionAiFallbackUsed = false;
  if (mimeType.startsWith('video/')) { ocrStatus = 'NOT_APPLICABLE'; warnings = ['Vidéo conservée, sans lecture de texte.']; }
  else {
    try {
      const current=draftId?await db.whatsAppDraft.findUnique({where:{id:draftId},select:{fields:true,files:{select:{fieldKey:true,detectedKeys:true,mimeType:true,extraction:true}}}}):null;
      const values=(current?.fields||{}) as Record<string,string>;
      const fieldsComplete=!!current&&z.array(fieldDefinition).parse(service.fields).every(field=>!field.required||!!values[field.key]?.trim())&&context.definitions.every(def=>!def.required||current.files.some(file=>documentMatches(def,file)));
      const draftVisionAiCalls=(current?.files||[]).filter(file=>Boolean((file.extraction as Prisma.JsonObject|null)?.visionAiFallbackUsed)).length;
      const result = await extractDocument(bytes, mimeType, fileName, {...context,fieldsComplete,localOnly,draftId,draftVisionAiCalls,sourceFieldKey:hint??null,...(preliminaryGeminiFirst?{preliminaryGeminiFirst:true}:{})});
      completed = result.completed; visionAiFallbackUsed = result.engine === 'vision-ai-fallback';
      console.info(JSON.stringify({ event: 'document_ocr', engine: result.engine, pages: result.pagesProcessed, fields: Object.keys(result.fields).length, confidence: result.confidence,durationMs:Date.now()-started }));
      fields = result.fields; conflicts = result.conflicts || []; warnings = result.warnings; documents = result.documents;
      fieldConfidence=result.fieldConfidence;
      providerFields=result.providerFields||{};providerConflicts=result.providerConflicts||[];providerConfidence=result.providerConfidence||{};
    } catch { ocrStatus = 'MANUAL_REQUIRED'; warnings = ['Lecture incomplète : la pièce est conservée. /relire pour réessayer ou envoyez une photo plus nette.']; }
  }
  const keys = new Set<string>();
  for (const document of documents) {
    const key = document.documentType === 'registration' ? 'registration_certificate' : document.documentType === 'identity' ? context.identityRole === 'unknown' ? null : context.identityRole : document.documentType === 'sale' ? 'sale_certificate' : null;
    if (key && context.definitions.some(d => d.key === key && documentMimeAccepted(d.type, mimeType))) keys.add(key);
  }
  if (hint && context.definitions.some(d => d.key === hint && documentMimeAccepted(d.type, mimeType))) keys.add(hint);
  if (mimeType.startsWith('video/')) {
    const videos = context.definitions.filter(d => d.type === 'video');
    if (videos.length === 1) keys.add(videos[0].key);
  }
  const detectedKeys = [...keys], fieldKey = detectedKeys.length === 1 ? detectedKeys[0] : supportingDocument.key;
  const allowed = z.array(fieldDefinition).parse(service.fields);
  const safeFields = Object.fromEntries(Object.entries(fields).filter(([key, value]) => allowed.some(d => d.key === key) && typeof value === 'string' && value.length <= 500&&(!['registration','vin','formulaNumber'].includes(key)||(fieldConfidence[key]||0)>=65)));
  const safeConflicts = conflicts.filter(key => allowed.some(d => d.key === key));
  const providerAllowed = new Set<string>(providerOcrFieldKeys), safeProviderConflicts = [...new Set(providerConflicts.filter(key=>providerAllowed.has(key)))];
  const safeProviderFields = Object.fromEntries(Object.entries(providerFields).filter(([key,value])=>providerAllowed.has(key)&&!safeProviderConflicts.includes(key)&&typeof value==='string'&&value.length<=500));
  // Recognising a document type alone does not mean any data was read.
  if (ocrStatus === 'DONE' && !Object.keys(safeFields).length && !Object.keys(safeProviderFields).length) ocrStatus = 'MANUAL_REQUIRED';
  // Preserve the receipt's company and vehicle from the same page. Never
  // combine a company on one page with an unrelated vehicle on another.
  const purchaseEvidence=documents.flatMap(page=>{
    const f=page.providerFields;
    if(page.documentType!=='purchase_declaration'||!f?.purchaseProfessionalName||!f.purchaseRegistration||!f.purchaseVin||page.providerConflicts?.some(k=>k.startsWith('purchase')))return [];
    return [{name:f.purchaseProfessionalName,siret:f.purchaseProfessionalSiret||'',registration:f.purchaseRegistration,vin:f.purchaseVin}];
  });
  const saleIdentityEvidence=documents.flatMap(page=>{
    const f=page.fields,p=page.providerFields;
    if(page.documentType!=='sale'||!f.registration||!f.vin||page.conflicts?.some(k=>['registration','vin','buyerLastName','buyerFirstName','buyerBirthDate'].includes(k))||
       page.providerConflicts?.includes('saleBuyerFullName'))return [];
    return [{registration:f.registration,vin:f.vin,buyerFirstName:f.buyerFirstName||'',buyerLastName:f.buyerLastName||'',buyerBirthDate:f.buyerBirthDate||'',fullName:p?.saleBuyerFullName||''}];
  });
  const extraction: Prisma.InputJsonObject = { version: OCR_VERSION, completed, ...(visionAiFallbackUsed ? { visionAiFallbackUsed: true } : {}), run: run || 'intake', context: context.key, digest, ...(purchaseEvidence.length?{purchaseEvidence}:{}), ...(saleIdentityEvidence.length?{saleIdentityEvidence}:{}), fields: safeFields, fieldConfidence:Object.fromEntries([...Object.keys(safeFields),...safeConflicts].map(key=>[key,fieldConfidence[key]||0])), conflicts: safeConflicts, documents: documents.map(d => ({ type: d.documentType, page: d.page })), ...(Object.keys(safeProviderFields).length||safeProviderConflicts.length?{providerFields:safeProviderFields,providerConflicts:safeProviderConflicts,providerConfidence:Object.fromEntries([...Object.keys(safeProviderFields),...safeProviderConflicts].map(key=>[key,providerConfidence[key]||0]))}:{}) };
  if(!mimeType.startsWith('video/')&&(ocrStatus==='MANUAL_REQUIRED'||!completed))
    await recordSignal({kind:ocrStatus==='MANUAL_REQUIRED'?'ocr_manual':'ocr_partial',ref:draftId?'draft:'+draftId:undefined,elapsedMs:Date.now()-started});
  return { fieldKey, detectedKeys, fields: safeFields, conflicts: safeConflicts, warnings, ocrStatus, extraction };
}
export async function reprocessWhatsAppFile(bindingId: string, fileId: string, run?: string, repairVersion?:number) {
  const file = await db.whatsAppFile.findFirst({ where: { id: fileId, draft: { bindingId, status: 'OPEN' } }, include: { draft: { include: { service: true } } } });
  if (!file||!includedDocument(file)) throw new HttpError(409, 'La pièce ne peut plus être relue dans ce dossier.');
  const repair=repairVersion!==undefined;
  if(repair&&(file.draft.version!==repairVersion||file.ocrStatus!=='MANUAL_REQUIRED'||file.draft.orderId))return;
  const bytes = await loadFile(file.storageKey);
  const hint = ['registration_certificate', 'buyer_identity', 'holder_identity', 'requester_identity'].includes(file.fieldKey || '') ? file.fieldKey : null;
  const analysis = await analyzeWhatsAppFile(file.draftId, file.draft.service, bytes, file.mimeType, file.fileName, hint, run, repair);
  if(repair&&analysis.ocrStatus!=='DONE')throw new HttpError(409,'Aucune nouvelle valeur lisible.');
  await serializable(async tx => {
    const current = await tx.whatsAppDraft.findUniqueOrThrow({ where: { id: file.draftId } });
    if (current.status !== 'OPEN' || current.bindingId !== bindingId) throw new HttpError(409, 'Dossier non modifiable.');
    if(repair){
      if(current.version!==repairVersion||current.orderId)return;
      const previous=current.fields as Record<string,string>;
      const given=(current.ocrState as OcrState)?.providerAnswers||{};
      const plate=given.immatriculation||previous.registration,vin=given.vin||previous.vin;
      if(plate&&registrationNumber(plate)!==analysis.fields.registration||vin&&vin.toUpperCase()!==analysis.fields.vin)
        throw new HttpError(409,'Véhicule à vérifier avant relecture.');
    }
    const latestFile=await tx.whatsAppFile.findUniqueOrThrow({where:{id:file.id},select:{fieldKey:true}});
    if(!includedDocument(latestFile))return;
    const merged = mergeOcrSuggestions(current.fields as Record<string, string>, current.ocrState as OcrState, differentBuyer(current.fields as Record<string,string>,analysis.fields)?Object.fromEntries(Object.entries(analysis.fields).filter(([k])=>!buyerKeys.includes(k))):analysis.fields, analysis.conflicts, extractionPriorities(analysis.extraction), { sourceFieldKey: analysis.fieldKey });
    await tx.whatsAppFile.update({ where: { id: file.id }, data: { fieldKey: analysis.fieldKey, detectedKeys: analysis.detectedKeys, extraction: analysis.extraction, ocrStatus: analysis.ocrStatus, warnings: analysis.warnings } });
    await tx.whatsAppDraft.update({ where: { id: file.draftId }, data: { fields: merged.fields, ocrState: merged.state,
      ...(repair?{autoCheckVersion:current.version+1,pendingFieldKey:null}:{}), version: { increment: 1 }, reviewedVersion: null, reviewSnapshot: Prisma.DbNull } });
  });
  return file.draftId;
}
export function extractionPriorities(extraction: Prisma.InputJsonObject): Record<string, number> {
  const docs = (extraction.documents || []) as { type: string }[];
  return ocrFieldPriorities((extraction.fields||{}) as Record<string,string>,(extraction.fieldConfidence||{}) as Record<string,number>,docs.map(d=>d.type));
}
export async function queueDraftReprocessing(draftId: string, bindingId: string, commandId: string) {
  return serializable(async tx => {
    const draft = await tx.whatsAppDraft.findFirst({ where: { id: draftId, bindingId, status: 'OPEN' }, include: { files: true } });
    if (!draft) throw new HttpError(409, 'Aucun dossier ouvert à relire.');
    const files = draft.files.filter(f => includedDocument(f)&&!f.mimeType.startsWith('video/'));
    const prefix = 'reocr:' + commandId + ':';
    const existing = await tx.whatsAppInbound.findFirst({ where: { bindingId, id: { startsWith: prefix } } });
    if (existing) return files.length;
    if (await tx.whatsAppInbound.count({ where: { bindingId, status: { in: ['PENDING', 'PROCESSING'] } } }) + files.length > 100) throw new HttpError(429, 'Relecture déjà occupée. Patientez.');
    const at = new Date();
    for (const file of files) await tx.whatsAppInbound.create({ data: { id: prefix + file.id, bindingId, messageAt: at, payload: { type: file.mimeType === 'application/pdf' ? 'document' : 'image', reprocessFileId: file.id, reprocessRun: commandId } } });
    const fields = { ...(draft.fields as Record<string, string>) }, state = draft.ocrState as OcrState;
    for (const [key, value] of Object.entries(state.automatic || {})) if (fields[key] === value) delete fields[key];
    // Format-only repair of older plain replies that included a second value.
    if(fields.registration){const plate=registrationNumber(fields.registration);if(plate)fields.registration=plate;}
    await tx.whatsAppDraft.update({ where: { id: draftId }, data: { fields, ocrState: {providerAnswers: (draft.ocrState as OcrState)?.providerAnswers || {}}, version: { increment: 1 }, reviewedVersion: null, reviewSnapshot: Prisma.DbNull } });
    return files.length;
  });
}
