import {createHash} from 'node:crypto';
import { dossierActor } from '@/lib/server/dossier-access';
import { db } from '@/lib/server/db';
import { handle, HttpError } from '@/lib/server/http';
import { loadFile } from '@/lib/server/storage';

export const GET=handle(async(request:Request, context:{params:Promise<{id:string;fileId:string}>})=>{
  const {id,fileId}=await context.params;
  const actor=await dossierActor(request,id);
  const draft=await db.whatsAppDraft.findFirst({
    where:{id,serviceId:'carte-grise',...(actor.admin?{}:{userId:actor.id})},
    select:{userId:true,orderId:true,submitKey:true},
  });
  if(!draft) throw new HttpError(404,'Document indisponible.');
  const file=await db.document.findFirst({
    where:{id:fileId,...(actor.readOnly?{kind:'DELIVERABLE' as const,fieldKey:'supplier_receipt',mimeType:'application/pdf'}:{}),publishedAt:{not:null},order:{userId:draft.userId,idempotencyKey:draft.submitKey,...(draft.orderId?{id:draft.orderId}:{})},
      OR:[{kind:'PROVIDER_FEEDBACK'},{kind:'DELIVERABLE',order:{status:'COMPLETED'}}]},
    select:{id:true,storageKey:true,fileName:true,mimeType:true},
  });
  if(!file) throw new HttpError(404,'Document indisponible.');
  const bytes=await loadFile(file.storageKey);
  if(actor.readOnly&&(actor.receiptId!==file.id||createHash('sha256').update(bytes).digest('hex')!==actor.receiptSha256))
    throw new HttpError(404,'Document indisponible.');
  return new Response(new Uint8Array(bytes),{headers:{'Content-Type':file.mimeType,'Content-Length':String(bytes.length),
    'Content-Disposition':`attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"}});
});
