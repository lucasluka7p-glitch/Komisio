import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canAutoResubmitDraft,
  evaluateAfterWithdraw,
  evaluateBeforeWithdraw,
  isEligibleForPendingCancellation,
  readPendingAutoResubmit,
  withPendingAutoResubmit,
  withoutPendingAutoResubmit,
  fundedRetryCancellationAllowed,
  isRecoverableAutoResubmit,
  CANCELLATION_REFUSED_COMPLETED,
  CANCELLATION_REFUSED_IN_PROGRESS,
} from '../lib/correction-resubmission';
import { correctionState } from '../lib/server/correction-policy';
import {
  ALL_ORDER_STATUSES,
  PENDING_FILTER,
  draftWaitingReason,
  isPendingDraft,
  isPendingOrder,
  orderWaitingReason,
  statusesCoveredByFilters,
} from '../lib/admin-pending';
import { statusLabels } from '../lib/catalog';

const intent = { version: 3, actorId: 'actor-test', admin: false, viaDossierLink: false, requestedAt: '2026-01-01T00:00:00.000Z' };
const armedDraft = {
  status: 'OPEN', version: 3, reviewedVersion: 3, replacesOrderId: 'order-test', orderId: null,
  ocrState: withPendingAutoResubmit({ correctionReady: true }, intent),
};

test('intention de renvoi : lecture, écriture et retrait sans perdre le reste de l’état', () => {
  const state = withPendingAutoResubmit({ correctionReady: true }, intent);
  assert.deepEqual(readPendingAutoResubmit(state), intent);
  assert.equal(state.correctionReady, true);
  const cleared = withoutPendingAutoResubmit(state);
  assert.equal(readPendingAutoResubmit(cleared), null);
  assert.equal(cleared.correctionReady, true);
  assert.equal(readPendingAutoResubmit({ pendingAutoResubmit: { version: 'x' } }), null);
  assert.equal(readPendingAutoResubmit(null), null);
});

test('renvoi automatique seulement si le brouillon relu correspond exactement à la version validée', () => {
  assert.deepEqual(canAutoResubmitDraft(armedDraft), intent);
  assert.equal(canAutoResubmitDraft({ ...armedDraft, version: 4 }), null, 'brouillon modifié après validation');
  assert.equal(canAutoResubmitDraft({ ...armedDraft, reviewedVersion: null }), null, 'récapitulatif invalidé');
  assert.equal(canAutoResubmitDraft({ ...armedDraft, status: 'SUBMITTED', orderId: 'new-order' }), null, 'déjà renvoyé');
  assert.equal(canAutoResubmitDraft({ ...armedDraft, status: 'SUBMITTING' }), null, 'envoi concurrent en cours');
  assert.equal(canAutoResubmitDraft({ ...armedDraft, ocrState: { correctionReady: true } }), null, 'aucune intention armée');
  assert.equal(canAutoResubmitDraft({ ...armedDraft, replacesOrderId: null }), null);
});

test('double clic ou cron concurrent : après soumission le brouillon n’est plus éligible', () => {
  const submitted = { ...armedDraft, status: 'SUBMITTED', orderId: 'replacement' };
  assert.equal(canAutoResubmitDraft(submitted), null);
  const disarmed = { ...armedDraft, ocrState: withoutPendingAutoResubmit(armedDraft.ocrState) };
  assert.equal(canAutoResubmitDraft(disarmed), null);
});

test('retrait confirmé avant envoi : déjà annulé chez SIV24', () => {
  assert.deepEqual(evaluateBeforeWithdraw({ externalStatus: 'CANCELLED', cancellationStatus: 'PENDING' }), { outcome: 'CONFIRMED' });
});

test('dossier déjà terminé chez SIV24 : refus, aucun second dossier', () => {
  assert.deepEqual(evaluateBeforeWithdraw({ externalStatus: 'COMPLETED', cancellationStatus: 'PENDING' }), { outcome: 'REFUSED', reason: CANCELLATION_REFUSED_COMPLETED });
  assert.equal(evaluateAfterWithdraw({ responseHttpStatus: 200, verifiedStatus: 'COMPLETED' }).outcome, 'REFUSED');
});

