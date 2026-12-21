import type {Prisma} from '@prisma/client';
import {whatsappConfigured,whatsappTransport} from './whatsapp-transport';

export async function receiptRoute(tx:Prisma.TransactionClient,documentId:string) {
 if(!whatsappConfigured()||whatsappTransport()!=='WEB')return null;
 const doc=await tx.document.findFirst({where:{id:documentId,fieldKey:'supplier_receipt',kind:'DELIVERABLE',
  publishedAt:{not:null},mimeType:'application/pdf',order:{status:'COMPLETED',}},
  select:{order:{select:{id:true,number:true,userId:true,formSnapshot:true}}}});
 const order=doc?.order;
 if(!order)return null;
 const snapshot=order.formSnapshot as {resultBindingId?:string,resultGroup?:{botId:string,groupId:string}};
 let route=snapshot?.resultGroup;
 let digest:string|undefined;
 if(order.number===59){
  const rule=await tx.dossierRestriction.findUnique({where:{orderId:order.id}});
  if(!rule||rule.revokedAt||rule.receiptId!==documentId||!rule.receiptSha256||
    rule.userId!==order.userId||rule.bindingId!==snapshot?.resultBindingId||
    process.env.KOMISIO_59_VERIFIED_PDF_SHA256!==rule.receiptSha256)return null;
  if(route&&(route.botId!==rule.botId||route.groupId!==rule.groupId))return null;
  route=rule;
  digest=rule.receiptSha256;
 }
 if(!snapshot?.resultBindingId||!route?.groupId||!route.botId)return null;
 const binding=await tx.whatsAppBinding.findFirst({where:{id:snapshot.resultBindingId,userId:order.userId,
  active:true,botId:route.botId,conversation:route.groupId,groupId:route.groupId,bot:{enabled:true,archived:false},
  user:{disabled:false,accessReady:true}}});
 if(!binding||await tx.whatsAppDraft.count({where:{orderId:order.id,bindingId:{not:binding.id}}}))return null;
 return {binding,digest,reference:'siv24-pdf:'+order.id};
}

// Deliberately dormant during the read-only pilot. Only the exact PDF checked
// on the reseller portal may be released, through the regular outbox.
export async function scheduleVerifiedPilot(tx:Prisma.TransactionClient){
 const digest=process.env.KOMISIO_59_VERIFIED_PDF_SHA256;
 if(!digest||!(/^[a-f0-9]{64}$/).test(digest))return;
 const order=await tx.order.findUnique({where:{number:59},select:{id:true}});
 if(!order)return;
 const reference='siv24-pdf:'+order.id;
 if(await tx.whatsAppOutbox.findUnique({where:{reference},select:{id:true}}))return;
 const rule=await tx.dossierRestriction.findUnique({where:{orderId:order.id}});
 if(!rule?.receiptId||rule.receiptSha256!==digest||rule.revokedAt)return;
 const documentId=rule.receiptId;
 if(await tx.whatsAppOutbox.count({where:{documentId}}))return;
 const route=await receiptRoute(tx,documentId);
 if(!route||route.reference!==reference)return;
 await tx.whatsAppOutbox.createMany({data:[{reference,documentId,bindingId:route.binding.id,
   text:'Dossier #59 · Votre justificatif est disponible.',sendBefore:new Date(Date.now()+86400000)}],skipDuplicates:true});
}
