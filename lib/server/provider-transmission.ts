import type { Prisma } from '@prisma/client';
import {db,serializable} from './db';
import {classifyAndPersistOrderInTx} from './order-error-cause';
import {queueCustomerNotification} from './customer-notifications';
export const billingTransmissionNote='Rattachement de facturation fournisseur à vérifier.';
export const accountingCustomerRequiredNote='Alerte facturation fournisseur (ACCOUNTING_CUSTOMER_REQUIRED) : client de facturation requis avant dépôt.';
export const unconfirmedTransmissionNote='Transmission fournisseur non confirmée. Vérification nécessaire avant toute reprise.';
/** Reclaim an old uncertain send as well as new ones, once, without resubmitting it. */
const unconfirmedWhere: Prisma.PresidentSivSubmissionWhereInput = {externalReference:null,OR:[{status:'UNKNOWN',order:{status:{in:['PROCESSING','ACTION_REQUIRED']},events:{none:{note:unconfirmedTransmissionNote}}}},{status:{in:['REJECTED','WAITING_BILLING']},order:{status:{in:['PROCESSING','ACTION_REQUIRED']},events:{none:{note:{in:[billingTransmissionNote,accountingCustomerRequiredNote]}}}}}]};
export async function publishUnconfirmedTransmission(){
 const candidate=await db.presidentSivSubmission.findFirst({where:unconfirmedWhere,select:{id:true}});
 if(!candidate)return;
 return serializable(async tx=>{
  const row=await tx.presidentSivSubmission.findFirst({where:{externalReference:null,OR:[{status:'UNKNOWN',order:{status:{in:['PROCESSING','ACTION_REQUIRED']},events:{none:{note:unconfirmedTransmissionNote}}}},{status:{in:['REJECTED','WAITING_BILLING']},order:{status:{in:['PROCESSING','ACTION_REQUIRED']},events:{none:{note:{in:[billingTransmissionNote,accountingCustomerRequiredNote]}}}}}]},orderBy:{createdAt:'asc'},include:{order:{include:{user:true}}}});
  if(!row)return;
  const order=row.order,uncertain=row.status==='UNKNOWN',accountingRequired=row.responseCode==='ACCOUNTING_CUSTOMER_REQUIRED';
  const note=uncertain?unconfirmedTransmissionNote:accountingRequired?accountingCustomerRequiredNote:billingTransmissionNote;
  await tx.order.update({where:{id:order.id},data:{status:'ACTION_REQUIRED',events:{create:{status:'ACTION_REQUIRED',actorId:order.userId,note}}}});
  await classifyAndPersistOrderInTx(tx,order.id);
  await queueCustomerNotification(tx,order.user,uncertain?`⚠️ Dossier #${order.number} · Transmission non confirmée.\nLe dossier est conservé dans Komisio. L’équipe vérifie sa présence chez le fournisseur avant toute reprise.\nAucun nouveau dossier à créer.`:accountingRequired?`⚠️ Dossier #${order.number} · Facturation fournisseur requise (ACCOUNTING_CUSTOMER_REQUIRED).\nLe client de facturation SIV24 doit être configuré par l’équipe avant l’envoi. Vos pièces et informations sont conservées.`:`⚠️ Dossier #${order.number} · Rattachement fournisseur à compléter par l’équipe.\nVos pièces et informations sont conservées. Aucune information à renvoyer.`,undefined,undefined,undefined,order.id);
 });
}
