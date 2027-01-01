import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESIDENTSIV_ACTIVE_INTERVAL_MS,
  PRESIDENTSIV_IDLE_STEPS_MS,
  hasActivePresidentSivWork,
  nextPresidentSivWait,
} from '../lib/worker-backoff.mjs';
import {
  getPresidentSivWakeVersion,
  notifyPresidentSivWork,
  resetPresidentSivWakeForTests,
  waitForPresidentSivWake,
} from '../lib/server/presidentsiv-wake';
import {
  getCachedWorkflowSettings,
  getCachedPresidentSivConnectionMeta,
  invalidateWorkflowSettingsCache,
  invalidatePresidentSivConnectionCache,
  presidentSivConnectionMetaSelect,
} from '../lib/server/platform-cache';
import { attachSearchableRegistrations, orderSummarySelect, parseOrderListLimit } from '../lib/server/orders';
import { matchesIfNoneMatch, notModifiedResponse } from '../lib/server/order-list-etag';
import { orderWaitingReason } from '../lib/admin-pending';
import { attachDeterministicExplanations, type ExplanationStore } from '../lib/server/siv24-error-context';
import { createVisibilityPoller, hasPendingSiv24Orders, type VisibilityTarget } from '../lib/client-polling';
import { createHealthEvaluator } from '../lib/server/health';

test('boucle PresidentSIV : rythme rapide (<= 2 s) tant qu’une soumission, annulation ou renvoi auto est en attente', () => {
  // Soumission en attente de réponse SIV24 -> reste à 2 s
  const waitingSync = nextPresidentSivWait({ cancellation: { processed: 0, hasPending: false }, presidentsiv: { submitted: 0, hasPending: false }, sync: { synced: 0, hasPending: true } }, 3);
  assert.equal(waitingSync.waitMs, PRESIDENTSIV_ACTIVE_INTERVAL_MS);
  assert.equal(waitingSync.idle, false);
  assert.equal(waitingSync.idleStreak, 0);

  // Annulation en attente -> reste à 2 s
  const waitingCancel = nextPresidentSivWait({ cancellation: { processed: 0, hasPending: true }, presidentsiv: { submitted: 0, hasPending: false }, sync: { synced: 0, hasPending: false } }, 2);
  assert.equal(waitingCancel.waitMs, PRESIDENTSIV_ACTIVE_INTERVAL_MS);
  assert.equal(waitingCancel.idle, false);

  // Soumission envoyée ou renvoi auto repris -> 25 ms
  const submitted = nextPresidentSivWait({ presidentsiv: { submitted: 1 } }, 3);
  assert.equal(submitted.waitMs, 25);
  assert.equal(submitted.idle, false);

  const recovered = nextPresidentSivWait({ cancellation: { processed: 0, recovered: 1 } }, 3);
  assert.equal(recovered.waitMs, 25);
  assert.equal(recovered.idle, false);

  // Résultat synchronisé -> 250 ms
  const synced = nextPresidentSivWait({ sync: { synced: 1 } }, 2);
  assert.equal(synced.waitMs, 250);
  assert.equal(synced.idle, false);
});

test('boucle PresidentSIV : backoff 15 s -> 20 s -> 30 s uniquement quand rien n’est en attente', () => {
  const idleResult = {
    cancellation: { processed: 0, recovered: 0, hasPending: false },
    presidentsiv: { submitted: 0, hasPending: false },
    sync: { synced: 0, hasPending: false },
  };
  assert.equal(hasActivePresidentSivWork(idleResult), false);

  const step1 = nextPresidentSivWait(idleResult, 0);
  assert.equal(step1.waitMs, PRESIDENTSIV_IDLE_STEPS_MS[0]);
  assert.equal(step1.idle, true);
  assert.equal(step1.idleStreak, 1);

  const step2 = nextPresidentSivWait(idleResult, step1.idleStreak);
  assert.equal(step2.waitMs, PRESIDENTSIV_IDLE_STEPS_MS[1]);
  assert.equal(step2.idleStreak, 2);

  const step3 = nextPresidentSivWait(idleResult, step2.idleStreak);
  assert.equal(step3.waitMs, PRESIDENTSIV_IDLE_STEPS_MS[2]);
  assert.equal(step3.idleStreak, 3);

  // Plafonné à 30 s
  const step4 = nextPresidentSivWait(idleResult, step3.idleStreak);
  assert.equal(step4.waitMs, 30000);
});

