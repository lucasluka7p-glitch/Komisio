import type {Prisma} from '@prisma/client';
import {db,serializable} from './db';
import {getCachedPresidentSivConnectionMeta} from './platform-cache';
import {notifyPresidentSivWork} from './presidentsiv-wake';
import {classifyAndPersistOrderInTx} from './order-error-cause';
import {HttpError} from './http';
import {queueCustomerNotification} from './customer-notifications';
import {releaseOrderWallet} from './order-wallet';
import {PresidentSivClient,decryptPresidentSiv,encryptPresidentSiv} from './presidentsiv-client';
import {providerSnapshot} from '../presidentsiv-status';
import {rejectedBeforeCreation} from '../provider-billing';
import {
  canAutoResubmitDraft,
  evaluateAfterWithdraw,
  evaluateBeforeWithdraw,
  isEligibleForPendingCancellation,
  withoutPendingAutoResubmit,
  isRecoverableAutoResubmit,
} from '../correction-resubmission';

const leaseMs=5*60000;

export type ProcessProviderCancellationResult = {
  processed: number;
  status?: 'CONFIRMED' | 'REFUSED' | 'UNCERTAIN' | 'WAITING_REFERENCE' | 'BUSY' | 'IDLE';
  error?: string | null;
  resubmittedOrderId?: string | null;
};

async function finishLocalCancellation(tx:Prisma.TransactionClient,orderId:string,actorId?:string){
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId},include:{user:true,walletReservation:true}});
 if(order.status==='COMPLETED')throw new HttpError(409,'Le dossier est déjà terminé. Aucun retrait confirmé.');
 const openDraft=await tx.whatsAppDraft.findFirst({where:{replacesOrderId:orderId,status:'OPEN',orderId:null}});
 const autoResubmitArmed=!!(openDraft&&canAutoResubmitDraft(openDraft));
 if(order.status!=='CANCELLED'){
  const released=order.billingMode==='PREPAID'&&order.walletReservation?.status==='RESERVED'
    ? await releaseOrderWallet(tx,orderId,actorId||order.userId)
    : false;
  await tx.order.update({where:{id:orderId},data:{status:'CANCELLED',events:{create:{actorId:actorId||order.userId,status:'CANCELLED',note:'Annulation confirmée avant traitement, localement ou par le fournisseur.'}}}});
  await tx.presidentSivSubmission.updateMany({where:{orderId},data:{status:'CANCELLED',nextSyncAt:null,version:{increment:1}}});
  await classifyAndPersistOrderInTx(tx,orderId);
  if(openDraft&&!autoResubmitArmed){
   await tx.whatsAppDraft.updateMany({where:{id:openDraft.id,status:'OPEN'},data:{autoCheckVersion:-1,version:{increment:1}}});
  }
  if(!autoResubmitArmed){
   const billingNote=order.billingMode==='DIRECT'
     ? 'Aucun paiement demandé.'
     : released
       ? 'La réservation a été libérée sur votre portefeuille.'
       : 'Consultez votre portefeuille pour le règlement.';
   await queueCustomerNotification(tx,order.user,`✅ Dossier #${order.number} annulé.\n${billingNote}`,undefined,undefined,undefined,order.id);
  }
 }
 await tx.providerCancellation.update({where:{orderId},data:{status:'CONFIRMED',error:null,lockedAt:null,nextCheckAt:null}});
 return {autoResubmitArmed};
}

