import { z } from 'zod';
import { requireUser } from '@/lib/server/auth';
import { db,serializable } from '@/lib/server/db';
import { body,handle,HttpError,json } from '@/lib/server/http';
import { whatsappBotIdPattern,whatsappBridgeGet } from '@/lib/server/whatsapp-bots';
import { queueSupplierDossier } from '@/lib/server/supplier';
import { invalidateWorkflowSettingsCache, invalidatePresidentSivConnectionCache } from '@/lib/server/platform-cache';
const input=z.discriminatedUnion('action',[
 z.object({action:z.literal('automatic'),enabled:z.boolean(),expectedVersion:z.number().int().min(0)}).strict(),
 z.object({action:z.literal('mode'),directProcessing:z.boolean(),expectedVersion:z.number().int().min(0)}).strict(),
 z.object({action:z.literal('configure'),botId:z.string().regex(whatsappBotIdPattern),groupId:z.string().regex(/^\d{5,25}(?:-\d{5,25})?@g\.us$/),confirmed:z.literal(true),expectedVersion:z.number().int().min(0)}).strict(),
 z.object({action:z.literal('pause'),expectedVersion:z.number().int().min(0)}).strict(),
 z.object({action:z.enum(['retry','acknowledge']),messageId:z.string().min(1).max(100),confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('dispatch'),orderNumber:z.number().int().positive(),requestKey:z.string().uuid()}).strict(),
]);
export const GET=handle(async(request:Request)=>{
 await requireUser(request,true);
 const [settings,dispatches]=await Promise.all([db.workflowSettings.findUnique({where:{id:'platform'}}),db.supplierDispatch.findMany({orderBy:{createdAt:'desc'},take:30,select:{id:true,groupName:true,kind:true,createdAt:true,order:{select:{number:true,serviceName:true,customerName:true}},messages:{orderBy:{position:'asc'},select:{id:true,status:true,error:true,attempts:true,sentAt:true,document:{select:{fileName:true}}}}}})]);
 return json({settings:settings?{...settings,supplierEnabled:settings.supplierEnabled&&settings.processingDestination==='WHATSAPP_GROUP'}:{id:'platform',version:0,directProcessing:false,processingDestination:'WHATSAPP_GROUP',supplierEnabled:false,supplierBotId:null,supplierGroupId:null,supplierGroupName:null},dispatches});
});
export const POST=handle(async(request:Request)=>{
 const admin=await requireUser(request,true),value=input.parse(await body(request));
 let groupName='';
 if(value.action==='configure'){
  if(process.env.WHATSAPP_TRANSPORT==='CLOUD')throw new HttpError(409,'Le groupe fournisseur utilise la connexion WhatsApp Web.');
  const bot=await db.whatsAppBot.findUnique({where:{id:value.botId}});if(!bot?.enabled||bot.archived)throw new HttpError(409,'Connectez ce numéro avant de choisir le groupe.');
  const response=await whatsappBridgeGet('groups',value.botId);
  const group=(Array.isArray(response.groups)?response.groups:[]).find((item:any)=>item.id===value.groupId);
  if(!group)throw new HttpError(400,'Le bot ne voit pas ce groupe. Ajoutez-le au groupe puis actualisez la liste.');
  groupName=String(group.name||'Fournisseur').slice(0,120);
 }
 const result = await serializable(async tx=>{
  const settings=await tx.workflowSettings.upsert({where:{id:'platform'},create:{id:'platform'},update:{}});
  if('expectedVersion'in value&&value.expectedVersion!==settings.version)throw new HttpError(409,'Les réglages ont changé. Actualisez la page.');
  if(value.action==='automatic'){
   if(value.enabled&&!settings.directProcessing)throw new HttpError(409,'Le dépôt automatique nécessite le traitement direct sans paiement.');
   await tx.workflowSettings.update({where:{id:'platform'},data:{whatsappAutoSubmit:value.enabled,version:{increment:1}}});
   if(value.enabled)await tx.whatsAppDraft.updateMany({where:{status:'OPEN'},data:{autoCheckVersion:-1}});
  }else if(value.action==='mode'){
   await tx.workflowSettings.update({where:{id:'platform'},data:{directProcessing:value.directProcessing,...(!value.directProcessing?{whatsappAutoSubmit:false}:{}),version:{increment:1}}});
  }else if(value.action==='configure'){
   if(settings.sendingAt&&settings.sendingAt.getTime()>Date.now()-5*60000)throw new HttpError(409,'Un envoi est en cours. Réessayez dans quelques instants.');
   const provider=await tx.presidentSivConnection.findUnique({where:{id:'platform'}});
   if(provider?.sendingAt&&provider.sendingAt.getTime()>Date.now()-5*60000)throw new HttpError(409,'Une opération du site fournisseur est en cours. Réessayez dans quelques instants.');
   if(settings.processingDestination==='PRESIDENTSIV'){
    await tx.presidentSivSubmission.updateMany({where:{attempts:0,status:{in:['PENDING','WAITING_AUTH','NEEDS_REVIEW']}},data:{status:'CANCELLED',error:'Destination passée au groupe WhatsApp. Aucune transmission automatique vers le groupe.',version:{increment:1}}});
    if(provider)await tx.presidentSivConnection.update({where:{id:'platform'},data:{enabled:false,version:{increment:1}}});
   }
   if(await tx.whatsAppBinding.findFirst({where:{botId:value.botId,groupId:value.groupId,active:true}}))throw new HttpError(409,'Ce groupe est utilisé par un revendeur. Choisissez un groupe fournisseur dédié.');
   const changed=settings.supplierBotId!==value.botId||settings.supplierGroupId!==value.groupId;
   if(changed)await tx.supplierMessage.updateMany({where:{status:'PENDING'},data:{status:'CANCELLED',error:'Destination modifiée par l’administration. Envoi à reprendre manuellement si nécessaire.'}});
   await tx.workflowSettings.update({where:{id:'platform'},data:{processingDestination:'WHATSAPP_GROUP',supplierEnabled:true,supplierBotId:value.botId,supplierGroupId:value.groupId,supplierGroupName:groupName,supplierVersion:{increment:changed?1:0},version:{increment:1},sendingAt:null}});
  }else if(value.action==='pause'){
   await tx.workflowSettings.update({where:{id:'platform'},data:{supplierEnabled:false,version:{increment:1}}});
  }else if(value.action==='retry'||value.action==='acknowledge'){
   const message=await tx.supplierMessage.findUnique({where:{id:value.messageId},include:{dispatch:true}});
   if(!message||!(message.status==='UNKNOWN'||value.action==='retry'&&message.status==='FAILED'))throw new HttpError(409,'Ce message ne nécessite pas de vérification.');
   if(value.action==='retry'&&(message.dispatch.configVersion!==settings.supplierVersion||message.dispatch.botId!==settings.supplierBotId||message.dispatch.groupId!==settings.supplierGroupId))throw new HttpError(409,'Ce message est lié à un ancien groupe. Transmettez le dossier explicitement au groupe actuel.');
   await tx.supplierMessage.update({where:{id:message.id},data:value.action==='retry'?{status:'PENDING',lockedAt:null,error:null,nextAttemptAt:null}:{status:'SENT',sentAt:new Date(),error:null,providerMessageId:'verified-by-admin'}});
  }else if(value.action==='dispatch'){
   if(settings.processingDestination!=='WHATSAPP_GROUP')throw new HttpError(409,'Le site fournisseur est la destination de traitement active. Aucun double envoi sur WhatsApp.');
   if(!settings.supplierEnabled)throw new HttpError(409,'Choisissez et activez le groupe fournisseur avant de transmettre un dossier.');
   let order=await tx.order.findUnique({where:{number:value.orderNumber},include:{walletReservation:true,payments:{select:{status:true}}}});
   if(!order)throw new HttpError(404,'Dossier introuvable.');
   if(await tx.presidentSivSubmission.findFirst({where:{orderId:order.id,status:{not:'CANCELLED'}}}))throw new HttpError(409,'Ce dossier possède déjà une transmission vers le site fournisseur. Vérifiez sa référence avant de le transférer.');
   if(settings.directProcessing&&['AWAITING_QUOTE','QUOTE_PROPOSED','AWAITING_PAYMENT'].includes(order.status)&&!order.paidAt&&!order.walletReservation&&!order.payments.some(payment=>!['FAILED','EXPIRED'].includes(payment.status))){
    order=await tx.order.update({where:{id:order.id},data:{billingMode:'DIRECT',requiresQuote:false,priceCents:0,status:'PROCESSING',events:{create:{actorId:admin.id,status:'PROCESSING',note:'Passage en traitement direct et transmission au fournisseur.'}}},include:{walletReservation:true,payments:{select:{status:true}}}});
   }
   const reference=`supplier:${order.id}:manual:${value.requestKey}`;
   if(!await tx.supplierDispatch.findUnique({where:{reference}})&&!await queueSupplierDossier(tx,order.id,value.requestKey))throw new HttpError(409,'Ce dossier doit être en traitement direct ou confirmé avant sa transmission.');
  }
  await tx.auditLog.create({data:{actorId:admin.id,action:'SUPPLIER_'+value.action.toUpperCase(),targetId:'platform',details:value}});
  return {ok:true};
 });
 invalidateWorkflowSettingsCache();
 if(value.action==='configure')invalidatePresidentSivConnectionCache();
 return json(result);
});