test('boucle PresidentSIV : une nouvelle soumission réveille immédiatement le worker pendant un backoff', async () => {
  resetPresidentSivWakeForTests();
  const initialVersion = getPresidentSivWakeVersion();
  const startedAt = Date.now();

  const waitPromise = waitForPresidentSivWake(initialVersion, 30_000);
  setTimeout(() => {
    notifyPresidentSivWork();
  }, 15);

  const result = await waitPromise;
  const elapsed = Date.now() - startedAt;
  assert.equal(result.woke, true);
  assert.equal(result.wakeVersion, initialVersion + 1);
  assert.ok(elapsed < 1000, `Le réveil doit être immédiat (observé : ${elapsed} ms)`);

  // Si déjà réveillé depuis sinceVersion, résolution instantanée
  const alreadyWoke = await waitForPresidentSivWake(initialVersion, 30_000);
  assert.equal(alreadyWoke.woke, true);
});

test('cache plateforme : WorkflowSettings et PresidentSivConnectionMeta sans colonnes secrètes + invalidation', async () => {
  // Vérifie que la projection meta exclut strictement les jetons, cookies et gros JSON
  assert.equal('tokenEncrypted' in presidentSivConnectionMetaSelect, false);
  assert.equal('cookiesEncrypted' in presidentSivConnectionMetaSelect, false);
  assert.equal('billingCustomers' in presidentSivConnectionMetaSelect, false);

  invalidateWorkflowSettingsCache();
  invalidatePresidentSivConnectionCache();

  // Avec un client transactionnel (tx != db), le cache est contourné pour garantir la cohérence
  let wfCalls = 0;
  let connCalls = 0;
  const fakeTx = {
    workflowSettings: {
      findUnique: async () => {
        wfCalls++;
        return { id: 'platform', processingDestination: 'PRESIDENTSIV', directProcessing: true, whatsappAutoSubmit: false, supplierEnabled: false, supplierBotId: null, supplierGroupId: null, supplierGroupName: null, supplierVersion: 1, sendingAt: null, version: wfCalls, updatedAt: new Date() };
      },
    },
    presidentSivConnection: {
      findUnique: async (args: { select?: Record<string, boolean> }) => {
        connCalls++;
        assert.equal(args.select?.tokenEncrypted, undefined);
        assert.equal(args.select?.cookiesEncrypted, undefined);
        return { id: 'platform', enabled: true, status: 'CONNECTED', configVersion: 1, version: connCalls, checkedAt: null, sendingAt: null, billingEnabled: false, accountingCustomerId: null };
      },
    },
  } as unknown as Parameters<typeof getCachedWorkflowSettings>[0];

  const wf1 = await getCachedWorkflowSettings(fakeTx);
  const wf2 = await getCachedWorkflowSettings(fakeTx);
  assert.equal(wfCalls, 2);
  assert.equal(wf1?.version, 1);
  assert.equal(wf2?.version, 2);

  const c1 = await getCachedPresidentSivConnectionMeta(fakeTx);
  const c2 = await getCachedPresidentSivConnectionMeta(fakeTx);
  assert.equal(connCalls, 2);
  assert.equal(c1?.version, 1);
  assert.equal(c2?.version, 2);
});

