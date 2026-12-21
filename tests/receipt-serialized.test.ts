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
