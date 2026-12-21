import test from 'node:test';
import assert from 'node:assert/strict';
import {ownershipPrompt,sameHolder} from '../lib/ownership-review';
import {whatsappCommand} from '../lib/whatsapp';
import {purchaseProfessional} from '../lib/purchase-declaration';

const roles={former:'Garage Fictif',next:'Marie Test',co:'',registeredHolder:'Alice Test',professional:'Garage Fictif'};
test('DA : confirmation liée au dossier et à sa version',()=>{
 const prompt=ownershipPrompt(roles,81,4);
 assert.match(prompt,/Garage Fictif/);
 assert.match(prompt,/Marie Test/);
 assert.match(prompt,/\/ordre confirmer 81-4/);
 assert.equal(whatsappCommand('/ordre confirmer 81-4')?.argument,'81-4');
 assert.notEqual(whatsappCommand('/ordre confirmer')?.argument,'81-4');
});
test('DA : deux noms identiques ou un nom absent imposent une correction',()=>{
 assert.ok(sameHolder('TEST MARIE','Marie Tést'));
 for(const next of ['', 'Fictif Garage'])assert.doesNotMatch(ownershipPrompt({...roles,next},81,4),/ordre confirmer/);
});
test('DA : une proposition nécessite plaque et VIN concordants sans conflit',()=>{
 const selected={registration:'AB-123-CD',vin:'VF123456789012345'};
 const file=(name:string)=>({extraction:{purchaseEvidence:[{name,...selected,siret:'12345678901234'}]}});
 assert.equal(purchaseProfessional([file('Garage A')],selected)?.name,'Garage A');
 assert.equal(purchaseProfessional([file('Garage A'),file('GARAGE  A')],selected)?.name,'Garage A');
 assert.equal(purchaseProfessional([file('Garage A'),{extraction:{providerConflicts:['purchaseSiret']}}],selected),null);
 assert.equal(purchaseProfessional([file('Garage A'),file('Garage B')],selected),null);
 assert.equal(purchaseProfessional([file('Garage A')],{...selected,vin:'VF999999999999999'}),null);
});
