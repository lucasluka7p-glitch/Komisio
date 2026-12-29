import {compareResubmissionIdentity,extractSubmissionIdentity,identicalResubmissionMessage,MANUAL_OCR_REGISTRATION_MESSAGE} from '../siv24-guardrails';
import {retryFundedOrder} from './funded-correction';
import {correctionSource} from './correction-policy';
import {processProviderCancellation,requestProviderCancellation} from './provider-cancellation';
import {withPendingAutoResubmit,withoutPendingAutoResubmit} from '../correction-resubmission';
import {ownershipPrompt,sameHolder} from '../ownership-review';
import {recordSignal} from './operations-signals';
import {enrichWhatsAppVehicle} from './provider-lookup';
import {draftPlateVinNotice,enrichDraftFromPlate} from './plate-enrichment';
import {prepareWhatsAppProvider,providerAnswers,providerCustomerName} from './whatsapp-provider';
import {clearBuyerFields,clearBuyerAnswers} from '../buyer-evidence';
import {compactProviderReview} from '../whatsapp-review';
import {enrichWhatsAppGeography} from './whatsapp-geography';
import {presidentSivOverrideKeys} from '../presidentsiv';
import { Prisma, type WhatsAppDraft } from '@prisma/client';
import { z } from 'zod';
import { db, serializable } from './db';
import { classifyAndPersistOrderInTx } from './order-error-cause';
import { HttpError } from './http';
import { createOrder, orderInput, orderBaseInput } from './orders';
import { fieldDefinition, documentDefinition } from './validation';
import { resolvePrice, type PriceRule } from '../pricing';
import {automaticWhatsAppEnabled, directProcessingEnabled } from './workflow';
import { usesStructuredCustomer, euro } from '../catalog';
import { documentMatches, documentMimeAccepted, supportingDocument,excludedDocument,includedDocument } from '../document-matching';
import {rebuildOcrSuggestions,type OcrState} from '../document-prefill';
import { whatsappFieldLabel, whatsappServiceName, whatsappText } from '../whatsapp';
import { clearProviderRejectionState } from '../whatsapp-draft-ux';