test('dossier déjà en traitement chez SIV24 : retrait refusé', () => {
  for (const externalStatus of ['ASSIGNED', 'RUNNING', 'PAUSED', 'NEEDS_MANUAL'])
    assert.deepEqual(evaluateBeforeWithdraw({ externalStatus, cancellationStatus: 'PENDING' }), { outcome: 'REFUSED', reason: CANCELLATION_REFUSED_IN_PROGRESS });
});

test('refus ou échec déjà reçu : pas de retrait, le flux de correction après erreur reste applicable', () => {
  for (const externalStatus of ['FAILED', 'REFUSED'])
    assert.equal(evaluateBeforeWithdraw({ externalStatus, cancellationStatus: 'PENDING' }).outcome, 'REFUSED');
});

test('en file : le retrait peut être demandé une seule fois', () => {
  assert.deepEqual(evaluateBeforeWithdraw({ externalStatus: 'QUEUED', cancellationStatus: 'PENDING' }), { outcome: 'WITHDRAW' });
  assert.equal(evaluateBeforeWithdraw({ externalStatus: 'QUEUED', cancellationStatus: 'UNCERTAIN' }).outcome, 'UNCERTAIN', 'aucune répétition d’un retrait incertain');
});

test('état inconnu ou illisible : incertain, aucun renvoi', () => {
  assert.equal(evaluateBeforeWithdraw({ externalStatus: null, cancellationStatus: 'PENDING' }).outcome, 'UNCERTAIN');
  assert.equal(evaluateBeforeWithdraw({ externalStatus: 'PENDING', cancellationStatus: 'PENDING' }).outcome, 'REFUSED', 'comportement existant conservé : seul QUEUED est retirable');
});

test('après retrait : confirmé seulement si SIV24 relit CANCELLED ; refus 4xx ; sinon incertain', () => {
  assert.deepEqual(evaluateAfterWithdraw({ responseHttpStatus: 200, verifiedStatus: 'CANCELLED' }), { outcome: 'CONFIRMED' });
  assert.equal(evaluateAfterWithdraw({ responseHttpStatus: 409, verifiedStatus: 'QUEUED' }).outcome, 'REFUSED');
  assert.equal(evaluateAfterWithdraw({ responseHttpStatus: 200, verifiedStatus: 'QUEUED' }).outcome, 'UNCERTAIN');
  assert.equal(evaluateAfterWithdraw({ responseHttpStatus: 503, verifiedStatus: null }).outcome, 'UNCERTAIN', 'timeout / erreur serveur');
  assert.equal(evaluateAfterWithdraw({ responseHttpStatus: 200, verifiedStatus: null }).outcome, 'UNCERTAIN', 'relecture impossible');
});

test('portefeuille : DIRECT toujours annulable ; PREPAID seulement si réservé et non débité', () => {
  assert.equal(isEligibleForPendingCancellation({ billingMode: 'DIRECT', paidAt: null }), true);
  assert.equal(isEligibleForPendingCancellation({ billingMode: 'PREPAID', paidAt: null, walletReservation: { status: 'RESERVED' } }), true);
  assert.equal(isEligibleForPendingCancellation({ billingMode: 'PREPAID', paidAt: new Date(), walletReservation: { status: 'CAPTURED' } }), false);
  assert.equal(isEligibleForPendingCancellation({ billingMode: 'PREPAID', paidAt: null, walletReservation: { status: 'CAPTURED' } }), false);
  assert.equal(isEligibleForPendingCancellation({ billingMode: 'PREPAID', paidAt: null, walletReservation: { status: 'RELEASED' } }), false);
  assert.equal(isEligibleForPendingCancellation({ billingMode: 'PREPAID', paidAt: null, walletReservation: null }), false);
});

test('flux après erreur SIV24 inchangé : refus définitif = remplaçable, file = en attente', () => {
  const row = { status: 'SUBMITTED', externalStatus: 'REFUSED', externalReference: 'ref-test', importedReceipts: {}, responseHttpStatus: 200, responseCode: null, attempts: 1 };
  const base = { status: 'ACTION_REQUIRED' as const, documents: [], presidentSivSubmissions: [row] };
  assert.equal(correctionState(base), 'replaceable');
  assert.equal(correctionState({ ...base, status: 'PROCESSING', presidentSivSubmissions: [{ ...row, externalStatus: 'QUEUED' }] }), 'pending');
  assert.equal(correctionState({ ...base, status: 'CANCELLED' }), 'withdrawn');
});

