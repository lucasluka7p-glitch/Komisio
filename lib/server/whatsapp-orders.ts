import {requestProviderCancellation} from './provider-cancellation';
import type { Prisma, WhatsAppBinding, WhatsAppInbound } from '@prisma/client';
import { db, serializable } from './db';
import { HttpError } from './http';
import { decideOrderQuote } from './order-quotes';
import { confirmOrderWallet, reservedBalance } from './order-wallet';
import { euro, statusLabels } from '../catalog';
import { whatsappServiceName, whatsappText } from '../whatsapp';
import { queueAdmins } from './telegram';
import { editWhatsAppDraft } from './whatsapp-drafts';
import { orderDeliveryCaption } from '../order-delivery';
import { directProcessingEnabled } from './workflow';
import {providerTransmissionSummary} from '../provider-transmission';

type QuoteReference={orderId:string;version:number};
type Reply=(text:string,suffix?:string,documentId?:string,quote?:QuoteReference)=>Promise<unknown>;
export async function walletSummary(userId:string,tx:Prisma.TransactionClient=db) {
  const user=await tx.user.findUniqueOrThrow({where:{id:userId}});
  return `💳 *Votre portefeuille*\nDisponible : ${euro(user.balanceCents)}\nRéservé : ${euro(await reservedBalance(userId,tx))}`;
}
export async function walletReply(id:string,userId:string) {
  const order=await db.order.findFirstOrThrow({where:{id,userId},include:{walletReservation:true}});
  if(order.billingMode==='DIRECT')return `✅ *Dossier #${order.number} reçu*\nEnregistré dans Komisio. Aucun paiement demandé.\nstatut ${order.number} pour le suivi.`;
  if(order.walletReservation?.status==='RESERVED')return `✅ *Dossier #${order.number} confirmé*\n${euro(order.walletReservation.amountCents)} réservés sur le solde.\nDébit définitif à la livraison.\nstatut ${order.number} pour le suivi.`;
  if(order.paidAt)return `✅ *Dossier #${order.number} déjà réglé*\n${statusLabels[order.status]} · aucun nouveau prélèvement.`;
  const user=await db.user.findUniqueOrThrow({where:{id:userId}});
  const missing=Math.max(0,order.priceCents-user.balanceCents);
  const root=(process.env.APP_URL||'').replace(/\/$/,'');
  return `💳 *Dossier #${order.number} · Solde insuffisant*\nIl manque ${euro(missing)}. Aucun montant réservé.\n${root?root+'/wallet\n':''}Rechargez ou contactez le support.\nPuis : confirmer ${order.number}`;
}
function quoteText(order:{number:number;serviceId:string;serviceName:string;priceCents:number}) {
  return `💬 *Devis #${order.number} · ${euro(order.priceCents)}*\n${whatsappServiceName(order.serviceId,order.serviceName)}\nLe montant sera réservé sur votre solde.\naccepter ${order.number} · refuser ${order.number}`;
}
export async function cancelOrderByOwner(id:string,userId:string) {
  return serializable(async tx=>{
    const order=await tx.order.findFirst({where:{id,userId},include:{payments:{select:{status:true}},walletReservation:true}});
    if(!order)throw new HttpError(404,'Dossier introuvable.');
    if(order.status==='CANCELLED')return order;
    if(!['AWAITING_QUOTE','QUOTE_PROPOSED','AWAITING_PAYMENT'].includes(order.status)||order.paidAt||order.walletReservation||order.payments.some(payment=>!['EXPIRED','FAILED'].includes(payment.status)))throw new HttpError(409,`Dossier #${order.number} déjà engagé. Contactez le support pour demander son annulation.`);
    const updated=await tx.order.update({where:{id},data:{status:'CANCELLED',events:{create:{status:'CANCELLED',actorId:userId,note:'Annulation demandée par le revendeur avant traitement. Aucun débit.'}}}});
    await tx.auditLog.create({data:{actorId:userId,action:'ORDER_CANCELLED_BY_OWNER',targetId:id,details:{number:order.number}}});
    await queueAdmins(tx,`Dossier #${order.number} annulé par le revendeur avant traitement.`);
    return updated;
  });
}
export async function handleWhatsAppOrderCommand(binding:WhatsAppBinding,job:WhatsAppInbound,command:{command:string;argument:string},reply:Reply) {
  const name=command.command;
  if(!['statut','devis','accepter','refuser','confirmer','payer','livrable','annuler'].includes(name))return false;
  if(['devis','accepter','refuser','payer'].includes(name)&&await directProcessingEnabled()){await reply('Les dossiers passent en traitement direct, sans devis ni paiement demandé.\nvoir pour vérifier le dossier · valider pour le déposer.');return true;}
  if(['annuler','confirmer'].includes(name)&&!command.argument&&await db.whatsAppDraft.findFirst({where:{bindingId:binding.id,status:{in:['OPEN','SUBMITTING']}}}))return false;
  const match=command.argument?command.argument.match(/^#?(\d{1,10})(?:\s+(\d{1,9}))?$/):null;
  if(command.argument&&!match)throw new HttpError(400,`Exemple : ${name} 1042`);
  const number=match?Number(match[1]):undefined;
  if(number!==undefined&&(!Number.isSafeInteger(number)||number<1))throw new HttpError(400,'Indiquez le numéro du dossier.');
  if(name==='statut'){
    const orders=await db.order.findMany({where:{userId:binding.userId,...(number?{number}:{})},include:{walletReservation:true,presidentSivSubmissions:{orderBy:{createdAt:'desc'},take:1,select:{status:true,externalReference:true,externalStatus:true}}},orderBy:{createdAt:'desc'},take:number?1:5});
    const drafts=await db.whatsAppDraft.findMany({where:{userId:binding.userId,status:{in:['OPEN','SUBMITTING']},...(number?{number}:{})},include:{service:{select:{name:true}}},orderBy:{createdAt:'desc'},take:number?1:3});
    const lines=orders.map(order=>{const registration=(order.fields as Record<string,string>).registration;return `*#${order.number}${registration?' · '+whatsappText(registration):''}*\n${whatsappServiceName(order.serviceId,order.serviceName)} · ${order.status==='AWAITING_PAYMENT'?'À confirmer / solde à recharger':statusLabels[order.status]}${order.walletReservation?.status==='RESERVED'?' · '+euro(order.walletReservation.amountCents)+' réservés':''}${order.presidentSivSubmissions.length?'\n'+providerTransmissionSummary(order.presidentSivSubmissions[0]):''}`;});
    lines.push(...drafts.map(draft=>`*#${draft.number}* · ${whatsappServiceName(draft.serviceId,draft.service.name)}\nDocuments en préparation · voir pour reprendre.`));
    await reply(lines.join('\n\n')||'Aucun dossier correspondant.\nservices pour ouvrir un dossier.');return true;
  }
  if(name==='devis'){
    const orders=await db.order.findMany({where:{userId:binding.userId,status:'QUOTE_PROPOSED',...(number?{number}:{})},orderBy:{createdAt:'desc'},take:5});
    if(!orders.length)await reply('Aucun devis à confirmer.\nstatut pour suivre les dossiers.');
    for(const order of orders)await reply(quoteText(order),'quote:'+order.id,undefined,{orderId:order.id,version:order.quoteVersion});
    return true;
  }
  let order=number?await db.order.findFirst({where:{number,userId:binding.userId}}):null;
  if(!number){
    const candidates=await db.order.findMany({where:{userId:binding.userId,...(name==='annuler'?{status:{in:['AWAITING_QUOTE','QUOTE_PROPOSED','AWAITING_PAYMENT','PROCESSING','ACTION_REQUIRED']}}:name==='livrable'?{status:'COMPLETED'}:{status:{in:['QUOTE_PROPOSED','AWAITING_PAYMENT']},...(name==='accepter'||name==='refuser'?{requiresQuote:true}:{})})},orderBy:{createdAt:'desc'},take:6});
    if(candidates.length!==1){await reply(candidates.length?`Quel dossier ?\n${candidates.slice(0,5).map(o=>`#${o.number} · ${whatsappServiceName(o.serviceId,o.serviceName)} · ${euro(o.priceCents)}`).join('\n')}\nExemple : ${name} ${candidates[0].number}`:'Aucun dossier en attente pour cette action.\nstatut pour consulter le suivi.');return true;}
    order=candidates[0];
  }
  if(!order){
    const draft=number?await db.whatsAppDraft.findFirst({where:{number,userId:binding.userId,status:'OPEN'}}):null;
    if(draft){
      if(name==='annuler'){await editWhatsAppDraft(draft.id,binding.userId,false,{action:'cancel',expectedVersion:draft.version});await reply(`✅ Dossier #${draft.number} annulé.\nAucun débit.`);return true;}
      if(name==='confirmer'||name==='payer'){
        const result=await editWhatsAppDraft(draft.id,binding.userId,false,{action:'submit',expectedVersion:draft.version});
        const submitted=await db.order.findUniqueOrThrow({where:{id:result.draft.orderId!}});
        await reply(submitted.requiresQuote?`✅ Dossier #${submitted.number} déposé.\nVotre devis sera envoyé après étude.`:await walletReply(submitted.id,binding.userId));return true;
      }
      await reply(`📁 Dossier #${draft.number} en préparation.\nvoir pour vérifier les pièces avant de valider.`);return true;
    }
    throw new HttpError(404,'Dossier introuvable sur votre compte.');
  }
  if(name==='annuler'&&['PROCESSING','ACTION_REQUIRED'].includes(order.status)){const result=await requestProviderCancellation(order.id,binding.userId);if(result.status!=='CONFIRMED')await reply(result.text);return true;}
  if(name==='annuler'){await cancelOrderByOwner(order.id,binding.userId);await reply(`✅ Dossier #${order.number} annulé.\nAucun débit.`);return true;}
  if(name==='livrable'){
    const documents=await db.document.findMany({where:{orderId:order.id,publishedAt:{not:null},kind:'DELIVERABLE'},orderBy:[{createdAt:'asc'},{id:'asc'}]});
    if(order.status!=='COMPLETED'||!documents.length)throw new HttpError(409,`Dossier #${order.number} · Livrable pas encore disponible.`);
    for(const document of documents)await reply(orderDeliveryCaption(order),'deliverable:'+document.id,document.id);return true;
  }
  const decline=name==='refuser';
  if(order.requiresQuote&&!order.quoteAcceptedAt){
    if(decline&&order.status==='QUOTE_REJECTED'){await reply(`Devis #${order.number} déjà refusé.`);return true;}
    if(order.status!=='QUOTE_PROPOSED')throw new HttpError(409,`Dossier #${order.number} · Le devis est en cours de préparation.`);
    const explicitVersion=match?.[2]?Number(match[2]):undefined;
    if(explicitVersion===undefined){
      // Only a quote actually delivered before this command may be accepted implicitly.
      const cutoff=new Date(Math.min(job.createdAt.getTime(),job.messageAt.getTime()+999));
      const shown=await db.whatsAppOutbox.findFirst({where:{quoteOrderId:order.id,status:'SENT',sentAt:{lte:cutoff},binding:{userId:binding.userId,botId:binding.botId,conversation:binding.conversation}},orderBy:[{sentAt:'desc'},{createdAt:'desc'}]});
      if(shown?.quoteVersion!==order.quoteVersion){await reply('Vérifiez le prix actuel avant de confirmer.\n'+quoteText(order),'current-quote',undefined,{orderId:order.id,version:order.quoteVersion});return true;}
    }
    await decideOrderQuote(order.id,binding.userId,{action:decline?'reject':'accept',quoteVersion:explicitVersion??order.quoteVersion});
  }else{
    if(decline)throw new HttpError(409,`Dossier #${order.number} déjà confirmé. Contactez le support pour une annulation.`);
    if(order.requiresQuote&&match?.[2]&&Number(match[2])!==order.quoteVersion)throw new HttpError(409,'Le devis a changé. Consultez devis pour vérifier le montant.');
    await confirmOrderWallet(order.id,binding.userId,true);
  }
  await reply(decline?`✅ Devis #${order.number} refusé.\nAucun montant réservé.`:await walletReply(order.id,binding.userId));
  return true;
}
