import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { dossierActor } from '@/lib/server/dossier-access';
import { db, serializable } from '@/lib/server/db';
import { handle, HttpError, json, sameOrigin } from '@/lib/server/http';
import { boundedFormData, fileMime, MAX_FILE_BYTES, removeFile, storeFile } from '@/lib/server/storage';
import { queuePresidentSivSupplement } from '@/lib/server/presidentsiv';

const auditAction='DOSSIER_PORTAL_SUPPLEMENT';
const statusMessage='Komisio a reçu une pièce complémentaire. Elle reste à vérifier par l’équipe.';
async function target(tx:Prisma.TransactionClient,id:string,actor:{id:string;admin:boolean}){
  const draft=await tx.whatsAppDraft.findFirst({
    where:{id,serviceId:'carte-grise',orderId:{not:null},...(actor.admin?{}:{userId:actor.id})},
    select:{userId:true,orderId:true,submitKey:true},
  });
  if(!draft?.orderId)throw new HttpError(404,'Dossier introuvable.');
  const order=await tx.order.findFirst({where:{id:draft.orderId,userId:draft.userId,idempotencyKey:draft.submitKey},
    select:{id:true,serviceId:true,userId:true,status:true}});
  if(!order)throw new HttpError(404,'Dossier introuvable.');
  if(order.status!=='ACTION_REQUIRED')throw new HttpError(409,'Ce dossier n’attend pas de pièce complémentaire.');
  return order;
}

export const POST=handle(async(request:Request, context:{params:Promise<{id:string}>})=>{
  sameOrigin(request);
  const {id}=await context.params, actor=await dossierActor(request,id);
  const order=await target(db,id,actor);
  const data=await boundedFormData(request),file=data.get('file');
  if(Array.from(data.entries()).length!==1||!(file instanceof File)||!file.size)throw new HttpError(400,'Sélectionnez une pièce.');
  if(file.size>MAX_FILE_BYTES)throw new HttpError(413,'10 Mo maximum par pièce.');
  const bytes=new Uint8Array(await file.arrayBuffer()),mimeType=fileMime(bytes);
  if(!mimeType)throw new HttpError(415,'Formats acceptés : photos JPEG ou PNG, et PDF.');
  const fingerprint=createHash('sha256').update(bytes).digest('hex');
  const existing=(tx:Prisma.TransactionClient)=>tx.auditLog.findFirst({where:{
    targetId:order.id,action:auditAction,details:{path:['fingerprint'],equals:fingerprint},
  },select:{id:true}});
  if(await existing(db))return json({duplicate:true});
  const storageKey=await storeFile(bytes);
  let attached=false;
  try {
    attached=await serializable(async tx=>{
      await target(tx,id,actor);
      if(await existing(tx))return false;
      const count=await tx.document.count({where:{orderId:order.id,kind:'ATTACHMENT'}});
      if(count>=30)throw new HttpError(429,'Limite de pièces atteinte. Contactez Komisio.');
      // Update the same order row so concurrent submissions are serialized and the waiting clock restarts.
      const saved=await tx.order.updateMany({where:{id:order.id,status:'ACTION_REQUIRED'},data:{updatedAt:new Date()}});
      if(!saved.count)throw new HttpError(409,'Le statut a changé. Actualisez le dossier.');
      const document=await tx.document.create({data:{ownerId:order.userId,orderId:order.id,serviceId:order.serviceId,
        fieldKey:'complement',kind:'ATTACHMENT',fileName:file.name.replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(0,160)||'piece-complementaire',mimeType,bytes:file.size,storageKey},
        select:{id:true}});
      const workflow=await tx.workflowSettings.findUnique({where:{id:'platform'},select:{processingDestination:true}});
      // PresidentSIV already queues complements for human review, never a new remote submission.
      if(workflow?.processingDestination==='PRESIDENTSIV')await queuePresidentSivSupplement(tx,order.id,document.id);
      await tx.orderEvent.create({data:{orderId:order.id,actorId:actor.id,status:'ACTION_REQUIRED',note:statusMessage}});
      await tx.auditLog.create({data:{actorId:actor.id,action:auditAction,targetId:order.id,details:{access:actor.guest?'DOSSIER_LINK':'PARTNER_SESSION',documentId:document.id,fingerprint}}});
      return true;
    });
    return json({duplicate:!attached},attached?201:200);
  } finally { if(!attached)await removeFile(storageKey).catch(()=>undefined); }
});
