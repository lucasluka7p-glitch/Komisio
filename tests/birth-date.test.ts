import test from 'node:test';
import assert from 'node:assert/strict';
import {birthValue,displayBirth,isBirthDate} from '../lib/birth-date';

test('Saisie libre et format serveur de la naissance',()=>{
  for(const entry of ['29022000','29/02/2000','2000-02-29','29.02.2000'])
    assert.equal(birthValue(entry),'2000-02-29');
  assert.equal(displayBirth('2000-02-29'),'29/02/2000');
  for(const key of ['dateNaissance','cotiDateNaissance','ecraDateNaissance','buyerBirthDate','birthDate'])assert.ok(isBirthDate(key));
  assert.equal(isBirthDate('dateCession'),false);
});
test('Dates impossibles, incomplètes ou futures et exception WW',()=>{
  for(const input of ['31/02/2020','29021999','1990','31/02','01/01/2099','00/00/0000'])
    assert.equal(birthValue(input,false,'2026-01-01'),null);
  assert.equal(birthValue('1990',true),'1990');
  assert.equal(birthValue('2099',true,'2026-01-01'),null);
});
