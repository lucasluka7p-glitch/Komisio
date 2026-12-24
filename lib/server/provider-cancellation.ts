import type {Prisma} from '@prisma/client';
import {db,serializable} from './db';
import {classifyAndPersistOrderInTx} from './order-error-cause';
import {HttpError} from './http';
import {queueCustomerNotification} from './customer-notifications';
import {PresidentSivClient,decryptPresidentSiv,encryptPresidentSiv} from './presidentsiv-client';
import {providerSnapshot} from '../presidentsiv-status';
import {rejectedBeforeCreation} from '../provider-billing';
const leaseMs=5*60000;
async function finishLocalCancellation(tx:Prisma.TransactionClient,orderId:string){
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId},include:{user:true}});
 if(order.status==='COMPLETED')throw new HttpError(409,'Le dossier est déjà terminé. Aucun retrait confirmé.');
 if(order.status!=='CANCELLED'){
  await tx.order.update({where:{id:orderId},data:{status:'CANCELLED',events:{create:{actorId:order.userId,status:'CANCELLED',note:'Annulation confirmée avant traitement, localement ou par le fournisseur.'}}}});
  await tx.presidentSivSubmission.updateMany({where:{orderId},data:{status:'CANCELLED',version:{increment:1}}});
  await classifyAndPersistOrderInTx(tx,orderId);
  await tx.whatsAppDraft.updateMany({where:{replacesOrderId:orderId,status:'OPEN'},data:{autoCheckVersion:-1,version:{increment:1}}});
  await queueCustomerNotification(tx,order.user,`✅ Dossier #${order.number} annulé.\n${order.billingMode==='DIRECT'?'Aucun paiement demandé.':'Consultez votre portefeuille pour le règlement.'}`,undefined,undefined,undefined,order.id);
 }
 await tx.providerCancellation.update({where:{orderId},data:{status:'CONFIRMED',error:null,lockedAt:null,nextCheckAt:null}});
}
export async function requestProviderCancellation(orderId:string,userId:string,actorId=userId){
 return serializable(async tx=>{
  const order=await tx.order.findFirst({where:{id:orderId,userId},include:{presidentSivSubmissions:{orderBy:{createdAt:'desc'},take:1},providerCancellation:true}});
  if(!order)throw new HttpError(404,'Dossier introuvable sur votre compte.');
  if(order.presidentSivSubmissions[0]?.externalStatus==='COMPLETED'||await tx.document.count({where:{orderId,kind:'DELIVERABLE'}}))throw new HttpError(409,'Justificatif reçu ou traitement terminé.');
  if(order.status==='CANCELLED')return {status:'CONFIRMED',text:`✅ Dossier #${order.number} déjà annulé.`};
  if(order.status==='COMPLETED')return {status:'REFUSED',text:`Dossier #${order.number} déjà terminé. L’annulation n’est plus possible.`};
  if(order.billingMode!=='DIRECT')throw new HttpError(409,'Le règlement de ce dossier nécessite une vérification avant annulation. Contactez le support.');
  const row=order.presidentSivSubmissions[0];if(!row)throw new HttpError(409,'Aucune transmission au site fournisseur n’est associée à ce dossier.');
  if(order.providerCancellation)return {status:order.providerCancellation.status,text:order.providerCancellation.status==='REFUSED'?order.providerCancellation.error||'Annulation refusée par le fournisseur.':`⏳ Dossier #${order.number} · Annulation en cours de vérification chez le fournisseur.`};
  await tx.providerCancellation.create({data:{orderId,requestedBy:actorId}});
  await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_CANCELLATION_REQUESTED',targetId:orderId,details:{number:order.number}}});
  if(!row.externalReference&&((row.attempts===0&&!['SUBMITTING','UNKNOWN'].includes(row.status))||!['SUBMITTING','UNKNOWN'].includes(row.status)&&rejectedBeforeCreation(row.responseHttpStatus,row.responseCode))){
   await finishLocalCancellation(tx,orderId);return {status:'CONFIRMED',text:`✅ Dossier #${order.number} annulé avant dépôt fournisseur.`};
  }
  return {status:'PENDING',text:row.externalReference?`⏳ Dossier #${order.number} · Annulation demandée au fournisseur. Sa réponse sera envoyée ici.`:`⏳ Dossier #${order.number} · Je vérifie le résultat du dépôt avant de confirmer son annulation.`};
 });
}
async function refuseCancellation(id:string,reason:string){
 await serializable(async tx=>{
  const action=await tx.providerCancellation.findUniqueOrThrow({where:{id},include:{order:{include:{user:true}}}});
  if(['CONFIRMED','REFUSED'].includes(action.status))return;
  await tx.providerCancellation.update({where:{id},data:{status:'REFUSED',lockedAt:null,error:reason,nextCheckAt:null}});
  // Preserve the draft. A later definitive refusal can still allow a corrected submission.
  await queueCustomerNotification(tx,action.order.user,`⚠️ Dossier #${action.order.number} · ${reason}\nAucun dossier de remplacement n’a été envoyé.`,undefined,undefined,undefined,action.orderId);
 });
}
export async function processProviderCancellation(){
 const now=new Date(),expired=new Date(Date.now()-leaseMs);
 await db.providerCancellation.updateMany({where:{status:'SENDING',lockedAt:{lt:expired}},data:{status:'UNCERTAIN',lockedAt:null,nextCheckAt:now,error:'Retrait à vérifier ; aucune répétition du retrait.'}});
 const claim=await serializable(async tx=>{
  const connection=await tx.presidentSivConnection.findUnique({where:{id:'platform'}});
  if(!connection?.enabled||connection.status!=='CONNECTED'||connection.sendingAt&&connection.sendingAt>expired)return null;
  const action=await tx.providerCancellation.findFirst({where:{status:{in:['PENDING','WAITING_REFERENCE','UNCERTAIN']},OR:[{nextCheckAt:null},{nextCheckAt:{lte:now}}]},orderBy:{createdAt:'asc'},include:{order:{include:{presidentSivSubmissions:{where:{configVersion:connection.configVersion},orderBy:{createdAt:'desc'},take:1}}}}});
  if(!action)return null;
  await tx.presidentSivConnection.update({where:{id:'platform'},data:{sendingAt:now}});
  await tx.providerCancellation.update({where:{id:action.id},data:{lockedAt:now,nextCheckAt:new Date(Date.now()+30000)}});
  return {connection,action};
 });
 if(!claim)return {processed:0};
 const {connection,action}=claim;let api:PresidentSivClient|undefined;
 try{
  const row=action.order.presidentSivSubmissions[0];
  if(!row?.externalReference){
   if(row&&!['SUBMITTING','UNKNOWN'].includes(row.status)&&rejectedBeforeCreation(row.responseHttpStatus,row.responseCode)){await serializable(tx=>finishLocalCancellation(tx,action.orderId));return {processed:1};}
   await db.providerCancellation.update({where:{id:action.id},data:{status:'WAITING_REFERENCE',lockedAt:null,error:'Le dépôt initial reste à rapprocher : aucune annulation ne peut encore être confirmée.',nextCheckAt:new Date(Date.now()+60000)}});return {processed:0};
  }
  api=new PresidentSivClient(decryptPresidentSiv(connection.tokenEncrypted,'token'),connection.cookiesEncrypted?decryptPresidentSiv(connection.cookiesEncrypted,'cookies'):undefined);
  const before=await api.lookup(row.externalReference);
  if(before.status!==200)return {processed:0};
  const snapshot=providerSnapshot(before.body);
  if(snapshot.demarcheType&&snapshot.demarcheType!==row.demarcheType)throw new Error('Reference mismatch');
  if(snapshot.status==='CANCELLED'){await serializable(tx=>finishLocalCancellation(tx,action.orderId));return {processed:1};}
  if(snapshot.status&&snapshot.status!=='QUEUED'){
   await refuseCancellation(action.id,snapshot.status==='COMPLETED'?'Le dossier est déjà traité chez le fournisseur : annulation impossible.':'Le fournisseur ne permet le retrait que pour un dossier encore en file d’attente.');return {processed:1};
  }
  if(snapshot.status!=='QUEUED'||action.status==='UNCERTAIN')return {processed:0};
  await db.providerCancellation.update({where:{id:action.id},data:{status:'SENDING',attempts:{increment:1},lockedAt:now}});
  const response=await api.withdraw(row.externalReference);
  const after=await api.lookup(row.externalReference),verified=after.status===200?providerSnapshot(after.body):null;
  if(verified?.status==='CANCELLED'){await serializable(tx=>finishLocalCancellation(tx,action.orderId));return {processed:1};}
  if(response.status>=400&&response.status<500){await refuseCancellation(action.id,'Le fournisseur a refusé le retrait. Le dossier conserve son suivi.');return {processed:1};}
  await db.providerCancellation.update({where:{id:action.id},data:{status:'UNCERTAIN',lockedAt:null,error:'Confirmation du retrait attendue.',nextCheckAt:new Date(Date.now()+15000)}});return {processed:0};
 }catch{
  await db.providerCancellation.updateMany({where:{id:action.id,status:'SENDING'},data:{status:'UNCERTAIN',lockedAt:null,nextCheckAt:new Date(Date.now()+30000)}});return {processed:0};
 }finally{
  await db.presidentSivConnection.updateMany({where:{id:'platform',sendingAt:now,configVersion:connection.configVersion},data:{sendingAt:null,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{} )}});
  await db.providerCancellation.updateMany({where:{id:action.id,lockedAt:now,status:{not:'SENDING'}},data:{lockedAt:null}});
 }
}
