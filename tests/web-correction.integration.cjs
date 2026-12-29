// Test comportemental sur base PostgreSQL jetable locale (127.0.0.1 uniquement).
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const url=new URL(process.env.CORRECTION_TEST_URL);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/komisio_web_correction_test');
Object.assign(process.env,{STORAGE_DRIVER:'local',PRIVATE_UPLOAD_DIR:require('node:fs').mkdtempSync('/tmp/komisio-webcorr-'),DATABASE_URL:url.href,WHATSAPP_ENABLED:'true',WHATSAPP_TRANSPORT:'WEB',WHATSAPP_BRIDGE_URL:'http://127.0.0.1:1',WHATSAPP_BRIDGE_SECRET:'x'.repeat(40)});
const {db}=require('../lib/server/db.ts');
const {prepareWhatsAppCorrection}=require('../lib/server/whatsapp-correction.ts');
const {getWhatsAppDraft,editWhatsAppDraft}=require('../lib/server/whatsapp-drafts.ts');
const {processWhatsAppJobs}=require('../lib/server/whatsapp.ts');

// Données entièrement synthétiques.
const answers={nouveauType:'PHYSIQUE',civilite:'MME',nomNaissance:'EXEMPLE',prenoms:'Alice',ancienType:'PHYSIQUE',ancienNom:'AUTRE PAUL',
  immatriculation:'AB-123-CD',vin:'VF123456789012345',dateNaissance:'1990-03-02',
  numeroFormule:'2024AB12345',lieuNaissanceCommune:'LYON',lieuNaissanceDepartement:'69',neEtranger:'false',
  adresseLigne1:'1 rue du Test',adresseCodePostal:'69001',adresseVille:'LYON',cotitulaireKind:'absent'};
const serviceId='carte-grise';
const results=[];
async function scenario(name,fn){try{await fn();results.push(['OK',name]);console.log('OK  '+name);}catch(e){results.push(['KO',name]);console.log('KO  '+name+' :: '+(e&&e.message||e).split('\n')[0]);}}

async function refusedOrder(userId,bindingId){
  const order=await db.order.create({data:{serviceId,userId,serviceName:'Carte grise',billingMode:'DIRECT',priceCents:0,customerName:'EXEMPLE Alice',fields:{buyerFirstName:'Alice'},
    formSnapshot:{siteAnswers:answers,...(bindingId?{resultBindingId:bindingId}:{})},status:'ACTION_REQUIRED',idempotencyKey:randomUUID(),
    presidentSivSubmissions:{create:{reference:randomUUID(),configVersion:1,status:'SUBMITTED',externalReference:randomUUID(),externalStatus:'REFUSED',attempts:1,clientName:'Test',payload:{}}}}});
  return order;
}
async function newUser(){
  const user=await db.user.create({data:{firstName:'Test',pricingVersion:1,accessReady:true}});
  const binding=await db.whatsAppBinding.create({data:{phone:randomUUID(),conversation:randomUUID(),userId:user.id,lastInboundAt:new Date()}});
  return {userId:user.id,binding};
}
const status=async id=>(await db.whatsAppDraft.findUniqueOrThrow({where:{id}})).status;
async function listOpen(userId){
  const rows=await db.whatsAppDraft.findMany({where:{userId,status:{in:['OPEN','SUBMITTING']},orderId:null},orderBy:{updatedAt:'desc'},take:100,select:{id:true}});
  return Promise.all(rows.map(async row=>(await getWhatsAppDraft(row.id,userId)).draft));
}

