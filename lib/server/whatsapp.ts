import {ownershipPrompt} from '../ownership-review';
import {notificationDestinations} from './whatsapp-result-route';
import {recordDeduplicatedSignal,recordSignal} from './operations-signals';
import {classifyWhatsAppJobLane,classifyWhatsAppMessageType,recordWhatsAppSlowSignal,selectEligibleWhatsAppJobs,whatsappOcrQueue,type WhatsAppJobLane} from './whatsapp-ocr-queue';
import {buyerFragment, buyerNameMatch, consolidateBuyerFragments} from '../whatsapp-buyer-fragments';
import { registrationPacket } from '../whatsapp-registration-packet';
import {excludedDocument,includedDocument,supportingDocument} from '../document-matching';
import {depositLink} from './whatsapp-deposit-token';
import {classifyWhatsAppDeliveryError,WHATSAPP_MAX_RETRY_ATTEMPTS,whatsappDeliveryFailure,whatsappQuarantineFailure} from '../whatsapp-delivery';
import {prepareWhatsAppCorrection} from './whatsapp-correction';
import {automaticallySubmitWhatsAppDraft} from './whatsapp-automatic';
import {automaticWhatsAppEnabled} from './workflow';
import {whatsappAssistance} from '../whatsapp-guide';
import {feedbackState,isProviderFailure} from '../provider-feedback';
import {clearBuyerFields,clearBuyerAnswers,differentBuyer,buyerKeys,matchesSaleBuyerFullName} from '../buyer-evidence';
import {normalizePacketAddress} from './packet-address';
import {resolveStrictSiretFields,sirenResolutionMessage,STRICT_SIRET_KEYS,normalizeCompanyIdentifier} from './siren-resolution';
import {enrichWhatsAppVehicle} from './provider-lookup';
import {enrichDraftFromPlate} from './plate-enrichment';
import { Prisma, type WhatsAppBinding, type WhatsAppInbound } from '@prisma/client';
import { createHash } from 'node:crypto';
import { primaryWhatsAppBot, whatsappBotIdPattern } from './whatsapp-bots';
import { z } from 'zod';
import { db, serializable } from './db';
import { HttpError } from './http';
import { storeFile, loadFile, removeFile, fileMime, videoMime, MAX_FILE_BYTES } from './storage';
import { whatsappCommand, whatsappHelp, whatsappPhone, whatsappServiceHelp, whatsappDocumentHelp, whatsappDefinition, whatsappFieldLabel, whatsappFieldValue, whatsappServiceName, whatsappDirectHelp,whatsappAutomaticHelp,whatsappVehicleDocumentChoice, parseMediaCaptionCommand, canAutoSwitchDraftProcedure } from '../whatsapp';
import { whatsappConfigured, whatsappTransport, downloadWhatsAppMedia, sendWhatsAppText } from './whatsapp-transport';
import { whatsappDraftSummary, getWhatsAppDraft, editWhatsAppDraft } from './whatsapp-drafts';
import { analyzeWhatsAppFile, reprocessWhatsAppFile, queueDraftReprocessing, extractionPriorities } from './whatsapp-ocr';
import { isGeminiFirstEligible } from './vision-ai-fallback';
import { OCR_VERSION, mergeOcrSuggestions, type OcrState } from '../document-prefill';
import { fieldDefinition, documentDefinition } from './validation';
import { queueAdmins } from './telegram';
import { parseWhatsAppIntake, repairCompositeMessageFields } from '../whatsapp-intake';
import { comparableText,textDate } from '../labelled-text';
import { directProcessingEnabled } from './workflow';
import { handleWhatsAppOrderCommand, walletReply, walletSummary } from './whatsapp-orders';
import {enrichWhatsAppGeography,normalizedGeographyReply} from './whatsapp-geography';
import {coHolderTextSignal,explicitCoHolderPresentAnswer,nextCoHolderDoubtFlag,CO_HOLDER_DOUBT_STATE_KEY} from '../whatsapp-cotitulaire';
import {extractWhatsAppTextWithAi,type TextAiFields} from './whatsapp-text-ai';
import {preparePresidentSiv,presidentSivOverrideKeys} from '../presidentsiv';
import {birthReference,departmentFromInput} from './french-geography';
import {birthDateRejectionHint} from '../labelled-text';
import { providerReplyValue,providerCanonicalKey,providerAnswers,providerMessageDefinitions,providerCanonicalText,expandProviderShortReply,parseProviderMessage, nextProviderField, providerFieldPrompt,providerCompletionPrompt } from './whatsapp-provider';
import { clearProviderRejectionState, enrichProviderRejectionReply, extractProviderFieldKey, parseQuickSummaryCorrection, recordProviderRejectionState, shouldResetProviderRejectionState, type EditableDraftField, type QuickCorrectionMatch } from '../whatsapp-draft-ux';
export { whatsappConfigured, whatsappTransport } from './whatsapp-transport';

export type WhatsAppMessage = { botId?: string; id: string; sender: string; groupId: string | null; timestamp: number; type: 'text' | 'image' | 'document' | 'video'; text?: string; mediaId?: string; fileName?: string; storageKey?: string; mimeType?: string; bytes?: number };
const DAY = 86400_000;
export async function queueWhatsAppUserNotification(tx: Prisma.TransactionClient, userId: string, text: string, documentId?: string, quote?:{orderId:string;version:number}, eventReference?:string,orderId?:string,feedback?:{submissionId:string;key:string}) {
  if (!whatsappConfigured()) return 0;
  const documentOrder=documentId?await tx.document.findFirst({where:{id:documentId,order:{userId}},select:{orderId:true}}):null;
  const sourceOrder=orderId||quote?.orderId||documentOrder?.orderId||undefined;
  if(documentId&&(!documentOrder?.orderId||documentOrder.orderId!==sourceOrder))return 0;
  const destinations=await notificationDestinations(tx,userId,sourceOrder);
  for(const binding of destinations){
    const reference=eventReference?`${eventReference}:${createHash('sha256').update(binding.botId+':'+binding.conversation).digest('hex').slice(0,32)}`:`notification:${crypto.randomUUID()}`;
    const data={bindingId:binding.id,reference,...(feedback?{feedbackSubmissionId:feedback.submissionId,feedbackKey:feedback.key}:{}),text:text.slice(0,3800),documentId,...(quote?{quoteOrderId:quote.orderId,quoteVersion:quote.version}:{}),sendBefore:new Date(whatsappTransport()==='WEB'?Date.now()+7*DAY:binding.lastInboundAt!.getTime()+DAY-60000)};
    await tx.whatsAppOutbox.upsert({where:{reference},create:data,update:{}});
  }
  return destinations.length;
}
export async function queueWhatsAppReply(binding: WhatsAppBinding, reference: string, text: string, documentId?: string, quote?:{orderId:string;version:number}) {
  if (whatsappTransport() === 'CLOUD' && (!binding.lastInboundAt || binding.lastInboundAt.getTime() + DAY <= Date.now() + 60000)) return;
  return db.whatsAppOutbox.upsert({ where: { reference }, create: { bindingId: binding.id, reference, text: text.slice(0, 3800), documentId, ...(quote?{quoteOrderId:quote.orderId,quoteVersion:quote.version}:{}), sendBefore: new Date(whatsappTransport() === 'WEB' ? Date.now() + DAY : binding.lastInboundAt!.getTime() + DAY - 60000) }, update: {} });
}
async function queueMediaReceipt(binding: WhatsAppBinding, jobId: string, text: string) {
  const draft = await activeDraft(binding);
  const prefix = `receipt:${draft?.id || binding.id}:`;
  const pending = await db.whatsAppOutbox.findFirst({ where: { bindingId: binding.id, reference: { startsWith: prefix }, status: 'PENDING' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (pending) {
    // A separate sender may claim this receipt while the next file finishes.
    const changed = await db.whatsAppOutbox.updateMany({ where: { id: pending.id, status: 'PENDING' }, data: { text: text.slice(0, 3800) } });
    if (changed.count) return;
  }
  await queueWhatsAppReply(binding, prefix + jobId, text);
}
async function fileReceipt(draftId: string, mode: 'received'|'reread'|'duplicate' = 'received') {
  const files=(await db.whatsAppFile.findMany({where:{draftId},select:{fieldKey:true,ocrStatus:true}})).filter(includedDocument);
  const count=files.length,unreadable=files.filter(file=>file.ocrStatus==='MANUAL_REQUIRED').length;
  const label = `${count} document${count===1?'':'s'}`;
  if (unreadable && mode !== 'duplicate') return `📎 ${label} conservé${count===1?'':'s'}.\n⚠️ ${unreadable} lecture${unreadable===1?'':'s'} à vérifier.\n/voir pour faire le point.`;
  return mode==='duplicate' ? '📎 Document déjà reçu.\n/voir pour vérifier.' : mode==='reread' ? `✅ Lecture terminée · ${label}.\n/voir pour vérifier.` : `📎 ${label} reçu${count===1?'':'s'}.\n/voir pour vérifier.`;
}
export async function enqueueWhatsAppMessage(message: WhatsAppMessage, media?: { bytes: Uint8Array; mimeType: string; fileName: string }) {
  if (!whatsappConfigured()) return { accepted: false };
  const botId = message.botId || primaryWhatsAppBot;
  if (!whatsappBotIdPattern.test(botId)) return { accepted: false };
  const bot = await db.whatsAppBot.findUnique({ where: { id: botId } });
  if (!bot || bot.archived || !bot.enabled) return { accepted: false };
  const sender = whatsappPhone(message.sender);
  if (!Number.isSafeInteger(message.timestamp) || message.timestamp * 1000 > Date.now() + 60000 || message.timestamp * 1000 < Date.now() - DAY) return { accepted: false };
  const groupId = message.groupId || null;
  if (groupId && whatsappTransport() === 'CLOUD' && process.env.WHATSAPP_GROUPS_ENABLED !== 'true') return { accepted: false };
  const conversation = groupId || sender;
  const binding = await db.whatsAppBinding.findUnique({ where: { botId_phone_conversation: { botId, phone: sender, conversation } }, include: { user: true } });
  if (!binding?.active || binding.user.disabled || !binding.user.accessReady) return { accepted: false };
  // Preserve legacy IDs for the primary account; other numbers have separate replay namespaces.
  if (botId !== primaryWhatsAppBot) message = { ...message, id: `${botId}:${message.id}` };
  if (await db.whatsAppInbound.findUnique({ where: { id: message.id } })) return { accepted: true, duplicate: true };
  if (await db.whatsAppInbound.count({ where: { bindingId: binding.id, status: { in: ['PENDING', 'PROCESSING'] } } }) >= 100 || await db.whatsAppInbound.count({ where: { status: { in: ['PENDING', 'PROCESSING'] } } }) >= 1000) throw new HttpError(429, 'File WhatsApp occupée. Réessayez plus tard.');
  let key: string | undefined;
  if (media) {
    if (!media.bytes.length || media.bytes.length > MAX_FILE_BYTES) throw new HttpError(413, 'Pièce limitée à 10 Mo.');
    const mime = fileMime(media.bytes) || videoMime(media.bytes); if (!mime) throw new HttpError(400, 'Format de pièce non reconnu.');
    key = await storeFile(media.bytes); message = { ...message, storageKey: key, mimeType: mime, fileName: media.fileName.replace(/[\x00-\x1f/\\]/g, '_').slice(0, 100), bytes: media.bytes.length };
  }
  try {
    const result = await serializable(async tx => {
      if (await tx.whatsAppInbound.findUnique({ where: { id: message.id } })) return { accepted: true, duplicate: true, discardedKey: key };
      const ready = await tx.whatsAppBinding.findFirst({ where: { id: binding.id, active: true, bot: { enabled: true, archived: false }, user: { disabled: false, accessReady: true } } });
      if (!ready) throw new HttpError(403, 'Accès WhatsApp indisponible.');
      const queued = await tx.whatsAppInbound.count({ where: { bindingId: binding.id, status: { in: ['PENDING', 'PROCESSING'] } } }); if (queued >= 100) throw new HttpError(429, 'File WhatsApp occupée.');
      const command = message.type === 'text' ? whatsappCommand(message.text || '') : null;
      const remaining = queued?await tx.whatsAppInbound.count({ where: { bindingId: binding.id, status: { in: ['PENDING', 'PROCESSING'] }, OR: ['image', 'document', 'video'].map(type => ({ payload: { path: ['type'], equals: type } })) } }):0;
      let immediate:string|null=null;
      if(command?.command==='choose_vehicle_document')immediate=whatsappVehicleDocumentChoice;
      else if(command&&['aide','help','guide','services','solde'].includes(command.command)){
        immediate=command.command==='services'?whatsappServiceHelp:command.command==='solde'?await walletSummary(binding.userId,tx):whatsappAssistance(command,await directProcessingEnabled(tx),await automaticWhatsAppEnabled(tx));
      }else if(command?.command==='start'&&!command.serviceId)immediate=whatsappAssistance(command,await directProcessingEnabled(tx),await automaticWhatsAppEnabled(tx));
      else if(command?.command==='relire'&&remaining)immediate='⏳ Une lecture est déjà en cours.\n/voir pour suivre le dossier.';
      await tx.whatsAppInbound.create({ data: { id: message.id, bindingId: binding.id, payload: immediate?{}:message, status:immediate?'DONE':'PENDING',messageAt: new Date(message.timestamp * 1000) } });
      if(immediate)await tx.whatsAppOutbox.create({data:{bindingId:binding.id,reference:'progress:'+message.id,text:immediate,sendBefore:new Date(Date.now()+DAY)}});
      if(message.type!=='text'){
        const previous=await tx.whatsAppOutbox.findFirst({where:{bindingId:binding.id,reference:{startsWith:'progress:upload:'}},orderBy:{createdAt:'desc'}});
        if(!previous||(!['PENDING','SENDING'].includes(previous.status)&&previous.createdAt.getTime()<Date.now()-5000))await tx.whatsAppOutbox.create({data:{bindingId:binding.id,reference:'progress:upload:'+message.id,text:'📎 Documents reçus.\nLecture en cours…',sendBefore:new Date(Date.now()+DAY)}});
      }
      // Read-only progress bypasses slow document jobs, but never reviews the draft.
      if (!immediate&&command && ['voir', 'reprendre','details'].includes(command.command)) {
        if (remaining) await tx.whatsAppOutbox.create({ data: { bindingId: binding.id, reference: 'progress:' + message.id, text: '⏳ Lecture en cours · ' + remaining + ' document' + (remaining===1?'':'s') + ' restant' + (remaining===1?'':'s') + '.\nLe récapitulatif arrive dès la fin.', sendBefore: new Date(Date.now() + DAY) } });
      }else if(!immediate&&remaining&&message.type==='text'){
        await tx.whatsAppOutbox.create({data:{bindingId:binding.id,reference:'progress:'+message.id,text:'⏳ Demande reçue.\nElle sera traitée après la lecture en cours.',sendBefore:new Date(Date.now()+DAY)}});
      }
      await tx.whatsAppBinding.updateMany({ where: { id: binding.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: new Date(message.timestamp * 1000) } }] }, data: { lastInboundAt: new Date(message.timestamp * 1000) } });
      return { accepted: true, duplicate: false };
    });
    if ('discardedKey' in result && result.discardedKey) await removeFile(result.discardedKey);
    return { accepted: result.accepted, duplicate: result.duplicate };
  } catch (error) { if (key) await removeFile(key); throw error; }
}
async function activeDraft(binding: WhatsAppBinding) { return db.whatsAppDraft.findFirst({ where: { bindingId: binding.id, status: { in: ['OPEN', 'SUBMITTING'] } }, orderBy: { createdAt: 'desc' } }); }
async function recordAndEnrichProviderRejection(
  draftId: string,
  pendingFieldKey: string | null | undefined,
  provider: Awaited<ReturnType<typeof getWhatsAppDraft>>['provider'],
  baseMessage: string,
  rejectedText?: string | null,
) {
  const fieldKey = extractProviderFieldKey(pendingFieldKey);
  // Date de naissance refusée : explication et format attendu dès le 1er rejet (sans demander de pièce d'identité).
  if (((fieldKey && /datenaissance$/i.test(fieldKey)) || /date de naissance[^\n]*invalide/i.test(baseMessage)) && !baseMessage.includes('JJ/MM/AAAA, par exemple')) {
    baseMessage = `${baseMessage}\n${birthDateRejectionHint(rejectedText)}`;
  }
  if (!fieldKey || !provider) return baseMessage;
  const field = provider.fields.find((f) => f.key === fieldKey);
  if (!field) return baseMessage;
  const latest = await db.whatsAppDraft.findUnique({ where: { id: draftId }, select: { ocrState: true, status: true } });
  if (!latest || latest.status !== 'OPEN') return baseMessage;
  const { nextOcrState, count } = recordProviderRejectionState(latest.ocrState, pendingFieldKey);
  await db.whatsAppDraft.updateMany({ where: { id: draftId, status: 'OPEN' }, data: { ocrState: nextOcrState as Prisma.InputJsonValue } });
  return enrichProviderRejectionReply(baseMessage, field, count);
}
function draftEditableFields(view: Awaited<ReturnType<typeof getWhatsAppDraft>>): EditableDraftField[] {
  const baseFields = z.array(fieldDefinition).parse(view.draft.service.fields);
  return view.provider
    ? view.provider.fields.map((f) => ({ key: providerCanonicalKey(f.key) || 'provider:' + f.key, label: f.label, type: f.type, supplierKey: f.key, required: f.required, options: f.options }))
    : baseFields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required }));
}
async function nextPrompt(id: string, userId: string) {
  await enrichWhatsAppVehicle(id);
  await enrichDraftFromPlate(id);
  await enrichWhatsAppGeography(id);
  const view = await getWhatsAppDraft(id, userId);
  const definitions = z.array(fieldDefinition).parse(view.draft.service.fields);
  const next = view.provider?null:definitions.find(field => field.required && !(view.draft.fields as Record<string,string>)[field.key]?.trim());
  const supplier=next?null:nextProviderField(view.provider);
  const nextPending = next?.key || (supplier?'provider:'+supplier.key:null);
  const resetRejections = shouldResetProviderRejectionState(view.draft.ocrState, nextPending);
  await db.whatsAppDraft.updateMany({
    where: { id, status: 'OPEN' },
    data: {
      pendingFieldKey: nextPending,
      ...(resetRejections ? { ocrState: clearProviderRejectionState(view.draft.ocrState) as Prisma.InputJsonValue } : {}),
    },
  });
  if(next)return `\n\n👉 Indiquez : ${whatsappFieldLabel(next.key,next.label)}${next.type==='date'?' (JJ/MM/AAAA)':''}.`;
  if(supplier)return '\n\n'+(view.provider?.manualReview?view.provider.manualReview+'\n':'')+providerCompletionPrompt(view.provider);
  if(view.missing.includes('Nom du client final'))return '\n\nIndiquez le client : /nom prénom et nom.';
  if(view.missing.some(label=>/^Document/.test(label)))return '\n\n/pieces pour voir les documents à fournir.';
  return '';
}
async function recordCoHolderTextSignal(draftId:string,text:string,pending:string|null){
  const draft=await db.whatsAppDraft.findUnique({where:{id:draftId},select:{status:true,ocrState:true,serviceId:true}});
  if(!draft||draft.status!=='OPEN')return;
  const state=(draft.ocrState||{}) as Prisma.JsonObject;
  const answers={...((state.providerAnswers||{}) as Record<string,string>)};
  let signal=coHolderTextSignal(text);
  const explicitPresent=explicitCoHolderPresentAnswer(text)||(pending==='provider:cotitulaireKind'&&/^avec\s*[.!]?$/i.test(text.trim()));
  if(explicitPresent)signal='present';
  const hasCoField=presidentSivOverrideKeys(draft.serviceId).includes('cotitulaireKind');
  let changed=false;
  if(hasCoField&&explicitPresent&&answers.cotitulaireKind!=='PHYSIQUE'&&answers.cotitulaireKind!=='MORALE'){answers.cotitulaireKind='PHYSIQUE';changed=true;}
  const flag=nextCoHolderDoubtFlag(state,explicitPresent?'none':signal);
  if(flag!==null)changed=true;
  if(!changed)return;
  const next:Prisma.JsonObject={...state,...(answers.cotitulaireKind?{providerAnswers:answers}:{})};
  if(flag!==null)next[CO_HOLDER_DOUBT_STATE_KEY]=flag;
  if(explicitPresent)delete next[CO_HOLDER_DOUBT_STATE_KEY];
  await db.whatsAppDraft.updateMany({where:{id:draftId,status:'OPEN'},data:{ocrState:next,version:{increment:1},reviewedVersion:null,reviewSnapshot:Prisma.DbNull}});
}


