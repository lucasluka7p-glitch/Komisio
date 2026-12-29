import { customerSiv24Explanation } from '@/lib/server/siv24-error-context';
import { dossierActor } from '@/lib/server/dossier-access';
import { DEPOSIT_VALID_MS } from '@/lib/server/whatsapp-deposit-token';
import { db } from '@/lib/server/db';
import { handle, HttpError, json } from '@/lib/server/http';

export const GET = handle(async (request: Request, context: { params: Promise<{id:string}> }) => {
  const {id} = await context.params;
  const actor = await dossierActor(request,id,true);
  if (actor.changePassword) return json({changePassword:true},403);
  const draft = await db.whatsAppDraft.findFirst({
    where:{id, serviceId:'carte-grise', ...(actor.admin?{}:{userId:actor.id})},
    select:{id:true, number:true, serviceId:true, service:{select:{name:true}}, status:true, orderId:true, userId:true, submitKey:true, bindingId:true, version:true, createdAt:true,
      _count:{select:{files:true}}},
  });
  if (!draft) throw new HttpError(404,'Dossier introuvable pour ce compte.');
  const order = await db.order.findFirst({
    where:{userId:draft.userId,idempotencyKey:draft.submitKey,...(draft.orderId?{id:draft.orderId}:{})},
    select:{id:true,number:true,status:true,updatedAt:true,
      presidentSivSubmissions:{where:{externalReference:{not:null},submittedAt:{not:null}},orderBy:{submittedAt:'desc'},take:1,
        select:{submittedAt:true,externalStatus:true,lastSyncedAt:true}},
      supplierDispatches:{where:{kind:'INITIAL',messages:{some:{},every:{status:'SENT'}}},take:1,select:{id:true}},

      events:{orderBy:{createdAt:'desc'},take:actor.readOnly?0:30,select:{status:true,createdAt:true,note:true}},
      documents:{where:{...(actor.readOnly?{id:actor.receiptId??{in:[]},kind:'DELIVERABLE' as const,fieldKey:'supplier_receipt',mimeType:'application/pdf'}:{}),publishedAt:{not:null},OR:[{kind:'PROVIDER_FEEDBACK'},{kind:'DELIVERABLE',order:{status:'COMPLETED'}}]},
        select:{id:true,fileName:true,kind:true},orderBy:{publishedAt:'desc'}},
    },
  });
  const open=draft.status==='OPEN'&&!order;
  const queued=open?await db.whatsAppInbound.count({
    where:{bindingId:draft.bindingId,status:{in:['PENDING','PROCESSING']},OR:[
      {payload:{path:['depositDraftId'],equals:id}},
      ...['image','document','video'].map(type=>({payload:{path:['type'],equals:type}})),
    ]},
  }):0;
  let progress=null;
  if(order){
    const provider=order.presidentSivSubmissions[0];
    const transmitted=!!provider||!!order.supplierDispatches.length;
    const responseAvailable=actor.readOnly?!!order.documents.length:!!order.documents.length||order.status==='COMPLETED'||
      (!!provider?.lastSyncedAt&&order.status==='ACTION_REQUIRED'&&['FAILED','REFUSED','NEEDS_MANUAL','CANCELLED'].includes(provider.externalStatus||''));
    const {presidentSivSubmissions:_provider,supplierDispatches:_dispatches,...publicOrder}=order;
    const customerErrorExplanation=actor.readOnly?null:await customerSiv24Explanation(order.id,'web',{deterministicOnly:true,orderStatus:order.status});
    progress={...publicOrder,transmitted,responseAvailable,...(customerErrorExplanation?{customerErrorExplanation}:{})};
  }
  return json({readOnly:actor.readOnly,draft:{id:draft.id,number:draft.number,serviceId:draft.serviceId,service:draft.service,version:draft.version,
    status:order?'SUBMITTED':draft.status}, files:actor.readOnly?0:draft._count.files, queued,
    uploadAvailable:actor.guest&&open&&draft.createdAt.getTime()+DEPOSIT_VALID_MS>Date.now(),order:progress});
});