async function run(){
  const workflow={directProcessing:true,processingDestination:'PRESIDENTSIV',whatsappAutoSubmit:true};
  await db.workflowSettings.upsert({where:{id:'platform'},create:workflow,update:workflow});
  await db.presidentSivConnection.upsert({where:{id:'platform'},create:{tokenEncrypted:'test',windowId:'test'},update:{}});
  await db.service.upsert({where:{id:serviceId},update:{},create:{id:serviceId,name:'Carte grise',category:'test',description:'test',slug:'test',priceCents:6000,turnaround:'test',fields:[{key:'buyerFirstName',label:'Prénoms',type:'text',required:true}],requiredDocuments:[]}});

  const main=await newUser();
  const A=await refusedOrder(main.userId),B=await refusedOrder(main.userId),C=await refusedOrder(main.userId);
  let draftA,draftB,draftC;

  await scenario('A : correction web ouverte sur la liaison historique',async()=>{
    draftA=await prepareWhatsAppCorrection({userId:main.userId},A.number);
    const b=await db.whatsAppBinding.findUniqueOrThrow({where:{id:draftA.bindingId}});
    assert.equal(b.phone,'web:'+main.userId);
  });
  await scenario('B : correction web lancée alors que A est ouverte réussit, A reste OPEN',async()=>{
    draftB=await prepareWhatsAppCorrection({userId:main.userId},B.number);
    assert.notEqual(draftB.id,draftA.id);
    assert.equal(await status(draftA.id),'OPEN');
    assert.equal(draftB.status,'OPEN');
  });
  await scenario('B : relancer reprend le même brouillon',async()=>{
    assert.equal((await prepareWhatsAppCorrection({userId:main.userId},B.number)).id,draftB.id);
    assert.equal((await prepareWhatsAppCorrection({userId:main.userId},A.number)).id,draftA.id);
  });
  await scenario('double clic concurrent sur un même dossier : un seul brouillon',async()=>{
    const u=await newUser();
    const x=await refusedOrder(u.userId),y=await refusedOrder(u.userId);
    await prepareWhatsAppCorrection({userId:u.userId},x.number);
    const out=await Promise.allSettled([1,2,3].map(()=>prepareWhatsAppCorrection({userId:u.userId},y.number)));
    const ids=new Set(out.filter(r=>r.status==='fulfilled').map(r=>r.value.id));
    assert.equal(out.filter(r=>r.status==='rejected').length,0,JSON.stringify(out.filter(r=>r.status==='rejected').map(r=>String(r.reason&&r.reason.message))));
    assert.equal(ids.size,1);
    assert.equal(await db.whatsAppDraft.count({where:{replacesOrderId:y.id}}),1);
  });
  await scenario('deux corrections web concurrentes de deux dossiers différents réussissent',async()=>{
    const u=await newUser();
    const x=await refusedOrder(u.userId),y=await refusedOrder(u.userId),z=await refusedOrder(u.userId);
    await prepareWhatsAppCorrection({userId:u.userId},x.number);
    const out=await Promise.allSettled([prepareWhatsAppCorrection({userId:u.userId},y.number),prepareWhatsAppCorrection({userId:u.userId},z.number)]);
    assert.equal(out.filter(r=>r.status==='rejected').length,0,JSON.stringify(out.filter(r=>r.status==='rejected').map(r=>String(r.reason&&r.reason.message))));
    assert.notEqual(out[0].value.id,out[1].value.id);
    assert.equal(await db.whatsAppDraft.count({where:{userId:u.userId,status:'OPEN'}}),3);
  });
  await scenario('les brouillons web sont listés, lisibles et modifiables',async()=>{
    const listed=await listOpen(main.userId);
    for(const d of [draftA,draftB])assert.ok(listed.some(x=>x.id===d.id),'brouillon absent de la liste');
    for(const d of [draftA,draftB]){
      const view=await getWhatsAppDraft(d.id,main.userId);
      const saved=await editWhatsAppDraft(d.id,main.userId,false,{action:'update',expectedVersion:view.draft.version,fields:{},providerValues:{prenoms:'Alice Marie'}});
      assert.equal(saved.draft.id,d.id);
    }
  });
  await scenario('soumission d’un brouillon web sur liaison dédiée (B) via editWhatsAppDraft',async()=>{
    let view=await getWhatsAppDraft(draftB.id,main.userId);
    view=await editWhatsAppDraft(draftB.id,main.userId,false,{action:'update',expectedVersion:view.draft.version,fields:{},providerValues:{vin:'VF123456789012346'}});
    await editWhatsAppDraft(draftB.id,main.userId,false,{action:'review',expectedVersion:view.draft.version});
    const reviewed=await getWhatsAppDraft(draftB.id,main.userId);
    const result=await editWhatsAppDraft(draftB.id,main.userId,false,{action:'submit',expectedVersion:reviewed.draft.version});
    assert.ok(result.orderId,'pas de dossier créé');
  });
  await scenario('annulation d’un brouillon web (A) : annulé, les autres restent intacts',async()=>{
    const view=await getWhatsAppDraft(draftA.id,main.userId);
    await editWhatsAppDraft(draftA.id,main.userId,false,{action:'cancel',expectedVersion:view.draft.version});
    assert.equal(await status(draftA.id),'CANCELLED');
  });
  await scenario('liaison dédiée libre réutilisée au lieu d’en créer une nouvelle',async()=>{
    const u=await newUser();
    const x=await refusedOrder(u.userId),y=await refusedOrder(u.userId),z=await refusedOrder(u.userId);
    await prepareWhatsAppCorrection({userId:u.userId},x.number);
    const dy=await prepareWhatsAppCorrection({userId:u.userId},y.number);
    const view=await getWhatsAppDraft(dy.id,u.userId);
    await editWhatsAppDraft(dy.id,u.userId,false,{action:'cancel',expectedVersion:view.draft.version});
    const before=await db.whatsAppBinding.count({where:{userId:u.userId}});
    const dz=await prepareWhatsAppCorrection({userId:u.userId},z.number);
    assert.equal(dz.bindingId,dy.bindingId,'la liaison dédiée libérée n’a pas été réutilisée');
    assert.equal(await db.whatsAppBinding.count({where:{userId:u.userId}}),before);
  });

  await scenario('WhatsApp : second brouillon ouvert sur la même conversation refusé avec son numéro',async()=>{
    const u=await newUser();
    const x=await refusedOrder(u.userId,u.binding.id),y=await refusedOrder(u.userId,u.binding.id);
    const send=async text=>{const id=randomUUID();await db.whatsAppInbound.create({data:{id,bindingId:u.binding.id,payload:{text,type:'text'},messageAt:new Date()}});await processWhatsAppJobs();return (await db.whatsAppOutbox.findFirstOrThrow({where:{reference:{startsWith:id}}})).text;};
    const first=await send('modifier #'+x.number);
    assert.match(first,/Correction du #/);
    const open=await db.whatsAppDraft.findFirstOrThrow({where:{bindingId:u.binding.id,status:'OPEN'}});
    const second=await send('modifier #'+y.number);
    assert.match(second,new RegExp('brouillon #'+open.number+' est ouvert'));
    assert.equal(await db.whatsAppDraft.count({where:{bindingId:u.binding.id,status:{in:['OPEN','SUBMITTING']}}}),1);
    await assert.rejects(db.whatsAppDraft.create({data:{bindingId:u.binding.id,userId:u.userId,serviceId,sourceMessageId:randomUUID()}}),e=>e.code==='P2002');
  });

  await scenario('WhatsApp : reprise d’une correction posée sur une liaison web dédiée, avec transfert',async()=>{
    const u=await newUser();
    const x=await refusedOrder(u.userId,u.binding.id),y=await refusedOrder(u.userId,u.binding.id);
    const webX=await prepareWhatsAppCorrection({userId:u.userId},x.number);
    const webY=await prepareWhatsAppCorrection({userId:u.userId},y.number);
    const by=await db.whatsAppBinding.findUniqueOrThrow({where:{id:webY.bindingId}});
    assert.ok(by.phone.startsWith('web:'+u.userId+':correction:'),'B attendu sur liaison dédiée');
    const moved=await prepareWhatsAppCorrection(u.binding,y.number);
    assert.equal(moved.id,webY.id);
    assert.equal(moved.bindingId,u.binding.id);
    assert.equal((await db.whatsAppDraft.findUniqueOrThrow({where:{id:webX.id}})).bindingId,webX.bindingId);
  });

  await scenario('WhatsApp : reprise d’une correction dédiée refusée clairement si la conversation a déjà un brouillon ouvert',async()=>{
    const u=await newUser();
    const x=await refusedOrder(u.userId,u.binding.id),y=await refusedOrder(u.userId,u.binding.id),z=await refusedOrder(u.userId,u.binding.id);
    await prepareWhatsAppCorrection({userId:u.userId},x.number);
    const webY=await prepareWhatsAppCorrection({userId:u.userId},y.number);
    const other=await prepareWhatsAppCorrection(u.binding,z.number);
    await assert.rejects(prepareWhatsAppCorrection(u.binding,y.number),e=>e.status===409&&e.message.includes('#'+other.number));
    assert.equal((await db.whatsAppDraft.findUniqueOrThrow({where:{id:webY.id}})).bindingId,webY.bindingId);
  });

  const ko=results.filter(r=>r[0]==='KO').length;
  console.log('Résumé : '+(results.length-ko)+' OK, '+ko+' KO');
  if(ko)process.exitCode=1;
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.$disconnect());