async function applyTextAiFields(draftId:string,userId:string,ai:TextAiFields){
  const view=await getWhatsAppDraft(draftId,userId),draft=view.draft;
  if(draft.status!=='OPEN')return 0;
  const definitions=z.array(fieldDefinition).parse(draft.service.fields),allowedDraft=new Set(definitions.map(f=>f.key));
  const current=draft.fields as Record<string,string>;
  const fields:Record<string,string>={};
  const fill=(key:string,value:string|undefined)=>{if(value&&allowedDraft.has(key)&&!current[key]?.trim())fields[key]=value;};
  fill('registration',ai.registration);fill('buyerLastName',ai.buyerLastName);fill('buyerFirstName',ai.buyerFirstName);
  fill('buyerBirthDate',ai.buyerBirthDate);
  if(ai.buyerBirthPlace)fill('buyerBirthPlace',ai.buyerBirthDepartment&&!/\(/.test(ai.buyerBirthPlace)?`${ai.buyerBirthPlace} (${ai.buyerBirthDepartment})`:ai.buyerBirthPlace);
  fill('deliveryAddress',ai.deliveryAddress);fill('buyerPersonType',ai.buyerPersonType);
  const providerValues:Record<string,string>={};
  if(view.provider){
    const allowed=new Set(presidentSivOverrideKeys(draft.serviceId));
    const existing=Object.fromEntries(view.provider.fields.map(f=>[f.key,f.value]));
    const answers=providerAnswers(draft.ocrState);
    const ww=draft.serviceId==='ww';
    const put=(key:string,value:string|undefined)=>{if(value&&allowed.has(key)&&!existing[key]?.trim()&&!answers[key]?.trim())providerValues[key]=value;};
    put('immatriculation',ai.registration);
    put(ww?'typePersonne':draft.serviceId==='cession'?'acquereurType':'nouveauType',ai.buyerPersonType);
    if(ai.civilite){if(draft.serviceId==='cession')put('acqSexe',ai.civilite==='M'?'H':'F');else put('civilite',ai.civilite);}
    put(draft.serviceId==='cession'?'acqNom':'nomNaissance',ai.buyerLastName);
    put(draft.serviceId==='cession'?'acqPrenom':ww?'prenom':'prenoms',ai.buyerFirstName);
    put('nomUsage',ai.nomUsage);
    put('dateNaissance',ai.buyerBirthDate);
    put('lieuNaissanceCommune',ai.buyerBirthPlace);
    if(ai.buyerBirthDepartment){put('lieuNaissanceDepartement',ai.buyerBirthDepartment);put('neEtranger','false');}
    if(ai.buyerBirthCountry){put('lieuNaissancePays',ai.buyerBirthCountry);if(/^france$/i.test(ai.buyerBirthCountry))put('neEtranger','false');}
    put('raisonSociale',ai.raisonSociale);put('siret',ai.siret);
    put('adresseLigne1',ai.adresseLigne1);put('adresseCodePostal',ai.adresseCodePostal);put('adresseVille',ai.adresseVille);
    if(ai.cotitulaire==='SANS')put('cotitulaireKind','absent');
    if(ai.cotitulaire==='AVEC'&&allowed.has('cotitulaireKind')&&answers.cotitulaireKind!=='PHYSIQUE'&&answers.cotitulaireKind!=='MORALE')providerValues.cotitulaireKind='PHYSIQUE';
  }
  let count=Object.keys(fields).length+Object.keys(providerValues).filter(k=>providerValues[k]).length;
  if(Object.keys(fields).length||Object.keys(providerValues).length){
    await editWhatsAppDraft(draft.id,userId,false,{action:'update',expectedVersion:draft.version,fields,...(view.provider?{providerValues}:{})});
    if(view.provider)await enrichWhatsAppGeography(draft.id);
  }
  if(ai.coHolderDoubt&&!ai.cotitulaire){
    const latest=await db.whatsAppDraft.findUnique({where:{id:draft.id},select:{ocrState:true,status:true}});
    if(latest?.status==='OPEN'&&nextCoHolderDoubtFlag(latest.ocrState,'doubt')!==null){
      await db.whatsAppDraft.updateMany({where:{id:draft.id,status:'OPEN'},data:{ocrState:{...((latest.ocrState||{}) as Prisma.JsonObject),[CO_HOLDER_DOUBT_STATE_KEY]:true}}});
      count++;
    }
  }
  return count;
}

async function applyIntakeMessage(draftId:string,userId:string,text:string,allowPromptedValue=true,source:'text'|'caption'=allowPromptedValue?'text':'caption'){
  const before=await db.whatsAppDraft.findUnique({where:{id:draftId},select:{pendingFieldKey:true}});
  const pendingBefore=before?.pendingFieldKey||null;
  const result=await applyDeterministicIntakeMessage(draftId,userId,text,allowPromptedValue);
  if('ignored' in result&&result.ignored)return result;
  try{await recordCoHolderTextSignal(draftId,text,pendingBefore);}catch{/* never break ingestion */}
  try{
    const view=await getWhatsAppDraft(draftId,userId);
    if(view.draft.status==='OPEN'&&!pendingBefore?.startsWith('edit:')){
      const missing=view.provider?view.provider.missing:view.missing;
      const ai=await extractWhatsAppTextWithAi({text,source,serviceId:view.draft.serviceId,draftId,deterministicCount:result.count||0,missingKeys:missing});
      if(ai.outcome==='filled'){
        const added=await applyTextAiFields(draftId,userId,ai.fields);
        if(added)return {...result,count:(result.count||0)+added,recognised:true};
      }
    }
  }catch{/* Gemini text fallback must never break the WhatsApp flow */}
  return result;
}
async function applyDeterministicIntakeMessage(draftId:string,userId:string,text:string,allowPromptedValue=true){
  if(/^(?:ok(?:ay)?|merci(?: beaucoup)?|d['’]accord|c['’]est bon)[.!\s]*$/i.test(text.trim()))return {fields:{},count:0,ambiguousNames:false,recognised:true,ignored:true};
  const view=await getWhatsAppDraft(draftId,userId),draft=view.draft;
  const definitions=z.array(fieldDefinition).parse(draft.service.fields),current=draft.fields as Record<string,string>;
  // A stale formula prompt must not put a CPI serial in the VIN or formula.
  if(view.provider?.manualReview&&allowPromptedValue){
    const serial=/^((?:n(?:°|um[ée]ro)\s*d['’ ]ordre(?: du (?:certificat|cpi)(?: ww)?)?|(?:num[ée]ro de )?formule(?: du ci)?|cpi)\s*[:=]?\s*)?(\d{10,11})$/i.exec(text.trim());
    const prompt=draft.pendingFieldKey||'';
    const certificatePrompt=/(?:^|:)(?:numeroFormule|formulaNumber|cpiOrderNumber)$/.test(prompt);
    if(serial&&(certificatePrompt||(!prompt.startsWith('edit:')&&(serial[1]||(!prompt&&!view.missing.length))))){
      await editWhatsAppDraft(draft.id,userId,false,{action:'update',expectedVersion:draft.version,fields:{},providerValues:{cpiOrderNumber:serial[2]}});
      return {fields:{},count:1,recognised:true,ambiguousNames:false};
    }
  }
  // The field chosen via /modifier is authoritative. Never split a list
  // of given names into a presumed surname and given name.
  if(allowPromptedValue&&view.provider&&draft.pendingFieldKey?.startsWith('edit:provider:')&&!/[\n=]/.test(text)){
    const key=draft.pendingFieldKey.slice('edit:provider:'.length);
    const field=view.provider.fields.find(f=>f.key===key);
    if(field&&(!text.includes(':')||/^\d{1,2}:\d{2}$/.test(text.trim()))){
      const clear=!field.required&&/^effacer$/i.test(text.trim());
      let value=clear?'':field.type==='date'?textDate(text):providerReplyValue(field,text);
      if(!clear&&!value)throw new HttpError(400,await recordAndEnrichProviderRejection(draft.id,draft.pendingFieldKey,view.provider,providerFieldPrompt(field),text));
      if(value&&/lieunaissancedepartement$/i.test(key))value=await departmentFromInput(value)||value;
      if(value&&(STRICT_SIRET_KEYS as readonly string[]).includes(key)&&/^\d{9}$/.test(normalizeCompanyIdentifier(value))){
        const resolved=await resolveStrictSiretFields({[key]:value});
        if(resolved.failures.length)throw new HttpError(400,await recordAndEnrichProviderRejection(draft.id,draft.pendingFieldKey,view.provider,sirenResolutionMessage(field.label,resolved.failures[0].reason)));
        value=resolved.values[key];
      }
      const updated={...view.provider.resolvedOverrides,[key]:value!};
      const checked=preparePresidentSiv({...draft,fields:view.provider.sourceFields},updated);
      const invalid=checked.issues.find(issue=>issue.startsWith(field.label+' :'));
      if(invalid)throw new HttpError(400,await recordAndEnrichProviderRejection(draft.id,draft.pendingFieldKey,view.provider,invalid,text));
      const alias=providerCanonicalKey(key);
      const fields:Record<string,string>=alias&&definitions.some(f=>f.key===alias)?{[alias]:value!}:{};
      await editWhatsAppDraft(draft.id,userId,false,{action:'update',expectedVersion:draft.version,fields,providerValues:{[key]:value!}});
      return {fields,count:1,ambiguousNames:false,recognised:true};
    }
  }
  const packet=['carte-grise','carte-grise-sans-ct'].includes(draft.serviceId)?registrationPacket(text):null;
  if(packet){
    // Parse the labelled people separately from each other and from the older
    // identity on the certificate. Two different birth dates are not a conflict.
    const extra=parseWhatsAppIntake(packet.rest,definitions,current,{allowPromptedValue:false});
    const parsed={...extra.fields,...packet.fields};
    if(parsed.deliveryAddress)parsed.deliveryAddress=await normalizePacketAddress(parsed.deliveryAddress);
    const allowed=new Set(definitions.map(f=>f.key));
    const changes=Object.fromEntries(Object.entries(parsed).filter(([k,v])=>allowed.has(k)&&comparableText(v)!==comparableText(current[k]||'')));
    const replaceBuyer=!!(packet.fields.buyerFirstName&&packet.fields.buyerLastName&&differentBuyer(current,packet.fields));
    const providerValues=view.provider?{
      ...parseProviderMessage(draft,replaceBuyer?clearBuyerFields(view.provider.sourceFields):view.provider.sourceFields,
        replaceBuyer?clearBuyerAnswers(view.provider.resolvedOverrides):view.provider.resolvedOverrides,packet.rest,parsed,null,false),
      ...packet.provider,
    }:undefined;
    if(Object.keys(changes).length||replaceBuyer||Object.keys(providerValues||{}).length)
      await editWhatsAppDraft(draft.id,userId,false,{action:'update',expectedVersion:draft.version,
        fields:replaceBuyer?Object.fromEntries(Object.entries(parsed).filter(([k])=>allowed.has(k))):changes,
        ...(providerValues?{providerValues}:{}),...(replaceBuyer?{replaceBuyer:true}:{})});
    if(view.provider)await enrichWhatsAppGeography(draft.id);
    return {fields:parsed,count:Object.keys(changes).length+Object.keys(providerValues||{}).length,
      ambiguousNames:packet.ambiguousNames,recognised:true};
  }

  const editing=draft.pendingFieldKey?.startsWith('edit:')||(draft.ocrState as {correctionMode?:boolean}).correctionMode===true;
  const pending=draft.pendingFieldKey?.startsWith('edit:')?draft.pendingFieldKey.slice(5):draft.pendingFieldKey;
  if(['carte-grise','carte-grise-sans-ct'].includes(draft.serviceId)&&/^\s*(?:(?:avec\s+)?(?:le|la)\s+)?titulaire\s*[:=–-]?\s+[\p{L}][\p{L} ’'\-]{2,139}\s*$/iu.test(text))
    return {fields:{},count:0,recognised:true,ambiguousNames:false,ambiguousRole:true};
  if(view.provider){
    const supplierPending=pending?.startsWith('provider:')?pending.slice(9):null;
    const normalisedReply=allowPromptedValue?expandProviderShortReply(text,view.provider,supplierPending):text;
    const geographic=allowPromptedValue?await normalizedGeographyReply(supplierPending,text):null;
    if(geographic){
      const co=supplierPending?.startsWith('coti'),proposed=geographic[co?'cotiLieuNaissanceDepartement':'lieuNaissanceDepartement'],place=view.provider.fields.find(f=>f.key===(co?'cotiLieuNaissanceCommune':'lieuNaissanceCommune'))?.value;
      const known=proposed&&place?await birthReference(place):null;
      if(known?.candidates.length&&!known.candidates.some(c=>c.codeDepartement===proposed))throw new HttpError(400,await recordAndEnrichProviderRejection(draft.id,draft.pendingFieldKey,view.provider,`❌ Cette commune correspond au ${[...new Set(known.candidates.map(c=>c.codeDepartement))].join(' ou ')}. Vérifiez la ville ou le département.`));
      await editWhatsAppDraft(draft.id,userId,false,{action:'update',expectedVersion:draft.version,fields:{},providerValues:geographic});
      await enrichWhatsAppGeography(draft.id);
      return {fields:{},count:1,ambiguousNames:false,recognised:true};
    }
    const all=[...definitions,...providerMessageDefinitions(draft.serviceId).filter(f=>!definitions.some(d=>d.key===f.key))];
    const effective={...view.provider.sourceFields,...current};
    for(const field of view.provider.fields){const key=providerCanonicalKey(field.key);if(key&&field.value)effective[key]=field.value;}
    const parsed=parseWhatsAppIntake(providerCanonicalText(normalisedReply,view.provider,supplierPending),all,effective,{pendingFieldKey:supplierPending?providerCanonicalKey(supplierPending):pending,explicitEdit:!!editing,allowPromptedValue});
    if(editing)delete parsed.replaceBuyer;
    if(parsed.fields.deliveryAddress)parsed.fields.deliveryAddress=await normalizePacketAddress(parsed.fields.deliveryAddress);
    const changes=Object.fromEntries(Object.entries(parsed.fields).filter(([key,v])=>definitions.some(f=>f.key===key)&&(parsed.replaceBuyer||comparableText(v)!==comparableText(current[key]||''))));
    const source=parsed.replaceBuyer?clearBuyerFields(view.provider.sourceFields):view.provider.sourceFields,answers=parsed.replaceBuyer?clearBuyerAnswers(view.provider.resolvedOverrides):view.provider.resolvedOverrides;
    const values=parseProviderMessage(draft,source,answers,normalisedReply,parsed.fields,supplierPending,allowPromptedValue);
    for(const key of ['lieuNaissanceDepartement','cotiLieuNaissanceDepartement'])if(values[key])values[key]=await departmentFromInput(values[key])||values[key];
    {
      const resolved=await resolveStrictSiretFields(values);
      if(resolved.failures.length){const failure=resolved.failures[0];const label=view.provider.fields.find(f=>f.key===failure.key)?.label||'SIRET';throw new HttpError(400,await recordAndEnrichProviderRejection(draft.id,draft.pendingFieldKey,view.provider,'❌ '+sirenResolutionMessage(label,failure.reason)+'\nVérifiez cette information ; elle n’a pas été enregistrée.'));}
      Object.assign(values,resolved.values);
    }
    const checked=preparePresidentSiv({...draft,fields:{...source,...parsed.fields}},{...answers,...values});
    const affected=checked.fields.filter(f=>Object.hasOwn(values,f.key));
    const invalid=checked.issues.find(issue=>affected.some(f=>issue.startsWith(f.label+' :')));
    if(invalid)throw new HttpError(400,await recordAndEnrichProviderRejection(draft.id,draft.pendingFieldKey,view.provider,'❌ '+invalid+'\nVérifiez cette information ; elle n’a pas été enregistrée.',text));
    if(Object.keys(changes).length||Object.keys(values).length)await editWhatsAppDraft(draft.id,userId,false,{action:'update',expectedVersion:draft.version,fields:changes,providerValues:values,...(parsed.replaceBuyer?{replaceBuyer:true}:{})});
    await enrichWhatsAppGeography(draft.id);
    const count=Object.keys(changes).length+Object.keys(values).filter(key=>!Object.hasOwn(changes,providerCanonicalKey(key)||'')).length;
    return {...parsed,count,recognised:parsed.recognised||!!Object.keys(values).length||normalisedReply!==text};
  }
  const result=parseWhatsAppIntake(text,definitions,current,{pendingFieldKey:pending,explicitEdit:!!editing,allowPromptedValue});
  if(editing)delete result.replaceBuyer;
  const changes=Object.fromEntries(Object.entries(result.fields).filter(([key,value])=>comparableText(value)!==comparableText(current[key]||'')));
  if(Object.keys(changes).length)await editWhatsAppDraft(draft.id,userId,false,{action:'update',expectedVersion:draft.version,fields:changes});
  return {...result,count:Object.keys(changes).length};
}
async function attachMessageFile(binding: WhatsAppBinding, job: WhatsAppInbound, message: WhatsAppMessage, depositDraftId?: string, preRead?:Awaited<ReturnType<typeof analyzeWhatsAppFile>>, promptAfter=true) {
  if (await db.whatsAppFile.findUnique({ where: { sourceMessageId: job.id } })) return 'Pièce déjà enregistrée.';
  const draft = depositDraftId ? await db.whatsAppDraft.findFirst({where:{id:depositDraftId,bindingId:binding.id,userId:binding.userId,serviceId:'carte-grise'}}) : await activeDraft(binding);
  if (!draft || draft.status !== 'OPEN') { if (message.storageKey) await removeFile(message.storageKey); return 'Choisissez une démarche avec /services, puis envoyez vos documents.'; }
  const [draftFiles, userFiles] = await Promise.all([db.whatsAppFile.count({ where: { draftId: draft.id } }), db.whatsAppFile.count({ where: { draft: { userId: draft.userId }, createdAt: { gt: new Date(Date.now() - 30 * DAY) } } })]);
  let key = message.storageKey;
  const media = key ? { bytes: await loadFile(key), mimeType: message.mimeType! } : await downloadWhatsAppMedia(message.mediaId || '');
  if (!key) key = await storeFile(media.bytes);
  const sha256 = createHash('sha256').update(media.bytes).digest('hex');
  let duplicate = await db.whatsAppFile.findUnique({ where: { draftId_sha256: { draftId: draft.id, sha256 } } });
  // Existing dossiers predate fingerprints. Check only matching legacy candidates,
  // backfill a confirmed match, and keep all historical files untouched.
  if (!duplicate) {
    const legacy = await db.whatsAppFile.findMany({ where: { draftId: draft.id, sha256: null, bytes: media.bytes.length, mimeType: media.mimeType }, orderBy: { createdAt: 'desc' }, take: 3 });
    for (const file of legacy) {
      if (createHash('sha256').update(await loadFile(file.storageKey)).digest('hex') === sha256) {
        duplicate = await db.whatsAppFile.update({ where: { id: file.id }, data: { sha256 } }); break;
      }
    }
  }
  if (duplicate) {
    await recordSignal({kind:'wa_duplicate',ref:'draft:'+draft.id});
    if (key !== duplicate.storageKey) await removeFile(key);
    const previous = (duplicate.extraction || {}) as { version?: number; completed?: boolean };
    if (includedDocument(duplicate) && !duplicate.mimeType.startsWith('video/') &&
        (previous.version !== OCR_VERSION || previous.completed === false))
      await reprocessWhatsAppFile(binding.id, duplicate.id);
    return fileReceipt(draft.id, 'duplicate');
  }
  if (draftFiles >= 20 || userFiles >= 100) { await removeFile(key); throw new HttpError(429, 'Limite de pièces atteinte. Contactez le support.'); }
  const service = await db.service.findUniqueOrThrow({ where: { id: draft.serviceId } });
  const analysis = preRead||await analyzeWhatsAppFile(draft.id, service, media.bytes, media.mimeType, message.fileName || '', draft.pendingDocumentKey);
  if(['carte-grise','carte-grise-sans-ct'].includes(draft.serviceId)){
    const existing=draft.fields as Record<string,string>, normal=(v:string)=>v.replace(/[^A-Z0-9]/gi,'').toUpperCase();
    if(['registration','vin'].some(k=>existing[k]&&analysis.fields[k]&&normal(existing[k])!==normal(analysis.fields[k]))){
      await removeFile(key);
      await recordSignal({kind:'wa_vehicle_mismatch',ref:'draft:'+draft.id});
      // A refused piece is evidence the following loose text may be for another car.
      if(!depositDraftId) await serializable(async tx=>{
        const current=await tx.whatsAppDraft.findUniqueOrThrow({where:{id:draft.id}});
        if(current.status==='OPEN')await tx.whatsAppDraft.update({where:{id:draft.id},data:{
          ocrState:{...((current.ocrState||{}) as Prisma.JsonObject),vehicleMismatch:true},version:{increment:1},
          reviewedVersion:null,reviewSnapshot:Prisma.DbNull,pendingFieldKey:null,pendingDocumentKey:null,
        }});
      });
      throw new HttpError(409,`Cette pièce semble concerner un autre véhicule. Elle n’a pas été ajoutée au dossier #${draft.number}. ${depositDraftId?'Vérifiez le lien de dépôt avant de la renvoyer.':'Vérifiez la plaque. Tapez /reprendre uniquement si vous voulez continuer ce dossier.'}`);
    }
  }
  const { fields: safeFields, conflicts, fieldKey, detectedKeys, extraction, ocrStatus, warnings } = analysis;
  try {
    await serializable(async tx => {
      const current = await tx.whatsAppDraft.findUniqueOrThrow({ where: { id: draft.id } });
      if (current.status !== 'OPEN') throw new HttpError(409, 'Le brouillon est déjà en cours de dépôt.');
      if (await tx.whatsAppFile.findUnique({ where: { sourceMessageId: job.id } })) return;
      // OCR never overwrites a value already entered/reviewed by the person.
      const existing = current.fields as Record<string, string>;
      const merged = mergeOcrSuggestions(existing, current.ocrState as OcrState, differentBuyer(existing,safeFields)?Object.fromEntries(Object.entries(safeFields).filter(([k])=>!buyerKeys.includes(k))):safeFields, conflicts, extractionPriorities(extraction), { sourceFieldKey: fieldKey });
      await tx.whatsAppFile.create({ data: { draftId: draft.id, sourceMessageId: job.id, storageKey: key!, fileName: message.fileName || 'piece-' + job.id.slice(-8), mimeType: media.mimeType, bytes: media.bytes.length, sha256, fieldKey, detectedKeys, extraction, ocrStatus, warnings } });
      await tx.whatsAppDraft.update({ where: { id: draft.id }, data: { fields: merged.fields, ocrState: current.replacesOrderId?{...merged.state,correctionReady:true}:merged.state, version: { increment: 1 }, reviewedVersion: null, reviewSnapshot: Prisma.DbNull, pendingDocumentKey: null } });
    });
  } catch (error) { if (!await db.whatsAppFile.findUnique({ where: { sourceMessageId: job.id } })) await removeFile(key); throw error; }
  if(promptAfter)await nextPrompt(draft.id, draft.userId);
  return fileReceipt(draft.id);
}
type DetectedVehicle={registration?:string;vin?:string};
type IntakeMedia=WhatsAppMessage&{heldVehicle?:DetectedVehicle;resumeDraftId?:string};
const vehicleMatch=(left:DetectedVehicle,right:DetectedVehicle)=>{
  const normal=(v:string)=>v.replace(/[^A-Z0-9]/gi,'').toUpperCase();
  const pairs=[['registration',left.registration,right.registration],['vin',left.vin,right.vin]] as const;
  const comparable=pairs.filter(([,a,b])=>!!(a&&b));
  return comparable.length>0&&comparable.every(([,a,b])=>normal(a!)===normal(b!));
};
const evidenceHoldMs=5*60_000;
async function linkMatchingHeldPieces(binding:WhatsAppBinding,draftId:string) {
  const draft=await db.whatsAppDraft.findFirst({where:{id:draftId,bindingId:binding.id,status:'OPEN',serviceId:'carte-grise'},select:{fields:true}});
  if(!draft)return;
  const waiting=await db.whatsAppInbound.findMany({where:{bindingId:binding.id,status:'WAITING_VEHICLE',
    messageAt:{gt:new Date(Date.now()-evidenceHoldMs)}},orderBy:{messageAt:'asc'},take:6});
  for(const row of waiting){
    const source=row.payload as unknown as IntakeMedia;
    if(!source.heldVehicle||!vehicleMatch(draft.fields as DetectedVehicle,source.heldVehicle))continue;
    await db.whatsAppInbound.updateMany({where:{id:row.id,status:'WAITING_VEHICLE'},data:{status:'PENDING',payload:{...source,resumeDraftId:draftId}}});
  }
}
async function takeEarlyBuyer(binding:WhatsAppBinding,draftId:string,explicit=false){
  const draft=await db.whatsAppDraft.findFirst({where:{id:draftId,bindingId:binding.id,status:'OPEN',serviceId:'carte-grise'},include:{service:true,files:true}});
  if(!draft||!(draft.ocrState as {detectedFromWhatsApp?:boolean}).detectedFromWhatsApp)return 'none';
  const fields=draft.fields as Record<string,string>;
  if(!fields.registration||!fields.vin||(draft.ocrState as {vehicleMismatch?:boolean}).vehicleMismatch)return 'none';
  const rows=await db.whatsAppInbound.findMany({where:{bindingId:binding.id,status:'WAITING_BUYER',messageAt:{gt:new Date(Date.now()-evidenceHoldMs)},createdAt:{lte:draft.createdAt}},orderBy:{createdAt:'asc'},take:7});
  if(!rows.length)return 'none';
  const unbound=rows.filter(row=>!(row.payload as {intakeDraftId?:string}).intakeDraftId);
  // A held packet can be offered for one vehicle only, never the next draft.
  for(const row of unbound)await db.whatsAppInbound.updateMany({where:{id:row.id,status:'WAITING_BUYER'},data:{payload:{...(row.payload as Prisma.JsonObject),intakeDraftId:draft.id}}});
  const own=rows.filter(row=>{const target=(row.payload as {intakeDraftId?:string}).intakeDraftId;return !target||target===draft.id;});
  if(!own.length)return 'none';
  const clear=()=>db.whatsAppInbound.updateMany({where:{id:{in:own.map(row=>row.id)},status:'WAITING_BUYER'},data:{status:'DONE',payload:{}}});
  const early=own.length<=6?consolidateBuyerFragments(own.map(row=>(row.payload as {buyerFields?:unknown}).buyerFields)):null;
  if(!early){await clear();return 'ambiguous';}
  const files=draft.files.filter(includedDocument).flatMap(file=>{
    const extraction=file.extraction as {saleIdentityEvidence?:Record<string,string>[]}|null;
    return (extraction?.saleIdentityEvidence||[]).filter(f=>f.registration&&f.vin&&vehicleMatch(fields,f));
  });
  const comparableBuyer=(v:string)=>comparableText(v).replace(/[^a-z0-9]/g,'');
  const expectedNames=[early.buyerLastName+' '+early.buyerFirstName,early.buyerFirstName+' '+early.buyerLastName].map(comparableBuyer);
  const conflicts=[fields,...files].some(source=>['buyerLastName','buyerFirstName','buyerBirthDate'].some(k=>source[k]&&early[k]&&comparableBuyer(source[k])!==comparableBuyer(early[k])));
  if(conflicts){await clear();return 'ambiguous';}
  const nameConfirmed=files.some(file=>buyerNameMatch(file,early)||(file.fullName&&(expectedNames.includes(comparableBuyer(file.fullName))||matchesSaleBuyerFullName(early,file.fullName))));
  const otherFullName=files.some(file=>file.fullName&&!expectedNames.includes(comparableBuyer(file.fullName))&&!matchesSaleBuyerFullName(early,file.fullName));
  if(!explicit&&(!nameConfirmed||otherFullName))return 'awaiting';
  if(early.deliveryAddress)early.deliveryAddress=await normalizePacketAddress(early.deliveryAddress);
  const allowed=z.array(fieldDefinition).parse(draft.service.fields);
  const updates=Object.fromEntries(Object.entries(early).filter(([k])=>!fields[k]&&allowed.some(field=>field.key===k)));
  if(Object.keys(updates).length)await editWhatsAppDraft(draft.id,binding.userId,false,{action:'update',expectedVersion:draft.version,fields:updates});
  await clear();
  return 'applied';
}
async function expireHeldPieces(){
  await db.whatsAppInbound.updateMany({where:{status:'WAITING_BUYER',messageAt:{lt:new Date(Date.now()-evidenceHoldMs)}},data:{status:'IGNORED',payload:{}}});
  const old=await db.whatsAppInbound.findMany({where:{messageAt:{lt:new Date(Date.now()-evidenceHoldMs)},OR:[
    {status:'WAITING_VEHICLE'},{status:'CLEARING_VEHICLE',lockedAt:{lt:new Date(Date.now()-60_000)}},
  ]},select:{id:true,status:true,lockedAt:true,payload:true},take:8});
  for(const row of old){
    const lease=new Date();
    const claim=await db.whatsAppInbound.updateMany({where:{id:row.id,status:row.status,lockedAt:row.lockedAt},data:{status:'CLEARING_VEHICLE',lockedAt:lease}});
    if(!claim.count)continue;
    try{
      const payload=row.payload as unknown as IntakeMedia;
      if(payload.storageKey)await removeFile(payload.storageKey);
      await db.whatsAppInbound.updateMany({where:{id:row.id,status:'CLEARING_VEHICLE',lockedAt:lease},data:{status:'IGNORED',lockedAt:null,payload:{}}});
    }catch{ /* Retry cleanup after the lease expires. */ }
  }
}
async function openDetectedRegistration(binding:WhatsAppBinding,job:WhatsAppInbound){
  return serializable(async tx=>{
    const account=await tx.whatsAppBinding.findFirst({where:{id:binding.id,active:true,userId:binding.userId,
      user:{disabled:false,accessReady:true,pricingVersion:{gte:1}},bot:{enabled:true,archived:false}},select:{id:true}});
    if(!account)return null;
    const existing=await tx.whatsAppDraft.findFirst({where:{bindingId:binding.id,status:{in:['OPEN','SUBMITTING']}}});
    if(existing)return {draft:existing,created:false};
    if(await tx.whatsAppDraft.findUnique({where:{sourceMessageId:job.id},select:{id:true}}))return null;
    if(await tx.whatsAppDraft.count({where:{userId:binding.userId,status:{in:['OPEN','SUBMITTING']}}})>=10)
      throw new HttpError(429,'Trop de brouillons ouverts.');
    const service=await tx.service.findFirst({where:{id:'carte-grise',active:true},select:{id:true}});
    if(!service)return null;
    const draft=await tx.whatsAppDraft.create({data:{bindingId:binding.id,userId:binding.userId,serviceId:service.id,sourceMessageId:job.id,
      ocrState:{webDepositReviewRequired:true,detectedFromWhatsApp:true}}});
    return {draft,created:true};
  });
}
async function handleWhatsAppJob(binding: WhatsAppBinding, job: WhatsAppInbound) {
  const message = job.payload as unknown as IntakeMedia;
  const media=message.type!=='text';
  const rawCaption=message.text?.trim()||'';
  const parsedCaption=media?parseMediaCaptionCommand(rawCaption):{command:whatsappCommand(rawCaption),remainingCaption:rawCaption};
  let caption=parsedCaption.remainingCaption,command=parsedCaption.command;
  let switchedServiceLabel='';
  const reply = (text: string, suffix = 'reply', documentId?: string, quote?:{orderId:string;version:number}) => queueWhatsAppReply(binding, `${job.id}:${suffix}`, text, documentId,quote);
  if (job.id.startsWith('deposit:')) {
    const id = (job.payload as {depositDraftId?:string}).depositDraftId;
    if (!id || !message.storageKey) throw new HttpError(400,'Dépôt web invalide.');
    await attachMessageFile(binding,job,message,id);
    return;
  }
  if(message.resumeDraftId){
    const target=await db.whatsAppDraft.findFirst({where:{id:message.resumeDraftId,bindingId:binding.id,userId:binding.userId,status:'OPEN',serviceId:'carte-grise'},select:{id:true,fields:true}});
    if(!target||!message.heldVehicle||!vehicleMatch(target.fields as DetectedVehicle,message.heldVehicle)){
      if(message.storageKey)await removeFile(message.storageKey).catch(()=>undefined);
      return;
    }
    const result=await attachMessageFile(binding,job,message,target.id);
    await queueMediaReceipt(binding,job.id,result);
    return;
  }
  const reprocessFileId = (job.payload as { reprocessFileId?: string }).reprocessFileId;
  if (reprocessFileId) {
    try { await reprocessWhatsAppFile(binding.id, reprocessFileId, (job.payload as { reprocessRun?: string }).reprocessRun); }
    catch (error) { if (error instanceof HttpError && error.status === 409) return; throw error; }
    const draft = await activeDraft(binding);
    if (draft) {await nextPrompt(draft.id,draft.userId);await queueMediaReceipt(binding, job.id, await fileReceipt(draft.id, 'reread'));}
    return;
  }
  const currentVehicleDraft=await activeDraft(binding);
  if(currentVehicleDraft?.status==='OPEN'&&(currentVehicleDraft.ocrState as {vehicleMismatch?:boolean}).vehicleMismatch){
    if(command?.command==='reprendre'&&!media){
      await serializable(async tx=>{
        const current=await tx.whatsAppDraft.findUniqueOrThrow({where:{id:currentVehicleDraft.id}});
        if(current.status!=='OPEN')throw new HttpError(409,'Ce dossier n’est plus un brouillon.');
        await tx.whatsAppDraft.update({where:{id:current.id},data:{ocrState:{...((current.ocrState||{}) as Prisma.JsonObject),vehicleMismatch:false},version:{increment:1},reviewedVersion:null,reviewSnapshot:Prisma.DbNull}});
      });
    }else if(!command||media||['start','valider','confirmer','confirm_roles','champ','nom','modifier','piece','classer'].includes(command.command)){
      if(message.storageKey)await removeFile(message.storageKey).catch(()=>undefined);
      await reply(`Dossier #${currentVehicleDraft.number} en pause : la dernière pièce ne correspondait pas au véhicule du dossier. Rien n’a été ajouté. /voir pour vérifier · /reprendre uniquement pour continuer ce véhicule.`);
      return;
    }
  }
  if(command?.command==='associer'&&!media){
    const draft=currentVehicleDraft;
    if(!draft||draft.status!=='OPEN'||command.argument.replace(/^#/,'')!==String(draft.number)){
      await reply('Indiquez le numéro exact du dossier, par exemple /associer #1042. /voir pour vérifier la plaque.');return;
    }
    const result=await takeEarlyBuyer(binding,draft.id,true);
    await reply(result==='applied'?`✅ Infos reçues avant les pièces rattachées au dossier #${draft.number}. Vérifiez la fiche avant l’envoi.`+depositLink(draft):
      'Aucune série complète et compatible à rattacher. Vérifiez le dossier avec /voir.');
    return;
  }
  if (command?.command === 'relire') {
    const draft = await activeDraft(binding);
    if (!draft || draft.status !== 'OPEN') throw new HttpError(409, 'Ouvrez un dossier avant de demander sa relecture.');
    await recordSignal({kind:'wa_ocr_retry',ref:'draft:'+draft.id});
    const count = await queueDraftReprocessing(draft.id, binding.id, job.id);
    await reply(count ? '⏳ Relecture de ' + count + ' document' + (count===1?'':'s') + ' en cours.' : 'Envoyez les photos ou PDF du dossier.'); return;
  }

  if (command?.command === 'start') {
    const previous = await db.whatsAppDraft.findUnique({ where: { sourceMessageId: job.id } });
    let draft = previous || await activeDraft(binding);
    const alreadyOpen = !!draft;
    if (draft && draft.serviceId !== command.serviceId) {
      if (command.serviceId && canAutoSwitchDraftProcedure(draft, command.serviceId)) {
        const targetService = await db.service.findFirst({ where: { id: command.serviceId, active: true } });
        if (!targetService) throw new HttpError(404, 'Prestation indisponible.');
        const targetDocs = z.array(documentDefinition).parse(targetService.requiredDocuments);
        const allowedDocKeys = new Set(targetDocs.map(d => d.key));
        const existingFiles = await db.whatsAppFile.findMany({ where: { draftId: draft.id }, orderBy: { createdAt: 'asc' } });
        const fromServiceId = draft.serviceId;
        draft = await serializable(async tx => {
          for (const file of existingFiles) {
            if (!file.fieldKey || file.fieldKey === excludedDocument.key || file.fieldKey === supportingDocument.key || allowedDocKeys.has(file.fieldKey)) continue;
            const remapped = file.detectedKeys.find(k => allowedDocKeys.has(k)) || supportingDocument.key;
            await tx.whatsAppFile.update({ where: { id: file.id }, data: { fieldKey: remapped } });
            if (file.documentId) await tx.document.updateMany({ where: { id: file.documentId, ownerId: binding.userId, orderId: null }, data: { fieldKey: remapped } });
          }
          const currentState = (draft!.ocrState && typeof draft!.ocrState === 'object' ? { ...(draft!.ocrState as Record<string, Prisma.JsonValue>) } : {}) as Record<string, Prisma.JsonValue>;
          delete currentState.geography;
          delete currentState.providerRejections;
          const updated = await tx.whatsAppDraft.update({
            where: { id: draft!.id },
            data: {
              serviceId: targetService.id,
              pendingFieldKey: null,
              pendingDocumentKey: null,
              reviewedVersion: null,
              reviewSnapshot: Prisma.DbNull,
              ocrState: currentState as Prisma.InputJsonValue,
              version: { increment: 1 },
            },
          });
          await tx.auditLog.create({
            data: { actorId: binding.userId, action: 'WHATSAPP_DRAFT_PROCEDURE_SWITCHED', targetId: updated.id, details: { fromServiceId, toServiceId: targetService.id } },
          });
          return updated;
        });
        switchedServiceLabel = whatsappServiceName(targetService.id, targetService.name);
      } else {
        if (message.storageKey) await removeFile(message.storageKey).catch(() => undefined);
        await reply('Un dossier est déjà ouvert.\n/voir pour le reprendre · /annuler pour changer.'); return;
      }
    }
    if (!draft) {
      if (await db.whatsAppDraft.count({ where: { userId: binding.userId, status: { in: ['OPEN', 'SUBMITTING'] } } }) >= 10) throw new HttpError(429, 'Trop de brouillons ouverts.');
      const service = await db.service.findFirst({ where: { id: command.serviceId, active: true } }); if (!service) throw new HttpError(404, 'Prestation indisponible.');
      draft = await db.whatsAppDraft.create({ data: { bindingId: binding.id, userId: binding.userId, serviceId: service.id, sourceMessageId: job.id } });
    }
    if (!media) {
      const link=depositLink(draft);
      if (switchedServiceLabel) {
        await nextPrompt(draft.id, draft.userId);
        await reply(`📁 *Dossier #${draft.number} basculé sur ${switchedServiceLabel}.* Les pièces déjà reçues sont conservées.`+link); return;
      }
      if (alreadyOpen) { await reply((link?`📁 Dossier #${draft.number} repris. Les pièces déjà reçues sont conservées.`:`📁 Dossier #${draft.number} déjà ouvert. Tapez /voir pour le reprendre.`)+link); return; }
      const service = await db.service.findUniqueOrThrow({ where: { id: draft.serviceId } });
      await nextPrompt(draft.id, draft.userId);
      await reply(`📁 *Dossier #${draft.number} · ${whatsappServiceName(service.id,service.name)}*\n${link?'Envoyez les photos ou PDF ici ou via le lien. Komisio les lit automatiquement.':'Envoyez les photos ou PDF du dossier.'}`+link); return;
    }
  } else if (command?.command === 'classer') {
    const draft = await activeDraft(binding); if (!draft || draft.status !== 'OPEN') throw new HttpError(409, 'Ouvrez d’abord un brouillon.');
    const match = command.argument.match(/^(\d{1,2})\s+(.{1,150})$/);
    if (!match) throw new HttpError(400, 'Exemple : /classer 2 identité\n/pieces pour voir vos documents.');
    const view = await getWhatsAppDraft(draft.id, binding.userId), file = view.draft.files[Number(match[1]) - 1];
    if (!file) throw new HttpError(400, 'Numéro de pièce inconnu.');
    const docs = [...z.array(documentDefinition).parse(view.draft.service.requiredDocuments), {key:'supporting_document',label:'Pièce complémentaire'},excludedDocument];
    const definition=whatsappDefinition(match[2],docs);
    if(!definition)throw new HttpError(400,'Type de document inconnu. Consultez /pieces.');
    await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'update', expectedVersion: draft.version, fields: {}, files: [{ id: file.id, fieldKey: definition.key }] });
    await reply(definition.key===excludedDocument.key?'✅ Pièce conservée hors dossier ; elle ne sera pas transmise.\n/voir pour vérifier.':'✅ Document identifié.\n/voir pour vérifier.'); return;
  } else if (command?.command === 'piece') {
    const draft = await activeDraft(binding); if (!draft || draft.status !== 'OPEN') throw new HttpError(409, 'Ouvrez d’abord un dossier avec une commande.');
    const service = await db.service.findUniqueOrThrow({ where: { id: draft.serviceId } }); const docs = z.array(documentDefinition).parse(service.requiredDocuments);
    const definition=whatsappDefinition(command.argument,docs);
    if(!definition)throw new HttpError(400,'Précisez le document, par exemple : /piece carte grise.');
    await db.whatsAppDraft.update({ where: { id: draft.id }, data: { pendingDocumentKey: definition.key } });
    if (!media) { await reply(`Envoyez : ${definition.label}.`); return; }
  } else if (media && command) { await reply('Envoyez la pièce avant de confirmer le dossier. Utilisez /voir pour vérifier son contenu.'); return; }
  if (media) {
    let draft=await activeDraft(binding),preRead:Awaited<ReturnType<typeof analyzeWhatsAppFile>>|undefined;
    let opened=false,provisional=false,stagedMediaKey:string|undefined,heldVehicle:DetectedVehicle|undefined;
    if(!draft&&!command&&message.type!=='video'){
      const service=await db.service.findFirst({where:{id:'carte-grise',active:true}});
      if(service){
        const strongCaption=!!registrationPacket(caption)?.strong;
        if(!strongCaption&&(message.storageKey||message.mediaId)){
          const media=message.storageKey?{bytes:await loadFile(message.storageKey),mimeType:message.mimeType!}:await downloadWhatsAppMedia(message.mediaId!);
          const preliminary=await analyzeWhatsAppFile(null,service,media.bytes,media.mimeType,message.fileName||'',null,undefined,true,isGeminiFirstEligible({}));
          if(preliminary.fields.registration&&preliminary.fields.vin){
            const types=(preliminary.extraction as {documents?:{type?:string}[]}).documents||[];
            provisional=types.length===1&&types[0].type==='provisional_registration';
            if(types.some(d=>d.type==='vehicle_record'||d.type==='purchase_declaration'))
              heldVehicle={registration:preliminary.fields.registration,vin:preliminary.fields.vin};
          }

          // A photo alone is enough only when a reliable vehicle identifier and
          // an actual registration or sale document were recognised.
          if(provisional||(preliminary.detectedKeys.some(k=>k==='registration_certificate'||k==='sale_certificate')&&(preliminary.fields.registration||preliminary.fields.vin))){
            preRead=preliminary;
            if(!message.storageKey){
              stagedMediaKey=await storeFile(media.bytes);
              Object.assign(message,{storageKey:stagedMediaKey,mimeType:media.mimeType,bytes:media.bytes.length});
            }
          }
        }
        if(strongCaption||preRead){
          try{
            const started=await openDetectedRegistration(binding,job);
            draft=started?.draft??null;opened=started?.created??false;
          }catch(error){if(stagedMediaKey)await removeFile(stagedMediaKey).catch(()=>undefined);throw error;}
        }
      }
    }
    if(!draft){
      if(heldVehicle&&message.storageKey&&await db.whatsAppInbound.count({where:{bindingId:binding.id,status:'WAITING_VEHICLE'}})<6){
        await reply('Pièce véhicule reçue. Envoyez la carte grise ou les informations du nouveau titulaire ; je rattacherai la pièce si les références concordent.');
        return {heldVehicle};
      }
      if(message.storageKey)await removeFile(message.storageKey).catch(()=>undefined);
      await reply('Je n’ai pas identifié la démarche avec certitude. Pour un changement de titulaire, envoyez la carte grise ou les pièces avec la légende du nouveau titulaire. Vous pouvez aussi taper /cg.');return;
    }
    if(draft.status!=='OPEN'){if(message.storageKey)await removeFile(message.storageKey).catch(()=>undefined);await reply('Dépôt déjà en cours. Patientez avant d’ajouter une autre pièce.');return;}
    if(opened)await reply(`📁 ${provisional?'CPI WW détecté':'Carte grise détectée'} · dossier #${draft.number}. Vérifiez la fiche avant l’envoi.`+depositLink(draft));
    const hasCaption=!!caption&&(!command||command.command==='start');
    const receipt=await attachMessageFile(binding,job,message,undefined,opened?preRead:undefined,false);
    let intake:Awaited<ReturnType<typeof applyIntakeMessage>>|null=null;
    let captionWarning='';
    if(hasCaption){
      try {
        intake=await applyIntakeMessage(draft.id,binding.userId,caption,false);
      } catch (err) {
        if (err instanceof HttpError && err.status === 400) captionWarning='\n'+err.message;
        else throw err;
      }
    }
    console.info(JSON.stringify({ event: 'whatsapp_media_caption', hasCaption: Boolean(rawCaption), captionDetectedKeys: Object.keys(intake?.fields || {}) }));
    await linkMatchingHeldPieces(binding,draft.id);
    const early=await takeEarlyBuyer(binding,draft.id);
    if(early==='awaiting'&&opened||early==='ambiguous')await recordSignal({kind:early==='awaiting'?'wa_buyer_review':'wa_buyer_conflict',ref:'draft:'+draft.id});
    await nextPrompt(draft.id,binding.userId);
    const check=await getWhatsAppDraft(draft.id,binding.userId);
    const roles=check.ownership.required&&!check.ownership.confirmed
      ?'\n'+ownershipPrompt(check.ownership,check.draft.number,check.draft.version):'';
    const switchPrefix=switchedServiceLabel?`📁 Dossier #${draft.number} basculé sur ${switchedServiceLabel}.\n`:'';
    await queueMediaReceipt(binding,job.id,switchPrefix+receipt+(intake?.count?`\n${intake.count} information${intake.count>1?'s':''} du message enregistrée${intake.count>1?'s':''}.`:'')+captionWarning+
      (intake?.ambiguousNames?'\nVérifiez la séparation nom et prénom sur la fiche.':'')+
      (intake&&'ambiguousRole'in intake?'\nPrécisez « ancien titulaire » ou « nouveau titulaire » devant le nom.':'')+
      (early==='applied'?'\nInfos envoyées avant les pièces rattachées : l’acheteur correspond à la cession.':early==='awaiting'?`\nInfos reçues avant le dossier : vérifiez la plaque, puis /associer #${draft.number} pour les utiliser.`:early==='ambiguous'?'\nLes infos reçues avant les pièces n’ont pas été rattachées. Vérifiez l’identité de l’acheteur.':'')+
      roles);
    return;
  }
  if(command?.command==='modifier'&&/^#?\d+(?:\s|$)/.test(command.argument)&&(command.argument.startsWith('#')||/\s+\S/.test(command.argument)||!await activeDraft(binding))){
    const match=/^#?(\d+)(?:\s+([\s\S]+))?$/.exec(command.argument)!;
    const number=Number(match[1]);if(!Number.isSafeInteger(number)||number<1||number>2147483647)throw new HttpError(400,'Indiquez un numéro de dossier valide.');
    const active=await activeDraft(binding);
    if(active&&(!active.replacesOrderId||!await db.order.findFirst({where:{id:active.replacesOrderId,userId:binding.userId,number}}))){
      await reply(`Le brouillon #${active.number} est ouvert. Terminez-le ou ouvrez le dossier #${number} dans Mes dossiers sur Komisio pour le corriger séparément.`);return;
    }
    const replacement=await prepareWhatsAppCorrection(binding,number);
    const correction=match[2]?await applyIntakeMessage(replacement.id,binding.userId,match[2],false):null;
    const message=correction?.count?'✅ Correction enregistrée.':correction?'Information non reconnue.':'Pièces et informations reprises.';
    await reply(`✏️ Correction du #${number} · brouillon #${replacement.number}
${message}
Tapez modifier pour choisir un champ ou envoyez les corrections avec leurs libellés.
Exemple : Prénoms : Alice Marie
Tapez voir puis valider pour annuler l’ancien dossier (s’il est encore en file chez SIV24) et renvoyer automatiquement la version corrigée.`+depositLink(replacement));return;
  }
  if(command&&!media&&await handleWhatsAppOrderCommand(binding,job,command,reply))return;
  if (!command || ['confirmer', 'champ', 'nom', 'voir', 'reprendre', 'details', 'pieces', 'modifier', 'valider', 'annuler','confirm_roles'].includes(command.command)) {
    let draft = await activeDraft(binding),opened=false;
    if(!draft&&!command&&registrationPacket(caption)?.strong){
      const started=await openDetectedRegistration(binding,job);draft=started?.draft??null;opened=started?.created??false;
    }
    if (!draft) {
      const fragment=!command?buyerFragment(caption):null;
      const pendingBuyer=await db.whatsAppInbound.count({where:{bindingId:binding.id,status:'WAITING_BUYER'}});
      if(fragment&&pendingBuyer<6)return {heldBuyer:fragment};
      if(!command&&pendingBuyer)return;
      if(command?.command==='annuler'&&!command.argument&&pendingBuyer){
        await db.whatsAppInbound.updateMany({where:{bindingId:binding.id,status:'WAITING_BUYER'},data:{status:'IGNORED',payload:{}}});
        await reply('Infos en attente effacées. Aucun dossier n’a été créé.');return;
      }
      await reply('Aucun dossier ouvert.\n/services pour choisir une démarche.'); return;
    }
    if (draft.status === 'SUBMITTING') { await reply('Dépôt en cours. Patientez avant de renvoyer une commande.'); return; }
    if(!command||['voir','reprendre','details','valider','confirmer'].includes(command.command)){
      const service=await db.service.findUniqueOrThrow({where:{id:draft.serviceId}});
      const repair=repairCompositeMessageFields(draft.fields as Record<string,string>,z.array(fieldDefinition).parse(service.fields));
      if(Object.keys(repair).length){await editWhatsAppDraft(draft.id,binding.userId,false,{action:'update',expectedVersion:draft.version,fields:repair,...(repair.holderIdentity===''&&['carte-grise','carte-grise-sans-ct'].includes(draft.serviceId)?{providerValues:{ancienNom:'',civilite:/^madame/i.test((draft.fields as Record<string,string>).holderIdentity||'')?'MME':'M',nouveauType:'PHYSIQUE'}}:{})});draft=await db.whatsAppDraft.findUniqueOrThrow({where:{id:draft.id}});}
    }
    if(command&&['voir','reprendre','details','valider','confirmer','confirm_roles'].includes(command.command)){await enrichWhatsAppVehicle(draft.id);await enrichDraftFromPlate(draft.id);await enrichWhatsAppGeography(draft.id);draft=await db.whatsAppDraft.findUniqueOrThrow({where:{id:draft.id}});}
    let intakeCount=0,intakeAmbiguous=false;

    if(command?.command==='pieces'){
      const view=await getWhatsAppDraft(draft.id,binding.userId);
      const docs=[...z.array(documentDefinition).parse(view.draft.service.requiredDocuments),{key:'supporting_document',label:'Pièce complémentaire'},excludedDocument];
      const lines=['📎 *Documents du dossier*','',...view.draft.files.map((file,index)=>`${index+1}. ${docs.find(d=>d.key===file.fieldKey)?.label||'À identifier'}`)];
      if(!view.draft.files.length)lines.push('Aucun document reçu.');
      const needed=view.missing.filter(label=>label.startsWith('Document'));
      if(needed.length)lines.push('','À fournir :',...needed.slice(0,3).map(label=>'• '+label.replace(/^Document : /,'')));
      lines.push('',view.draft.files.some(f=>!f.fieldKey)?'/classer 2 identité pour identifier une pièce.':'/voir pour reprendre.');
      const text=lines.join('\n');await reply(text.length<=1500?text:'Consultez vos documents dans votre espace Komisio.');return;
    }
    const applyQuickCorrection = async (
      view: Awaited<ReturnType<typeof getWhatsAppDraft>>,
      match: QuickCorrectionMatch,
    ) => {
      const field = match.field;
      const supplierKey = field.supplierKey || null;
      const fieldLabel = whatsappFieldLabel(field.key, field.label);
      if (match.kind === 'select_field') {
        const nextPending = supplierKey ? 'edit:provider:' + supplierKey : 'edit:' + field.key;
        const resetRejections = shouldResetProviderRejectionState(view.draft.ocrState, nextPending);
        await db.whatsAppDraft.update({
          where: { id: draft.id },
          data: {
            pendingFieldKey: nextPending,
            ...(resetRejections ? { ocrState: clearProviderRejectionState(view.draft.ocrState) as Prisma.InputJsonValue } : {}),
          },
        });
        const supplier = supplierKey ? view.provider?.fields.find((f) => f.key === supplierKey) : null;
        await reply(
          supplier
            ? providerFieldPrompt(supplier) + (supplier.required ? '' : ' Tapez effacer pour vider ce champ.')
            : `Indiquez la nouvelle valeur : ${fieldLabel}${field.type === 'date' ? ' (JJ/MM/AAAA)' : ''}.`,
        );
        return;
      }

      const definitions = z.array(fieldDefinition).parse(view.draft.service.fields);
      if (supplierKey && view.provider) {
        const supplierField = view.provider.fields.find((f) => f.key === supplierKey);
        if (!supplierField) throw new HttpError(400, 'Information introuvable. Utilisez /modifier pour choisir.');
        const clear = !supplierField.required && /^effacer$/i.test(match.value.trim());
        let value = clear ? '' : supplierField.type === 'date' ? textDate(match.value) : providerReplyValue(supplierField, match.value);
        if (!clear && !value) {
          throw new HttpError(
            400,
            await recordAndEnrichProviderRejection(draft.id, 'edit:provider:' + supplierKey, view.provider, providerFieldPrompt(supplierField), match.value),
          );
        }
        if (value && /lieunaissancedepartement$/i.test(supplierKey)) value = (await departmentFromInput(value)) || value;
        if (value && (STRICT_SIRET_KEYS as readonly string[]).includes(supplierKey) && /^\d{9}$/.test(normalizeCompanyIdentifier(value))) {
          const resolved = await resolveStrictSiretFields({ [supplierKey]: value });
          if (resolved.failures.length) {
            throw new HttpError(400, await recordAndEnrichProviderRejection(draft.id, 'edit:provider:' + supplierKey, view.provider, sirenResolutionMessage(supplierField.label, resolved.failures[0].reason)));
          }
          value = resolved.values[supplierKey];
        }
        const updated = { ...view.provider.resolvedOverrides, [supplierKey]: value! };
        const checked = preparePresidentSiv({ ...view.draft, fields: view.provider.sourceFields }, updated);
        const invalid = checked.issues.find((issue) => issue.startsWith(supplierField.label + ' :'));
        if (invalid) {
          throw new HttpError(
            400,
            await recordAndEnrichProviderRejection(draft.id, 'edit:provider:' + supplierKey, view.provider, '❌ ' + invalid, match.value),
          );
        }
        const alias = providerCanonicalKey(supplierKey);
        const fields: Record<string, string> = alias && definitions.some((f) => f.key === alias) ? { [alias]: value! } : {};
        await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'update', expectedVersion: view.draft.version, fields, providerValues: { [supplierKey]: value! } });
        await enrichWhatsAppGeography(draft.id);
      } else {
        const def = definitions.find((f) => f.key === field.key);
        if (!def) throw new HttpError(400, 'Information introuvable. Utilisez /modifier pour choisir.');
        await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'update', expectedVersion: view.draft.version, fields: { [def.key]: whatsappFieldValue(def, match.value) } });
      }
      await db.whatsAppDraft.updateMany({ where: { id: draft.id, status: 'OPEN' }, data: { pendingFieldKey: null } });
      const completed = await getWhatsAppDraft(draft.id, binding.userId);
      if (!completed.missing.length && !completed.processing && (!completed.ownership.required || completed.ownership.confirmed)) {
        const summary = await whatsappDraftSummary(draft.id, binding.userId, false, completed);
        await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'review', expectedVersion: completed.draft.version, expectedBillingMode: completed.pricing.directProcessing ? 'DIRECT' : 'PREPAID' });
        await reply(`✅ ${fieldLabel} mis à jour.\n\n${summary}`);
        return;
      }
      const prompt = await nextPrompt(draft.id, binding.userId);
      await reply(`✅ ${fieldLabel} mis à jour.${prompt}`);
    };

    if(command?.command==='modifier'){
      if(!draft.replacesOrderId&&await automaticWhatsAppEnabled())await db.whatsAppDraft.update({where:{id:draft.id},data:{ocrState:{...((draft.ocrState||{}) as Prisma.JsonObject),userEditing:true},version:{increment:1},autoCheckVersion:-1,reviewedVersion:null,reviewSnapshot:Prisma.DbNull}});
      const view=await getWhatsAppDraft(draft.id,binding.userId);
      const fields=draftEditableFields(view);
      if(!command.argument){
        const text=['*Quelle information corriger ?*','',...fields.map((field,index)=>`${index+1}. ${whatsappFieldLabel(field.key,field.label)}`),'','Exemple : /modifier 1 ou modifier plaque AB-123-CD'].join('\n');
        let part='',index=0;
        for(const line of text.split('\n')){
          if(part.length+line.length>1450){await reply(part,'fields-'+index++);part='';}
          part+=(part?'\n':'')+line;
        }
        if(part)await reply(part,'fields-'+index);return;
      }
      const quick=parseQuickSummaryCorrection('modifier '+command.argument,fields);
      if(quick){await applyQuickCorrection(view,quick);return;}
      const field=whatsappDefinition(command.argument,fields);
      if(!field)throw new HttpError(400,'Information introuvable. Utilisez /modifier pour choisir.');
      await applyQuickCorrection(view,{kind:'select_field',field});return;
    }
    if(command?.command==='confirm_roles'){
      if(command.argument!==draft.number+'-'+draft.version){
        const current=await getWhatsAppDraft(draft.id,binding.userId);
        await reply(current.ownership.required?ownershipPrompt(current.ownership,current.draft.number,current.draft.version):'Aucune déclaration à confirmer pour ce dossier.');
        return;
      }
      const confirmed=await editWhatsAppDraft(draft.id,binding.userId,false,{action:'confirm_roles',expectedVersion:draft.version});
      if(!confirmed.missing.length)await editWhatsAppDraft(draft.id,binding.userId,false,{action:'review',expectedVersion:confirmed.draft.version,expectedBillingMode:confirmed.pricing.directProcessing?'DIRECT':'PREPAID'});
      await reply('Ordre des titulaires confirmé. '+(confirmed.missing.length?'Complétez la fiche avant l’envoi.':'Tapez /valider pour envoyer le dossier.'), 'roles');return;
    }
    if (command?.command === 'annuler') { await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'cancel', expectedVersion: draft.version }); await reply('✅ Dossier annulé.'); return; }
    if (command?.command === 'valider'||command?.command==='confirmer') {
      const view=await getWhatsAppDraft(draft.id,binding.userId);
      if(view.ownership.required&&!view.ownership.confirmed){await recordSignal({kind:'wa_submit_blocked',ref:'draft:'+draft.id});await reply(ownershipPrompt(view.ownership,view.draft.number,view.draft.version));return;}
      if(view.missing.length){await recordSignal({kind:'wa_submit_blocked',ref:'draft:'+draft.id});await reply((await whatsappDraftSummary(draft.id,binding.userId))+(await nextPrompt(draft.id,binding.userId)));return;}
      const result = await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'submit', expectedVersion: draft.version }); const order = await db.order.findUniqueOrThrow({ where: { id: result.draft.orderId! } }); await reply(order.requiresQuote?`✅ *Dossier #${order.number} déposé*\nVotre devis sera envoyé après étude.`:await walletReply(order.id,binding.userId)); return; }
    if (command?.command === 'champ') {
      const match = command.argument.match(/^([^=]{1,150})\s*=\s*([\s\S]{0,5000})$/); if (!match) throw new HttpError(400, 'Utilisez /modifier pour choisir une information à corriger.');
      const definition=whatsappDefinition(match[1],z.array(fieldDefinition).parse((await getWhatsAppDraft(draft.id,binding.userId)).draft.service.fields));
      if(!definition)throw new HttpError(400,'Information inconnue. Utilisez /modifier.');
      await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'update', expectedVersion: draft.version, fields: { [definition.key]: whatsappFieldValue(definition,match[2]) } });
    } else if (command?.command === 'nom') await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'update', expectedVersion: draft.version, fields: {}, customerName: command.argument });
    else if (!command && message.text?.trim()) {
      const currentView = await getWhatsAppDraft(draft.id, binding.userId);
      const atSummary = !draft.pendingFieldKey && !currentView.missing.length && !currentView.processing;
      const quick = parseQuickSummaryCorrection(message.text, draftEditableFields(currentView), { allowBareFieldJump: atSummary });
      if (quick) {
        await applyQuickCorrection(currentView, quick);
        return;
      }
      const intake=await applyIntakeMessage(draft.id,binding.userId,message.text);
      if('ignored' in intake&&intake.ignored)return;
      if('ambiguousRole'in intake){await reply('Ce nom est celui de l’ancien ou du nouveau titulaire ? Écrivez « Ancien titulaire : … » ou « Nouveau titulaire : … ».');return;}
      intakeCount=intake.count;intakeAmbiguous=intake.ambiguousNames;
      if('registration'in intake.fields||'vin'in intake.fields)await linkMatchingHeldPieces(binding,draft.id);
      if(opened){await reply(`📁 Carte grise détectée · dossier #${draft.number}. Ajoutez les pièces et vérifiez la fiche avant l’envoi.`+depositLink(draft));return;}

      if(!intakeCount&&!intakeAmbiguous&&!intake.recognised){
        const fallback = await recordAndEnrichProviderRejection(
          draft.id,
          draft.pendingFieldKey,
          currentView.provider,
          'Je n’ai pas pu identifier cette information.\nEnvoyez la valeur demandée ou voir pour reprendre le dossier.',
          message.text,
        );
        await reply(fallback);
        return;
      }

    }
    if (command && ['voir','reprendre','details'].includes(command.command)) {
      const view=await getWhatsAppDraft(draft.id,binding.userId);
      const summary = `${await whatsappDraftSummary(draft.id, binding.userId,command.command==='details',view)}${view.missing.length?await nextPrompt(draft.id,binding.userId):''}`;
      if (summary.length > 3800) throw new HttpError(400, 'Récapitulatif trop long pour WhatsApp. Vérifiez le brouillon dans votre espace sécurisé.');
      if(!view.missing.length&&(!view.ownership.required||view.ownership.confirmed))await editWhatsAppDraft(draft.id, binding.userId, false, { action: 'review', expectedVersion: view.draft.version,expectedBillingMode:view.pricing.directProcessing?'DIRECT':'PREPAID' });
      await db.whatsAppOutbox.updateMany({ where: { bindingId: binding.id, status: 'PENDING', reference: { startsWith: `receipt:${draft.id}:` } }, data: { status: 'CANCELLED' } });
      const heldBuyer=await db.whatsAppInbound.count({where:{bindingId:binding.id,status:'WAITING_BUYER',payload:{path:['intakeDraftId'],equals:draft.id}}});
      await reply(summary+(heldBuyer?`\nInfos en attente : si elles concernent bien ce véhicule, tapez /associer #${draft.number}.`:'')); return;
    }
    if(intakeAmbiguous){await reply(`${intakeCount?`✅ ${intakeCount} information${intakeCount>1?'s':''} enregistrée${intakeCount>1?'s':''}.\n`:''}Précisez seulement le nom et le prénom.\nExemple : Nom : DUPONT · Prénom : ALICE`);return;}
    const prompt = await nextPrompt(draft.id, binding.userId);
    const completed=await getWhatsAppDraft(draft.id,binding.userId);
    if(!completed.missing.length&&!completed.processing&&(!completed.ownership.required||completed.ownership.confirmed)){
      if(!completed.provider?.manualReview&&!draft.replacesOrderId&&await automaticWhatsAppEnabled())return;
      const summary=await whatsappDraftSummary(draft.id,binding.userId,false,completed);
      await editWhatsAppDraft(draft.id,binding.userId,false,{action:'review',expectedVersion:completed.draft.version,expectedBillingMode:completed.pricing.directProcessing?'DIRECT':'PREPAID'});
      await reply(summary);return;
    }
    if(completed.ownership.required&&!completed.ownership.confirmed&&!completed.processing){
      await reply(ownershipPrompt(completed.ownership,draft.number,completed.draft.version)+prompt);return;
    }
    await reply(`✅ Dossier #${draft.number} · Enregistré.${prompt}`); return;
  }
  if(command.command==='services'){await reply(whatsappServiceHelp);return;}
  if(command.command==='choose_vehicle_document'){await reply(whatsappVehicleDocumentChoice);return;}
  if (command.command === 'aide' || command.command === 'help' || command.command === 'guide' || command.command === 'start') { await reply(whatsappAssistance(command,await directProcessingEnabled(),await automaticWhatsAppEnabled())); return; }
  if (command.command === 'solde') { await reply(await walletSummary(binding.userId)); return; }
  if (command.command === 'support') { if (command.argument.length < 3) {await reply('💬 Écrivez support suivi de votre message.\nExemple : support dossier 1042, besoin d’aide.');return;} await serializable(async tx => { const targetId = `whatsapp-support:${job.id}`; if (await tx.auditLog.findFirst({ where: { targetId, action: 'WHATSAPP_SUPPORT' } })) return; await queueAdmins(tx, `💬 Support WhatsApp — compte ${binding.userId}\n${command.argument.slice(0, 2500)}`); await tx.auditLog.create({ data: { actorId: binding.userId, action: 'WHATSAPP_SUPPORT', targetId, details: { text: command.argument.slice(0, 2500) } } }); }); await reply('✅ Votre message a été transmis à l’équipe.'); return; }
  await reply(await automaticWhatsAppEnabled()?whatsappAutomaticHelp:await directProcessingEnabled()?whatsappDirectHelp:whatsappHelp);
}
export async function processWhatsAppJobs(options?: { lane?: 'all' | WhatsAppJobLane; withinOcrQueue?: boolean }) {
  if (!whatsappConfigured()) return { configured: false, processed: 0 };
  const lane = options?.lane ?? 'all';
  const stale = new Date(Date.now() - 5 * 60000);
  await expireHeldPieces();
  await db.whatsAppInbound.updateMany({where:{status:'OCR_READING',lockedAt:{lt:stale}},data:{status:'OCR_REPAIR',lockedAt:null}});
  await db.whatsAppInbound.updateMany({ where: { status: 'PROCESSING', lockedAt: { lt: stale } }, data: { status: 'PENDING', lockedAt: null } });
  await db.whatsAppBinding.updateMany({ where: { processingAt: { lt: stale } }, data: { processingAt: null } });
  // Keep internal rereads outside the chat queue, including during rolling deploys.
  // Select head-of-line jobs per binding so FIFO draft ordering is preserved while
  // fast text messages on other bindings never wait behind heavy media/OCR jobs.
  const rawCandidates = await db.whatsAppInbound.findMany({
    where: {
      OR: [{ status: 'PENDING' }, { status: 'OCR_REPAIR', id: { startsWith: 'ocr-repair:' } }],
      binding: { processingAt: null, bot: { enabled: true } },
    },
    orderBy: [{ messageAt: 'asc' }, { createdAt: 'asc' }],
    take: 60,
  });
  const candidates = selectEligibleWhatsAppJobs(rawCandidates, lane);
  for (const job of candidates) {
    const jobLane = classifyWhatsAppJobLane(job);
    const messageType = classifyWhatsAppMessageType(job);
    // Enforce global concurrency = 1 for heavy media/OCR jobs (512 MiB Render RAM cap).
    if (jobLane === 'ocr') {
      if (!options?.withinOcrQueue && whatsappOcrQueue.stats().active) {
        if (lane === 'ocr') return { configured: true, processed: 0, busy: true };
        continue;
      }
      const activeOcr = await db.whatsAppInbound.count({
        where: {
          OR: [
            { status: 'OCR_READING', lockedAt: { gte: stale } },
            {
              status: 'PROCESSING',
              lockedAt: { gte: stale },
              OR: ['image', 'document', 'video'].map(type => ({ payload: { path: ['type'], equals: type } })),
            },
          ],
        },
      });
      if (activeOcr > 0) {
        if (lane === 'ocr') return { configured: true, processed: 0, busy: true };
        continue;
      }
    }
    const binding = await db.whatsAppBinding.findUnique({ where: { id: job.bindingId }, include: { user: true, bot: true } });
    if (!binding?.active || !binding.bot.enabled || binding.bot.archived || binding.user.disabled || !binding.user.accessReady || (binding.groupId && whatsappTransport() === 'CLOUD' && process.env.WHATSAPP_GROUPS_ENABLED !== 'true') || job.messageAt.getTime() + DAY < Date.now()) { if(job.id.startsWith('deposit:')){
      const key=(job.payload as WhatsAppMessage).storageKey;
      if(key&&!await db.whatsAppFile.findUnique({where:{sourceMessageId:job.id},select:{id:true}}))await removeFile(key).catch(()=>undefined);
    }
    await db.whatsAppInbound.update({ where: { id: job.id }, data: { status: 'IGNORED', payload: {} } }); continue; }
    const lease = new Date();
    const claimed = await db.whatsAppBinding.updateMany({ where: { id: binding.id, processingAt: null, active: true }, data: { processingAt: lease } }); if (!claimed.count) continue;
    const started = Date.now(); let outcome = 'DONE';
    let claimedJob = false;
    const runJob = async () => {
      // Internal OCR repairs never impersonate a chat message or trigger a submission.
      if(job.id.startsWith('ocr-repair:')){
        const {fileId,version}=job.payload as {fileId:string;version:number};
        if(!fileId||!Number.isSafeInteger(version))throw new HttpError(400,'Relecture invalide.');
        await reprocessWhatsAppFile(binding.id,fileId,job.id,version);
        await db.whatsAppInbound.update({where:{id:job.id},data:{status:'DONE',lockedAt:null,error:null,payload:{}}});
        return { repairDone: true as const };
      }
      const result=await handleWhatsAppJob(binding,job);
      if(result?.heldVehicle)await db.whatsAppInbound.update({where:{id:job.id},data:{status:'WAITING_VEHICLE',lockedAt:null,error:null,payload:{...(job.payload as Prisma.JsonObject),heldVehicle:{...result.heldVehicle}}}});
      else if(result?.heldBuyer)await db.whatsAppInbound.update({where:{id:job.id},data:{status:'WAITING_BUYER',lockedAt:null,error:null,payload:{buyerFields:result.heldBuyer}}});
      else await db.whatsAppInbound.update({ where: { id: job.id }, data: { status: 'DONE', lockedAt: null, error: null, payload: {} } });
      return { repairDone: false as const };
    };
    try {
      const claim = await db.whatsAppInbound.updateMany({ where: { id: job.id, status: job.status }, data: { status: job.status==='OCR_REPAIR'?'OCR_READING':'PROCESSING', lockedAt: new Date(), attempts: { increment: 1 } } }); if (!claim.count) continue;
      claimedJob = true;
      const runOutcome = jobLane === 'ocr' && !options?.withinOcrQueue
        ? await whatsappOcrQueue.enqueue(() => runJob())
        : await runJob();
      if (runOutcome.repairDone) return { configured: true, processed: 1 };
    } catch (error) {
      outcome = error instanceof HttpError&&error.status<500?'REJECTED':'FAILED';
      await recordSignal({kind:outcome==='REJECTED'?'wa_rejected':'wa_failed',ref:'binding:'+binding.id,...(error instanceof HttpError?{status:error.status}:{})});
      const message = error instanceof HttpError && error.status < 500 ? error.message : 'Un problème est survenu.\n/voir pour vérifier le dossier · /support pour contacter l’équipe.';
      await db.whatsAppInbound.update({ where: { id: job.id }, data: { status: 'FAILED', lockedAt: null, error: message.slice(0, 500) } });
      if(job.id.startsWith('deposit:')){
        const key=(job.payload as WhatsAppMessage).storageKey;
        if(key&&!await db.whatsAppFile.findUnique({where:{sourceMessageId:job.id},select:{id:true}}))await removeFile(key).catch(()=>undefined);
      }
      if(!job.id.startsWith('ocr-repair:'))await queueWhatsAppReply(binding, `${job.id}:error`, message);
    } finally {
      await db.whatsAppBinding.updateMany({ where: { id: binding.id, processingAt: lease }, data: { processingAt: null } });
      if (claimedJob) {
        const queueDelayMs = Math.max(0, started - job.createdAt.getTime());
        const durationMs = Math.max(0, Date.now() - started);
        const { evaluation } = await recordWhatsAppSlowSignal({ messageType, queueDelayMs, durationMs });
        console.info(JSON.stringify({
          event: 'whatsapp_job',
          lane: jobLane,
          messageType,
          kind: (job.payload as { type?: string }).type || 'unknown',
          outcome,
          queueDelayMs,
          durationMs,
          slow: evaluation.slow,
          ...(evaluation.slow ? { slowCause: evaluation.cause, slowStatus: evaluation.status } : {}),
        }));
      }
    }
    try{await automaticallySubmitWhatsAppDraft((await activeDraft(binding))?.id);}catch{console.error('Automatic WhatsApp submission deferred; dossier preserved.');}
    return { configured: true, processed: 1 };
  }
  if (lane !== 'ocr') {
    try{if(await automaticallySubmitWhatsAppDraft())return {configured:true,processed:1};}catch{console.error('Automatic WhatsApp submission deferred; dossier preserved.');}
  }
  return { configured: true, processed: 0 };
}

