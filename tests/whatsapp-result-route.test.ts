import test from 'node:test';
import assert from 'node:assert/strict';
import type {Prisma} from '@prisma/client';
import {automaticResultDestination} from '../lib/whatsapp-result-route';
import {notificationDestinations} from '../lib/server/whatsapp-result-route';

const row=(id:string,group:string|null,userId='rep-a',opts:Partial<{botId:string;active:boolean;lastInboundAt:Date|null}>={})=>({
 id,userId,phone:'00000000',botId:'bot',groupId:group,conversation:group??id,active:true,lastInboundAt:new Date(),...opts,
});
const a=row('a','12345@g.us'),a2=row('a2',a.groupId),b=row('b','67890@g.us'),dm=row('dm',null),foreign=row('other','99999@g.us','rep-b');
const fake=(bindings:ReturnType<typeof row>[],formSnapshot:unknown={},draft?:ReturnType<typeof row>,orderOwner='rep-a')=>{
 function match(row:Record<string,unknown>,where:Record<string,unknown>){return Object.entries(where).every(([k,v])=>k==='bot'||k==='user'||row[k]===v);}
 return {
  order:{findFirst:async({where}:{where:{userId:string;id:string}})=>where.userId===orderOwner&&where.id==='order-a'?{formSnapshot}:null},
  whatsAppDraft:{count:async()=>0,findFirst:async({where}:{where:{userId:string}})=>draft?.userId===where.userId?{binding:draft}:null},
  whatsAppBinding:{
   findFirst:async({where}:{where:Record<string,unknown>})=>bindings.find(row=>match(row,where))??null,
   findMany:async({where}:{where:Record<string,unknown>})=>bindings.filter(row=>match(row,where)),
  },
 } as unknown as Prisma.TransactionClient;
};
test('groupe unique malgré deux autorisations et un numéro privé',async()=>{
 assert.equal(automaticResultDestination([dm,a,a2])?.id,a.id);
 assert.deepEqual(await notificationDestinations(fake([dm,a,a2,foreign]),'rep-a','order-a'),[a]);
});
test('deux groupes : aucun envoi sans destination explicite',async()=>{
 assert.deepEqual(await notificationDestinations(fake([a,b]),'rep-a','order-a'),[]);
 assert.deepEqual(await notificationDestinations(fake([a,b],{resultBindingId:b.id}),'rep-a','order-a'),[b]);
});
test('lien ouvert depuis le groupe : résultat dans le groupe d’origine seulement',async()=>{
 assert.deepEqual(await notificationDestinations(fake([a,b,dm],{},b),'rep-a','order-a'),[b]);
});
test('destination connue avant l’association du brouillon et toujours la même ensuite',async()=>{
 assert.deepEqual(await notificationDestinations(fake([a,b],{resultBindingId:b.id}),'rep-a','order-a'),[b]);
 assert.deepEqual(await notificationDestinations(fake([a,b,dm],{resultBindingId:b.id},a),'rep-a','order-a'),[b]);
});
test('une autre autorisation du même groupe remplace le membre désactivé, sans basculer ailleurs',async()=>{
 const removed={...a,active:false};
 assert.deepEqual(await notificationDestinations(fake([removed,a2,b],{resultBindingId:a.id}),'rep-a','order-a'),[a2]);
 assert.deepEqual(await notificationDestinations(fake([removed,b],{resultBindingId:a.id}),'rep-a','order-a'),[]);
});
test('site uniquement et dossiers d’un autre revendeur restent privés',async()=>{
 assert.deepEqual(await notificationDestinations(fake([a],{resultBindingId:null}),'rep-a','order-a'),[]);
 assert.deepEqual(await notificationDestinations(fake([a],{},undefined,'rep-b'),'rep-a','order-a'),[]);
 assert.deepEqual(await notificationDestinations(fake([foreign],{resultBindingId:foreign.id}),'rep-a','order-a'),[]);
});
test('Cloud : une fenêtre expirée ne justifie jamais un envoi vers l’autre groupe',async()=>{
 const t=process.env.WHATSAPP_TRANSPORT,g=process.env.WHATSAPP_GROUPS_ENABLED;
 process.env.WHATSAPP_TRANSPORT='CLOUD';process.env.WHATSAPP_GROUPS_ENABLED='true';
 try{
  const expired={...a,lastInboundAt:new Date(0)};
  assert.deepEqual(await notificationDestinations(fake([expired,b],{resultBindingId:a.id}),'rep-a','order-a'),[]);
  assert.deepEqual(await notificationDestinations(fake([expired,b]),'rep-a','order-a'),[]);
 }finally{
  if(t===undefined)delete process.env.WHATSAPP_TRANSPORT;else process.env.WHATSAPP_TRANSPORT=t;
  if(g===undefined)delete process.env.WHATSAPP_GROUPS_ENABLED;else process.env.WHATSAPP_GROUPS_ENABLED=g;
 }
});
test('retour fournisseur et justificatif web sont mis en file pour le groupe attribué, sans doublon',async()=>{
 const names=['WHATSAPP_ENABLED','WHATSAPP_TRANSPORT','WHATSAPP_BRIDGE_SECRET','WHATSAPP_BRIDGE_URL'] as const;
 const prior=names.map(name=>process.env[name]);
 process.env.WHATSAPP_ENABLED='true';process.env.WHATSAPP_TRANSPORT='WEB';
 process.env.WHATSAPP_BRIDGE_SECRET='x'.repeat(32);process.env.WHATSAPP_BRIDGE_URL='http://127.0.0.1:1';
 try{
  const {publishOrderDeliverables}=await import('../lib/server/order-delivery');
  const {publishProviderFeedback}=await import('../lib/server/provider-feedback');
  const tx=fake([a,b,dm,foreign],{resultBindingId:b.id});
  const order={id:'order-a',userId:'rep-a',number:10,serviceId:'carte-grise',serviceName:'Carte grise',deliveryLabel:'SIV24',customerName:'Client fictif',fields:{},user:{telegramId:null}};
  let published=false;
  const outbox=new Map<string,{bindingId:string;documentId?:string}>();
  Object.assign(tx.order,{findUniqueOrThrow:async()=>order});
  Object.assign(tx,{
   document:{
    findMany:async()=>published?[]:[{id:'proof-a',fieldKey:'supplier_receipt'}],
    update:async()=>{published=true;},
    updateMany:async()=>({count:0}),
    findFirst:async()=>({orderId:order.id,order:{...order,formSnapshot:{resultBindingId:b.id,resultGroup:{botId:b.botId,groupId:b.groupId}}}}),
   },
   auditLog:{create:async()=>({})},
   whatsAppOutbox:{upsert:async({where,create}:{where:{reference:string};create:{bindingId:string;documentId?:string}})=>{
    if(!outbox.has(where.reference))outbox.set(where.reference,create);
   }},
  });
  const result={submissionId:'supplier-a',previous:null,order,status:'FAILED',error:'Justificatif fictif manquant'};
  const feedback=await publishProviderFeedback(tx,result);
  await publishProviderFeedback(tx,{...result,previous:feedback});
  assert.equal(await publishOrderDeliverables(tx,order.id,['proof-a'],order.userId),1);
  assert.equal(await publishOrderDeliverables(tx,order.id,['proof-a'],order.userId),0);
  assert.equal(outbox.size,2);
  assert.ok([...outbox.values()].every(row=>row.bindingId===b.id));
  assert.ok([...outbox.values()].some(row=>row.documentId==='proof-a'));
 }finally{
  names.forEach((name,i)=>{if(prior[i]===undefined)delete process.env[name];else process.env[name]=prior[i];});
 }
});
