import type {Prisma,WhatsAppBinding} from '@prisma/client';
import {db,serializable} from './db';
import {HttpError} from './http';
import {storeFile,loadFile,removeFile} from './storage';
import {requestProviderCancellation} from './provider-cancellation';
/** A correction keeps the original evidence private, with independent immutable file objects. */
export async function prepareWhatsAppCorrection(binding:WhatsAppBinding,number:number){
 const order=await db.order.findFirst({where:{number,userId:binding.userId},include:{presidentSivSubmissions:{orderBy:{createdAt:'desc'},take:1},documents:{where:{kind:'ATTACHMENT'}}}});
 if(!order)throw new HttpError(404,'Dossier introuvable sur votre compte.');
 if(order.billingMode!=='DIRECT')throw new HttpError(409,'Contactez le support pour corriger un dossier avec un règlement engagé.');
 if(order.status==='COMPLETED')throw new HttpError(409,'Ce dossier est déjà terminé. Aucun remplacement ne sera envoyé automatiquement.');
 const existing=await db.whatsAppDraft.findUnique({where:{replacesOrderId:order.id}});
 if(existing){if(existing.status!=='OPEN')throw new HttpError(409,'Ce remplacement est déjà clôturé. Consultez statut pour retrouver sa suite.');return existing;}
 const original=await db.whatsAppDraft.findFirst({where:{orderId:order.id,userId:binding.userId},include:{files:true}});
 const staged:{storageKey:string;fileName:string;mimeType:string;bytes:number;fieldKey:string|null;detectedKeys:string[];extraction:Prisma.InputJsonValue;ocrStatus:string;originalId:string}[]=[];
 try{
  const files=original?.files||order.documents.map(d=>({...d,extraction:{},ocrStatus:'DONE'}));
  for(const file of files)staged.push({storageKey:await storeFile(await loadFile(file.storageKey)),fileName:file.fileName,mimeType:file.mimeType,bytes:file.bytes,fieldKey:file.fieldKey,detectedKeys:file.detectedKeys,extraction:(file.extraction||{}) as Prisma.InputJsonValue,ocrStatus:file.ocrStatus,originalId:file.id});
  const state=(original?.ocrState||{}) as Prisma.JsonObject;
  return await serializable(async tx=>{
   const already=await tx.whatsAppDraft.findUnique({where:{replacesOrderId:order.id}});if(already)return already;
   const fresh=await tx.order.findUniqueOrThrow({where:{id:order.id}});if(fresh.status==='COMPLETED')throw new HttpError(409,'Le dossier vient d’être terminé. Aucun remplacement envoyé.');
   const draft=await tx.whatsAppDraft.create({data:{bindingId:binding.id,userId:binding.userId,serviceId:order.serviceId,sourceMessageId:'correction:'+order.id,replacesOrderId:order.id,customerName:order.customerName,fields:order.fields as Prisma.InputJsonValue,ocrState:{...state,correctionMode:true,correctionReady:false,providerAnswers:{...((state.providerAnswers||{}) as Prisma.JsonObject),...((order.presidentSivSubmissions[0]?.overrides||{}) as Prisma.JsonObject)}},version:1,files:{create:staged.map(({originalId,...f})=>({...f,sourceMessageId:'correction:'+order.id+':'+originalId}))}}});
   await tx.auditLog.create({data:{actorId:binding.userId,action:'WHATSAPP_CORRECTION_PREPARED',targetId:draft.id,details:{replacesOrderId:order.id,number:draft.number}}});
   return draft;
  });
 }finally{
  // Never delete a file whose database commit outcome is uncertain.
  for(const file of staged){try{if(!await db.whatsAppFile.findUnique({where:{storageKey:file.storageKey},select:{id:true}}))await removeFile(file.storageKey);}catch{}}
 }
}
export async function startCorrectionCancellation(draftId:string,userId:string){
 const draft=await db.whatsAppDraft.findFirstOrThrow({where:{id:draftId,userId}});
 if(draft.replacesOrderId){await db.whatsAppDraft.update({where:{id:draft.id},data:{ocrState:{...((draft.ocrState||{}) as Prisma.JsonObject),correctionReady:true},version:{increment:1},autoCheckVersion:-1}});return requestProviderCancellation(draft.replacesOrderId,userId);}
}