export async function requestProviderCancellation(
  orderId:string,
  userId:string,
  actorId=userId,
  options?:{allowPrepaidReserved?:boolean},
){
 return serializable(async tx=>{
  const order=await tx.order.findFirst({
    where:{id:orderId,userId},
    include:{
      presidentSivSubmissions:{orderBy:{createdAt:'desc'},take:1},
      providerCancellation:true,
      walletReservation:true,
    },
  });
  if(!order)throw new HttpError(404,'Dossier introuvable sur votre compte.');
  if(order.presidentSivSubmissions[0]?.externalStatus==='COMPLETED'||await tx.document.count({where:{orderId,kind:'DELIVERABLE'}}))throw new HttpError(409,'Justificatif reçu ou traitement terminé.');
  if(order.status==='CANCELLED')return {status:'CONFIRMED',text:`✅ Dossier #${order.number} déjà annulé.`};
  if(order.status==='COMPLETED')return {status:'REFUSED',text:`Dossier #${order.number} déjà terminé. L’annulation n’est plus possible.`};
  if(order.billingMode!=='DIRECT'&&(!options?.allowPrepaidReserved||!isEligibleForPendingCancellation(order))){
   throw new HttpError(409,'Le règlement de ce dossier nécessite une vérification avant annulation. Contactez le support.');
  }
  const row=order.presidentSivSubmissions[0];if(!row)throw new HttpError(409,'Aucune transmission au site fournisseur n’est associée à ce dossier.');
  if(order.providerCancellation){
   return {
     status:order.providerCancellation.status,
     text:order.providerCancellation.status==='REFUSED'
       ? order.providerCancellation.error||'Annulation refusée par le fournisseur.'
       : order.providerCancellation.status==='CONFIRMED'
         ? `✅ Dossier #${order.number} déjà annulé.`
         : `⏳ Dossier #${order.number} · Annulation en cours de vérification chez le fournisseur.`,
   };
  }
  await tx.providerCancellation.create({data:{orderId,requestedBy:actorId}});
  await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_CANCELLATION_REQUESTED',targetId:orderId,details:{number:order.number}}});
  if(!row.externalReference&&((row.attempts===0&&!['SUBMITTING','UNKNOWN'].includes(row.status))||!['SUBMITTING','UNKNOWN'].includes(row.status)&&rejectedBeforeCreation(row.responseHttpStatus,row.responseCode))){
   await finishLocalCancellation(tx,orderId,actorId);
   return {status:'CONFIRMED',text:`✅ Dossier #${order.number} annulé avant dépôt fournisseur.`};
  }
  notifyPresidentSivWork();
  return {status:'PENDING',text:row.externalReference?`⏳ Dossier #${order.number} · Annulation demandée au fournisseur. Sa réponse sera envoyée ici.`:`⏳ Dossier #${order.number} · Je vérifie le résultat du dépôt avant de confirmer son annulation.`};
 });
}

async function refuseCancellation(id:string,reason:string){
 await serializable(async tx=>{
  const action=await tx.providerCancellation.findUniqueOrThrow({where:{id},include:{order:{include:{user:true}}}});
  if(['CONFIRMED','REFUSED'].includes(action.status))return;
  await tx.providerCancellation.update({where:{id},data:{status:'REFUSED',lockedAt:null,error:reason,nextCheckAt:null}});
  const openDraft=await tx.whatsAppDraft.findFirst({where:{replacesOrderId:action.orderId,status:'OPEN',orderId:null}});
  if(openDraft){
   await tx.whatsAppDraft.update({
     where:{id:openDraft.id},
     data:{ocrState:withoutPendingAutoResubmit(openDraft.ocrState) as Prisma.InputJsonValue},
   });
  }
  // Preserve the draft. A later definitive refusal can still allow a corrected submission.
  await queueCustomerNotification(tx,action.order.user,`⚠️ Dossier #${action.order.number} · ${reason}\nAucun dossier de remplacement n’a été envoyé.`,undefined,undefined,undefined,action.orderId);
 });
}

