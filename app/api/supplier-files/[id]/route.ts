import { db } from '@/lib/server/db';
import { handle,HttpError } from '@/lib/server/http';
import { loadFile } from '@/lib/server/storage';
import { verifySupplierFileToken } from '@/lib/server/supplier-download';
export const runtime='nodejs';
export const GET=handle(async(request:Request,context:{params:Promise<{id:string}>})=>{
 const {id}=await context.params,token=new URL(request.url).searchParams.get('token')||'';
 if(!verifySupplierFileToken(id,token))throw new HttpError(404,'Fichier indisponible ou lien expiré.');
 const [message,settings]=await Promise.all([db.supplierMessage.findUnique({where:{id},include:{dispatch:{include:{order:true}},document:true}}),db.workflowSettings.findUnique({where:{id:'platform'}})]);
 if(!message?.document||!['SENT','SENDING'].includes(message.status)||!settings?.supplierEnabled||message.dispatch.configVersion!==settings.supplierVersion||message.dispatch.groupId!==settings.supplierGroupId||message.dispatch.botId!==settings.supplierBotId||message.document.orderId!==message.dispatch.orderId||message.document.kind!=='ATTACHMENT'||['CANCELLED','QUOTE_REJECTED'].includes(message.dispatch.order.status))throw new HttpError(404,'Fichier indisponible ou lien expiré.');
 const file=message.document,bytes=await loadFile(file.storageKey);
 return new Response(new Uint8Array(bytes),{headers:{'Content-Type':file.mimeType,'Content-Length':String(bytes.length),'Content-Disposition':`attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; sandbox"}});
});
