import test from 'node:test';
import assert from 'node:assert/strict';
import {correctionState} from '../lib/server/correction-policy';
import {whatsappCommand} from '../lib/whatsapp';
import {providerFailureNote} from '../lib/provider-feedback';

const row={status:'SUBMITTED',externalStatus:'REFUSED',externalReference:'test',importedReceipts:{},responseHttpStatus:200,responseCode:null,attempts:1};
const base={status:'ACTION_REQUIRED' as const,documents:[],presidentSivSubmissions:[row]};
test('Refus définitif et retrait confirmé permettent le renvoi',()=>{
  for(const externalStatus of ['FAILED','REFUSED','CANCELLED'])
    assert.equal(correctionState({...base,presidentSivSubmissions:[{...row,externalStatus}]}),'replaceable');
  assert.equal(correctionState({...base,status:'CANCELLED'}),'withdrawn');
});
test('Un statut incertain ou une autre transmission active interdit un double envoi',()=>{
  for(const externalStatus of ['QUEUED','RUNNING','NEEDS_MANUAL',null])
    assert.equal(correctionState({...base,presidentSivSubmissions:[row,{...row,externalStatus}]}),'pending');
  for(const status of ['UNKNOWN','SUBMITTING'])
    assert.equal(correctionState({...base,presidentSivSubmissions:[{...row,status}]}),'pending');
});
test('Le résultat positif verrouille le dossier à toutes les étapes de la synchronisation',()=>{
  assert.equal(correctionState({...base,status:'COMPLETED'}),'delivered');
  assert.equal(correctionState({...base,documents:[{id:'pdf'}]}),'delivered');
  assert.equal(correctionState({...base,presidentSivSubmissions:[{...row,externalStatus:'COMPLETED'}]}),'delivered');
  assert.equal(correctionState({...base,presidentSivSubmissions:[{...row,importedReceipts:{file:'pdf'}}]}),'delivered');
});
test('L’accusé négatif donne une commande WhatsApp utilisable',()=>{
  assert.match(providerFailureNote({number:123,fields:{}},'identite_titulaire_invalide',false),/modifier #123/);
  assert.deepEqual(whatsappCommand('modifier #123'),{command:'modifier',argument:'#123'});
});
