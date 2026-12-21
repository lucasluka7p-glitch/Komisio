import {db,serializable} from './db';
import {queueCustomerNotification} from './customer-notifications';
export const billingTransmissionNote='Rattachement de facturation fournisseur à vérifier.';
export const unconfirmedTransmissionNote='Transmission fournisseur non confirmée. Vérification nécessaire avant toute reprise.';
/** Reclaim an old uncertain send as well as new ones, once, without resubmitting it. */
export async function publishUnconfirmedTransmission(){
 return serializable(async tx=>{
  const row=await tx.presidentSivSubmission.findFirst({where:{externalReference:null,OR:[{status:'UNKNOWN',order:{status:{in:['PROCESSING','ACTION_REQUIRED']},events:{none:{note:unconfirmedTransmissionNote}}}},{status:{in:['REJECTED','WAITING_BILLING']},order:{status:{in:['PROCESSING','ACTION_REQUIRED']},events:{none:{note:billingTransmissionNote}}}}]},orderBy:{createdAt:'asc'},include:{order:{include:{user:true}}}});
  if(!row)return;
  const order=row.order,uncertain=row.status==='UNKNOWN',note=uncertain?unconfirmedTransmissionNote:billingTransmissionNote;
  await tx.order.update({where:{id:order.id},data:{status:'ACTION_REQUIRED',events:{create:{status:'ACTION_REQUIRED',actorId:order.userId,note}}}});
  await queueCustomerNotification(tx,order.user,uncertain?`⚠️ Dossier #${order.number} · Transmission non confirmée.\nLe dossier est conservé dans Komisio. L’équipe vérifie sa présence chez le fournisseur avant toute reprise.\nAucun nouveau dossier à créer.`:`⚠️ Dossier #${order.number} · Rattachement fournisseur à compléter par l’équipe.\nVos pièces et informations sont conservées. Aucune information à renvoyer.`,undefined,undefined,undefined,order.id);
  await tx.auditLog.create({data:{actorId:order.userId,action:uncertain?'PRESIDENTSIV_UNCONFIRMED_NOTIFIED':'PRESIDENTSIV_BILLING_BLOCK_NOTIFIED',targetId:row.id,details:{number:order.number}}});
 });
}