export async function triggerPendingAutoResubmit(orderId:string):Promise<string|null>{
 const draft=await db.whatsAppDraft.findFirst({where:{replacesOrderId:orderId,status:'OPEN',orderId:null}});
 if(!draft)return null;
 const intent=canAutoResubmitDraft(draft);
 if(!intent)return null;
 const {submitWhatsAppDraft}=await import('./whatsapp-drafts');
 try{
  const result=await submitWhatsAppDraft(draft.id,intent.version,intent.actorId,intent.admin,false,intent.viaDossierLink);
  const [oldOrder,newOrder]=await Promise.all([
    db.order.findUnique({where:{id:orderId},include:{user:true}}),
    db.order.findUnique({where:{id:result.orderId},select:{id:true,number:true}}),
  ]);
  if(oldOrder&&newOrder){
   await serializable(tx=>queueCustomerNotification(
     tx,
     oldOrder.user,
     `✅ Dossier #${oldOrder.number} annulé et remplacé automatiquement par le dossier #${newOrder.number}.`,
     undefined,undefined,undefined,newOrder.id,
   ));
  }
  return result.orderId;
 }catch(error){
  const reason=error instanceof HttpError?error.message:'le renvoi automatique a échoué.';
  await serializable(async tx=>{
   const current=await tx.whatsAppDraft.findUnique({where:{id:draft.id}});
   // Un envoi concurrent (double clic, autre passage du cron) a déjà pris ou soumis le brouillon : ne rien signaler.
   if(!current||current.orderId||current.status!=='OPEN')return;
    await tx.whatsAppDraft.update({
      where:{id:draft.id},
      data:{ocrState:withoutPendingAutoResubmit(current.ocrState) as Prisma.InputJsonValue,autoCheckVersion:-1,version:{increment:1}},
    });
   const oldOrder=await tx.order.findUnique({where:{id:orderId},include:{user:true}});
   if(oldOrder){
    await queueCustomerNotification(
      tx,
      oldOrder.user,
      `✅ Dossier #${oldOrder.number} annulé, mais le renvoi automatique n’a pas pu aboutir : ${reason}\nVos corrections sont conservées : vérifiez puis validez à nouveau.`,
      undefined,undefined,undefined,oldOrder.id,
    );
   }
  });
  return null;
 }
}

/**
 * Reprise idempotente des renvois armés dont le retrait est déjà confirmé.
 * Le renvoi repasse par triggerPendingAutoResubmit : prise atomique du brouillon,
 * contrôle de version et clé d'idempotence empêchent tout doublon.
 */
export async function recoverConfirmedAutoResubmits(limit=10):Promise<number>{
 const drafts=await db.whatsAppDraft.findMany({
  where:{status:'OPEN',orderId:null,replacesOrderId:{not:null}},
  orderBy:{updatedAt:'asc'},take:200,
  select:{id:true,status:true,orderId:true,replacesOrderId:true,version:true,reviewedVersion:true,ocrState:true},
 });
 const armed=drafts.filter(d=>canAutoResubmitDraft(d));
 if(!armed.length)return 0;
 const confirmed=await db.providerCancellation.findMany({
  where:{status:'CONFIRMED',orderId:{in:armed.map(d=>d.replacesOrderId!)},order:{status:'CANCELLED'}},
  select:{orderId:true,status:true,order:{select:{status:true}}},
 });
 const byOrder=new Map(armed.map(d=>[d.replacesOrderId!,d]));
 let recovered=0;
 for(const c of confirmed){
  if(recovered>=limit)break;
  const draft=byOrder.get(c.orderId)??null;
  if(!isRecoverableAutoResubmit(c,c.order,draft))continue;
  await triggerPendingAutoResubmit(c.orderId);
  recovered++;
 }
 return recovered;
}

