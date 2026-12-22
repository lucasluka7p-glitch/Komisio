import {Prisma} from '@prisma/client';
import {db} from './db';
import {HttpError} from './http';
import {automaticWhatsAppEnabled} from './workflow';
import {editWhatsAppDraft,getWhatsAppDraft,submitWhatsAppDraft} from './whatsapp-drafts';
import {walletReply} from './whatsapp-orders';
import {queueWhatsAppReply} from './whatsapp';
/** Direct, zero-charge submission is explicitly enabled by the platform owner. */
export async function automaticallySubmitWhatsAppDraft(draftId?:string){
 if(!await automaticWhatsAppEnabled())return false;
 const interrupted=await db.whatsAppDraft.findFirst({where:{status:'SUBMITTING',updatedAt:{lt:new Date(Date.now()-5*60000)}},include:{binding:true}});
 if(interrupted){
  const prior=await db.order.findUnique({where:{userId_idempotencyKey:{userId:interrupted.userId,idempotencyKey:interrupted.submitKey}}});
  if(prior){
   await db.whatsAppDraft.updateMany({where:{id:interrupted.id,status:'SUBMITTING'},data:{status:'SUBMITTED',orderId:prior.id}});
   if(!['CANCELLED','COMPLETED'].includes(prior.status))await queueWhatsAppReply(interrupted.binding,'automatic-submit:'+interrupted.submitKey,await walletReply(prior.id,prior.userId));
   return true;
  }
  await db.whatsAppDraft.updateMany({where:{id:interrupted.id,status:'SUBMITTING'},data:{status:'OPEN',reviewedVersion:null,reviewSnapshot:Prisma.DbNull,autoCheckVersion:-1}});
 }

 const draft=await db.whatsAppDraft.findFirst({where:{...(draftId?{id:draftId}:{}),status:'OPEN',replacesOrderId:null,version:{gt:db.whatsAppDraft.fields.autoCheckVersion},binding:{active:true,bot:{enabled:true,archived:false},user:{disabled:false,accessReady:true}}},orderBy:{updatedAt:'desc'},include:{binding:true}});
 if(!draft)return false;
 // A shared upload link can add documents but cannot cause an order to be submitted.
 if((draft.ocrState as {webDepositReviewRequired?:boolean}).webDepositReviewRequired){
  await db.whatsAppDraft.updateMany({where:{id:draft.id,status:'OPEN',version:draft.version},data:{autoCheckVersion:draft.version}});
  return false;
 }
 // Wait for the complete burst, including text queued behind OCR. No early dossier splitting.
 if(await db.whatsAppInbound.count({where:{bindingId:draft.bindingId,status:{in:['PENDING','PROCESSING']}}}))return false;
 const latest=await db.whatsAppInbound.findFirst({where:{bindingId:draft.bindingId},orderBy:{createdAt:'desc'},select:{createdAt:true}});
 if(latest&&Date.now()-latest.createdAt.getTime()<1500)return false;
 const view=await getWhatsAppDraft(draft.id,draft.userId);
 if(view.processing)return false;
 if(view.provider?.manualReview||view.missing.length||view.ownership.required&&!view.ownership.confirmed){await db.whatsAppDraft.updateMany({where:{id:draft.id,status:'OPEN',version:draft.version},data:{autoCheckVersion:draft.version}});return false;}
 try{
  await editWhatsAppDraft(draft.id,draft.userId,false,{action:'review',expectedVersion:draft.version,expectedBillingMode:'DIRECT'});
  const result=await submitWhatsAppDraft(draft.id,draft.version,draft.userId,false,true);
  await db.auditLog.create({data:{actorId:draft.userId,action:'WHATSAPP_AUTOMATIC_SUBMIT',targetId:draft.id,details:{orderId:result.draft.orderId,billingMode:'DIRECT'}}});
  await db.whatsAppOutbox.updateMany({where:{bindingId:draft.bindingId,status:'PENDING',reference:{startsWith:`receipt:${draft.id}:`}},data:{status:'CANCELLED'}});
  const previous=draft.replacesOrderId?await db.order.findUnique({where:{id:draft.replacesOrderId},select:{number:true}}):null;
  await queueWhatsAppReply(draft.binding,'automatic-submit:'+draft.submitKey,(await walletReply(result.draft.orderId!,draft.userId))+(previous?`\nRemplace le dossier #${previous.number}.`:''));
  return true;
 }catch(error){
  const current=await db.whatsAppDraft.findUnique({where:{id:draft.id}});
  if(error instanceof HttpError&&error.status===400&&current?.status==='OPEN'&&current.version===draft.version)await db.whatsAppDraft.update({where:{id:draft.id},data:{autoCheckVersion:draft.version}});
  if(error instanceof HttpError&&error.status===400)await queueWhatsAppReply(draft.binding,'automatic-error:'+draft.id+':'+draft.version,`⚠️ Dossier #${draft.number} · ${error.message}`);
  throw error;
 }
}