test('admin « En attente » : chaque statut non terminal est inclus, aucun statut orphelin', () => {
  const filters = Object.keys(statusLabels);
  assert.deepEqual(statusesCoveredByFilters(filters), [], 'chaque statut a son filtre dédié');
  assert.deepEqual([...ALL_ORDER_STATUSES].sort(), filters.sort());
  const pending = ALL_ORDER_STATUSES.filter(status => isPendingOrder({ status }));
  assert.deepEqual(pending, ['AWAITING_QUOTE', 'QUOTE_PROPOSED', 'AWAITING_PAYMENT', 'PROCESSING', 'ACTION_REQUIRED']);
  for (const status of ['COMPLETED', 'CANCELLED', 'QUOTE_REJECTED']) assert.equal(isPendingOrder({ status }), false);
  assert.equal(PENDING_FILTER, 'PENDING_ALL');
  assert.equal(filters.includes(PENDING_FILTER), false, 'la valeur du filtre ne collisionne avec aucun statut');
});

test('admin « En attente » : brouillons non envoyés inclus, brouillons soumis exclus', () => {
  assert.equal(isPendingDraft({ status: 'OPEN', orderId: null }), true);
  assert.equal(isPendingDraft({ status: 'SUBMITTING', orderId: null }), true);
  assert.equal(isPendingDraft({ status: 'SUBMITTED', orderId: 'o' }), false);
  assert.equal(isPendingDraft({ status: 'CANCELLED', orderId: null }), false);
  assert.equal(isPendingDraft({ status: 'OPEN', orderId: 'o' }), false);
});

test('motifs d’attente des dossiers', () => {
  assert.match(orderWaitingReason({ status: 'AWAITING_QUOTE' }), /devis/);
  assert.match(orderWaitingReason({ status: 'QUOTE_PROPOSED' }), /validation par le revendeur/);
  assert.match(orderWaitingReason({ status: 'AWAITING_PAYMENT' }), /paiement/);
  assert.match(orderWaitingReason({ status: 'ACTION_REQUIRED', presidentSivSubmissions: [{ status: 'SUBMITTED', externalStatus: 'REFUSED', externalReference: 'r' }] }), /refusé par SIV24/);
  assert.match(orderWaitingReason({ status: 'PROCESSING', presidentSivSubmissions: [{ status: 'PENDING', externalStatus: null, externalReference: null }] }), /file d’attente de transmission/);
  assert.match(orderWaitingReason({ status: 'PROCESSING', presidentSivSubmissions: [{ status: 'NEEDS_REVIEW', externalStatus: null, externalReference: null }] }), /Révision manuelle/);
  assert.match(orderWaitingReason({ status: 'PROCESSING', presidentSivSubmissions: [{ status: 'WAITING_BILLING', externalStatus: null, externalReference: null }] }), /facturation/);
  assert.match(orderWaitingReason({ status: 'PROCESSING', presidentSivSubmissions: [{ status: 'UNKNOWN', externalStatus: null, externalReference: null }] }), /incertain/);
  assert.match(orderWaitingReason({ status: 'PROCESSING', presidentSivSubmissions: [{ status: 'SUBMITTED', externalStatus: 'QUEUED', externalReference: 'r' }] }), /file d’attente SIV24/);
  assert.match(orderWaitingReason({ status: 'PROCESSING', presidentSivSubmissions: [{ status: 'SUBMITTED', externalStatus: 'RUNNING', externalReference: 'r' }] }), /En cours de traitement/);
  assert.match(orderWaitingReason({ status: 'PROCESSING', presidentSivSubmissions: [], providerCancellation: { status: 'PENDING' } }), /Retrait demandé/);
  assert.match(orderWaitingReason({ status: 'PROCESSING', presidentSivSubmissions: [] }), /mise en file/);
});