export async function processWhatsAppTextJobs() {
  return processWhatsAppJobs({ lane: 'text' });
}

export async function processWhatsAppOcrJobs() {
  if (!whatsappConfigured()) return { configured: false, processed: 0 };
  const attempt = await whatsappOcrQueue.tryRunExclusive(() => processWhatsAppJobs({ lane: 'ocr', withinOcrQueue: true }));
  if (attempt.busy) return { configured: true, processed: 0, busy: true };
  return attempt.result;
}
import {receiptRoute,scheduleVerifiedPilot} from './receipt-route';
export async function processWhatsAppOutbox() {
  if (!whatsappConfigured()) return { configured: false, sent: 0 };
  try{await scheduleVerifiedPilot(db);}catch{console.error('Vérification du pilote différée.');}
  const stale = new Date(Date.now() - 5 * 60000);
  // Surface interrupted sends even when no further message is queued for this group.
  await db.whatsAppOutbox.updateMany({
    where: { status: 'SENDING', binding: { OR: [{ sendingAt: null }, { sendingAt: { lt: stale } }] } },
    data: { status: 'UNKNOWN', error: 'Envoi interrompu : vérifier WhatsApp avant toute relance.' },
  });
  await db.whatsAppBinding.updateMany({ where: { sendingAt: { lt: stale } }, data: { sendingAt: null } });
  await db.whatsAppOutbox.updateMany({ where: { status: 'PENDING', sendBefore: { lte: new Date() } }, data: { status: 'EXPIRED', error: 'Fenêtre de réponse expirée. Le client doit réécrire.' } });
  // Choose conversations before messages: one delayed or busy group must not
  // occupy every candidate slot and starve another reseller's replies.
  const lanes=await db.whatsAppOutbox.groupBy({by:['bindingId'],where:{status:'PENDING',binding:{sendingAt:null,bot:{enabled:true},outbox:{none:{status:'PENDING',nextAttemptAt:{gt:new Date()}}}}},_min:{createdAt:true},orderBy:{_min:{createdAt:'asc'}},take:3});
  const heads=(await Promise.all(lanes.map(lane=>db.whatsAppOutbox.findFirst({where:{bindingId:lane.bindingId,status:'PENDING'},include:{binding:{include:{bot:true,user:{select:{disabled:true,accessReady:true}}}}},orderBy:[{createdAt:'asc'},{id:'asc'}]})))).filter((item):item is NonNullable<typeof item>=>item!==null);
  let sent = 0;
  await Promise.all(heads.map(async item => {
    if (!item.binding.active || item.binding.bot.archived || !item.binding.bot.enabled || item.binding.user.disabled || !item.binding.user.accessReady || (item.binding.groupId && whatsappTransport() === 'CLOUD' && process.env.WHATSAPP_GROUPS_ENABLED !== 'true')) { await db.whatsAppOutbox.update({ where: { id: item.id }, data: { status: 'CANCELLED' } }); return; }
    const lease = new Date();
    const lock = await db.whatsAppBinding.updateMany({ where: { id: item.bindingId, sendingAt: null, active: true, bot: { enabled: true, archived: false }, user: { disabled: false, accessReady: true } }, data: { sendingAt: lease } });
    if (!lock.count) return;
    try {
      // A reclaimed binding lease must never replay an uncertain send after a crash.
      await db.whatsAppOutbox.updateMany({ where: { bindingId: item.bindingId, status: 'SENDING' }, data: { status: 'UNKNOWN', error: 'Envoi interrompu : vérifier WhatsApp avant toute relance.' } });
      // Progress can overtake a coalesced receipt held until the album ends.
      const progress = await db.whatsAppOutbox.findFirst({ where: { bindingId: item.bindingId, status: 'PENDING', reference: { startsWith: 'progress:' } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      const head = progress || await db.whatsAppOutbox.findFirst({ where: { bindingId: item.bindingId, status: 'PENDING' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      if (!head) return;
      if(head.nextAttemptAt&&head.nextAttemptAt.getTime()>Date.now())return;
      if(!head.reference.startsWith('siv24-pdf:')&&head.attempts>=WHATSAPP_MAX_RETRY_ATTEMPTS){await db.whatsAppOutbox.updateMany({where:{id:head.id,status:'PENDING'},data:whatsappQuarantineFailure(head.attempts)});return;}
      if (head.reference.startsWith('receipt:')) {
        const reading = await db.whatsAppInbound.count({ where: { bindingId: item.bindingId, status: { in: ['PENDING', 'PROCESSING'] }, OR: ['image', 'document', 'video'].map(type => ({ payload: { path: ['type'], equals: type } })) } });
        if (reading) return;
        const latest = await db.whatsAppInbound.findFirst({ where: { bindingId: item.bindingId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
        if (latest && Date.now() - latest.createdAt.getTime() < 1200) return;
      }
      if(head.feedbackSubmissionId){
        const context=await db.presidentSivSubmission.findUnique({where:{id:head.feedbackSubmissionId},select:{feedbackState:true,externalStatus:true,order:{select:{status:true,userId:true}}}});
        if(!context||context.order.userId!==item.binding.userId||context.order.status!=='ACTION_REQUIRED'||!isProviderFailure(context.externalStatus)||feedbackState(context.feedbackState).key!==head.feedbackKey){await db.whatsAppOutbox.updateMany({where:{id:head.id,status:'PENDING'},data:{status:'CANCELLED',error:'Ce retour fournisseur a été remplacé ou le dossier a évolué.'}});return;}
      }
      const strict=head.reference.startsWith('siv24-pdf:');
      let expectedDigest:string|undefined;
      if(strict){
        const route=head.documentId?await receiptRoute(db,head.documentId):null;
        expectedDigest=route?.digest;
        if(!route||route.reference!==head.reference||route.binding.id!==item.bindingId||
           route.binding.groupId!==item.binding.groupId||route.binding.botId!==item.binding.botId||
           route.binding.conversation!==item.binding.conversation||route.binding.userId!==item.binding.userId||
           head.attempts!==0||head.sendBefore<=new Date()){
          await db.whatsAppOutbox.updateMany({where:{id:head.id,status:'PENDING'},data:{status:'CANCELLED',error:'Destination ou état non confirmé.'}});
          return;
        }
      }
      const claimed = await db.whatsAppOutbox.updateMany({ where: { id: head.id, status: 'PENDING' }, data: { status: 'SENDING', attempts: { increment: 1 } } }); if (!claimed.count) return;
      try {
        const providerMessageId = await sendWhatsAppText({ expectedDigest, botId: item.binding.botId, id: head.id, phone: item.binding.phone, conversation: item.binding.conversation, groupId: item.binding.groupId, text: head.text, ...(head.documentId ? { documentId: head.documentId, userId: item.binding.userId } : {}) });
        await db.whatsAppOutbox.update({ where: { id: head.id }, data: { status: 'SENT', sentAt: new Date(), providerMessageId, error: null,nextAttemptAt:null } }); sent++;
      } catch(error) { const outcome=strict?{status:'UNKNOWN',nextAttemptAt:null,error:'Résultat incertain, aucune relance automatique.'}:whatsappDeliveryFailure(error,head.attempts+1); await db.whatsAppOutbox.update({ where: { id: head.id }, data: outcome }); const {status}=classifyWhatsAppDeliveryError(error); await recordDeduplicatedSignal({kind:'wa_delivery_failed',ref:'outbox:'+head.id,...(status?{status}:{})}); }
    } finally { await db.whatsAppBinding.updateMany({ where: { id: item.bindingId, sendingAt: lease }, data: { sendingAt: null } }); }
  }));
  return { configured: true, sent };
}
