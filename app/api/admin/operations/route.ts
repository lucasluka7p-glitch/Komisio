import {operationsSignalSummary} from '@/lib/server/operations-signals';
import { configureTelegramBot } from '@/lib/server/telegram-setup';
import { z } from 'zod';
import { requireUser } from '@/lib/server/auth';
import { configurationIssues } from '@/lib/server/configuration';
import { db, serializable } from '@/lib/server/db';
import { body, handle, json } from '@/lib/server/http';
import { cryptoPaymentsEnabled } from '@/lib/crypto-availability';
export const GET=handle(async(request:Request)=>{
  await requireUser(request,true);
  const [pending,failed,invoices,drafts,orders,signals]=await Promise.all([
    db.notificationOutbox.count({where:{sentAt:null,attempts:{lt:10}}}),
    db.notificationOutbox.count({where:{sentAt:null,attempts:{gte:10}}}),
    db.payment.findMany({where:{status:'CREATING'},select:{id:true,amountCents:true,payCurrency:true,createdAt:true},orderBy:{createdAt:'asc'},take:50}),
    db.whatsAppDraft.findMany({where:{status:'OPEN',orderId:null},select:{id:true,number:true,updatedAt:true,
      serviceId:true,service:{select:{name:true}},_count:{select:{files:true}}},orderBy:[{updatedAt:'asc'},{number:'asc'}],take:30}),
    db.order.findMany({where:{status:{in:['PROCESSING','ACTION_REQUIRED','AWAITING_QUOTE']}},select:{id:true,number:true,serviceName:true,status:true,updatedAt:true,
      events:{where:{note:{not:null}},orderBy:{createdAt:'desc'},take:1,select:{note:true}},
      presidentSivSubmissions:{where:{submittedAt:{not:null},externalReference:{not:null}},take:1,select:{id:true}},
      supplierDispatches:{where:{kind:'INITIAL',messages:{some:{},every:{status:'SENT'}}},take:1,select:{id:true}}},
      orderBy:[{updatedAt:'asc'},{number:'asc'}],take:50}),
    operationsSignalSummary().catch(()=>null),

  ]);
  const linked=orders.length?await db.whatsAppDraft.findMany({where:{serviceId:'carte-grise',orderId:{in:orders.map(o=>o.id)}},select:{id:true,orderId:true}}):[];
  const byOrder=new Map(linked.map(d=>[d.orderId,d.id]));
  const waiting=[
    ...drafts.map(d=>({key:d.id,number:d.number,service:d.service.name,since:d.updatedAt,kind:'client',reason:d._count.files?'Dossier à compléter ou à vérifier':'Aucune pièce reçue',href:d.serviceId==='carte-grise'?'/dossier-whatsapp/'+d.id:null})),
    ...orders.map(o=>{
      const transmitted=!!(o.presidentSivSubmissions.length||o.supplierDispatches.length);
      const supplement=o.events[0]?.note==='Komisio a reçu une pièce complémentaire. Elle reste à vérifier par l’équipe.';
      const reason=o.status==='AWAITING_QUOTE'?'Devis à préparer':o.status==='ACTION_REQUIRED'?
        (supplement?'Complément reçu, à vérifier':'Action ou complément demandé'):transmitted?'En attente du fournisseur':'En attente de transmission';
      const uid=byOrder.get(o.id);
      return {key:o.id,number:o.number,service:o.serviceName,since:o.updatedAt,kind:o.status==='ACTION_REQUIRED'&&!supplement?'action':o.status==='PROCESSING'&&transmitted?'provider':'team',reason,href:uid?'/dossier-whatsapp/'+uid:null};
    }),
  ].sort((a,b)=>a.since.getTime()-b.since.getTime()||a.number-b.number).slice(0,50);
  return json({waiting,signals,configurationIssues:configurationIssues(),notifications:{pending,failed},invoices,cryptoPaymentsEnabled:cryptoPaymentsEnabled(),withdrawalsEnabled:cryptoPaymentsEnabled()&&process.env.WITHDRAWALS_ENABLED==='true'});
});
export const POST=handle(async(request:Request)=>{
  const admin=await requireUser(request,true);
  const input=z.object({action:z.enum(['retry_notifications','configure_telegram'])}).strict().parse(await body(request));
  if(input.action==='configure_telegram'){const configured=await configureTelegramBot();await db.auditLog.create({data:{actorId:admin.id,action:'TELEGRAM_BOT_CONFIGURED',targetId:'telegram_bot',details:configured}});return json(configured);}
  const count=await serializable(async tx=>{
    const retried=await tx.notificationOutbox.updateMany({where:{sentAt:null,attempts:{gte:10},lockedAt:null},data:{attempts:0,nextAttemptAt:new Date()}});
    await tx.auditLog.create({data:{actorId:admin.id,action:'NOTIFICATIONS_RETRIED',targetId:'notification-outbox',details:{count:retried.count}}});
    return retried.count;
  });
  return json({retried:count});
});
