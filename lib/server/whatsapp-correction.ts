import type {Prisma} from '@prisma/client';
import {db,serializable} from './db';
import {HttpError} from './http';
import {storeFile,loadFile,removeFile} from './storage';
import {correctionSource} from './correction-policy';
import {preparePresidentSiv} from '../presidentsiv';
import {randomUUID} from 'node:crypto';

// Site-only drafts share the form storage. This inactive binding cannot
// receive messages, trigger automatic submission or route a notification.
async function webBinding(userId:string){
 const marker='web:'+userId;
 return db.whatsAppBinding.upsert({
   where:{botId_phone_conversation:{botId:'primary',phone:marker,conversation:marker}},
   create:{phone:marker,conversation:marker,userId,active:false},update:{},
 });
}
/** A correction keeps the original evidence private, with independent immutable file objects. */
export async function prepareWhatsAppCorrection(binding:{id?:string;userId:string},number:number,actorId=binding.userId){
 const order=await db.order.findFirst({where:{number,userId:binding.userId},include:{presidentSivSubmissions:{orderBy:{createdAt:'desc'},take:1},documents:{where:{kind:'ATTACHMENT'}}}});
 if(!order)throw new HttpError(404,'Dossier introuvable sur votre compte.');

 const source=await correctionSource(db,order.id,binding.userId);
 const snapshot=order.formSnapshot as {resultBindingId?:string|null;siteAnswers?:Prisma.JsonObject};
 const original=await db.whatsAppDraft.findFirst({where:{orderId:order.id,userId:binding.userId},orderBy:{createdAt:'desc'},include:{files:true}});
 const route=snapshot.resultBindingId===undefined?original?.bindingId:snapshot.resultBindingId;
 if(binding.id&&route&&route!==binding.id)throw new HttpError(403,'Ouvrez la conversation d’origine ou utilisez Mes dossiers dans Komisio.');
 const submission=order.presidentSivSubmissions[0];
 const previousValues=submission?preparePresidentSiv({...order,fields:submission.sourceFields},submission.overrides as Record<string,string>).fields:[];
 const answers=Object.fromEntries(previousValues.filter(field=>field.value).map(field=>[field.key,field.value]));
 const existing=await db.whatsAppDraft.findUnique({where:{replacesOrderId:order.id}});
 if(existing&&existing.status!=='CANCELLED'){
   if(existing.status!=='OPEN')throw new HttpError(409,'Ce dossier a déjà été repris. Utilisez modifier #'+existing.number+' pour corriger la nouvelle version.');
   if(binding.id&&existing.bindingId!==binding.id){
     const prior=await db.whatsAppBinding.findUniqueOrThrow({where:{id:existing.bindingId}});
     if(prior.conversation!=='web:'+binding.userId)throw new HttpError(403,'Reprenez la correction dans la conversation d’origine.');
     return db.whatsAppDraft.update({where:{id:existing.id,status:'OPEN',bindingId:prior.id},data:{bindingId:binding.id,version:{increment:1},reviewedVersion:null}});
   }
   return existing;
 }
 if(source.state==='withdrawn'&&!existing)throw new HttpError(409,'Ce dossier est déjà annulé.');
 const bindingId=binding.id||(await webBinding(binding.userId)).id;
 const key='correction:'+order.id+':'+randomUUID();
 const staged:{storageKey:string;fileName:string;mimeType:string;bytes:number;fieldKey:string|null;detectedKeys:string[];extraction:Prisma.InputJsonValue;ocrStatus:string;originalId:string}[]=[];
 try{
  const files=order.documents.map(d=>{
    const prior=original?.files.find(file=>file.documentId===d.id||file.storageKey===d.storageKey);
    return {...d,fieldKey:d.fieldKey||'supporting_document',extraction:prior?.extraction||{},ocrStatus:prior?.ocrStatus||'DONE'};
  });
  for(const file of files)staged.push({storageKey:await storeFile(await loadFile(file.storageKey)),fileName:file.fileName,mimeType:file.mimeType,bytes:file.bytes,fieldKey:file.fieldKey,detectedKeys:file.detectedKeys,extraction:(file.extraction||{}) as Prisma.InputJsonValue,ocrStatus:file.ocrStatus,originalId:file.id});
  const state=(original?.ocrState||{}) as Prisma.JsonObject;
  return await serializable(async tx=>{
   if(existing)await tx.whatsAppDraft.update({where:{id:existing.id,status:'CANCELLED'},data:{replacesOrderId:null}});
   const already=await tx.whatsAppDraft.findUnique({where:{replacesOrderId:order.id}});
   if(already)throw new HttpError(409,'Correction déjà ouverte. Actualisez le dossier.');
   await correctionSource(tx,order.id,binding.userId);
   const draft=await tx.whatsAppDraft.create({data:{
     bindingId,userId:binding.userId,serviceId:order.serviceId,sourceMessageId:key,replacesOrderId:order.id,
     customerName:order.customerName,fields:order.fields as Prisma.InputJsonValue,version:1,
     ocrState:{...state,correctionMode:true,fundedOrderNumber:order.billingMode==='PREPAID'?number:null,correctionReady:false,userEditing:false,ownershipReviewVersion:null,
       providerAnswers:{...snapshot.siteAnswers,...((state.providerAnswers||{}) as Prisma.JsonObject),
         ...answers,...((submission?.overrides||{}) as Prisma.JsonObject)}},
     files:{create:staged.map(({originalId,...f})=>({...f,sourceMessageId:key+':'+originalId}))}
   }});
   await tx.auditLog.create({data:{actorId,action:'WHATSAPP_CORRECTION_PREPARED',targetId:draft.id,details:{replacesOrderId:order.id,number:draft.number}}});
   return draft;
  });
 }finally{
  // Never delete a file whose database commit outcome is uncertain.
  for(const file of staged){try{if(!await db.whatsAppFile.findUnique({where:{storageKey:file.storageKey},select:{id:true}}))await removeFile(file.storageKey);}catch{}}
 }
}
