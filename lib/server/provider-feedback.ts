import type {Prisma} from '@prisma/client';
import {feedbackState,providerFeedbackKey,providerFailureNote} from '../provider-feedback';
import {queueWhatsAppUserNotification} from './whatsapp';
import {whatsappTransport} from './whatsapp-transport';
import {queueNotification} from './telegram';

type Image={id:string;storageKey:string;mime:string;bytes:number;shotId:string};
/** A failure is a customer return, never a deliverable or a new supplier submission. */
export async function publishProviderFeedback(tx:Prisma.TransactionClient,input:{submissionId:string;previous:unknown;order:{id:string;number:number;userId:string;serviceId:string;fields:unknown;user:{telegramId:string|null}};status:string;error:string|null;image?:Image;explanation?:string|null}){
 const {order}=input,key=providerFeedbackKey(input.status,input.error),previous=feedbackState(input.previous),state=previous.key===key?{...previous}:{key};
 if(previous.key!==key){
  await tx.document.updateMany({where:{orderId:order.id,kind:'PROVIDER_FEEDBACK',fieldKey:'provider_feedback'},data:{fieldKey:'previous_feedback'}});
 }
 if(input.image&&!state.documentId){
  const file=input.image;
  await tx.document.create({data:{id:file.id,ownerId:order.userId,orderId:order.id,serviceId:order.serviceId,kind:'PROVIDER_FEEDBACK',fieldKey:'provider_feedback',fileName:`Erreur-dossier-${order.number}.${file.mime==='image/png'?'png':'jpg'}`,mimeType:file.mime,bytes:file.bytes,storageKey:file.storageKey,publishedAt:new Date()}});
  state.documentId=file.id;state.shotId=file.shotId;
 }
 const event=`provider-feedback:${input.submissionId}:${key}`,context={submissionId:input.submissionId,key};
 if(state.documentId&&!state.imageQueued&&whatsappTransport()==='WEB'){
  const text=input.explanation||providerFailureNote(order,input.error,true,input.status);
  const queued=await queueWhatsAppUserNotification(tx,order.userId,text,state.documentId,undefined,event+':image',order.id,context);
  if(queued){state.imageQueued=true;state.textQueued=true;}
 }else if(!state.textQueued){
  const text=(input.explanation||providerFailureNote(order,input.error,false,input.status))+(state.documentId?'\nLa capture est disponible dans votre espace Komisio.':'');
  const queued=await queueWhatsAppUserNotification(tx,order.userId,text,undefined,undefined,event+':text',order.id,context);
  if(queued)state.textQueued=true;
 }
 if(order.user.telegramId&&!state.telegramQueued){await queueNotification(tx,order.user.telegramId,input.explanation||providerFailureNote(order,input.error,false,input.status));state.telegramQueued=true;}
 return state;
}
