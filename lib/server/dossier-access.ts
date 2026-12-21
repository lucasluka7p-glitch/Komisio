import { requireUser } from './auth';
import { verifyDossierAccessToken } from './whatsapp-deposit-token';
import { db } from './db';
import { HttpError } from './http';

export function bearerToken(request:Request) {
  const raw=request.headers.get('authorization')||'';
  return raw.startsWith('Bearer ') ? raw.slice(7) : null;
}

// Scope is always the exact draft ID, never a user, an order list, or a full session.
export async function dossierActor(request:Request, id:string, allowPasswordChange=false) {
  const token=bearerToken(request);
  if(token===null){
    const user=await requireUser(request,false,allowPasswordChange);
    return {id:user.id,readOnly:false,receiptId:null,receiptSha256:null,admin:user.role==='ADMIN',guest:false,changePassword:user.mustChangePassword&&user.role!=='ADMIN'};
  }
  if(verifyDossierAccessToken(token)!==id) throw new HttpError(404,'Lien de dossier invalide.');
  const draft=await db.whatsAppDraft.findFirst({
    where:{id,serviceId:'carte-grise',binding:{active:true,bot:{enabled:true,archived:false}},user:{accessReady:true,disabled:false}},
    select:{userId:true,bindingId:true,orderId:true,submitKey:true,status:true,binding:{select:{userId:true,botId:true,groupId:true,conversation:true}}},
  });
  if(!draft||draft.binding.userId!==draft.userId) throw new HttpError(404,'Lien de dossier indisponible.');
  const rule=await db.dossierRestriction.findUnique({where:{draftId:id}});
  if(rule){
    const refuse=()=>new HttpError(404,'Dossier indisponible.');
    if(rule.revokedAt||draft.status!=='SUBMITTED'||draft.orderId!==rule.orderId||
       draft.userId!==rule.userId||draft.bindingId!==rule.bindingId||draft.binding.botId!==rule.botId||
       draft.binding.groupId!==rule.groupId||draft.binding.conversation!==rule.groupId)throw refuse();
    const order=await db.order.findFirst({where:{id:rule.orderId,userId:rule.userId,idempotencyKey:draft.submitKey,serviceId:'carte-grise'},select:{formSnapshot:true}});
    const selected=(order?.formSnapshot as {resultBindingId?:string|null})?.resultBindingId;
    if(!order||selected!==undefined&&selected!==rule.bindingId)throw refuse();
    const root='/api/whatsapp/drafts/'+id+'/portal';
    const path=new URL(request.url).pathname;
    if(request.method!=='GET'||(path!==root&&(!rule.receiptId||path!==root+'/files/'+rule.receiptId)))throw refuse();
  }
  return {readOnly:!!rule,receiptId:rule?.receiptId??null,receiptSha256:rule?.receiptSha256??null,id:draft.userId,admin:false,guest:true,changePassword:false};
}
