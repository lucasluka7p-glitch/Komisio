import test from 'node:test';
import assert from 'node:assert/strict';
import {extractDocumentFields} from '../lib/document-extraction';
import {mergeOcrSuggestions} from '../lib/document-prefill';

const page=`Certificat Provisoire d’Immatriculation WW    Numéro d’ordre du certificat
1234567890
(A) Numéro d'immatriculation        (I)Date du CPI      (B) Date de 1ère immatriculation
 WW-123-AB        15/12/2025        02/03/2020
(H) PERIODE DE VALIDITE du 15/12/2025 au 14/04/2026
attribué à : (C.1)    MARTIN
                     LÉA MARIE
                     9 MAIL DU TEST
                     37000 TOURS
(D.1) Marque
(E) Numéro d'identification du véhicule        (F.1) Masse
VF123456789012345           2305`;
test('CPI WW en colonnes, titulaire provisoire séparé du vendeur et du message',()=>{
 const result=extractDocumentFields(page,'unknown',90);
 assert.equal(result.documentType,'provisional_registration');
 assert.deepEqual(result.fields,{registration:'WW-123-AB',vin:'VF123456789012345',firstRegistration:'2020-03-02'});
 const p=result.providerFields!;
 assert.equal(p.certificateIssueDate,'2025-12-15');
 assert.equal(p.lastName,'MARTIN');
 assert.equal(p.firstName,'LÉA MARIE');
 assert.equal(p.holderAddress,'9 MAIL DU TEST 37000 TOURS');
 assert.equal(p.holderIdentity,undefined);
 assert.equal(p.formulaNumber,undefined);
 const typed={buyerFirstName:'Léa Marie',registration:'WW-123-AB'};
 const merged=mergeOcrSuggestions(typed,{},result.fields);
 assert.equal(merged.fields.buyerFirstName,typed.buyerFirstName);
 assert.equal(merged.fields.vin,p.vin);
});
test('CPI WW ambigu ou sans numéro de série fiable',()=>{
 for(const extra of ['WW-999-AB','VF987654321098765'])assert.deepEqual(extractDocumentFields(page+'\n'+extra).fields,{});
 assert.equal(extractDocumentFields(page.replace('VF123','VF12O')).fields.vin,undefined);
 assert.equal(extractDocumentFields(page.replace('WW-123-AB','')).fields.registration,undefined);
});
test('CPI scanné avec colonnes et dates espacées',()=>{
 const scan=page.replace('(C.1)','C.1 :').replace('15/12/2025','15 / 12 / 2025').replace('DATE DU CPI','Date du CPI').replace('MARTIN\n','MARTIN\t');
 const result=extractDocumentFields(scan);
 assert.equal(result.providerFields?.firstName,'LÉA MARIE');
 assert.equal(result.providerFields?.certificateIssueDate,'2025-12-15');
});

import {preparePresidentSiv} from '../lib/presidentsiv';
import {providerCompletionPrompt} from '../lib/server/whatsapp-provider';
test('le numéro d’ordre reste local au CPI WW, sans remplacer la formule SIV',()=>{
 const source=extractDocumentFields(page).providerFields!;
 assert.equal(source.cpiOrderNumber,'1234567890');
 assert.equal(extractDocumentFields(page.replace('1234567890','12345678901')).providerFields?.cpiOrderNumber,'12345678901');
 for(const serviceId of ['carte-grise','carte-grise-sans-ct']){
  const order={number:1,serviceId,customerName:'Test',fields:source};
  const ww=preparePresidentSiv(order);
  assert.ok(ww.manualReview);
  assert.equal(ww.demarcheType,null);
  assert.deepEqual(ww.payload,{});
  assert.equal(ww.fields.find(f=>f.key==='cpiOrderNumber')?.value,'1234567890');
  assert.ok(!ww.fields.some(f=>f.key==='numeroFormule'));
  assert.doesNotMatch(providerCompletionPrompt(ww),/formule|ancien titulaire/i);
  const french=preparePresidentSiv(order,{immatriculation:'AB-123-CD'});
  assert.equal(french.manualReview,undefined);
  assert.ok(french.missing.includes('numeroFormule'));
  assert.ok(preparePresidentSiv(order,{immatriculation:'AB-123-CD',numeroFormule:'1234567890'}).issues.some(i=>i.includes('2024AB12345')));
  assert.equal(preparePresidentSiv({...order,serviceId:'ww'}).demarcheType,'WW');
 }
});