test('listes de dossiers : projection légère orderSummarySelect, pagination et ETag/304', () => {
  const keys = Object.keys(orderSummarySelect);
  // Aucune colonne lourde ni tableau complet
  assert.equal(keys.includes('service'), false);
  assert.equal(keys.includes('formSnapshot'), false);
  assert.equal(keys.includes('fields'), false);
  assert.equal(keys.includes('pricingSnapshot'), false);
  assert.equal(keys.includes('documents'), false);
  // Contient le compteur de pièces et le dernier événement utile uniquement
  assert.ok(keys.includes('_count'));
  assert.ok(keys.includes('events'));
  assert.equal(orderSummarySelect.events.take, 1);

  // Pagination bornée
  assert.equal(parseOrderListLimit('https://komisio.test/api/orders', 100, 200), 100);
  assert.equal(parseOrderListLimit('https://komisio.test/api/orders?limit=50', 100, 200), 50);
  assert.equal(parseOrderListLimit('https://komisio.test/api/orders?limit=9999', 100, 200), 200);
  assert.equal(parseOrderListLimit('https://komisio.test/api/orders?limit=-5', 100, 200), 100);

  // ETag / 304
  const etag = 'W/"ol:12:1700000000000:1700000001000:1700000002000:1:100"';
  const matchingReq = new Request('https://komisio.test/api/orders', { headers: { 'if-none-match': etag } });
  const nonMatchingReq = new Request('https://komisio.test/api/orders', { headers: { 'if-none-match': 'W/"other"' } });
  assert.equal(matchesIfNoneMatch(matchingReq, etag), true);
  assert.equal(matchesIfNoneMatch(nonMatchingReq, etag), false);
  const res304 = notModifiedResponse(etag);
  assert.equal(res304.status, 304);
  assert.equal(res304.headers.get('etag'), etag);
});

test('onglet admin « En attente » et explications SIV24 restent cohérents avec le résumé léger', async () => {
  const reason = orderWaitingReason({
    status: 'ACTION_REQUIRED',
    billingMode: 'DIRECT',
    presidentSivSubmissions: [{ status: 'SUBMITTED', externalStatus: 'REFUSED', externalReference: 'REF-1' }],
    providerCancellation: null,
    lastNote: 'Refus SIV24 : numéro de formule invalide.',
  });
  assert.ok(reason.length > 0);

  // Explications déterministes SIV24 sur des résumés légers sans documents/events complets
  let orderQueries = 0;
  const store: ExplanationStore = {
    order: {
      findMany: async () => {
        orderQueries++;
        return [
          {
            id: 'ord-1',
            number: 101,
            status: 'ACTION_REQUIRED',
            rootOrderId: null,
            presidentSivSubmissions: [
              {
                status: 'SUBMITTED',
                externalStatus: 'REFUSED',
                externalError: 'Numéro de formule erroné',
                error: null,
                submittedAt: new Date(),
                responseCode: null,
              },
            ],
            events: [
              { status: 'ACTION_REQUIRED', createdAt: new Date(), note: 'Refus fournisseur' },
            ],
          },
        ];
      },
      findUnique: async () => null,
    },
    whatsAppDraft: {
      findMany: async () => [],
    },
  };

  const summaries = [
    { id: 'ord-1', status: 'ACTION_REQUIRED', documentsCount: 3, summaryOnly: true },
    { id: 'ord-2', status: 'COMPLETED', documentsCount: 2, summaryOnly: true },
  ];
  const enriched = await attachDeterministicExplanations(summaries, store);
  assert.equal(orderQueries, 1);
  assert.ok(enriched[0].customerErrorExplanation?.text);
  assert.equal(enriched[1].customerErrorExplanation, undefined);
});

