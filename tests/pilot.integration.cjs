const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs');
const {db}=require('../lib/server/db.ts');
const {recoverDossier,revokeDossier}=require('../lib/server/dossier-recovery.ts');
const {syncPresidentSivResults:sync}=require('../lib/server/presidentsiv-sync.ts');
const {encryptPresidentSiv:encrypt}=require('../lib/server/presidentsiv-client.ts');
const {processWhatsAppOutbox:send}=require('../lib/server/whatsapp.ts');
const {GET:portal}=require('../app/api/whatsapp/drafts/[id]/portal/route.ts');
const {GET:download}=require('../app/api/whatsapp/drafts/[id]/portal/files/[fileId]/route.ts');
const {dossierActor}=require('../lib/server/dossier-access.ts');
const {spawn}=require('node:child_process');
assert.match(process.env.DATABASE_URL||'',/^postgresql:\/\/fictif@127\.0\.0\.1:54982\/komisio_test\d+$/);
assert.equal(process.env.NODE_ENV,'test');
const base='http://127.0.0.1:19873',group='1000@g.us',token='test'.repeat(8);
Object.assign(process.env,{APP_URL:base,SESSION_SECRET:require('node:crypto').randomBytes(32).toString('hex'),PRIVATE_UPLOAD_DIR:fs.mkdtempSync('/tmp/komisio-fixture-'),STORAGE_DRIVER:'local',WHATSAPP_ENABLED:'true',WHATSAPP_TRANSPORT:'WEB',WHATSAPP_BRIDGE_SECRET:'test'.repeat(10)});
function pdf(ref){
 const stream='BT /F1 14 Tf 40 400 Td ('+ref+' AB-123-CD) Tj ET';
 const parts=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 600] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 let s='%PDF-1.4\n',x='xref\n0 6\n0000000000 65535 f \n';
 parts.forEach((v,i)=>{x+=String(s.length).padStart(10,'0')+' 00000 n \n';s+=i+1+' 0 obj\n'+v+'\nendobj\n'});
 return Buffer.from(s+x+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+s.length+'\n%%EOF\n');
}
const sent=[];let web;
const mock=http.createServer(async(req,res)=>{
 res.setHeader('content-type','application/json');
 if(req.url==='/send'){
  let data='';for await(const chunk of req)data+=chunk;
  sent.push(JSON.parse(data));if(sent.length===2)return res.destroy();
  return res.end('{"id":"fictif"}');
 }
 assert.equal(req.method,'GET');
 const ref=req.url.match(/SIV24-\d+/)?.[0];
 if(req.url.includes('/receipts/')){
  res.setHeader('content-type','application/pdf');return res.end(pdf(ref==='SIV24-61'?'SIV24-99':ref));
 }
 if(req.url.startsWith('/f/')){
  res.setHeader('content-type','text/html');
  if(process.env.SERIALIZED_TEST){
   const url='/api/public/form-links/'+token+'/jobs/SIV24-59/receipts/proof?download=1';
   return res.end(req.url.includes('?vue=')?'<script>self.__next_f.push('+JSON.stringify([1,'8:'+JSON.stringify({href:url})])+')</script>':'<html></html>');
  }
  const path='/api/public/form-links/'+token+'/jobs/SIV24-59/receipts/proof?download=1';
  return res.end(req.url.includes('?vue=')?'<table><tr><td>KOMISIO-59</td><td><a href="/f/'+token+'/saisies/SIV24-59">Détail</a><a href="'+path+'">PDF</a></td></tr></table>':'<html></html>');
 }
 res.end(JSON.stringify({status:'COMPLETED',receiptIds:ref==='SIV24-59'?[]:['proof']}));
});
async function run(){
 await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
 process.env.WHATSAPP_BRIDGE_URL=process.env.PRESIDENTSIV_TEST_BASE_URL='http://127.0.0.1:'+mock.address().port;
 const userId='fictif',serviceId='carte-grise',bindingId='binding',botId='bot';
 await db.user.create({data:{id:userId,firstName:'Fictif'}});
 await db.service.create({data:{id:serviceId,slug:serviceId,name:'Test',description:'Test',category:'Test',priceCents:1000,turnaround:'',fields:[],requiredDocuments:[]}});
 await db.whatsAppBot.create({data:{id:botId,name:'Test',enabled:true}});
 await db.whatsAppBinding.create({data:{id:bindingId,botId,phone:'0000',userId,groupId:group,conversation:group}});
 await db.presidentSivConnection.create({data:{tokenEncrypted:encrypt(token,'token'),cookiesEncrypted:encrypt(JSON.stringify([{name:'test',value:'mock',path:'/'}]),'cookies'),enabled:true,status:'CONNECTED',windowId:'test'}});
 for(const n of [59,60,61,62,63,64]){
  const id='ord'+n;
  await db.order.create({data:{id,userId,serviceId,number:n,status:'PROCESSING',customerName:'Fictif',serviceName:'Test',fields:{},formSnapshot:{resultBindingId:n===64?null:bindingId,resultGroup:n===59?undefined:{groupId:group,botId}},idempotencyKey:'key'+n,priceCents:0,billingMode:'DIRECT'}});
  await db.presidentSivSubmission.create({data:{id:'s'+n,orderId:id,configVersion:1,submittedAt:new Date(),reference:'KOMISIO-'+n,externalReference:'SIV24-'+n,externalStatus:'COMPLETED',clientName:'Test',payload:{vehicule:{immatriculation:'AB-123-CD'}}}});
 }
 const [a,b]=await Promise.all([recoverDossier(59),recoverDossier(59)]);
 assert.equal(a,b);assert.equal(await db.whatsAppDraft.count(),1);assert.equal(await db.order.count(),6);
 const url=new URL(a),id=url.pathname.split('/').pop(),auth=url.hash.slice(1);
 const req=(key=auth,method='GET')=>new Request(base+'/api/whatsapp/drafts/'+id+'/portal',{headers:{authorization:'Bearer '+key},method});
 const ctx=fileId=>({params:Promise.resolve({id,fileId})});
 assert.equal((await portal(req(auth+'x'),ctx())).status,404);
 await assert.rejects(dossierActor(req(),'other'));
 await assert.rejects(dossierActor(req(auth,'POST'),id));
 const execFile=require('node:util').promisify(require('node:child_process').execFile);
 const output=process.env.PRIVATE_UPLOAD_DIR+'/pilot-link';
 const cli=(...args)=>execFile(process.execPath,['--import','tsx','scripts/pilot59.ts',...args]);
 const link=await cli('link',output);
 assert.ok(fs.readFileSync(output,'utf8').trim()===a);
 assert.ok(!link.stdout.includes(auth)&&!link.stderr.includes(auth));
 assert.equal(fs.statSync(output).mode&0o777,0o600);
 fs.unlinkSync(output);
 await cli('pdf');
 await sync('s59',true);
 assert.equal(await db.document.count(),1);
 assert.equal((await db.order.findUnique({where:{number:59}})).status,'COMPLETED');
 const unrelated=await db.document.create({data:{ownerId:userId,serviceId,orderId:'ord59',kind:'DELIVERABLE',fieldKey:'other',fileName:'autre.pdf',mimeType:'application/pdf',bytes:100,storageKey:'synthetic-other',publishedAt:new Date()}});
 assert.equal((await download(req(),ctx(unrelated.id))).status,404);
 const result=await (await portal(req(),ctx())).json();
 assert.equal(result.readOnly,true);assert.equal(result.order.number,59);
 assert.equal(result.order.documents.length,1);
 assert.equal(result.order.events.length,0);
 const fid=result.order.documents[0].id;
 const doc=await db.document.findUniqueOrThrow({where:{id:fid}});
 const path=require('node:path').join(process.env.PRIVATE_UPLOAD_DIR,doc.storageKey);
 fs.writeFileSync(path,pdf('SIV24-81'));
 assert.equal((await download(req(),ctx(fid))).status,404);
 fs.writeFileSync(path,pdf('SIV24-59'));
 process.env.KOMISIO_59_VERIFIED_PDF_SHA256='f'.repeat(64);
 await send();assert.equal(sent.length,0);
 delete process.env.KOMISIO_59_VERIFIED_PDF_SHA256;
 assert.deepEqual(Buffer.from(await (await download(req(),ctx(fid))).arrayBuffer()),pdf('SIV24-59'));
 assert.equal(await db.whatsAppOutbox.count(),0);assert.equal(await db.notificationOutbox.count(),0);
 console.log('OK pilot, scope, concurrency, PDF, zero notifications');
 if(process.env.BROWSER_TEST)await browser(a);
 assert.equal((await sync('s60')).files,1);
 const other=await db.document.findFirstOrThrow({where:{orderId:'ord60'}});
 assert.equal((await download(req(),ctx(other.id))).status,404);
 await sync('s60');await Promise.all([send(),send()]);await send();
 assert.equal(sent.length,1);assert.equal(sent[0].groupId,group);assert.equal(sent[0].to,group);
 assert.deepEqual(Buffer.from(sent[0].media.base64,'base64'),pdf('SIV24-60'));
 await sync('s61');assert.equal(await db.document.count({where:{orderId:'ord61'}}),0);
 await sync('s62');await send();await send();assert.equal(sent.length,2);
 assert.equal((await db.whatsAppOutbox.findUnique({where:{reference:'siv24-pdf:ord62'}})).status,'UNKNOWN');
 process.env.KOMISIO_59_VERIFIED_PDF_SHA256=require('node:crypto').createHash('sha256').update(pdf('SIV24-59')).digest('hex');
 await Promise.all([send(),send()]);await send();
 assert.equal(sent.length,3);assert.equal(sent[2].to,group);assert.equal(sent[2].groupId,group);
 assert.deepEqual(Buffer.from(sent[2].media.base64,'base64'),pdf('SIV24-59'));
 assert.equal(await db.whatsAppOutbox.count({where:{documentId:fid,status:'SENT'}}),1);
 delete process.env.KOMISIO_59_VERIFIED_PDF_SHA256;
 console.log('OK gated pilot, same-order isolation, tamper rejection, queue after UNKNOWN');
 await revokeDossier('ord59');await assert.rejects(recoverDossier(59));
 assert.equal((await portal(req(),ctx())).status,404);
 assert.equal((await download(req(),ctx(fid))).status,404);
 assert.equal((await sync('s63')).files,1);assert.equal((await sync('s64')).files,1);
 assert.equal(await db.whatsAppOutbox.count({where:{reference:'siv24-pdf:ord64'}}),0);
 await db.whatsAppBinding.update({where:{id:bindingId},data:{groupId:'other@g.us',conversation:'other@g.us'}});
 await send();assert.equal(sent.length,3);assert.equal(await db.whatsAppOutbox.count(),4);
 console.log('OK revoked, exact PDF once, mismatch, missing group, changed group, uncertain delivery');
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{web?.kill();mock.close();await db.$disconnect()});
async function browser(url){
 web=spawn(process.execPath,['.next/standalone/server.js'],{env:{...process.env,NODE_ENV:'production',HOSTNAME:'127.0.0.1',PORT:'19873'},stdio:'inherit'});
 for(let i=0;i<80;i++){try{await fetch(base+'/dossier-whatsapp/test');break}catch{await new Promise(r=>setTimeout(r,100))}}
 const b=await require('playwright').webkit.launch();
 try{
  const page=await b.newPage({...require('playwright').devices['iPhone 13'],acceptDownloads:true});
  await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
  page.setDefaultTimeout(8000);
  await page.goto(url);
  const button=page.getByRole('button',{name:'Dossier-59-1.pdf'});
  await button.waitFor();
  await page.getByText('DOSSIER KOMISIO · LECTURE SEULE').waitFor();
  assert.equal(await page.locator('.dossier-portal-file').count(),1);
  assert.equal(await page.locator('form').count(),0);
  assert.equal((await page.context().cookies()).length,0);
  assert.equal(await page.locator('input').count(),0);
  const [file]=await Promise.all([page.waitForEvent('download'),button.click()]);
  assert.deepEqual(fs.readFileSync(await file.path()),pdf('SIV24-59'));
  await page.goto('about:blank');
  await page.goto(url+'x');
  await page.getByText('Dossier privé').waitFor();
  assert.equal(await page.locator('.dossier-portal-file').count(),0);
  console.log('OK WebKit',b.version(),'iPhone 13 emulation, download, invalid link');
 }finally{await b.close()}
}
