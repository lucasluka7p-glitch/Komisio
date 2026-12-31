// Test navigateur mobile de la validation de l’assistant « Nouveau dossier ».
// Lancer avec playwright-core disponible (NODE_PATH) et un serveur Next local :
//   NEXT_PUBLIC_DEMO_MODE=true npx next dev -p 3791   puis   PORT=3791 node tests/wizard-validation.mobile.cjs
// Toutes les API sont simulées : aucune donnée réelle, aucun envoi à un fournisseur.
const {chromium}=require('playwright-core'),assert=require('node:assert/strict');
const base='http://127.0.0.1:'+(process.env.PORT||3791);
const service={id:'carte-grise',name:'Changement de titulaire carte grise',category:'AUTOMOBILE',priceCents:0,requiresQuote:true,supplierForm:true,turnaround:'24 à 48 h',active:true,
  requiredDocuments:[{key:'registration_certificate',label:'Carte grise',required:false},{key:'buyer_identity',label:'Pièce d’identité de l’acquéreur',required:false}],fields:[]};
const posts=[];
async function open(browser,viewport){
  const context=await browser.newContext({viewport,isMobile:true,hasTouch:true,deviceScaleFactor:2});
  const p=await context.newPage();p.setDefaultTimeout(15000);
  await p.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(url.origin!==base)return r.abort();
    if(!url.pathname.startsWith('/api/'))return r.continue();
    const path=url.pathname;
    if(r.request().method()!=='GET'){posts.push({path,body:r.request().postData()});return r.fulfill({status:400,json:{error:'Numéro de formule du CI : format 2024AB12345 attendu.'}});}
    const json=path==='/api/me'?{user:{id:'u-test',role:'PARTNER',firstName:'Test',balanceCents:5000},ledger:[]}
      :path==='/api/catalog'?[service]:path==='/api/orders'?[]:path==='/api/orders/destinations'?[]:path==='/api/config'?{cryptoPaymentsEnabled:false}:{drafts:[]};
    return r.fulfill({json});
  });
  await p.goto(base+'/');
  await p.getByRole('button',{name:/Déposer un dossier pour Changement de titulaire carte grise/}).first().click();
  await p.locator('.modal form').waitFor();
  assert.equal(await p.locator('.modal form').getAttribute('novalidate'),'');
  // Étape Documents (préremplissage) : pièces facultatives, on continue.
  if(await p.getByRole('heading',{name:'Les pièces de votre dossier'}).count())await p.getByRole('button',{name:'Continuer'}).click();
  await p.getByRole('heading',{name:'Informations du véhicule et de l’acquéreur'}).waitFor();
  return p;
}
const field=(p,key)=>p.locator('[data-wizard-key="'+key+'"]');
async function scenario(browser,viewport,label){
  const p=await open(browser,viewport);
  const modal=p.locator('.modal');
  // 1. Champs requis vides : le navigateur ne bloque plus, Komisio affiche les erreurs.
  await modal.evaluate(m=>{m.scrollTop=m.scrollHeight;});
  await p.getByRole('button',{name:'Continuer'}).tap();
  const summary=p.locator('.wizard-error-summary');
  await summary.waitFor();
  assert.match(await summary.innerText(),/champs? à corriger/);
  assert.ok(await p.locator('.wizard-field-error').count()>=3,'erreurs sous les champs');
  const first=field(p,'immatriculation');
  assert.equal(await first.getAttribute('aria-invalid'),'true');
  assert.ok(await first.getAttribute('aria-describedby'));
  await p.waitForTimeout(900);
  const visible=await first.evaluate(e=>{const m=e.closest('.modal');const b=e.getBoundingClientRect(),c=m.getBoundingClientRect();return b.top>=c.top&&b.bottom<=c.bottom;});
  assert.ok(visible,'premier champ en erreur visible dans la modale ('+label+')');
  assert.ok(await first.evaluate(e=>e.closest('label').contains(document.activeElement)),'focus sur le premier champ');
  // 2. Le lien du message ramène au premier champ.
  await summary.locator('a').tap();await p.waitForTimeout(700);
  assert.ok(await first.evaluate(e=>e.closest('label').contains(document.activeElement)));
  // 3. Remplir, date invalide puis format de formule invalide puis SIRET invalide (société).
  const values={immatriculation:'AB-123-CD',vin:'VF1AAAAA000000001',numeroFormule:'2024AB12345',ancienType:'PHYSIQUE',ancienNom:'MARTIN PAUL',nouveauType:'PHYSIQUE',civilite:'M',nomNaissance:'DURAND',prenoms:'LUC',dateNaissance:'09/04/1990',neEtranger:'false',lieuNaissanceCommune:'LYON',lieuNaissanceDepartement:'69',adresseLigne1:'1 RUE DES TESTS',adresseCodePostal:'69001',adresseVille:'LYON',cotitulaireKind:'absent'};
  for(const [key,value] of Object.entries(values)){
    const f=field(p,key);if(!(await f.count()))continue;
    if(await f.evaluate(e=>e.tagName==='SELECT'))await f.selectOption(value);else{await f.fill(value);await f.blur();}
  }
  const remaining=await p.locator('.wizard-field-error').allInnerTexts();
  const empty=await p.locator('.form-grid [data-wizard-key]').evaluateAll(es=>es.filter(e=>!e.value&&e.required).map(e=>e.dataset.wizardKey));
  assert.deepEqual(empty,[],'champs restés vides ; erreurs : '+remaining.join(' | '));
  assert.equal(await p.locator('.wizard-field-error').count(),0,'les erreurs disparaissent après correction : '+remaining.join(' | '));
  const date=field(p,'dateNaissance');await date.fill('31/02/1990');await date.blur();
  await p.getByRole('button',{name:'Continuer'}).tap();
  await p.locator('#wizard-error-dateNaissance').waitFor();
  await date.fill('09/04/1990');await date.blur();
  const formula=field(p,'numeroFormule');await formula.fill('12345');
  await p.getByRole('button',{name:'Continuer'}).tap();
  await p.locator('#wizard-error-numeroFormule').waitFor();
  assert.match(await p.locator('#wizard-error-numeroFormule').innerText(),/formule/i);
  await formula.fill('2024AB12345');
  await field(p,'nouveauType').selectOption('MORALE');
  await field(p,'raisonSociale').fill('SOCIETE FICTIVE TEST');
  await field(p,'siret').fill('12345');
  await p.getByRole('button',{name:'Continuer'}).tap();
  await p.locator('#wizard-error-siret').waitFor();
  await field(p,'siret').fill('123456789');
  assert.equal(await p.locator('.wizard-field-error').count(),0);
  // 4. Cas valide : passage à la confirmation, données conservées.
  await p.getByRole('button',{name:'Continuer'}).tap();
  await p.getByRole('heading',{name:'Vérifiez votre dossier'}).waitFor();
  assert.match(await modal.innerText(),/SOCIETE FICTIVE TEST/);
  assert.equal(await p.locator('.wizard-error-summary').count(),0);
  // 5. Erreur serveur à l’envoi : message persistant au-dessus des boutons.
  await p.locator('.consent input').check();
  await p.locator('.modal-footer button[type=submit]').tap();
  await summary.waitFor();
  assert.match(await summary.innerText(),/Numéro de formule/);
  assert.equal(posts.filter(x=>x.path==='/api/orders').length,label.startsWith('mobile')?1:2);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0,'pas de débordement horizontal');
  await p.context().close();
  console.log('ok',label);
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome'});
  try{
    await scenario(browser,{width:390,height:844},'mobile 390x844');
    await scenario(browser,{width:1280,height:800},'bureau 1280x800');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
