// Run with node --import tsx against a disposable migrated loopback database.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const url=new URL(process.env.CORRECTION_TEST_URL);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/komisio_correction_test');
Object.assign(process.env,{STORAGE_DRIVER:'local',PRIVATE_UPLOAD_DIR:require('node:fs').mkdtempSync('/tmp/komisio-correction-'),DATABASE_URL:url.href,WHATSAPP_ENABLED:'true',WHATSAPP_TRANSPORT:'WEB',WHATSAPP_BRIDGE_URL:'http://127.0.0.1:1',WHATSAPP_BRIDGE_SECRET:'x'.repeat(40)});
const {db}=require('../lib/server/db.ts');
const {prepareWhatsAppCorrection}=require('../lib/server/whatsapp-correction.ts');
const {getWhatsAppDraft,editWhatsAppDraft}=require('../lib/server/whatsapp-drafts.ts');
const {processWhatsAppJobs}=require('../lib/server/whatsapp.ts');
const {automaticallySubmitWhatsAppDraft}=require('../lib/server/whatsapp-automatic.ts');
const answers={nouveauType:'PHYSIQUE',civilite:'MME',nomNaissance:'EXEMPLE',prenoms:'Alice',ancienType:'PHYSIQUE',ancienNom:'AUTRE PAUL',
  immatriculation:'AB-123-CD',vin:'VF123456789012345',dateNaissance:'1990-03-02',
  numeroFormule:'2024AB12345',lieuNaissanceCommune:'LYON',lieuNaissanceDepartement:'69',neEtranger:'false',
  adresseLigne1:'1 rue du Test',adresseCodePostal:'69001',adresseVille:'LYON',cotitulaireKind:'absent'};
