import {db} from './db';
import {dossierAccessToken} from './whatsapp-deposit-token';
import {HttpError} from './http';

function unavailable():never {throw new HttpError(409,'Rattachement du dossier impossible ou ambigu.');}

// The row lock serializes two recoveries even before any draft exists.
export async function recoverDossier(number:number) {
 const base=new URL(process.env.APP_URL||'');
 if(base.username||base.password||base.protocol!=='https:'&&!(base.hostname==='127.0.0.1'&&base.protocol==='http:'&&process.env.NODE_ENV==='test')) unavailable();
 return db.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "Order" WHERE number = ${number} FOR UPDATE`;
  const order=await tx.order.findUnique({where:{number},include:{user:true}});
  if(!order||order.serviceId!=='carte-grise'||order.user.disabled||!order.user.accessReady) unavailable();
  const {id:orderId,userId,serviceId,idempotencyKey:submitKey}=order;
  const drafts=await tx.whatsAppDraft.findMany({where:{OR:[{orderId},{submitKey},{number}]}});
  const old=drafts[0];
  if(drafts.length>1||old&&(old.orderId!==orderId||old.submitKey!==submitKey||old.userId!==userId||old.serviceId!==serviceId||old.status!=='SUBMITTED'))unavailable();
  const selected=(order.formSnapshot as {resultBindingId?:string|null})?.resultBindingId;
  const bindingId=selected===undefined?old?.bindingId:selected;
  if(!bindingId||old&&old.bindingId!==bindingId)unavailable();
  const binding=await tx.whatsAppBinding.findFirst({where:{id:bindingId,userId,active:true,bot:{enabled:true,archived:false}}});
  if(!binding?.groupId||binding.groupId!==binding.conversation)unavailable();
  const {botId,groupId}=binding;
  const pinned=(order.formSnapshot as {resultGroup?:{groupId:string,botId:string}|null})?.resultGroup;
  if(pinned!==undefined&&(!pinned||pinned.groupId!==groupId||pinned.botId!==botId))unavailable();
  const draft=old??await tx.whatsAppDraft.create({data:{number,orderId,submitKey,userId,serviceId,bindingId,status:'SUBMITTED',sourceMessageId:'recovery:'+orderId}});
  const draftId=draft.id;
  const restriction=await tx.dossierRestriction.upsert({where:{orderId},create:{orderId,draftId,userId,bindingId,botId,groupId},update:{}});
  if(restriction.revokedAt||restriction.draftId!==draftId||restriction.userId!==userId||restriction.bindingId!==bindingId||restriction.botId!==botId||restriction.groupId!==groupId)unavailable();
  const token=dossierAccessToken(draftId);
  if(!token)unavailable();
  const url=new URL('/dossier-whatsapp/'+draftId,base);
  url.hash=token;
  return url.href;
 },{isolationLevel:'ReadCommitted'});
}

export async function revokeDossier(orderId:string){
 await db.dossierRestriction.updateMany({where:{orderId,revokedAt:null},data:{revokedAt:new Date()}});
}
