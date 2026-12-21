import {receiptRoute} from './receipt-route';
import type { Prisma } from '@prisma/client';
import { orderDeliveryCaption } from '../order-delivery';
import { queueNotification } from './telegram';
import { queueWhatsAppUserNotification } from './whatsapp';
/** Publish and queue each file once; repeating a save cannot debit or resend it. */
export async function publishOrderDeliverables(tx:Prisma.TransactionClient,orderId:string,documentIds:string[],actorId:string){
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId},include:{user:true}});
 const pending=await tx.document.findMany({where:{id:{in:documentIds},orderId,kind:'DELIVERABLE',publishedAt:null},orderBy:[{createdAt:'asc'},{id:'asc'}]});
 if(!pending.length)return 0;
 const caption=orderDeliveryCaption(order);
 for(const document of pending){
  await tx.document.update({where:{id:document.id},data:{publishedAt:new Date()}});
  const message=document.fieldKey==='supplier_receipt'
    ?'✅ Accusé positif\n'+caption+'\n📎 Démarche terminée. Votre justificatif est joint.'
    :caption;
  if(document.fieldKey==='supplier_receipt'){
   const route=await receiptRoute(tx,document.id);
   if(route)await tx.whatsAppOutbox.upsert({where:{reference:route.reference},update:{},
    create:{reference:route.reference,bindingId:route.binding.id,documentId:document.id,
     text:message.slice(0,3800),sendBefore:new Date(Date.now()+7*86400000)}});
   continue;
  }
  await queueWhatsAppUserNotification(tx,order.userId,message,document.id,undefined,`delivery:${order.id}:${document.id}`,order.id);
 }
 await queueNotification(tx,order.user.telegramId,`${caption}\n\n${pending.length} livrable${pending.length>1?'s':''} disponible${pending.length>1?'s':''} dans votre espace Komisio.`);
 await tx.auditLog.create({data:{actorId,action:'ORDER_DELIVERABLES_PUBLISH',targetId:orderId,details:{documentIds:pending.map(doc=>doc.id),count:pending.length}}});
 return pending.length;
}
