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

const ACTIVE=['OPEN','SUBMITTING'];
export const webMarker=(userId:string)=>'web:'+userId;
/** Liaison web historique du compte (une seule, partagée par les anciennes corrections web). */
export function isLegacyWebBinding(binding:{userId:string;active:boolean;conversation:string;phone:string},userId:string){
 return !binding.active&&binding.userId===userId&&binding.conversation===webMarker(userId)&&binding.phone===webMarker(userId);
}
/**
 * Toute liaison web du compte : l'ancienne liaison partagée ou une liaison web dédiée à une correction
 * (phone « web:<userId>:correction:<orderId> », même conversation « web:<userId> », inactive).
 */
export function isWebCorrectionBinding(binding:{userId:string;active:boolean;conversation:string;phone:string},userId:string){
 const marker=webMarker(userId);
 return !binding.active&&binding.userId===userId&&binding.conversation===marker&&(binding.phone===marker||binding.phone.startsWith(marker+':correction:'));
}
function isUniqueConflict(error:unknown){
 return !!error&&typeof error==='object'&&(error as {code?:unknown}).code==='P2002';
}
/** Liaison web dédiée à la correction d'un dossier : évite l'index « un brouillon ouvert par conversation ». */
async function dedicatedWebBinding(userId:string,orderId:string){
 const marker=webMarker(userId),phone=marker+':correction:'+orderId;
 return db.whatsAppBinding.upsert({
  where:{botId_phone_conversation:{botId:'primary',phone,conversation:marker}},
  create:{phone,conversation:marker,userId,active:false},update:{},
 });
}
/** Choisit une liaison web libre : l'ancienne liaison partagée si elle n'a aucun brouillon ouvert, sinon une liaison dédiée au dossier. */
async function freeWebBindingId(userId:string,orderId:string){
 const shared=await webBinding(userId);
 const busy=await db.whatsAppDraft.findFirst({where:{bindingId:shared.id,status:{in:ACTIVE}},select:{id:true,replacesOrderId:true}});
 if(!busy)return shared.id;
 const marker=webMarker(userId);
 // Réutiliser une liaison web dédiée libre du même compte avant d'en créer une nouvelle (pas d'accumulation).
 const free=await db.whatsAppBinding.findFirst({
  where:{userId,active:false,conversation:marker,phone:{startsWith:marker+':correction:'},drafts:{none:{status:{in:ACTIVE}}}},
  orderBy:[{createdAt:'asc'},{id:'asc'}],select:{id:true},
 });
 if(free)return free.id;
 return (await dedicatedWebBinding(userId,orderId)).id;
}
async function conflictMessage(bindingId:string,orderId:string){
 const other=await db.whatsAppDraft.findFirst({where:{bindingId,status:{in:ACTIVE}},select:{number:true,replacesOrderId:true},orderBy:{createdAt:'desc'}});
 if(other&&other.replacesOrderId!==orderId)return `Le brouillon #${other.number} est déjà ouvert sur cette conversation. Terminez-le ou annulez-le avant de lancer cette correction.`;
 return 'Cette correction n’a pas pu être ouverte. Actualisez le dossier puis réessayez.';
}

/** Reprend une correction déjà ouverte ; depuis WhatsApp, la rapatrie depuis une liaison web si besoin. */
async function reuseCorrection(existing:{id:string;bindingId:string},binding:{id?:string;userId:string},orderId:string){
 if(binding.id&&existing.bindingId!==binding.id){
  const prior=await db.whatsAppBinding.findUniqueOrThrow({where:{id:existing.bindingId}});
  if(!isWebCorrectionBinding(prior,binding.userId))throw new HttpError(403,'Reprenez la correction dans la conversation d’origine.');
  try{
   return await db.whatsAppDraft.update({where:{id:existing.id,status:'OPEN',bindingId:prior.id},data:{bindingId:binding.id,version:{increment:1},reviewedVersion:null}});
  }catch(error){
   if(!isUniqueConflict(error))throw error;
   throw new HttpError(409,await conflictMessage(binding.id,orderId));
  }
 }
 return db.whatsAppDraft.findUniqueOrThrow({where:{id:existing.id}});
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
   return reuseCorrection(existing,binding,order.id);
 }
 if(source.state==='withdrawn'&&!existing)throw new HttpError(409,'Ce dossier est déjà annulé.');
 let bindingId=binding.id||(await freeWebBindingId(binding.userId,order.id));
 const key='correction:'+order.id+':'+randomUUID();
 const staged:{storageKey:string;fileName:string;mimeType:string;bytes:number;fieldKey:string|null;detectedKeys:string[];extraction:Prisma.InputJsonValue;ocrStatus:string;originalId:string}[]=[];
 try{
  const files=order.documents.map(d=>{
    const prior=original?.files.find(file=>file.documentId===d.id||file.storageKey===d.storageKey);
    return {...d,fieldKey:d.fieldKey||'supporting_document',extraction:prior?.extraction||{},ocrStatus:prior?.ocrStatus||'DONE'};
  });
  for(const file of files)staged.push({storageKey:await storeFile(await loadFile(file.storageKey)),fileName:file.fileName,mimeType:file.mimeType,bytes:file.bytes,fieldKey:file.fieldKey,detectedKeys:file.detectedKeys,extraction:(file.extraction||{}) as Prisma.InputJsonValue,ocrStatus:file.ocrStatus,originalId:file.id});
  const state=(original?.ocrState||{}) as Prisma.JsonObject;
  const create=()=>serializable(async tx=>{
   if(existing)await tx.whatsAppDraft.update({where:{id:existing.id,status:'CANCELLED'},data:{replacesOrderId:null}});
   const already=await tx.whatsAppDraft.findUnique({where:{replacesOrderId:order.id}});
   if(already){
    if(already.status==='OPEN')return reuseCorrection(already,binding,order.id);
    throw new HttpError(409,'Correction déjà ouverte. Actualisez le dossier.');
   }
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
  let targetBindingId=bindingId;
  for(let attempt=0;;attempt++){
   try{
    return await create();
   }catch(error){
    if(!isUniqueConflict(error))throw error;
    // Double clic ou correction concurrente du même dossier : reprendre le brouillon déjà créé.
    const same=await db.whatsAppDraft.findUnique({where:{replacesOrderId:order.id}});
    if(same&&same.status!=='CANCELLED'){
     if(same.status!=='OPEN')throw new HttpError(409,'Ce dossier a déjà été repris. Utilisez modifier #'+same.number+' pour corriger la nouvelle version.');
     return reuseCorrection(same,binding,order.id);
    }
    // Correction web : la liaison choisie a été prise entre-temps par un autre dossier, basculer sur la liaison dédiée.
    if(!binding.id&&attempt===0){
     const dedicated=await dedicatedWebBinding(binding.userId,order.id);
     if(dedicated.id!==targetBindingId){targetBindingId=dedicated.id;bindingId=dedicated.id;continue;}
    }
    throw new HttpError(409,await conflictMessage(targetBindingId,order.id));
   }
  }
 }finally{
  // Never delete a file whose database commit outcome is uncertain.
  for(const file of staged){try{if(!await db.whatsAppFile.findUnique({where:{storageKey:file.storageKey},select:{id:true}}))await removeFile(file.storageKey);}catch{}}
 }
}
