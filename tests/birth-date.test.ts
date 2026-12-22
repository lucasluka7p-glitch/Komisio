import test from 'node:test';
import assert from 'node:assert/strict';
import {fieldDateValue,birthValue,displayDate,isBirthDate} from '../lib/dossier-date';

test('Saisie libre et format serveur de la naissance',()=>{
  for(const entry of ['29022000','29/02/2000','2000-02-29','29.02.2000'])
    assert.equal(birthValue(entry),'2000-02-29');
  assert.equal(displayDate('2000-02-29'),'29/02/2000');
  for(const key of ['dateNaissance','cotiDateNaissance','ecraDateNaissance','buyerBirthDate','birthDate'])assert.ok(isBirthDate(key));
  assert.equal(isBirthDate('dateCession'),false);
});
test('Dates impossibles, incomplètes ou futures et exception WW',()=>{
  for(const input of ['31/02/2020','29021999','1990','31/02','01/01/2099','00/00/0000'])
    assert.equal(birthValue(input,false,'2026-01-01'),null);
  assert.equal(birthValue('1990',true),'1990');
  assert.equal(birthValue('2099',true,'2026-01-01'),null);
});

test('Saisie des dates du dossier et règles propres aux naissances',()=>{
 const field={key:'dateEmissionCertificat',type:'date'};
 assert.equal(fieldDateValue(field,'22122026'),'2026-12-22');
 assert.equal(fieldDateValue(field,'31/02/2026'),null);
 assert.equal(fieldDateValue(field,'2026'),null);
 assert.equal(fieldDateValue({...field,key:'expiration'},'31122999'),'2999-12-31');
 assert.equal(fieldDateValue({...field,key:'dateNaissance'},'31122999'),null);
});
