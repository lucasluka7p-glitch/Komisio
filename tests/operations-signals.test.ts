import assert from 'node:assert/strict';
import test from 'node:test';
import {httpSignal,providerFailureSignal} from '../lib/operations-signals';
import {signalData} from '../lib/server/operations-signals';
const secret='test-value-not-a-secret-for-unit-tests-only';
test('signal data drops uncontrolled inputs and correlates only via a keyed digest',()=>{
 const input={kind:'wa_duplicate' as const,ref:'draft:fixture-only',message:'client fictif',status:409,elapsedMs:240};
 const safe=signalData(input,secret)!;
 assert.equal(safe.status,409);
 assert.equal(safe.elapsedMs,240);
 assert.match(safe.subject!,/^[0-9a-f]{24}$/);
 assert.equal(safe.subject,signalData(input,secret)?.subject);
 assert.notEqual(safe.subject,signalData({...input,ref:'different'},secret)?.subject);
 assert.notEqual(safe.subject,signalData(input,secret+'different')?.subject);
 assert.equal(signalData(input,'')?.subject,null);
 assert.doesNotMatch(JSON.stringify(safe),/fixture|client|secret/);
 assert.equal(signalData({...input,kind:'not-in-vocabulary'} as never,secret),null);
 assert.equal(signalData({...input,elapsedMs:-1,status:999},secret)?.elapsedMs,null);
});
test('HTTP and provider categories remain fixed; unauthorized traffic is not recorded',()=>{
 assert.equal(httpSignal('/api/whatsapp/drafts/test/portal/files','POST',409),'http_deposit');
 assert.equal(httpSignal('/api/whatsapp/drafts/test','PATCH',400),'http_form');
 assert.equal(httpSignal('/api/whatsapp/drafts/test','PATCH',403),null);
 assert.equal(httpSignal('/api/other/private-address','GET',400),null);
 assert.equal(providerFailureSignal('Titulaire incorrect : Nom fictif','FAILED'),'provider_holder');
 assert.equal(providerFailureSignal('Motif non reconnu : adresse fictive','FAILED'),'provider_address');
 assert.equal(providerFailureSignal('Information inattendue : Nom Fictif','FAILED'),'provider_failed');
});