test('polling client : suspension quand l’onglet est masqué, rafraîchissement au retour, rythme 15 s si SIV24 en attente', async () => {
  let visibility = 'visible';
  const listeners = new Set<() => void>();
  const fakeDoc: VisibilityTarget = {
    get visibilityState() { return visibility; },
    addEventListener(_type, fn) { listeners.add(fn); },
    removeEventListener(_type, fn) { listeners.delete(fn); },
  };

  const scheduled: { fn: () => void; ms: number; cleared: boolean }[] = [];
  let runs = 0;
  const poller = createVisibilityPoller({
    run: () => { runs++; },
    getIntervalMs: () => 15000,
    doc: fakeDoc,
    setTimer: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      scheduled.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (id) => {
      (id as unknown as { cleared: boolean }).cleared = true;
    },
  });

  poller.start();
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 15000);

  // Onglet masqué : le timer en cours est annulé, aucun appel en arrière-plan
  visibility = 'hidden';
  for (const fn of listeners) fn();
  assert.equal(scheduled[0].cleared, true);
  assert.equal(runs, 0);

  // Retour au premier plan : rafraîchit une fois immédiatement et replanifie
  visibility = 'visible';
  for (const fn of listeners) fn();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(runs, 1);
  assert.equal(scheduled.length, 2);

  poller.stop();
  assert.equal(scheduled[1].cleared, true);

  // Rythme adaptatif selon la présence de dossiers en attente SIV24
  assert.equal(hasPendingSiv24Orders([{ status: 'COMPLETED' }, { status: 'CANCELLED' }]), false);
  assert.equal(hasPendingSiv24Orders([{ status: 'COMPLETED' }, { status: 'PROCESSING' }]), true);
  assert.equal(hasPendingSiv24Orders([{ status: 'ACTION_REQUIRED' }]), true);
});

test('/api/health : aucune écriture stockage, cache succès et cache d’échec, 200 dégradé si stockage KO, 503 si DB KO', async () => {
  let currentTime = 1_000_000;
  let storageCalls = 0;
  let storageShouldFail = false;
  let dbShouldFail = false;

  const health = createHealthEvaluator({
    configOk: () => true,
    checkDb: async () => { if (dbShouldFail) throw new Error('db down'); },
    checkStorage: async () => {
      storageCalls++;
      if (storageShouldFail) throw new Error('402 quota exceeded');
    },
    now: () => currentTime,
    okTtlMs: 60_000,
    failTtlMs: 30_000,
  });

  // 1. Succès mis en cache pendant 60 s
  const r1 = await health.evaluate();
  assert.equal(r1.httpStatus, 200);
  assert.equal(r1.body.status, 'ok');
  assert.equal(r1.body.storage, 'ok');
  assert.equal(storageCalls, 1);

  currentTime += 10_000;
  const r2 = await health.evaluate();
  assert.equal(r2.httpStatus, 200);
  assert.equal(storageCalls, 1);

  // 2. Expiration du cache + panne stockage (402) -> 200 dégradé (pas de 503/502 sur Render) et échec mis en cache 30 s
  currentTime += 60_000;
  storageShouldFail = true;
  const r3 = await health.evaluate();
  assert.equal(r3.httpStatus, 200);
  assert.equal(r3.body.status, 'degraded');
  assert.equal(r3.body.db, 'ok');
  assert.equal(r3.body.storage, 'degraded');
  assert.equal(storageCalls, 2);

  currentTime += 10_000;
  const r4 = await health.evaluate();
  assert.equal(r4.httpStatus, 200);
  assert.equal(r4.body.status, 'degraded');
  assert.equal(storageCalls, 2); // Échec bien mis en cache

  // 3. Reprise après expiration du cache d'échec
  currentTime += 25_000;
  storageShouldFail = false;
  const r5 = await health.evaluate();
  assert.equal(r5.httpStatus, 200);
  assert.equal(r5.body.status, 'ok');
  assert.equal(storageCalls, 3);

  // 4. Panne base de données -> 503 not_ready
  dbShouldFail = true;
  const r6 = await health.evaluate();
  assert.equal(r6.httpStatus, 503);
  assert.equal(r6.body.status, 'not_ready');
  assert.equal(r6.body.db, 'error');
});

