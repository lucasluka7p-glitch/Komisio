import test from 'node:test';
import assert from 'node:assert/strict';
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

