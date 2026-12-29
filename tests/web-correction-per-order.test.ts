import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isLegacyWebBinding, isWebCorrectionBinding } from '../lib/server/whatsapp-correction';

// Identifiants synthétiques.
const user = 'user_test_1';

test('liaison web historique et liaison web dédiée reconnues comme corrections web du compte', () => {
  assert.equal(isLegacyWebBinding({ userId: user, active: false, conversation: 'web:' + user, phone: 'web:' + user }, user), true);
  assert.equal(isWebCorrectionBinding({ userId: user, active: false, conversation: 'web:' + user, phone: 'web:' + user }, user), true);
  const dedicated = { userId: user, active: false, conversation: 'web:' + user, phone: 'web:' + user + ':correction:order_abc' };
  assert.equal(isWebCorrectionBinding(dedicated, user), true);
  assert.equal(isLegacyWebBinding(dedicated, user), false);
});

test('une conversation WhatsApp ou la liaison web d’un autre compte n’est jamais une correction web', () => {
  assert.equal(isWebCorrectionBinding({ userId: user, active: true, conversation: 'web:' + user, phone: 'web:' + user }, user), false);
  assert.equal(isWebCorrectionBinding({ userId: user, active: false, conversation: 'web:other', phone: 'web:other' }, user), false);
  assert.equal(isWebCorrectionBinding({ userId: 'other', active: false, conversation: 'web:' + user, phone: 'web:' + user + ':correction:x' }, user), false);
  assert.equal(isWebCorrectionBinding({ userId: user, active: true, conversation: '33600000000', phone: '33600000000' }, user), false);
});

test('la soumission reconnaît les liaisons web dédiées sans élargir aux conversations WhatsApp', () => {
  const orders = readFileSync(new URL('../lib/server/orders.ts', import.meta.url), 'utf8');
  assert.match(orders, /active:false,conversation:'web:'\+userId,OR:\[\{phone:'web:'\+userId\},\{phone:\{startsWith:'web:'\+userId\+':correction:'\}\}\]/);
});

test('la correction web choisit une liaison libre et ne change pas la règle WhatsApp', () => {
  const correction = readFileSync(new URL('../lib/server/whatsapp-correction.ts', import.meta.url), 'utf8');
  assert.match(correction, /binding\.id\|\|\(await freeWebBindingId/);
  assert.match(correction, /startsWith\(marker\+':correction:'\)/);
  assert.doesNotMatch(correction, /status:'CANCELLED',version:\{increment:1\}/);
  assert.match(correction, /Le brouillon #\$\{other\.number\} est déjà ouvert/);
});

test('une correction du même dossier créée concurremment passe par la reprise et le transfert de liaison', () => {
  const correction = readFileSync(new URL('../lib/server/whatsapp-correction.ts', import.meta.url), 'utf8');
  assert.equal((correction.match(/return reuseCorrection\(/g) || []).length, 3);
  assert.doesNotMatch(correction, /return same;|return already;/);
});