test('cache plateforme : hit en mémoire dans le TTL, expiration et invalidation immédiate', async () => {
  invalidateWorkflowSettingsCache();
  invalidatePresidentSivConnectionCache();

  let wfReads = 0;
  let connReads = 0;
  const store = {
    workflowSettings: {
      findUnique: async () => {
        wfReads++;
        return { id: 'platform', processingDestination: 'PRESIDENTSIV', directProcessing: true, whatsappAutoSubmit: false, supplierEnabled: false, supplierBotId: null, supplierGroupId: null, supplierGroupName: null, supplierVersion: 1, sendingAt: null, version: wfReads, updatedAt: new Date() };
      },
    },
    presidentSivConnection: {
      findUnique: async () => {
        connReads++;
        return { id: 'platform', enabled: true, status: 'CONNECTED', configVersion: 1, version: connReads, checkedAt: null, sendingAt: null, billingEnabled: false, accountingCustomerId: null };
      },
    },
  } as unknown as Parameters<typeof getCachedWorkflowSettings>[0];

  // Hit cache dans le TTL
  const a1 = await getCachedWorkflowSettings(store, { forceCache: true, now: 1000, ttlMs: 15_000 });
  const a2 = await getCachedWorkflowSettings(store, { forceCache: true, now: 10_000, ttlMs: 15_000 });
  assert.equal(wfReads, 1);
  assert.equal(a1?.version, 1);
  assert.equal(a2?.version, 1);

  // Invalidation explicite -> recharge immédiate
  invalidateWorkflowSettingsCache();
  const a3 = await getCachedWorkflowSettings(store, { forceCache: true, now: 10_500, ttlMs: 15_000 });
  assert.equal(wfReads, 2);
  assert.equal(a3?.version, 2);

  // Connexion meta : hit dans le TTL puis expiration
  const c1 = await getCachedPresidentSivConnectionMeta(store, { forceCache: true, now: 2000, ttlMs: 10_000 });
  const c2 = await getCachedPresidentSivConnectionMeta(store, { forceCache: true, now: 11_000, ttlMs: 10_000 });
  assert.equal(connReads, 1);
  assert.equal(c1?.version, 1);
  assert.equal(c2?.version, 1);

  // Après expiration du TTL -> recharge
  const c3 = await getCachedPresidentSivConnectionMeta(store, { forceCache: true, now: 13_000, ttlMs: 10_000 });
  assert.equal(connReads, 2);
  assert.equal(c3?.version, 2);

  // Invalidation explicite -> recharge immédiate
  invalidatePresidentSivConnectionCache();
  const c4 = await getCachedPresidentSivConnectionMeta(store, { forceCache: true, now: 13_500, ttlMs: 10_000 });
  assert.equal(connReads, 3);
  assert.equal(c4?.version, 3);
});

test('listes admin légères : projection plaque seule pour la recherche et fields toujours initialisé', async () => {
  const rows = [
    { id: 'ord-a', number: 120, status: 'PROCESSING' },
    { id: 'ord-b', number: 121, status: 'ACTION_REQUIRED' },
  ];
  const enriched = await attachSearchableRegistrations(rows, async ids => {
    assert.deepEqual(ids, ['ord-a', 'ord-b']);
    return [
      { id: 'ord-a', registration: 'AA-123-BB' },
      { id: 'ord-b', registration: null },
    ];
  });
  assert.deepEqual(enriched[0].fields, { registration: 'AA-123-BB' });
  // Même sans plaque, fields est un objet vide (jamais undefined) pour éviter tout TypeError au rendu détail
  assert.deepEqual(enriched[1].fields, {});
  assert.deepEqual(Object.entries(enriched[1].fields), []);
  // Liste vide -> aucune requête
  let called = false;
  const empty = await attachSearchableRegistrations([], async () => { called = true; return []; });
  assert.deepEqual(empty, []);
  assert.equal(called, false);
});