export const whatsappDraftInclude = { service: true, files: { orderBy: { createdAt: 'asc' as const } }, user: { select: { firstName: true, login: true } } } satisfies Prisma.WhatsAppDraftInclude;
export const draftAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('update'), pause:z.boolean().optional(), expectedVersion: z.number().int().min(0), fields: z.record(z.string().max(5000)), replaceBuyer:z.boolean().optional(),providerValues:z.record(z.string().max(5000)).optional(), customerName: z.string().trim().max(150).optional(), files: z.array(z.object({ id: z.string().min(1).max(100), fieldKey: z.string().max(100).nullable() }).strict()).max(30).optional() }).strict(),
  z.object({action:z.literal('provider'),expectedVersion:z.number().int().min(0),values:z.record(z.string().max(5000))}).strict(),
  z.object({action:z.literal('geography'),expectedVersion:z.number().int().min(0)}).strict(),
  z.object({ action: z.literal('confirm_roles'), expectedVersion:z.number().int().min(0) }).strict(),
  z.object({ action: z.literal('review'), confirmOwnership:z.boolean().optional(), confirmManualOcr:z.boolean().optional(), expectedVersion: z.number().int().min(0),expectedBillingMode:z.enum(['DIRECT','PREPAID']).optional() }).strict(),
  z.object({ action: z.literal('submit'), expectedVersion: z.number().int().min(0) }).strict(),
  z.object({ action: z.literal('cancel'), expectedVersion: z.number().int().min(0) }).strict(),
]);
export type WhatsAppReview = { expectedPriceCents: number; expectedRequiresQuote: boolean; expectedPricingVersion: number; expectedServiceUpdatedAt: string;expectedBillingMode?:'PREPAID'|'DIRECT' };
export async function getWhatsAppDraft(id: string, userId?: string) {
  const draft = await db.whatsAppDraft.findFirst({ where: { id, ...(userId ? { userId } : {}) }, include: whatsappDraftInclude });
  if (!draft) throw new HttpError(404, 'Brouillon introuvable.');
  const [user, rule] = await Promise.all([db.user.findUniqueOrThrow({ where: { id: draft.userId } }), db.clientServicePrice.findUnique({ where: { userId_serviceId: { userId: draft.userId, serviceId: draft.serviceId } } })]);
  const directProcessing=await directProcessingEnabled();
  const resolved = resolvePrice(draft.service, user, rule as PriceRule | null);
  const fundedOrderNumber=(draft.ocrState as {fundedOrderNumber?:number}).fundedOrderNumber;
  const pricing={...resolved,fundedOrderNumber,...(directProcessing?{priceCents:0,requiresQuote:false}:{}),directProcessing};
  const fields = z.array(fieldDefinition).parse(draft.service.fields);
  const definitions = z.array(documentDefinition).parse(draft.service.requiredDocuments);
  const values = draft.fields as Record<string, string>;
  const provider=await prepareWhatsAppProvider(db,draft);
  const ownershipRequired=['carte-grise','carte-grise-sans-ct'].includes(draft.serviceId)&&draft.files.some(file=>
    includedDocument(file)&&(file.extraction as {documents?:{type?:string}[]})?.documents?.some(doc=>doc.type==='purchase_declaration'));
  const person=Object.fromEntries((provider?.fields||[]).map(field=>[field.key,field.value]));
  const former=person.ancienNom||values.holderIdentity||'';
  const next=person.raisonSociale||[person.prenoms||values.buyerFirstName,person.nomNaissance||values.buyerLastName].filter(Boolean).join(' ');
  const co=person.cotiRaisonSociale||[person.cotiPrenoms,person.cotiNomNaissance].filter(Boolean).join(' ');
  const ownership={required:ownershipRequired,confirmed:(draft.ocrState as {ownershipReviewVersion?:number}).ownershipReviewVersion===draft.version,former,next,co,registeredHolder:provider?.registeredHolder||values.holderIdentity||'',professional:provider?.purchaseProfessional?.name||''};

  const missing = provider?[]:fields.filter(field => field.required && !values[field.key]?.trim()).map(field => whatsappFieldLabel(field.key,field.label));
  if((draft.ocrState as {vehicleMismatch?:boolean}).vehicleMismatch)missing.unshift('Une pièce concernait un autre véhicule. Vérifiez le dossier puis tapez /reprendre sur WhatsApp pour continuer ce dossier.');
  if(draft.replacesOrderId&&draft.status==='OPEN'){
    try{await correctionSource(db,draft.replacesOrderId,draft.userId);}
    catch(error){if(error instanceof HttpError)missing.push(error.message);else throw error;}
    if(!(draft.ocrState as {correctionReady?:boolean}).correctionReady)missing.push('Modifiez au moins une information ou une pièce avant le renvoi.');
  }
  const processing = await db.whatsAppInbound.count({ where: { bindingId: draft.bindingId, status: { in: ['PENDING', 'PROCESSING'] }, OR: ['image', 'document', 'video'].map(type => ({ payload: { path: ['type'], equals: type } })) } });
  if (processing) missing.unshift(`Lecture automatique en cours : ${processing} pièce(s).`);
  if (!provider && !usesStructuredCustomer(draft.serviceId) && draft.customerName.trim().length < 2) missing.push('Nom du client final');
  for (const definition of definitions) if (definition.required && !draft.files.some(file => documentMatches(definition, file))) missing.push(`Document : ${definition.label}`);
  draft.files.forEach((file,index)=>{if(!file.fieldKey)missing.push(`Document ${index+1} à identifier`);});
  if (!draft.service.active) missing.push('Prestation désactivée par l’administrateur');
  if(await automaticWhatsAppEnabled()&&(draft.ocrState as {userEditing?:boolean}).userEditing)missing.push('Correction en cours : envoyez la valeur à remplacer.');
  if(await automaticWhatsAppEnabled()&&(draft.ocrState as {conflicts?:string[]}).conflicts?.length)missing.push('Des informations contradictoires restent à préciser.');
  if(provider){for(const key of provider.missing)missing.push(provider.fields.find(f=>f.key===key)?.label||key);missing.push(...provider.issues);}
  const plateVinNotice=await draftPlateVinNotice(draft);
  if(plateVinNotice&&provider){
    provider.manualReview=provider.manualReview?provider.manualReview+'\n'+plateVinNotice.message:plateVinNotice.message;
    (provider as {criticalReadingConfirmationRequired?:boolean}).criticalReadingConfirmationRequired=true;
  }
  return { plateVinNotice,provider,ownership,draft: { ...draft, files: draft.files.map(({ storageKey: _storage, sha256: _fingerprint, extraction: _extraction, ...file }) => file) }, pricing, missing, processing };
}
function assertEditable(draft: WhatsAppDraft, expectedVersion: number) {
  if (draft.status !== 'OPEN') throw new HttpError(409, 'Ce brouillon ne peut plus être modifié.');
  if (draft.version !== expectedVersion) throw new HttpError(409, 'Le brouillon a changé. Actualisez le récapitulatif.');
}
export async function editWhatsAppDraft(id: string, actorId: string, admin: boolean, action: z.infer<typeof draftAction>, viaDossierLink = false) {
  const view = await getWhatsAppDraft(id, admin ? undefined : actorId);
  if (action.action === 'submit') return submitWhatsAppDraft(view.draft.id, action.expectedVersion, actorId, admin, false, viaDossierLink);
  if(action.action==='geography'){assertEditable(view.draft,action.expectedVersion);await enrichWhatsAppVehicle(id);await enrichDraftFromPlate(id);await enrichWhatsAppGeography(id,actorId);return getWhatsAppDraft(id,admin?undefined:actorId);}
  const previousAnswers=providerAnswers(view.draft.ocrState);
  const oldFields=view.draft.fields as Record<string,string>;
  const changed=(old:Record<string,string>,now:Record<string,string>)=>Object.entries(now).some(([k,v])=>!!old[k]&&old[k].trim().toLowerCase()!==v.trim().toLowerCase());
  const corrected=action.action==='provider'?changed(previousAnswers,action.values):action.action==='update'?
    changed(oldFields,action.fields)||changed(previousAnswers,action.providerValues||{}):false;
  await serializable(async tx => {
    const draft = await tx.whatsAppDraft.findUniqueOrThrow({ where: { id } }); assertEditable(draft, action.expectedVersion);
    if(draft.replacesOrderId&&action.action!=='cancel'){
      await correctionSource(tx,draft.replacesOrderId,draft.userId);
      if(action.action==='review'&&view.missing.length)throw new HttpError(409,view.missing.join(' · '));
    }
    if(view.ownership.required&&(action.action==='confirm_roles'||action.action==='review')&&sameHolder(view.ownership.former,view.ownership.next))
      throw new HttpError(409,'Les deux titulaires semblent identiques. Vérifiez les noms avant de confirmer.');
    if(action.action==='provider'){
      const allowed=presidentSivOverrideKeys(draft.serviceId);if(Object.keys(action.values).some(k=>!allowed.includes(k)))throw new HttpError(400,'Champ fournisseur inconnu.');
      const state=clearProviderRejectionState(draft.ocrState) as Prisma.JsonObject;await tx.whatsAppDraft.update({where:{id},data:{ocrState:{...state,providerAnswers:{...providerAnswers(state),...action.values},...(draft.replacesOrderId&&Object.keys(action.values).some(k=>action.values[k]!==previousAnswers[k])?{correctionReady:true}:{}),...(action.values.prenoms!==undefined?{givenNamesEdited:true}:{}),userEditing:false},version:{increment:1},reviewedVersion:null,reviewSnapshot:Prisma.DbNull}});
    }else if(action.action==='confirm_roles'){
      if(view.processing)throw new HttpError(409,'Attendez la fin de la lecture des pièces pour confirmer les rôles.');
      if(!view.ownership.required||!view.ownership.former||!view.ownership.next)throw new HttpError(400,'Renseignez l’ancien et le nouveau titulaire avant de confirmer l’ordre.');
      await tx.whatsAppDraft.update({where:{id},data:{ocrState:{...((draft.ocrState||{}) as Prisma.JsonObject),ownershipReviewVersion:draft.version}}});
    }else if (action.action === 'review') {
      if (view.processing) throw new HttpError(409, 'Lecture des pièces en cours. Patientez avant de contrôler le récapitulatif.');
      if(view.ownership.required&&!view.ownership.confirmed&&!(action.confirmOwnership&&view.ownership.former&&view.ownership.next))
        throw new HttpError(409,'Confirmez quelle personne est l’ancien titulaire et laquelle est le nouveau.');
      const provider=await prepareWhatsAppProvider(tx,draft);
      if(provider&&(provider.missing.length||provider.issues.length))throw new HttpError(409,'Complétez les informations demandées avant de vérifier le dossier.');
      const user = await tx.user.findUniqueOrThrow({ where: { id: draft.userId } }); const service = await tx.service.findUniqueOrThrow({ where: { id: draft.serviceId } }); const rule = await tx.clientServicePrice.findUnique({ where: { userId_serviceId: { userId: draft.userId, serviceId: draft.serviceId } } });
      const direct=await directProcessingEnabled(tx),resolved=resolvePrice(service, user, rule as PriceRule | null),pricing=direct?{...resolved,priceCents:0,requiresQuote:false}:resolved;
      if(action.expectedBillingMode&&action.expectedBillingMode!==(direct?'DIRECT':'PREPAID'))throw new HttpError(409,'Le mode de traitement a changé. Consultez à nouveau le récapitulatif.');
      const snapshot: WhatsAppReview = { expectedPriceCents: pricing.priceCents, expectedRequiresQuote: pricing.requiresQuote, expectedPricingVersion: user.pricingVersion, expectedServiceUpdatedAt: service.updatedAt.toISOString(),expectedBillingMode:direct?'DIRECT':'PREPAID' };
      const nextOcrState={...((draft.ocrState||{}) as Prisma.JsonObject),...(view.ownership.required&&action.confirmOwnership?{ownershipReviewVersion:draft.version}:{}),...(action.confirmManualOcr?{ocrManualConfirmedVersion:draft.version}:{})};
      await tx.whatsAppDraft.update({ where: { id }, data: { reviewedVersion: draft.version, reviewSnapshot: snapshot,...((view.ownership.required&&action.confirmOwnership)||action.confirmManualOcr?{ocrState:nextOcrState}:{}) } });
    } else if (action.action === 'cancel') {
      await tx.whatsAppDraft.update({ where: { id }, data: { status: 'CANCELLED', version: { increment: 1 }, reviewedVersion: null, reviewSnapshot: Prisma.DbNull } });
    } else {
      const allowed = z.array(fieldDefinition).parse(view.draft.service.fields);
      if (Object.keys(action.fields).some(key => !allowed.some(field => field.key === key))) throw new HttpError(400, 'Champ de formulaire inconnu.');
      if(action.providerValues&&(!view.provider||Object.keys(action.providerValues).some(k=>!presidentSivOverrideKeys(draft.serviceId).includes(k))))throw new HttpError(400,'Champ fournisseur inconnu.');
      const definitions = [...z.array(documentDefinition).parse(view.draft.service.requiredDocuments), supportingDocument,excludedDocument];
      let filesChanged=false;
      if (action.files) {
        if (new Set(action.files.map(file => file.id)).size !== action.files.length) throw new HttpError(400, 'Pièce dupliquée.');
        for (const file of action.files) {
          const stored = await tx.whatsAppFile.findFirst({ where: { id: file.id, draftId: id } });
          if (!stored) throw new HttpError(404, 'Pièce introuvable.');
          const definition = definitions.find(def => def.key === file.fieldKey);
          if (file.fieldKey && (!definition || definition.key!==excludedDocument.key&&!documentMimeAccepted(definition.type, stored.mimeType))) throw new HttpError(400, 'Classement ou format de pièce invalide.');
          if(file.fieldKey!==stored.fieldKey)filesChanged=true;
          const detectedKeys = file.fieldKey === stored.fieldKey ? stored.detectedKeys : file.fieldKey ? [file.fieldKey] : [];
          if (stored.documentId && file.fieldKey) await tx.document.updateMany({ where: { id: stored.documentId, ownerId: draft.userId, orderId: null }, data: { fieldKey: file.fieldKey, detectedKeys } });
          await tx.whatsAppFile.update({ where: { id: file.id }, data: { fieldKey: file.fieldKey, detectedKeys } });
        }
      }
      const rebuilt=filesChanged?rebuildOcrSuggestions(draft.fields as Record<string,string>,draft.ocrState as OcrState,await tx.whatsAppFile.findMany({where:{draftId:id},orderBy:{createdAt:'asc'},select:{fieldKey:true,extraction:true}})):null;
      const baseFields=rebuilt?.fields||draft.fields as Record<string,string>;
      const state = {...(rebuilt?.state||draft.ocrState||{}) as Record<string,Prisma.JsonValue>} as { givenNamesEdited?:boolean; automatic?: Record<string, string>; conflicts?: string[]; priorities?: Record<string, number>;geography?:unknown;providerAnswers?:Record<string,string> };
      if(action.replaceBuyer){delete state.givenNamesEdited;delete state.geography;state.providerAnswers=clearBuyerAnswers(providerAnswers(state));state.automatic=clearBuyerFields(state.automatic||{});state.priorities=Object.fromEntries(Object.entries(state.priorities||{}).filter(([k])=>!/^buyer|^deliveryAddress$/.test(k)));}
      if(action.providerValues?.prenoms!==undefined){
        // The bot also prompts for missing names during initial intake.
        const existingNames=view.provider?.fields.find(field=>field.key==='prenoms')?.value;
        if(!action.replaceBuyer&&existingNames&&(draft.replacesOrderId||draft.pendingFieldKey==='edit:provider:prenoms'))state.givenNamesEdited=true;
      }
      const displayed=Object.fromEntries((view.provider?.fields||[]).map(field=>[field.key,field.value]));
      const correctedDraft=draft.replacesOrderId&&(filesChanged||
        action.customerName!==undefined&&action.customerName!==draft.customerName||
        Object.entries(action.fields).some(([k,v])=>v!==(oldFields[k]||''))||
        Object.entries(action.providerValues||{}).some(([k,v])=>v!==(displayed[k]||'')));
      const automatic = { ...state.automatic }; for (const key of Object.keys(action.fields)) delete automatic[key];
      const conflicts = (state.conflicts || []).filter(key => !(key in action.fields));
      const priorities = { ...state.priorities }; for (const key of Object.keys(action.fields)) delete priorities[key];
      await tx.whatsAppDraft.update({ where: { id }, data: { fields: { ...(action.replaceBuyer?clearBuyerFields(baseFields):baseFields), ...action.fields }, ocrState: { ...(Object.keys(action.fields).length||Object.keys(action.providerValues||{}).length?clearProviderRejectionState(state):state), automatic, priorities, conflicts,...(correctedDraft?{correctionReady:true}:{}),...(action.pause?{webDepositReviewRequired:true}:{}),...(Object.keys(action.fields).length||Object.keys(action.providerValues||{}).length?{userEditing:false}:{}),...(action.providerValues?{providerAnswers:{...providerAnswers(state),...action.providerValues}}:{}) } as Prisma.InputJsonValue, ...(action.customerName !== undefined ? { customerName: action.customerName } : {}), version: { increment: 1 }, reviewedVersion: null, reviewSnapshot: Prisma.DbNull } });
    }
    await tx.auditLog.create({ data: { actorId, action: `WHATSAPP_DRAFT_${action.action.toUpperCase()}`, targetId: id, details: { version: draft.version, ...(viaDossierLink?{access:"DOSSIER_LINK"}:{}) } } });
  });
  if(corrected)await recordSignal({kind:'draft_corrected',ref:'draft:'+id});
  // Recherche plaque : seulement pour une modification du dossier (jamais pour une simple consultation de liste).
  if(action.action==='update'||action.action==='provider')await enrichDraftFromPlate(id);
  return getWhatsAppDraft(id, admin ? undefined : actorId);
}
export async function submitWhatsAppDraft(id: string, version: number, actorId: string, admin = false, automatic = false, viaDossierLink = false) {
  if(automatic&&!await automaticWhatsAppEnabled())throw new HttpError(409,'Le dépôt automatique a été désactivé. Le dossier est conservé.');
  const view = await getWhatsAppDraft(id, admin ? undefined : actorId);
  if(view.draft.status==='SUBMITTED'&&view.draft.orderId&&view.pricing.fundedOrderNumber)return {...view,orderId:view.draft.orderId};
  const prior = await db.order.findUnique({ where: { userId_idempotencyKey: { userId: view.draft.userId, idempotencyKey: view.draft.submitKey } } });
  if (prior) { await db.whatsAppDraft.update({ where: { id }, data: { status: 'SUBMITTED', orderId: prior.id } }); return { ...(await getWhatsAppDraft(id, admin ? undefined : actorId)), orderId: prior.id }; }
  if (view.draft.status === 'SUBMITTING' && view.draft.updatedAt.getTime() < Date.now() - 5 * 60000) await db.whatsAppDraft.updateMany({ where: { id, status: 'SUBMITTING', version }, data: { status: 'OPEN' } });
  const current = await db.whatsAppDraft.findUniqueOrThrow({ where: { id } });
  assertEditable(current, version);
  if(view.provider?.ocrManualConfirmationRequired)throw new HttpError(409,view.provider.manualReview||MANUAL_OCR_REGISTRATION_MESSAGE);
  if(automatic&&view.provider?.manualReview)throw new HttpError(409,view.provider.manualReview);
  if(automatic&&view.plateVinNotice&&!view.plateVinNotice.confirmed)throw new HttpError(409,view.plateVinNotice.message);
  if (view.draft.reviewedVersion !== version || !view.draft.reviewSnapshot) throw new HttpError(409, 'Consultez /voir puis confirmez /valider après avoir vérifié chaque donnée.');
  if(view.ownership.required&&!view.ownership.confirmed)throw new HttpError(409,'Confirmez l’ordre des titulaires avant l’envoi.');
  if (view.missing.length) throw new HttpError(400, `À compléter : ${view.missing.join(' ; ')}`);
  if(view.provider&&!current.replacesOrderId){
    const candidateIdentity=extractSubmissionIdentity({payload:view.provider.payload,sourceFields:view.provider.sourceFields,overrides:view.provider.resolvedOverrides});
    if(candidateIdentity.plate||candidateIdentity.vin){
      const priorRefused=await db.presidentSivSubmission.findMany({
        where:{externalStatus:{in:['REFUSED','FAILED']},order:{userId:current.userId,serviceId:current.serviceId}},
        orderBy:{createdAt:'desc'},take:50,
        select:{payload:true,sourceFields:true,overrides:true,order:{select:{number:true}}},
      });
      for(const prev of priorRefused){
        const cmp=compareResubmissionIdentity(candidateIdentity,extractSubmissionIdentity(prev));
        if(cmp.identical){
          await recordSignal({kind:'provider_resubmission_blocked',ref:'draft:'+id});
          throw new HttpError(409,identicalResubmissionMessage(prev.order.number,cmp.matched));
        }
      }
    }
  }
  let replacementState:string|null=null;
  let nextOcrState:Prisma.JsonObject={...((current.ocrState||{}) as Prisma.JsonObject)};
  if(current.replacesOrderId){
    if(automatic)throw new HttpError(409,'Confirmez le renvoi après vérification.');
    const owner=await db.user.findUniqueOrThrow({where:{id:current.userId},select:{disabled:true,accessReady:true}});
    if(owner.disabled||!owner.accessReady)throw new HttpError(403,'Accès client indisponible. Le compte client doit être actif avant le renvoi.');
    const source=await correctionSource(db,current.replacesOrderId,current.userId);
    replacementState=source.state;
    if(replacementState==='pending'){
      const armedState=withPendingAutoResubmit(nextOcrState,{
        version,
        actorId,
        admin,
        viaDossierLink,
        requestedAt:new Date().toISOString(),
      }) as Prisma.JsonObject;
      const armed=await db.whatsAppDraft.updateMany({
        where:{id,status:'OPEN',version,reviewedVersion:version},
        data:{ocrState:armedState},
      });
      if(!armed.count)throw new HttpError(409,'Le brouillon a changé. Actualisez le récapitulatif.');
      nextOcrState=armedState;
      let cancellation:Awaited<ReturnType<typeof requestProviderCancellation>>;
      try{
        cancellation=await requestProviderCancellation(current.replacesOrderId,current.userId,actorId,{allowPrepaidReserved:true});
      }catch(error){
        // Retrait impossible (règlement à vérifier, dossier terminé…) : aucune intention de renvoi automatique ne doit rester armée.
        await db.whatsAppDraft.updateMany({where:{id,status:'OPEN',version},data:{ocrState:withoutPendingAutoResubmit(nextOcrState) as Prisma.InputJsonValue}});
        throw error;
      }
      let finalStatus=cancellation.status;
      let finalText=cancellation.text;
      if(finalStatus==='PENDING'){
        const step=await processProviderCancellation({orderId:current.replacesOrderId,skipAutoResubmit:true});
        if(step.status==='CONFIRMED')finalStatus='CONFIRMED';
        else if(step.status==='REFUSED'){finalStatus='REFUSED';finalText=step.error||'Annulation refusée par le fournisseur.';}
        else if(step.status&&step.status!=='IDLE'){finalStatus=step.status;if(step.error)finalText=step.error;}
      }
      if(finalStatus==='CONFIRMED'){
        replacementState=(await correctionSource(db,current.replacesOrderId,current.userId)).state;
      }else if(finalStatus==='REFUSED'){
        await db.whatsAppDraft.updateMany({
          where:{id,status:'OPEN',version},
          data:{ocrState:withoutPendingAutoResubmit(nextOcrState) as Prisma.InputJsonValue},
        });
        throw new HttpError(409,finalText+' Aucun dossier de remplacement n’a été envoyé.');
      }else{
        throw new HttpError(409,finalText+' Aucun second dossier n’a encore été envoyé ; dès confirmation du retrait par SIV24, la version corrigée sera renvoyée automatiquement.');
      }
    }
  }
  // P1 : « valider » après affichage du récapitulatif vaut confirmation explicite des lectures VIN / C.1 signalées.
  if(!automatic&&((view.provider as {criticalReadingConfirmationRequired?:boolean}|null)?.criticalReadingConfirmationRequired||(view.plateVinNotice&&!view.plateVinNotice.confirmed))){
    nextOcrState={...nextOcrState,criticalConflictsConfirmedVersion:version};
    await db.whatsAppDraft.updateMany({where:{id,status:'OPEN',version},data:{ocrState:nextOcrState}});
  }
  const claimed = await db.whatsAppDraft.updateMany({ where: { id, status: 'OPEN', version, reviewedVersion: version }, data: { status: 'SUBMITTING' } });
  if (!claimed.count) throw new HttpError(409, 'Dépôt déjà en cours. Consultez son état avant de réessayer.');
  try {
    if(current.replacesOrderId&&view.pricing.fundedOrderNumber&&replacementState==='replaceable'){
      const orderId=await serializable(tx=>retryFundedOrder(tx,id,version));
      return {...await getWhatsAppDraft(id,admin?undefined:actorId),orderId};
    }
    const documents = await serializable(async tx => {
      const files = await tx.whatsAppFile.findMany({ where: { draftId: id } });
      const ids: string[] = [];
      for (const file of files.filter(includedDocument)) {
        if (!file.fieldKey) continue;
        if (file.documentId) { ids.push(file.documentId); continue; }
        const document = await tx.document.create({ data: { ownerId: view.draft.userId, serviceId: view.draft.serviceId, fieldKey: file.fieldKey, detectedKeys: file.detectedKeys, kind: 'ATTACHMENT', fileName: file.fileName, mimeType: file.mimeType, bytes: file.bytes, storageKey: file.storageKey } });
        await tx.whatsAppFile.update({ where: { id: file.id }, data: { documentId: document.id } }); ids.push(document.id);
      }
      return ids;
    });
    const raw={ serviceId: view.draft.serviceId, customerName: view.draft.customerName || undefined, fields: view.draft.fields, documentIds: documents, paymentMethod: 'WALLET', idempotencyKey: view.draft.submitKey, ...(view.draft.reviewSnapshot as WhatsAppReview), ...(viaDossierLink?{expectedBillingMode:"DIRECT" as const}:{}) };
    // Only this internal channel may use the verified supplier contract. Public
    // site requests still go through orderInput's ordinary service validation.
    const input=view.provider?{...orderBaseInput.parse(raw),customerName:providerCustomerName(view.provider,view.draft.number)}:orderInput.parse(raw);
    const order = await createOrder(view.draft.userId, input, { whatsappBindingId: view.draft.bindingId, draftId:view.draft.id,automatic,
      adminCorrectionActorId:admin && current.replacesOrderId && !viaDossierLink && !automatic ? actorId : undefined });
    await serializable(async (tx) => {
      await tx.whatsAppDraft.update({ where: { id }, data: { status: 'SUBMITTED', orderId: order.id, ocrState: withoutPendingAutoResubmit(nextOcrState) as Prisma.InputJsonValue } });
      await classifyAndPersistOrderInTx(tx, order.id);
    });
    return { ...(await getWhatsAppDraft(id, admin ? undefined : actorId)), orderId: order.id };
  } catch (error) {
    await db.whatsAppDraft.updateMany({ where: { id, status: 'SUBMITTING' }, data: { status: 'OPEN', reviewedVersion: null, reviewSnapshot: Prisma.DbNull } }); throw error;
  }
}
export async function whatsappDraftSummary(id: string, userId: string, details = false, snapshot?:Awaited<ReturnType<typeof getWhatsAppDraft>>) {
  const view = snapshot||await getWhatsAppDraft(id, userId); const draft = view.draft;
  const definitions = z.array(fieldDefinition).parse(draft.service.fields);
  const values = draft.fields as Record<string, string>;
  const count=draft.files.filter(includedDocument).length;
  const lines = [`📋 *Dossier #${draft.number} · ${whatsappServiceName(draft.serviceId,draft.service.name)}*`,`${count} document${count===1?'':'s'} · ${view.pricing.fundedOrderNumber?'Règlement conservé':view.pricing.directProcessing?'Traitement direct':view.pricing.requiresQuote?'Sur devis':euro(view.pricing.priceCents)}`,''];
  if(view.processing)return lines.concat('⏳ Lecture en cours. Le récapitulatif arrive dès la fin.').join('\n');
  if(view.provider?.manualReview)lines.push(view.provider.manualReview);
  if(view.plateVinNotice&&!view.provider)lines.push(view.plateVinNotice.message);
  if(view.ownership.required&&!view.ownership.confirmed)
    lines.push(ownershipPrompt(view.ownership,draft.number,draft.version),'');
  if((draft.ocrState as {vehicleMismatch?:boolean}).vehicleMismatch)lines.push('⚠️ Pièce d’un autre véhicule refusée. Vérifiez la plaque. /reprendre pour continuer ce dossier.');
  if(view.missing.length&&!details){
    if(view.provider){
      lines.push(...compactProviderReview(view.provider.fields).map(whatsappText));
      lines.push('', ...(draft.replacesOrderId?view.missing.slice(0,3):[]),'Compléments nécessaires · détails pour tout voir.');
    }
    else{lines.push('*À compléter*',...view.missing.slice(0,3).map(label=>'• '+label));
    if(view.missing.length>3)lines.push(`+ ${view.missing.length-3} autre${view.missing.length-3===1?'':'s'} élément${view.missing.length-3===1?'':'s'} · /details`);}
  }else{
    if(view.provider){
      if(!details)lines.push(...compactProviderReview(view.provider.fields).map(whatsappText));
      else for(const field of view.provider.fields){
        if(!field.value)continue;
        const value=field.key==='cotitulaireKind'&&field.value==='absent'?'Sans cotitulaire':field.type==='date'&&/^\d{4}-\d{2}-\d{2}$/.test(field.value)?field.value.slice(8)+'/'+field.value.slice(5,7)+'/'+field.value.slice(0,4):field.options?.find(o=>o.value===field.value)?.label||field.value;
        lines.push(field.label+' : '+whatsappText(value));
      }
    }else{
    const rendered = new Set<string>();
    const show=(key:string)=>{const field=definitions.find(d=>d.key===key);if(!field||!values[key]?.trim())return '';const v=whatsappText(values[key]);return field.type==='date'&&/^\d{4}-\d{2}-\d{2}$/.test(v)?v.slice(8)+'/'+v.slice(5,7)+'/'+v.slice(0,4):v;};
    if(draft.customerName)lines.push('Client : '+whatsappText(draft.customerName));
    for(const field of definitions){
      if(rendered.has(field.key))continue;
      if(field.key==='buyerLastName'&&definitions.some(d=>d.key==='buyerFirstName')&&show('buyerLastName')&&show('buyerFirstName')){lines.push('Acquéreur : '+show('buyerLastName')+' '+show('buyerFirstName'));rendered.add('buyerFirstName');continue;}
      if(['buyerBirthDate','buyerBirthPlace'].includes(field.key)&&show('buyerBirthDate')&&show('buyerBirthPlace')){lines.push('Naissance : '+show('buyerBirthDate')+' · '+show('buyerBirthPlace'));rendered.add('buyerBirthDate');rendered.add('buyerBirthPlace');continue;}
      const value=show(field.key);if(!field.required&&!value)continue;
      lines.push(whatsappFieldLabel(field.key,field.label)+' : '+(/password|motdepasse/i.test(field.key)?'••••••':value||'À compléter'));
    }
    }
    if(details&&view.missing.length)lines.push('',`À compléter : ${view.missing.slice(0,3).join(' · ')}${view.missing.length>3?'…':''}`);
    if(!view.missing.length&&(!view.ownership.required||view.ownership.confirmed))lines.push('', !view.provider?.manualReview&&!draft.replacesOrderId&&await automaticWhatsAppEnabled()?'✅ Dossier complet · transmission automatique.':view.pricing.fundedOrderNumber||view.pricing.directProcessing||view.pricing.requiresQuote?'✅ Vérifiez puis répondez valider.':`${euro(view.pricing.priceCents)} seront réservés sur le solde. Confirmez avec valider.`, '✏️ Corriger : « modifier plaque AB-123-CD » (ou « modifier » pour la liste) · Tout voir : détails');
  }
  if(view.pricing.fundedOrderNumber)lines.push('Renvoi du dossier #'+view.pricing.fundedOrderNumber+' sans nouveau débit.');
  else if(draft.replacesOrderId)lines.push('Correction · Le renvoi remplace le dossier précédent après son refus ou son retrait confirmé.');
  const summary = lines.join('\n');
  // Never truncate reviewable values and then permit a dossier to be submitted.
  if (summary.length > (view.provider?3400:1500)) throw new HttpError(400, 'Dossier trop détaillé pour WhatsApp. Vérifiez-le dans votre espace Komisio.');
  return summary;
}
