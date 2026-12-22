import {requireUser} from '@/lib/server/auth';
import {handle,json,sameOrigin,HttpError} from '@/lib/server/http';
import {db} from '@/lib/server/db';
import {prepareWhatsAppCorrection} from '@/lib/server/whatsapp-correction';

export const POST=handle(async(request:Request,context:{params:Promise<{id:string}>})=>{
  sameOrigin(request);
  const user=await requireUser(request);
  const {id}=await context.params;
  const order=await db.order.findFirst({where:{id,...(user.role==='ADMIN'?{}:{userId:user.id})},select:{number:true,userId:true}});
  if(!order)throw new HttpError(404,'Dossier introuvable.');
  const draft=await prepareWhatsAppCorrection({userId:order.userId},order.number,user.id);
  return json({draft:{id:draft.id,number:draft.number,version:draft.version,status:draft.status,serviceId:draft.serviceId,fields:{}}});
});
