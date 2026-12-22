// Run with Playwright WebKit and the standalone build listening on 127.0.0.1:3712. All APIs use fixtures.
const {webkit,chromium,devices}=require("playwright"),assert=require('node:assert/strict');
(async()=>{
 const android=process.env.MOBILE_ENGINE==='chromium';
 const device=devices[android?'Pixel 5':'iPhone 13'];
 const b=android?await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium'}):await webkit.launch({executablePath:process.env.WEBKIT_PATH});
 const p=await b.newPage({...device,viewport:{...device.viewport,width:Number(process.env.MOBILE_WIDTH)||device.viewport.width}});
 p.setDefaultTimeout(9000);
 const base='http://127.0.0.1:'+(process.env.PORT||3712);
 const fields=[{key:'birthDate',type:'date',label:'Date de naissance',required:true}];
 const service={id:'test',category:'administratif',name:'Service fictif',priceCents:1000,description:'Fictif',fields,requiredDocuments:[],turnaround:'24h',active:true};
 const draft={id:'test',number:5,serviceId:service.id,version:1,fields:{},service,files:[],status:'OPEN'};
 const provider={fields:[{key:'dateNaissance',type:'date',value:'',label:'Date de naissance',required:true}]};
 const orders=['PROCESSING','ACTION_REQUIRED','COMPLETED'].map((status,i)=>({status,id:'o'+i,number:i+1,customerName:'Test',serviceName:service.name,serviceId:service.id,createdAt:new Date().toISOString(),priceCents:1000,events:[],fields:{}}));
 const correction={...draft,id:'fix',replacesOrderId:'o1'};
 const identity=[
  {key:'prenoms',type:'text',value:'Léa',label:'Prénom(s)',required:true},
  {key:'nomNaissance',type:'text',value:'TEST',label:'Nom de naissance'},
  {key:'civilite',type:'select',value:'F',label:'Civilité',options:[{label:'Madame',value:'F'},{label:'Monsieur',value:'M'}]}
 ];
 const writes=[],errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',async r=>{
  const target=new URL(r.request().url());
  if(target.origin!==base)return r.abort();
  if(!target.pathname.startsWith('/api/'))return r.continue();
  const req=r.request(),url=new URL(req.url()).pathname;
  if(url==='/api/orders/o1/correction'){
   assert.equal(req.method(),'POST');
   return r.fulfill({json:{draft:correction}});
  }
  if(url==='/api/whatsapp/drafts/fix'){
   if(req.method()==='PATCH'){
    const data=req.postDataJSON();writes.push(data);
    assert.equal(data.expectedVersion,correction.version);
    if(data.action==='update'){
     for(const field of identity)field.value=data.providerValues[field.key]??field.value;
     correction.version++;
    }
   }
   return r.fulfill({json:{draft:correction,provider:{fields:identity}}});
  }
  if(req.method()!=='GET'){
   const data=req.postDataJSON();writes.push(data);
   if(data.pause){draft.version++;provider.fields[0].value=data.providerValues.dateNaissance}
  }
  const json= url.endsWith('/portal')?{draft,queued:0,files:0,uploadAvailable:false}:url.endsWith('drafts/test')?{draft,provider}:url.endsWith('/me')?{user:{id:'test',role:'PARTNER',firstName:'Test',balanceCents:5000}}:url.endsWith('/orders')?orders:url.endsWith('/catalog')?[service]:url.endsWith('/drafts')?{drafts:[draft]}:{};
  await r.fulfill({json})
 });
 try{
 await p.goto(base+'/dossier-whatsapp/test');
 const f=p.getByLabel(/Date de naissance/);
 await f.waitFor();await f.scrollIntoViewIfNeeded();
 assert.equal(await f.evaluate(e=>getComputedStyle(e).fontSize),'16px');
 await f.tap();
 await f.fill('31021990');await p.getByText('Enregistrer pour plus tard').click();await p.locator('.wa-error').waitFor();assert.equal(writes.length,0);
 await f.fill('09041990');await f.blur();assert.equal(await f.inputValue(),'09/04/1990');
 await p.getByText('Enregistrer pour plus tard').click();await p.getByText(/Brouillon enregistré/).waitFor();
 assert.equal(writes.length,1);assert.equal(writes[0].providerValues.dateNaissance,'1990-04-09');
 await p.reload();await f.waitFor();assert.equal(await f.inputValue(),'09/04/1990');
 await f.tap(); const top=await f.evaluate(e=>e.getBoundingClientRect().top+scrollY);
 await f.fill('30111992');await p.waitForTimeout(4700);
 assert.equal(await f.evaluate(e=>e.getBoundingClientRect().top+scrollY),top);assert(await f.evaluate(e=>document.activeElement===e));assert.equal(await f.inputValue(),'30111992');
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
 await p.goto(base+'/?view=orders');await p.getByText('À reprendre',{exact:true}).first().click();
 const refresh=async()=>{
  const response=p.waitForResponse(base+'/api/orders');
  await p.evaluate(()=>window.dispatchEvent(new Event('komisio:refresh')));
  await response;
  await p.waitForTimeout(200);
 };
 const open=p.getByRole('button',{name:'Corriger et renvoyer'});
 await p.getByLabel('Reprendre le dossier 2').tap();await open.first().waitFor();
 await refresh();await refresh();
 assert.equal(await open.count(),1);
 await open.tap();
 const first=p.getByLabel(/Prénom.s./);
 await first.tap();await p.keyboard.press('End');await p.keyboard.type(' Marie');
 await refresh();
 assert.equal(await open.count(),0);
 assert.equal(await first.count(),1);
 assert(await first.evaluate(e=>document.activeElement===e));
 await p.keyboard.type(' Rose');
 assert.equal(await first.inputValue(),'Léa Marie Rose');
 await p.getByLabel('Nom de naissance').fill('EXEMPLE');
 await p.getByLabel('Civilité').selectOption('M');
 await p.getByText('Enregistrer pour plus tard').tap();
 await p.getByText(/Brouillon enregistré/).waitFor();
 assert.deepEqual(writes.at(-1).providerValues,{prenoms:'Léa Marie Rose',nomNaissance:'EXEMPLE',civilite:'M'});
 await p.keyboard.press('Escape');
 await p.getByLabel('Reprendre le dossier 2').tap();await open.tap();
 await first.waitFor();assert.equal(await first.inputValue(),'Léa Marie Rose');
 await p.getByText('Vérifier le dossier',{exact:true}).tap();
 await p.locator('.wa-summary').getByText('Léa Marie Rose').waitFor();
 await p.locator('.consent input').check();
 await p.getByText('Confirmer et renvoyer').tap();
 await p.locator('.wa-summary').waitFor({state:'hidden'});
 assert.deepEqual(writes.slice(1).map(w=>w.action),['update','update','geography','review','submit']);
 await p.getByText('Tous',{exact:true}).first().click();
 await p.getByLabel('Voir le dossier 1').click();await open.waitFor();
 await p.locator('.response-form textarea').fill('Complément fictif');await p.keyboard.press('Escape');
 await p.getByLabel('Voir le dossier 3').click();
 await p.getByText(/informations sont verrouillées/).waitFor();
 assert.equal(await open.count(),0);
 assert.equal(await p.locator('.response-form').count(),0);
 Object.assign(service,{id:'changement-adresse',name:'Changement d’adresse carte grise',supplierForm:true,fields:[]});
 await p.goto(base+'/');await p.getByText('Choisir ce service').first().click();
 const certificate=p.getByLabel(/Date d’émission du CI/);
 await certificate.tap();
 assert.equal(await certificate.getAttribute('type'),'text');
 assert.equal(await certificate.getAttribute('inputmode'),'numeric');
 await certificate.fill('31022026');await certificate.blur();
 assert.equal(await certificate.evaluate(el=>el.validity.valid),false);
 await certificate.fill('22122026');await certificate.blur();
 assert.equal(await certificate.inputValue(),'22/12/2026');
 assert(await certificate.evaluate(el=>{
   const dialog=el.closest('.modal');
   const vin=dialog.querySelector('input[placeholder="Numéro VIN"]');
   const rect=el.getBoundingClientRect();
   dialog.scrollLeft=50;
   return dialog.scrollLeft===0 && dialog.scrollWidth<=dialog.clientWidth+1 &&
     getComputedStyle(dialog).touchAction==='pan-y' &&
     Math.abs(rect.width-vin.getBoundingClientRect().width)<1;
 }));
 console.log('Changement d’adresse et date du CI OK');
 Object.assign(service,{id:'carte-grise',name:'Changement de titulaire',supplierForm:true,fields:[]});
 await p.goto(base+'/');await p.getByText('Choisir ce service').first().click();
 await p.getByLabel(/Type du nouveau titulaire/).selectOption('PHYSIQUE');
 await f.fill('29022000');
 assert.equal(await f.getAttribute('inputmode'),'numeric');
 const modal=p.locator('.modal').last();
 const street=modal.getByPlaceholder('Adresse du nouveau titulaire'),postal=modal.getByPlaceholder('Code postal');
 await street.focus();
 // WebKit automation has no OS keyboard. Reproduce the reduced visual viewport.
 await p.evaluate(()=>{
   Object.defineProperty(visualViewport,'height',{configurable:true,value:360});
   visualViewport.dispatchEvent(new Event('resize'));
 });
 await p.waitForFunction(()=>document.documentElement.dataset.keyboardOpen==='true');
 await street.evaluate(el=>el.closest('.modal').scrollTop+=el.getBoundingClientRect().top-78);
 await street.fill('Rue du Test');await p.waitForTimeout(300);
 const position=()=>modal.evaluate(el=>[el.scrollTop,el.getBoundingClientRect().top,window.scrollY]);
 const initial=await position();
 await postal.tap();await p.keyboard.type('81000');await p.waitForTimeout(300);
 assert.deepEqual(await position(),initial);
 assert.equal(await postal.inputValue(),'81000');
 assert(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().bottom<=361));
 await postal.blur();
 await p.evaluate(()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'))});
 await p.waitForFunction(()=>document.documentElement.dataset.keyboardOpen==='false');
 await p.getByText('Mettre en pause dans cet onglet').click();
 await p.getByText('Reprendre',{exact:true}).first().click();await f.waitFor();assert.equal(await f.inputValue(),'29/02/2000');console.log('wizard pause OK');
 assert.deepEqual(errors,[]);assert.equal(writes.length,6);
 }catch(e){console.error(errors,e.stack);process.exitCode=1}
 finally{await b.close()}
})()
