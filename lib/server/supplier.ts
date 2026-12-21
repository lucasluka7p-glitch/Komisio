import type { Prisma } from '@prisma/client';
import { db } from './db';
import { workflowSettings } from './workflow';
import { supplierPacket } from '../supplier-packet';
import { sendWhatsAppWebMessage,whatsappConfigured,whatsappTransport } from './whatsapp-transport';
import {whatsappDeliveryFailure} from '../whatsapp-delivery';
import { whatsappBridgeSessions } from './whatsapp-bots';
import { loadFile,MAX_FILE_BYTES } from './storage';
import { supplierDownloadUrl } from './supplier-download';

async function destination(tx:Prisma.TransactionClient,allowPaused=false){
 const settings=await workflowSettings(tx);
 if(!settings||settings.processingDestination!=='WHATSAPP_GROUP'||(!allowPaused&&!settings.supplierEnabled)||!settings.supplierBotId||!settings.supplierGroupId)return null;
 const bot=await tx.whatsAppBot.findUnique({where:{id:settings.supplierBotId}});
 if(!bot?.enabled||bot.archived)return null;
 return {...settings,botId:bot.id,groupId:settings.supplierGroupId,groupName:settings.supplierGroupName||'Fournisseur'};
}
export async function queueSupplierDossier(tx:Prisma.TransactionClient,orderId:string,manualKey?:string){
 const target=await destination(tx,true);if(!target)return false;
 if(await tx.presidentSivSubmission.findFirst({where:{orderId,status:{not:'CANCELLED'}}}))return false;
 const reference=manualKey?`supplier:${orderId}:manual:${manualKey}`:`supplier:${orderId}:initial`;
 if(await tx.supplierDispatch.findUnique({where:{reference}}))return false;
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId},include:{documents:{where:{kind:'ATTACHMENT'},orderBy:[{createdAt:'asc'},{id:'asc'}]},walletReservation:true}});
 if(!['PROCESSING','ACTION_REQUIRED'].includes(order.status)||(order.billingMode!=='DIRECT'&&!order.paidAt&&order.walletReservation?.status!=='RESERVED'))return false;
 const texts=supplierPacket(order),snapshot=order.formSnapshot as {requiredDocuments?:{key:string;label:string}[]};
 const dispatch=await tx.supplierDispatch.create({data:{reference,orderId,botId:target.botId,groupId:target.groupId,groupName:target.groupName,configVersion:target.supplierVersion}});
 let position=0;
 for(const text of texts)await tx.supplierMessage.create({data:{dispatchId:dispatch.id,position:position++,reference:`${reference}:text:${position}`,text}});
 for(const [index,document] of order.documents.entries()){
  const label=snapshot.requiredDocuments?.find(def=>def.key===document.fieldKey)?.label||'Pièce jointe';
  await tx.supplierMessage.create({data:{dispatchId:dispatch.id,position:position++,reference:`${reference}:file:${document.id}`,documentId:document.id,text:`📎 Dossier #${order.number} · ${index+1}/${order.documents.length}\n${label.slice(0,150)} · ${document.fileName.slice(0,180)}`}});
 }
 return true;
}
export async function queueSupplierSupplement(tx:Prisma.TransactionClient,orderId:string,documentId?:string,note?:{id:string;text:string}){
 const target=await destination(tx,true);if(!target)return;
 const previous=await tx.supplierDispatch.findFirst({where:{orderId,groupId:target.groupId,botId:target.botId},orderBy:{createdAt:'asc'}});if(!previous)return;
 if(documentId&&await tx.supplierMessage.findFirst({where:{documentId,status:{not:'CANCELLED'},dispatch:{orderId,groupId:target.groupId,botId:target.botId}}}))return;
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId}});if(!['PROCESSING','ACTION_REQUIRED'].includes(order.status))return;
 const reference=`supplier:${orderId}:${documentId?'extra:'+documentId:'note:'+note?.id}`;
 if(await tx.supplierDispatch.findUnique({where:{reference}}))return;
 const dispatch=await tx.supplierDispatch.create({data:{reference,orderId,botId:target.botId,groupId:target.groupId,groupName:target.groupName,configVersion:target.supplierVersion,kind:documentId?'ATTACHMENT':'NOTE'}});
 const text=`📎 Complément · dossier #${order.number}${note?'\n'+note.text:''}`;
 const parts=note?text.match(/[\s\S]{1,3400}/g)||[]:[text];
 for(const [position,part] of parts.entries())await tx.supplierMessage.create({data:{dispatchId:dispatch.id,position,reference:`${reference}:${position}`,text:part,...(documentId?{documentId}:{})}});
}
export async function queueSupplierCancellation(tx:Prisma.TransactionClient,orderId:string){
 await tx.supplierMessage.updateMany({where:{status:'PENDING',dispatch:{orderId}},data:{status:'CANCELLED',error:'Dossier annulé avant l’envoi.'}});
 const target=await destination(tx,true);if(!target)return;
 if(!await tx.supplierMessage.findFirst({where:{status:{in:['SENT','SENDING','UNKNOWN']},dispatch:{orderId,botId:target.botId,groupId:target.groupId}}}))return;
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId}}),reference=`supplier:${orderId}:cancelled`;
 if(await tx.supplierDispatch.findUnique({where:{reference}}))return;
 await tx.supplierDispatch.create({data:{reference,orderId,botId:target.botId,groupId:target.groupId,groupName:target.groupName,configVersion:target.supplierVersion,kind:'CANCELLED',messages:{create:{position:0,reference,text:`⚠️ Dossier #${order.number} annulé. Ne pas poursuivre le traitement.`}}}});
}
export async function processSupplierOutbox(){
 if(!whatsappConfigured()||whatsappTransport()!=='WEB')return {configured:false,sent:0};
 const target=await destination(db);if(!target)return {configured:false,sent:0};
 const expired=new Date(Date.now()-5*60000);
 await db.supplierMessage.updateMany({where:{status:'SENDING',lockedAt:{lt:expired}},data:{status:'UNKNOWN',error:'Envoi interrompu : vérifier le groupe avant toute relance.'}});
 await db.workflowSettings.updateMany({where:{id:'platform',sendingAt:{lt:expired}},data:{sendingAt:null}});
 let sessions:Awaited<ReturnType<typeof whatsappBridgeSessions>>;
 try{sessions=await whatsappBridgeSessions();}catch{return {configured:true,sent:0,waitingForConnection:true};}
 if(!sessions.some(session=>session.id===target.botId&&session.connected))return {configured:true,sent:0,waitingForConnection:true};
 const lease=new Date();
 const lock=await db.workflowSettings.updateMany({where:{id:'platform',processingDestination:'WHATSAPP_GROUP',supplierEnabled:true,supplierVersion:target.supplierVersion,sendingAt:null},data:{sendingAt:lease}});
 if(!lock.count)return {configured:true,sent:0};
 try{
  const message=await db.supplierMessage.findFirst({where:{status:'PENDING',dispatch:{botId:target.botId,groupId:target.groupId,configVersion:target.supplierVersion,messages:{none:{status:{in:['UNKNOWN','SENDING','FAILED']}}}}},orderBy:[{dispatch:{createdAt:'asc'}},{dispatchId:'asc'},{position:'asc'}],include:{dispatch:{include:{order:true}},document:true}});
  if(!message)return {configured:true,sent:0};
  if(message.nextAttemptAt&&message.nextAttemptAt.getTime()>Date.now())return {configured:true,sent:0,waitingForRetry:true};
  const order=message.dispatch.order;
  if(['CANCELLED','QUOTE_REJECTED'].includes(order.status)&&message.dispatch.kind!=='CANCELLED'){
   await db.supplierMessage.updateMany({where:{dispatchId:message.dispatchId,status:'PENDING'},data:{status:'CANCELLED',error:'Dossier fermé avant l’envoi.'}});return {configured:true,sent:0};
  }
  const claimed=await db.supplierMessage.updateMany({where:{id:message.id,status:'PENDING'},data:{status:'SENDING',lockedAt:lease,attempts:{increment:1}}});if(!claimed.count)return {configured:true,sent:0};
  try{
   let media:{base64:string;mimeType:string;filename:string}|undefined,text=message.text;
   if(message.documentId){
    const file=message.document;
    if(!file||file.orderId!==order.id||file.kind!=='ATTACHMENT')throw Error('Invalid supplier attachment');
    if(file.bytes>MAX_FILE_BYTES)text+='\nFichier volumineux · lien privé valable 7 jours :\n'+supplierDownloadUrl(message.id);
    else media={base64:Buffer.from(await loadFile(file.storageKey)).toString('base64'),mimeType:file.mimeType,filename:file.fileName.replace(/[\x00-\x1f/\\]/g,'_').slice(0,100)};
   }
   const providerMessageId=await sendWhatsAppWebMessage({botId:target.botId,id:`supplier:${message.id}:${message.attempts+1}`,to:target.groupId,groupId:target.groupId,text,media});
   await db.supplierMessage.update({where:{id:message.id},data:{status:'SENT',sentAt:new Date(),lockedAt:null,providerMessageId,error:null,nextAttemptAt:null}});return {configured:true,sent:1};
  }catch(error){
   await db.supplierMessage.update({where:{id:message.id},data:{...whatsappDeliveryFailure(error,message.attempts+1),lockedAt:null}});return {configured:true,sent:0};
  }
 }finally{await db.workflowSettings.updateMany({where:{id:'platform',sendingAt:lease},data:{sendingAt:null}});}
}
