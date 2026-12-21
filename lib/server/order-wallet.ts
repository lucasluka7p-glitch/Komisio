import type { Prisma } from '@prisma/client';
import { db, serializable } from './db';
import { HttpError } from './http';
import { queueAdmins } from './telegram';
import { directProcessingEnabled } from './workflow';
import { queueProcessingDossier } from './processing-destination';

/** balanceCents is spendable money. Reserved money lives in a separate, immutable-price record. */
export async function reservedBalance(userId:string, tx:Prisma.TransactionClient = db) {
  const total=await tx.orderWalletReservation.aggregate({where:{userId,status:'RESERVED'},_sum:{amountCents:true}});
  return total._sum.amountCents || 0;
}
export async function reserveOrderWallet(tx:Prisma.TransactionClient, orderId:string, allowInsufficient=false) {
  const order=await tx.order.findUniqueOrThrow({where:{id:orderId},include:{walletReservation:true,payments:{select:{status:true}}}});
  if(order.status==='CANCELLED'||order.status==='QUOTE_REJECTED')throw new HttpError(409,'Ce dossier est fermé.');
  if(order.billingMode==='DIRECT')return true;
  if(order.paidAt||order.walletReservation?.status==='RESERVED'||order.walletReservation?.status==='CAPTURED')return true;
  if(await directProcessingEnabled(tx))throw new HttpError(409,'Les paiements et devis sont désactivés. Contactez l’équipe pour reprendre ce dossier en traitement direct.');
  if(order.walletReservation||order.status!=='AWAITING_PAYMENT'||order.priceCents<100||(order.requiresQuote&&!order.quoteAcceptedAt))throw new HttpError(409,'Confirmez d’abord le prix du dossier.');
  if(order.payments.some(payment=>!['FAILED','EXPIRED'].includes(payment.status)))throw new HttpError(409,'Une facture existe déjà. Contactez le support avant de confirmer pour éviter un double règlement.');
  const user=await tx.user.findUniqueOrThrow({where:{id:order.userId}});
  if(user.disabled||!user.accessReady)throw new HttpError(403,'Accès client indisponible.');
  const changed=await tx.user.updateMany({where:{id:user.id,disabled:false,balanceCents:{gte:order.priceCents}},data:{balanceCents:{decrement:order.priceCents}}});
  if(!changed.count){
    if(allowInsufficient)return false;
    const missing=Math.max(0,order.priceCents-user.balanceCents);
    throw new HttpError(409,`Dossier #${order.number} · Solde insuffisant : il manque ${(missing/100).toFixed(2)} €. Rechargez le portefeuille ou contactez le support. Aucun montant réservé.`);
  }
  const balance=await tx.user.findUniqueOrThrow({where:{id:user.id}});
  await tx.orderWalletReservation.create({data:{orderId:order.id,userId:user.id,amountCents:order.priceCents}});
  await tx.ledgerEntry.create({data:{userId:user.id,orderId:order.id,amountCents:-order.priceCents,reservedDeltaCents:order.priceCents,balanceAfter:balance.balanceCents,kind:'ORDER_HOLD',reference:`wallet-order-hold:${order.id}`,reason:`Réservation de ${(order.priceCents/100).toFixed(2)} € · dossier #${order.number}`,actorId:user.id}});
  await tx.order.update({where:{id:order.id},data:{status:'PROCESSING',events:{create:{status:'PROCESSING',actorId:user.id,note:'Dossier confirmé. Montant réservé sur le portefeuille, débit définitif à la livraison.'}}}});
  await queueAdmins(tx,`💼 Dossier #${order.number} confirmé : ${order.serviceName}. ${(order.priceCents/100).toFixed(2)} € réservés.`);
  await queueProcessingDossier(tx,order.id);
  return true;
}
export async function confirmOrderWallet(id:string,userId:string,allowInsufficient=false) {
  return serializable(async tx=>{
    const order=await tx.order.findFirst({where:{id,userId}});
    if(!order)throw new HttpError(404,'Dossier introuvable.');
    await reserveOrderWallet(tx,id,allowInsufficient);
    return id;
  });
}
export async function captureOrderWallet(tx:Prisma.TransactionClient,id:string,actorId:string) {
  const hold=await tx.orderWalletReservation.findUnique({where:{orderId:id},include:{order:true}});
  if(!hold)return false; // Legacy settlements retain their original accounting.
  if(hold.status==='CAPTURED')return true;
  if(hold.status!=='RESERVED')throw new HttpError(409,'La réservation de ce dossier a été libérée.');
  const capturedAt=new Date();
  const changed=await tx.orderWalletReservation.updateMany({where:{orderId:id,status:'RESERVED'},data:{status:'CAPTURED',capturedAt}});
  if(!changed.count)throw new HttpError(409,'Le financement du dossier a changé. Actualisez-le.');
  const user=await tx.user.findUniqueOrThrow({where:{id:hold.userId}});
  // No second deduction from spendable funds: capture only consumes the reservation.
  await tx.ledgerEntry.create({data:{userId:hold.userId,orderId:id,amountCents:0,reservedDeltaCents:-hold.amountCents,balanceAfter:user.balanceCents,kind:'ORDER_CAPTURE',reference:`wallet-order-capture:${id}`,actorId,reason:`Débit définitif de ${(hold.amountCents/100).toFixed(2)} € · dossier #${hold.order.number}`}});
  await tx.order.update({where:{id},data:{paidAt:capturedAt}});
  return true;
}
export async function releaseOrderWallet(tx:Prisma.TransactionClient,id:string,actorId:string) {
  const hold=await tx.orderWalletReservation.findUnique({where:{orderId:id},include:{order:true}});
  if(!hold)return false;
  if(hold.status==='RELEASED')return true;
  if(hold.status!=='RESERVED')throw new HttpError(409,'Le règlement de ce dossier est définitif.');
  const changed=await tx.orderWalletReservation.updateMany({where:{orderId:id,status:'RESERVED'},data:{status:'RELEASED',releasedAt:new Date()}});
  if(!changed.count)throw new HttpError(409,'Le financement du dossier a changé. Actualisez-le.');
  const credited=await tx.user.updateMany({where:{id:hold.userId,balanceCents:{lte:2_000_000_000-hold.amountCents}},data:{balanceCents:{increment:hold.amountCents}}});
  if(!credited.count)throw new HttpError(409,'Plafond de solde atteint. Ajustez le disponible avant de libérer la réservation.');
  const user=await tx.user.findUniqueOrThrow({where:{id:hold.userId}});
  await tx.ledgerEntry.create({data:{userId:hold.userId,orderId:id,amountCents:hold.amountCents,reservedDeltaCents:-hold.amountCents,balanceAfter:user.balanceCents,kind:'ORDER_RELEASE',reference:`wallet-order-release:${id}`,actorId,reason:`Réservation libérée · dossier #${hold.order.number}`}});
  return true;
}