test('motifs d’attente des brouillons', () => {
  assert.match(draftWaitingReason({ status: 'OPEN', version: 2, reviewedVersion: null, filesCount: 0 }), /sans pièce/);
  assert.match(draftWaitingReason({ status: 'OPEN', version: 2, reviewedVersion: null, filesCount: 2 }), /compléter ou à vérifier/);
  assert.match(draftWaitingReason({ status: 'OPEN', version: 2, reviewedVersion: 2, filesCount: 2 }), /validation d’envoi/);
  assert.match(draftWaitingReason({ status: 'OPEN', version: 2, reviewedVersion: 2, filesCount: 2, replacesOrderId: 'o' }), /Correction en cours/);
  assert.match(draftWaitingReason({ status: 'OPEN', version: 2, reviewedVersion: 2, replacesOrderId: 'o', pendingAutoResubmit: true }), /retrait de l’ancien dossier/);
  assert.match(draftWaitingReason({ status: 'SUBMITTING', version: 2, reviewedVersion: 2 }), /Envoi/);
});

test('compteur « En attente » = éléments listés (dossiers + brouillons)', () => {
  const orders = ALL_ORDER_STATUSES.map(status => ({ status }));
  const drafts = [{ status: 'OPEN', orderId: null }, { status: 'SUBMITTING', orderId: null }, { status: 'SUBMITTED', orderId: 'o' }, { status: 'CANCELLED', orderId: null }];
  const listed = orders.filter(isPendingOrder).length + drafts.filter(isPendingDraft).length;
  assert.equal(listed, 5 + 2);
});

test('renvoi financé : autorisé sans retrait ou après un retrait REFUSED, bloqué sinon', () => {
  assert.equal(fundedRetryCancellationAllowed(null), true);
  assert.equal(fundedRetryCancellationAllowed(undefined), true);
  assert.equal(fundedRetryCancellationAllowed({ status: 'REFUSED' }), true);
  for (const status of ['PENDING', 'WAITING_REFERENCE', 'UNCERTAIN', 'SENDING', 'CONFIRMED'])
    assert.equal(fundedRetryCancellationAllowed({ status }), false, status);
});

test('reprise cron : retrait confirmé + brouillon ouvert encore armé à la même version', () => {
  const cancelled = { status: 'CANCELLED' };
  assert.equal(isRecoverableAutoResubmit({ status: 'CONFIRMED' }, cancelled, armedDraft), true);
  for (const status of ['PENDING', 'WAITING_REFERENCE', 'UNCERTAIN', 'SENDING', 'REFUSED'])
    assert.equal(isRecoverableAutoResubmit({ status }, cancelled, armedDraft), false, status);
  assert.equal(isRecoverableAutoResubmit({ status: 'CONFIRMED' }, { status: 'PROCESSING' }, armedDraft), false);
});

test('reprise cron idempotente : rien si déjà soumis, annulé, modifié ou non armé', () => {
  const confirmed = { status: 'CONFIRMED' }, cancelled = { status: 'CANCELLED' };
  assert.equal(isRecoverableAutoResubmit(confirmed, cancelled, null), false);
  assert.equal(isRecoverableAutoResubmit(confirmed, cancelled, { ...armedDraft, status: 'SUBMITTED', orderId: 'replacement' }), false);
  assert.equal(isRecoverableAutoResubmit(confirmed, cancelled, { ...armedDraft, status: 'SUBMITTING' }), false);
  assert.equal(isRecoverableAutoResubmit(confirmed, cancelled, { ...armedDraft, status: 'CANCELLED' }), false);
  assert.equal(isRecoverableAutoResubmit(confirmed, cancelled, { ...armedDraft, version: 4, reviewedVersion: 4 }), false, 'version plus récente');
  assert.equal(isRecoverableAutoResubmit(confirmed, cancelled, { ...armedDraft, reviewedVersion: null }), false);
  const consumed = { ...armedDraft, ocrState: withoutPendingAutoResubmit(armedDraft.ocrState) };
  assert.equal(isRecoverableAutoResubmit(confirmed, cancelled, consumed), false, 'intention déjà consommée ou effacée');
});
