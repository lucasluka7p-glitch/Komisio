import test from 'node:test';
import assert from 'node:assert/strict';
import {serializedReceiptIds} from '../lib/server/presidentsiv-history-shadow';
test('une route sérialisée doit désigner exactement le formulaire et le dossier',()=>{
 const form='abc'.repeat(10);
 const path='/api/public/form-links/'+form+'/jobs/SIV24-fixture/receipts/';
 const packet=(values:string[])=>'<script>self.__next_f.push('+JSON.stringify([1,'7:'+JSON.stringify(values)])+')</script>';
 const ids=(items:string[])=>serializedReceiptIds(packet(items),form,'SIV24-fixture');
 const valid=path+'f1?download=1';
 assert.deepEqual(ids([valid,valid]),['f1']);
 assert.deepEqual(ids([valid.replace(form,'other'),valid.replace('fixture','other'),valid+'#fragment','https://invalid.test'+valid]),[]);
 assert.equal(ids([valid,path+'f2?download=1']).length,2);
});

import {receiptPortalMode} from '../lib/presidentsiv-portal';
test('la reprise du portail ne publie pas les anciens dossiers',()=>{
 assert.equal(receiptPortalMode('from:72',71),'off');
 assert.equal(receiptPortalMode('from:72',72),'on');
 assert.equal(receiptPortalMode('from:72',73),'on');
 for(const mode of ['off','from:','from:0','from:1x'])assert.equal(receiptPortalMode(mode,72),'off');
 assert.equal(receiptPortalMode('shadow',72),'shadow');
});

import {verifyReceiptText} from '../lib/server/verified-receipt';
test('un certificat sans référence imprimée exige une route exacte, le VIN et la plaque',()=>{
 const vehicle={vin:'VF123456789012345',immatriculation:'AB-123-CD'};
 const page='AB-123-CD VF123456789012345';
 const check=(text:string,portal=true)=>verifyReceiptText(text,'SIV24-TEST',vehicle,portal);
 check(page);
 check('SIV24-TEST AB-123-CD',false);
 assert.throws(()=>check(page,false));
 assert.throws(()=>check('AB-123-CD'));
 assert.throws(()=>check(page+' SIV24-OTHER'));
 assert.throws(()=>check(page+' XY-555-XY'));
});

test('AECT sans VIN : route exacte, plaque unique et identité complète du nouveau titulaire',()=>{
 const data={typeDocumentSortie:'AECT',vehicule:{vin:'VF123456789012345',immatriculation:'AB-123-CD'},
  nouveauTitulaire:{typePersonne:'PHYSIQUE',identite:{nomNaissance:'MARTIN',prenoms:'Léa Marie'}}};
 const verify=(text:string,portal=true)=>verifyReceiptText(text,'SIV24-TEST',data,portal);
 const page='AB-123-CD MARTIN Léa Marie';
 verify(page);
 verify('LEA MARIE, MARTIN AB 123 CD');
 assert.throws(()=>verify(page,false));
 for(const bad of ['AB-123-CD','AB-123-CD MARTIN LEA','AB-123-CD MARTIN LEA MARIELLE',
  'XY-555-XY MARTIN LEA MARIE',page+' XY-555-XY',page+' SIV24-OTHER',page+' VF123456789012346'])
  assert.throws(()=>verify(bad));
 assert.throws(()=>verifyReceiptText(page,'SIV24-TEST',{...data,typeDocumentSortie:'CPI'},true));
});

test('AECT avec nom et prénoms dans des rubriques distinctes',()=>{
 const data={typeDocumentSortie:'AECT',vehicule:{immatriculation:'AB-123-CD'},
  cotitulaire:{typePersonne:'absent'},ancienTitulaire:{nomOuRaisonSociale:'DURAND'},
  nouveauTitulaire:{typePersonne:'PHYSIQUE',identite:{nomNaissance:'MARTIN',prenoms:'Léa Marie'}}};
 const title='Accusé changement de titulaire AB-123-CD ';
 const check=(text:string)=>verifyReceiptText(text,'SIV24-TEST',data,true);
 check(title+'Nom : MARTIN Prénom : Léa Marie');
 check(title+'MARTIN Nom d’usage : — Prénom(s) Léa Marie');
 assert.throws(()=>check(title+'MARTIN, Prénom : Léa'));
 assert.throws(()=>check('AB-123-CD MARTIN Nom d’usage : — Prénom(s) Léa Marie'));
 assert.throws(()=>check(title+'MARTIN Société MARTIN Prénom(s) Léa Marie'));
 assert.throws(()=>check(title+'MARTIN Prénom : Léa Marie XY-234-AB'));
});

import {requestedPortalRead} from '../lib/presidentsiv-portal';
test('une reprise ciblée ne débloque ni les autres dossiers ni une autre configuration',()=>{
 const row={id:'submission',externalReference:'SIV24-A',configVersion:1};
 const form={resultBindingId:'binding',resultGroup:{botId:'bot',groupId:'group'},
  receiptRecovery:{submissionId:row.id,reference:row.externalReference,configVersion:1,bindingId:'binding',expiresAt:2000}};
 const allowed=(snapshot:unknown,submission=row,mode='from:72')=>requestedPortalRead(mode,snapshot,submission,1000);
 assert.ok(allowed(form));
 for(const mode of ['off','shadow','from:0','invalid'])assert.ok(!allowed(form,row,mode));
 for(const change of [{resultGroup:null},{resultBindingId:'other'},{receiptRecovery:null},
  {receiptRecovery:{...form.receiptRecovery,expiresAt:999}}])assert.ok(!allowed({...form,...change}));
 for(const change of [{id:'other'},{configVersion:2},{externalReference:'SIV24-B'}])assert.ok(!allowed(form,{...row,...change}));
});

test('AECT : nom d’usage composé déclaré ou nom de naissance, avec tous les prénoms',()=>{
 const data={typeDocumentSortie:'AECT',vehicule:{immatriculation:'AB-123-CD'},
  cotitulaire:{typePersonne:'absent'},nouveauTitulaire:{typePersonne:'PHYSIQUE',
   identite:{nomNaissance:'FRANÇAIS',nomUsage:'DUPONT-LEROY',prenoms:'Éva Louise'}}};
 const check=(name:string,first='EVA LOUISE')=>verifyReceiptText(
  'Changement de titulaire AB-123-CD Nom : '+name+' Prénom : '+first,'SIV24-TEST',data,true);
 check('FRANCAIS');
 check('DUPONT LEROY');
 assert.throws(()=>check('DUPONT'));
 assert.throws(()=>check('LEROY'));
 assert.throws(()=>check('DUPONT LEROY','EVA'));
});