export async function processProviderCancellation(
  options?:{orderId?:string;skipAutoResubmit?:boolean},
):Promise<ProcessProviderCancellationResult&{recovered?:number;hasPending?:boolean}>{
 // Seulement sur le passage planifié : l'appel ciblé depuis la validation renvoie lui-même.
 const recovered=options?.orderId?0:await recoverConfirmedAutoResubmits().catch(()=>0);
 const now=new Date(),expired=new Date(Date.now()-leaseMs);
 if(!options?.orderId){
  const anyActive=await db.providerCancellation.findFirst({
   where:{status:{in:['PENDING','WAITING_REFERENCE','UNCERTAIN','SENDING']}},
   select:{id:true},
  });
  if(!anyActive){
   return {processed:0,status:'IDLE',recovered,hasPending:recovered>0};
  }
  await db.providerCancellation.updateMany({where:{status:'SENDING',lockedAt:{lt:expired}},data:{status:'UNCERTAIN',lockedAt:null,nextCheckAt:now,error:'Retrait à vérifier ; aucune répétition du retrait.'}});
  const due=await db.providerCancellation.findFirst({
   where:{status:{in:['PENDING','WAITING_REFERENCE','UNCERTAIN']},OR:[{nextCheckAt:null},{nextCheckAt:{lte:now}}]},
   select:{id:true},
  });
  if(!due){
   return {processed:0,status:'IDLE',recovered,hasPending:true};
  }
  const meta=await getCachedPresidentSivConnectionMeta();
  if(!meta?.enabled||meta.status!=='CONNECTED')return {processed:0,status:'IDLE',recovered,hasPending:true};
 } else {
  await db.providerCancellation.updateMany({where:{status:'SENDING',lockedAt:{lt:expired}},data:{status:'UNCERTAIN',lockedAt:null,nextCheckAt:now,error:'Retrait à vérifier ; aucune répétition du retrait.'}});
 }
 const claim=await serializable(async tx=>{
  const connection=await tx.presidentSivConnection.findUnique({
   where:{id:'platform'},
   select:{id:true,enabled:true,status:true,configVersion:true,sendingAt:true,tokenEncrypted:true,cookiesEncrypted:true},
  });
  if(!connection?.enabled||connection.status!=='CONNECTED'||connection.sendingAt&&connection.sendingAt>expired)return null;
  const action=await tx.providerCancellation.findFirst({
    where:{
      ...(options?.orderId?{orderId:options.orderId}:{}),
      status:{in:['PENDING','WAITING_REFERENCE','UNCERTAIN']},
      ...(options?.orderId?{}:{OR:[{nextCheckAt:null},{nextCheckAt:{lte:now}}]}),
    },
    orderBy:{createdAt:'asc'},
    include:{order:{include:{presidentSivSubmissions:{where:{configVersion:connection.configVersion},orderBy:{createdAt:'desc'},take:1}}}},
  });
  if(!action)return null;
  await tx.presidentSivConnection.update({where:{id:'platform'},data:{sendingAt:now},select:{id:true}});
  await tx.providerCancellation.update({where:{id:action.id},data:{lockedAt:now,nextCheckAt:new Date(Date.now()+30000)},select:{id:true}});
  return {connection,action};
 });
 if(!claim){
  if(options?.orderId){
   const existing=await db.providerCancellation.findUnique({where:{orderId:options.orderId}});
   if(existing?.status==='CONFIRMED')return {processed:0,status:'CONFIRMED'};
   if(existing?.status==='REFUSED')return {processed:0,status:'REFUSED',error:existing.error};
   return {processed:0,status:'BUSY',error:existing?.error??null};
  }
  return {processed:0,status:'IDLE',recovered,hasPending:true};
 }
 const {connection,action}=claim;let api:PresidentSivClient|undefined;
 let outcome:ProcessProviderCancellationResult={processed:0,status:'UNCERTAIN'};
 let confirmedOrderId:string|null=null;
 try{
  const row=action.order.presidentSivSubmissions[0];
  if(!row?.externalReference){
   if(row&&!['SUBMITTING','UNKNOWN'].includes(row.status)&&rejectedBeforeCreation(row.responseHttpStatus,row.responseCode)){
    await serializable(tx=>finishLocalCancellation(tx,action.orderId,action.requestedBy));
    confirmedOrderId=action.orderId;
    outcome={processed:1,status:'CONFIRMED'};
    return outcome;
   }
   const waitMsg='Le dépôt initial reste à rapprocher : aucune annulation ne peut encore être confirmée.';
   await db.providerCancellation.update({where:{id:action.id},data:{status:'WAITING_REFERENCE',lockedAt:null,error:waitMsg,nextCheckAt:new Date(Date.now()+60000)}});
   outcome={processed:0,status:'WAITING_REFERENCE',error:waitMsg};
   return outcome;
  }
  api=new PresidentSivClient(decryptPresidentSiv(connection.tokenEncrypted,'token'),connection.cookiesEncrypted?decryptPresidentSiv(connection.cookiesEncrypted,'cookies'):undefined);
  const before=await api.lookup(row.externalReference);
  if(before.status!==200){
   outcome={processed:0,status:'UNCERTAIN',error:'Impossible de vérifier l’état du dossier chez SIV24.'};
   return outcome;
  }
  const snapshot=providerSnapshot(before.body);
  if(snapshot.demarcheType&&snapshot.demarcheType!==row.demarcheType)throw new Error('Reference mismatch');
  const beforeDecision=evaluateBeforeWithdraw({externalStatus:snapshot.status,cancellationStatus:action.status});
  if(beforeDecision.outcome==='CONFIRMED'){
   await serializable(tx=>finishLocalCancellation(tx,action.orderId,action.requestedBy));
   confirmedOrderId=action.orderId;
   outcome={processed:1,status:'CONFIRMED'};
   return outcome;
  }
  if(beforeDecision.outcome==='REFUSED'){
   await refuseCancellation(action.id,beforeDecision.reason);
   outcome={processed:1,status:'REFUSED',error:beforeDecision.reason};
   return outcome;
  }
  if(beforeDecision.outcome==='UNCERTAIN'){
   outcome={processed:0,status:'UNCERTAIN',error:beforeDecision.reason};
   return outcome;
  }
  await db.providerCancellation.update({where:{id:action.id},data:{status:'SENDING',attempts:{increment:1},lockedAt:now}});
  const response=await api.withdraw(row.externalReference);
  const after=await api.lookup(row.externalReference),verified=after.status===200?providerSnapshot(after.body):null;
  const afterDecision=evaluateAfterWithdraw({responseHttpStatus:response.status,verifiedStatus:verified?.status??null});
  if(afterDecision.outcome==='CONFIRMED'){
   await serializable(tx=>finishLocalCancellation(tx,action.orderId,action.requestedBy));
   confirmedOrderId=action.orderId;
   outcome={processed:1,status:'CONFIRMED'};
   return outcome;
  }
  if(afterDecision.outcome==='REFUSED'){
   await refuseCancellation(action.id,'reason' in afterDecision?afterDecision.reason:'Confirmation du retrait attendue.');
   outcome={processed:1,status:'REFUSED',error:'reason' in afterDecision?afterDecision.reason:'Confirmation du retrait attendue.'};
   return outcome;
  }
  await db.providerCancellation.update({where:{id:action.id},data:{status:'UNCERTAIN',lockedAt:null,error:'reason' in afterDecision?afterDecision.reason:'Confirmation du retrait attendue.',nextCheckAt:new Date(Date.now()+15000)}});
  outcome={processed:0,status:'UNCERTAIN',error:'reason' in afterDecision?afterDecision.reason:'Confirmation du retrait attendue.'};
  return outcome;
 }catch{
  await db.providerCancellation.updateMany({where:{id:action.id,status:'SENDING'},data:{status:'UNCERTAIN',lockedAt:null,nextCheckAt:new Date(Date.now()+30000)}});
  outcome={processed:0,status:'UNCERTAIN',error:'Confirmation du retrait attendue.'};
  return outcome;
 }finally{
  await db.presidentSivConnection.updateMany({where:{id:'platform',sendingAt:now,configVersion:connection.configVersion},data:{sendingAt:null,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{} )}});
  await db.providerCancellation.updateMany({where:{id:action.id,lockedAt:now,status:{not:'SENDING'}},data:{lockedAt:null}});
  if(confirmedOrderId&&!options?.skipAutoResubmit){
   outcome.resubmittedOrderId=await triggerPendingAutoResubmit(confirmedOrderId);
  }
 }
}
