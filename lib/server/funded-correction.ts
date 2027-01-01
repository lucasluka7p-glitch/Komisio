import { notifyPresidentSivWork } from './presidentsiv-wake';
import {compareResubmissionIdentity,extractSubmissionIdentity,identicalResubmissionMessage,registrationOcrGuard} from '../siv24-guardrails';
import type {Prisma} from '@prisma/client';
import {z} from 'zod';
import {correctionSource} from './correction-policy';
import {fundedRetryCancellationAllowed} from '../correction-resubmission';
import {HttpError} from './http';
import {classifyAndPersistOrderInTx} from './order-error-cause';
import {fieldDefinition} from './validation';
import {prepareWhatsAppProvider,providerCanonicalKey,providerCustomerName} from './whatsapp-provider';

type Prepared=NonNullable<Awaited<ReturnType<typeof prepareWhatsAppProvider>>>;
export function correctedFields(definitions:unknown,fields:Record<string,string>,provider:Pick<Prepared,'fields'>){
  const allowed=new Set(z.array(fieldDefinition).parse(definitions).map(f=>f.key));
  const result={...fields};
  for(const field of provider.fields){
    const key=providerCanonicalKey(field.key)||field.key;
    if(allowed.has(key))result[key]=field.value;
  }
  const address=provider.fields.filter(f=>['adresseLigne1','adresseCodePostal','adresseVille','adresseCommune'].includes(f.key)).map(f=>f.value).filter(Boolean).join(' ');
  if(address&&allowed.has('deliveryAddress'))result.deliveryAddress=address;
  return result;
}

// Keep the original order, payment and wallet reservation. The previous
// supplier reference is archived before the rejected attempt is requeued.
export async function retryFundedOrder(tx:Prisma.TransactionClient,id:string,version:number){
  const draft=await tx.whatsAppDraft.findFirstOrThrow({where:{id,status:'SUBMITTING',version,reviewedVersion:version},include:{service:true,files:true}});
  if(!draft.replacesOrderId||!draft.service.active||!(draft.ocrState as {correctionReady?:boolean}).correctionReady)
    throw new HttpError(409,'Vérifiez les corrections avant renvoi.');
  const {order,state}=await correctionSource(tx,draft.replacesOrderId,draft.userId);
  const reservation=await tx.orderWalletReservation.findUnique({where:{orderId:order.id}});
  if(state!=='replaceable'||order.billingMode!=='PREPAID'||order.serviceId!==draft.serviceId||
    (!order.paidAt&&reservation?.status!=='RESERVED')||order.presidentSivSubmissions.length!==1||
    !fundedRetryCancellationAllowed(await tx.providerCancellation.findUnique({where:{orderId:order.id},select:{status:true}})))
    throw new HttpError(409,'Le refus ou le règlement doit être confirmé avant renvoi. Aucun nouveau débit.');
  const connection=await tx.presidentSivConnection.findUniqueOrThrow({where:{id:'platform'}});
  const row=await tx.presidentSivSubmission.findFirst({where:{orderId:order.id,configVersion:connection.configVersion}});
  const provider=await prepareWhatsAppProvider(tx,{...draft,number:order.number});
  if(!row||!provider||provider.missing.length||provider.issues.length||provider.unsupportedReason)
    throw new HttpError(409,'Vérifiez les informations fournisseur avant de renvoyer le dossier.');
  const ocrConfirmed=(draft.ocrState as {ocrManualConfirmedVersion?:number}|null)?.ocrManualConfirmedVersion===draft.version;
  const ocrGuard=registrationOcrGuard(draft.files,ocrConfirmed);
  if(ocrGuard.blocked)throw new HttpError(409,ocrGuard.message!);
  if(['REFUSED','FAILED'].includes(row.externalStatus||'')){
    const candidateIdentity=extractSubmissionIdentity({payload:provider.payload,sourceFields:provider.sourceFields,overrides:provider.resolvedOverrides});
    const previousIdentity=extractSubmissionIdentity({payload:row.payload,sourceFields:row.sourceFields,overrides:row.overrides});
    const cmp=compareResubmissionIdentity(candidateIdentity,previousIdentity);
    if(cmp.identical)throw new HttpError(409,identicalResubmissionMessage(order.number,cmp.matched));
  }
  const fields=correctedFields(draft.service.fields,draft.fields as Record<string,string>,provider);
  const customerName=providerCustomerName(provider,order.number);
  const documentIds:string[]=[];
  for(const file of draft.files){
    if(!file.fieldKey||file.fieldKey==='excluded_document')continue;
    const originalId=file.sourceMessageId.startsWith(draft.sourceMessageId+':')?file.sourceMessageId.slice(draft.sourceMessageId.length+1):null;
    if(originalId){
      const original=await tx.document.findFirstOrThrow({where:{id:originalId,ownerId:draft.userId,orderId:order.id,kind:'ATTACHMENT'}});
      documentIds.push(original.id);
    }else{
      const doc=await tx.document.create({data:{ownerId:draft.userId,orderId:order.id,serviceId:order.serviceId,fieldKey:file.fieldKey,detectedKeys:file.detectedKeys,kind:'ATTACHMENT',fileName:file.fileName,mimeType:file.mimeType,bytes:file.bytes,storageKey:file.storageKey}});
      documentIds.push(doc.id);
    }
  }
  await tx.auditLog.create({data:{actorId:draft.userId,action:'FUNDED_ORDER_RETRY',targetId:order.id,details:{
    draftId:id,previousReference:row.externalReference,previousStatus:row.externalStatus,previousAttempts:row.attempts,version:row.version
  }}});
  await tx.presidentSivSubmission.update({where:{id:row.id,version:row.version},data:{
    status:provider.manualReview?'NEEDS_REVIEW':'PENDING',version:{increment:1},clientName:('KOMISIO-'+order.number+' · '+customerName).slice(0,80),
    sourceFields:provider.sourceFields,overrides:provider.resolvedOverrides,documentIds,
    payload:provider.payload as Prisma.InputJsonObject,demarcheType:provider.demarcheType,
    missing:[],issues:[],reviewRequired:false,attempts:0,lockedAt:null,error:provider.manualReview||null,submittedAt:null,
    externalReference:null,externalStatus:null,externalError:null,responseHttpStatus:null,responseCode:null,
    lastSyncedAt:null,nextSyncAt:null,syncError:null,feedbackState:{},supplierAmountCents:null,
  }});
  await tx.order.update({where:{id:order.id},data:{fields,customerName,status:'PROCESSING',
    events:{create:{actorId:draft.userId,status:'PROCESSING',note:provider.manualReview||'Dossier corrigé et remis en file. Règlement initial conservé.'}}}});
  await tx.whatsAppDraft.update({where:{id},data:{status:'SUBMITTED',orderId:order.id,replacesOrderId:null}});
  await classifyAndPersistOrderInTx(tx,order.id);
  return order.id;
}