async function run(){
 const workflow={directProcessing:true,processingDestination:'PRESIDENTSIV',whatsappAutoSubmit:true};
 await db.workflowSettings.upsert({where:{id:'platform'},create:workflow,update:workflow});
 await db.presidentSivConnection.upsert({where:{id:'platform'},create:{tokenEncrypted:'test',windowId:'test'},update:{}});
 const {id:userId}=await db.user.create({data:{firstName:'Test',pricingVersion:1}});
 const binding=await db.whatsAppBinding.create({data:{phone:randomUUID(),conversation:randomUUID(),userId,lastInboundAt:new Date()}});
 const serviceId='carte-grise';
 await db.service.upsert({where:{id:serviceId},update:{},create:{id:serviceId,name:'Carte grise',category:'test',description:'test',slug:'test',priceCents:6000,turnaround:'test',fields:[{key:'buyerFirstName',label:'Prénoms',type:'text',required:true}],requiredDocuments:[]}});
 // A CPI serial entered after an old formula prompt must be retained for human review.
 const {numeroFormule,ancienType,ancienNom,...buyer}=answers;
 const provisional={...buyer,immatriculation:'WW-123-AB'};
 const ww=await db.whatsAppDraft.create({data:{bindingId:binding.id,userId,serviceId,sourceMessageId:randomUUID(),
   ocrState:{providerAnswers:provisional},pendingFieldKey:'provider:numeroFormule'}});
 const summary=await message('1234567890');
 assert.match(summary,/CPI WW.*1234567890/);
 assert.match(summary,/valider/);
 assert.doesNotMatch(summary,/2024AB12345|transmission automatique/);
 assert.equal(await automaticallySubmitWhatsAppDraft(ww.id),false);
 await message('valider');
 const manual=await db.presidentSivSubmission.findFirstOrThrow({where:{order:{number:ww.number}}});
 assert.equal(manual.status,'NEEDS_REVIEW');
 assert.equal(manual.attempts,0);
 assert.equal(manual.overrides.cpiOrderNumber,'1234567890');
 assert.deepEqual(manual.payload,{});
 const site=await require('../lib/server/orders.ts').createOrder(userId,{serviceId,customerName:'Test',fields:{},documentIds:[],paymentMethod:'WALLET',idempotencyKey:randomUUID()},undefined,{...provisional,cpiOrderNumber:'1234567890'});
 assert.equal((await db.presidentSivSubmission.findFirstOrThrow({where:{orderId:site.id}})).status,'NEEDS_REVIEW');
 console.log('CPI WW confirmé sur WhatsApp et Komisio, en vérification manuelle sans transmission.');
 const original=await db.order.create({data:{serviceId,userId,serviceName:'Carte grise',billingMode:'DIRECT',priceCents:0,customerName:'EXEMPLE Alice',fields:{buyerFirstName:'Alice'},formSnapshot:{siteAnswers:answers},status:'ACTION_REQUIRED',idempotencyKey:randomUUID(),presidentSivSubmissions:{create:{reference:randomUUID(),configVersion:1,status:'SUBMITTED',externalReference:randomUUID(),externalStatus:'REFUSED',attempts:1,clientName:'Test',payload:{}}}}});
 await assert.rejects(prepareWhatsAppCorrection({userId:'other'},original.number),/introuvable/);
 const paid=await db.order.create({data:{serviceId,userId,serviceName:'Carte grise',billingMode:'PREPAID',paidAt:new Date(),priceCents:6000,customerName:'EXEMPLE Alice',fields:{buyerFirstName:'Alice'},formSnapshot:{siteAnswers:answers},status:'ACTION_REQUIRED',idempotencyKey:randomUUID(),presidentSivSubmissions:{create:{reference:randomUUID(),configVersion:1,status:'SUBMITTED',externalReference:randomUUID(),externalStatus:'REFUSED',attempts:1,clientName:'Test',payload:{}}}}});
 for(let attempt=0;attempt<2;attempt++){
   const correction=await prepareWhatsAppCorrection({userId},paid.number);
   const name=attempt?'Alice Jeanne':'Alice Marie';
   const saved=await editWhatsAppDraft(correction.id,userId,false,{action:'update',expectedVersion:correction.version,fields:{},providerValues:{prenoms:name}});
   assert.deepEqual(saved.missing,[]);
   await editWhatsAppDraft(correction.id,userId,false,{action:'review',expectedVersion:saved.draft.version});
   const result=await editWhatsAppDraft(correction.id,userId,false,{action:'submit',expectedVersion:saved.draft.version});
   assert.equal(result.orderId,paid.id);
   const latest=await db.order.findUniqueOrThrow({where:{id:paid.id},include:{presidentSivSubmissions:true}});
   assert.equal(latest.paidAt.getTime(),paid.paidAt.getTime());
   assert.equal(latest.presidentSivSubmissions[0].status,'PENDING');
   assert.equal(latest.presidentSivSubmissions[0].payload.nouveauTitulaire.identite.prenoms,name.toUpperCase());
   await db.presidentSivSubmission.update({where:{id:latest.presidentSivSubmissions[0].id},data:{status:'SUBMITTED',externalReference:randomUUID(),externalStatus:'REFUSED',attempts:1}});
 }
 assert.equal(await db.ledgerEntry.count({where:{userId}}),0);
 const {storeFile,loadFile}=require('../lib/server/storage.ts');
 const key=await storeFile(Buffer.from('%PDF-test'));
 await db.document.create({data:{ownerId:userId,orderId:original.id,kind:'ATTACHMENT',serviceId,fileName:'cession.pdf',storageKey:key,mimeType:'application/pdf',bytes:9,fieldKey:'supporting_document'}});
 const draft=await prepareWhatsAppCorrection({userId},original.number);
 assert.equal((await prepareWhatsAppCorrection({userId},original.number)).id,draft.id);
 const edit=(action,version,extra={})=>editWhatsAppDraft(draft.id,userId,false,{action,expectedVersion:version,...extra});
 const updated=await edit('update',draft.version,{fields:{},providerValues:{prenoms:'Alice Marie',adresseVille:'LYON'}});
 assert.deepEqual(updated.missing,[]);
 assert.equal(await automaticallySubmitWhatsAppDraft(draft.id),false);
 await assert.rejects(edit('submit',updated.draft.version),/Consultez/);
 await edit('review',updated.draft.version);
 // A WhatsApp client may still have a temporary password when an admin retries in Komisio.
 const telegramId=String(Date.now());
 Object.assign(process.env,{APP_URL:'http://127.0.0.1',SESSION_SECRET:randomUUID()+randomUUID(),ADMIN_TELEGRAM_IDS:telegramId});
 const {sessionCookie}=require('../lib/server/auth.ts');
 // No Next request context or external notification delivery in this isolated test.
 require('next/server').after=()=>{};
 const {PATCH}=require('../app/api/whatsapp/drafts/[id]/route.ts');
 const admin=await db.user.create({data:{telegramId,firstName:'Admin'}});
 const submitAs=actor=>PATCH(new Request(process.env.APP_URL+'/api/whatsapp/drafts/'+draft.id,{
   method:'PATCH',headers:{origin:process.env.APP_URL,cookie:sessionCookie(actor).split(';')[0],'content-type':'application/json'},
   body:JSON.stringify({action:'submit',expectedVersion:updated.draft.version})
 }),{params:Promise.resolve({id:draft.id})});
 await db.user.update({where:{id:userId},data:{mustChangePassword:true,disabled:true}});
 assert.equal((await submitAs(admin.id)).status,403);
 await db.user.update({where:{id:userId},data:{disabled:false}});
 assert.equal((await submitAs(userId)).status,403);
 await edit('review',updated.draft.version);
 const response=await submitAs(admin.id);
 const sent=await response.json();
 assert.equal(response.status,200,JSON.stringify(sent.error));
 assert.equal((await db.user.findUniqueOrThrow({where:{id:userId}})).mustChangePassword,true);
 assert.equal((await edit('submit',updated.draft.version)).orderId,sent.orderId);
 const next=await db.order.findUniqueOrThrow({where:{id:sent.orderId},include:{presidentSivSubmissions:true}});
 const copied=await db.document.findFirstOrThrow({where:{orderId:next.id,kind:'ATTACHMENT'}});
 assert.notEqual(copied.storageKey,key);
 assert.deepEqual(await loadFile(copied.storageKey),await loadFile(key));
 assert.equal(next.fields.buyerFirstName,'Alice Marie');
 assert.equal(next.presidentSivSubmissions.length,1);
 assert.equal(next.presidentSivSubmissions[0].payload.nouveauTitulaire.identite.prenoms,'ALICE MARIE');
 assert.equal(await db.providerCancellation.count({where:{orderId:original.id}}),0);
 await db.order.update({where:{id:next.id},data:{status:'ACTION_REQUIRED'}});
 await db.presidentSivSubmission.update({where:{id:next.presidentSivSubmissions[0].id},data:{status:'SUBMITTED',externalReference:randomUUID(),externalStatus:'FAILED',attempts:1}});
 async function message(text){
   const id=randomUUID();
   await db.whatsAppInbound.create({data:{id,bindingId:binding.id,payload:{text,type:'text'},messageAt:new Date()}});
   await processWhatsAppJobs();
   const job=await db.whatsAppInbound.findUniqueOrThrow({where:{id}});
   const result=await db.whatsAppOutbox.findFirstOrThrow({where:{reference:{startsWith:id}}});
   assert.equal(job.status,'DONE',job.error||text);
   return result.text;
 }
 assert.match(await message('modifier #'+next.number+' Prénoms : Alice Marie Jeanne'),/enregistrée/);
 assert.match(await message("modifier prénom"),/Prénom/);
 await message("Alice Marie Jeanne Rose");
 assert.match(await message('voir'),/Alice Marie Jeanne Rose/);
 await message('valider');
 const retry=await db.whatsAppDraft.findUniqueOrThrow({where:{replacesOrderId:next.id}});
 assert.ok(retry.orderId);
 const last=await db.order.findUniqueOrThrow({where:{id:retry.orderId}});
 const pending=await prepareWhatsAppCorrection(binding,last.number);
 await db.document.create({data:{ownerId:userId,orderId:last.id,kind:'DELIVERABLE',serviceId,fileName:'test.pdf',storageKey:randomUUID(),mimeType:'application/pdf',bytes:5,fieldKey:'supplier_receipt'}});
 await assert.rejects(prepareWhatsAppCorrection(binding,last.number),/justificatif/);
 await assert.rejects(editWhatsAppDraft(pending.id,userId,false,{action:'update',expectedVersion:pending.version,fields:{buyerFirstName:'Test'}}),/justificatif/);
 assert.ok((await getWhatsAppDraft(pending.id,userId)).missing.some(v=>v.includes('justificatif')));
 console.log('Correction web, nouveau refus, renvoi WhatsApp et verrouillage PDF vérifiés.');
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>db.$disconnect());
