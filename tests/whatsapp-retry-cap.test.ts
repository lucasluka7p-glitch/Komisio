import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WHATSAPP_BACKOFF_BASE_MS,
  WHATSAPP_BACKOFF_MAX_MS,
  WHATSAPP_MAX_RETRY_ATTEMPTS,
  WhatsAppNotAttempted,
  classifyWhatsAppDeliveryError,
  isPermanentWhatsAppReason,
  isTransientWhatsAppStatus,
  whatsappDeliveryFailure,
  whatsappQuarantineFailure,
  whatsappRetryDelayMs,
} from '../lib/whatsapp-delivery';
import {
  recordDeduplicatedSignal,
  type OperationsSignalStore,
} from '../lib/server/operations-signals';

const TEST_SECRET = 'test-value-not-a-secret-for-unit-tests-only';

type StoredSignal = {
  id: string;
  kind: string;
  subject: string | null;
  status: number | null;
  elapsedMs: number | null;
  createdAt: Date;
};

function createMemorySignalStore(): { store: OperationsSignalStore; rows: StoredSignal[] } {
  const rows: StoredSignal[] = [];
  let seq = 0;
  const store: OperationsSignalStore = {
    async findFirst({ where }) {
      const matches = rows
        .filter(
          (row) =>
            row.kind === where.kind &&
            row.subject === where.subject &&
            row.createdAt.getTime() >= where.createdAt.gte.getTime(),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const first = matches[0];
      return first ? { id: first.id, status: first.status, elapsedMs: first.elapsedMs } : null;
    },
    async update({ where, data }) {
      const target = rows.find((row) => row.id === where.id);
      if (!target) throw new Error('Row not found');
      target.status = data.status;
      target.elapsedMs = data.elapsedMs;
      target.createdAt = data.createdAt;
      return target;
    },
    async create({ data }) {
      const created: StoredSignal = {
        id: `sig-${++seq}`,
        kind: data.kind,
        subject: data.subject,
        status: data.status,
        elapsedMs: data.elapsedMs,
        createdAt: data.createdAt,
      };
      rows.push(created);
      return { id: created.id };
    },
  };
  return { store, rows };
}

test('classifies transient vs permanent vs unknown WhatsApp delivery errors', () => {
  for (const status of [408, 425, 429, 500, 502, 503, 504]) {
    assert.equal(isTransientWhatsAppStatus(status, 'WhatsApp est déconnecté.'), true);
    assert.deepEqual(
      classifyWhatsAppDeliveryError(new WhatsAppNotAttempted(status, true, 'WhatsApp est déconnecté.')),
      { category: 'transient', status },
    );
  }

  for (const status of [400, 401, 403, 404, 409, 413, 422]) {
    assert.equal(isTransientWhatsAppStatus(status), false);
    assert.deepEqual(
      classifyWhatsAppDeliveryError(new WhatsAppNotAttempted(status, false)),
      { category: 'permanent', status },
    );
    // Even if retryable=true is mistakenly passed on a non-retryable 4xx, it remains permanent.
    assert.deepEqual(
      classifyWhatsAppDeliveryError(new WhatsAppNotAttempted(status, true)),
      { category: 'permanent', status },
    );
  }

  // Permanent reason overrides a 5xx status.
  for (const reason of [
    'Numéro invalide ou non enregistré sur WhatsApp',
    'Recipient not registered',
    'AUTH_FAILED: session révoquée',
    'Accès refusé.',
    'Malformed payload',
  ]) {
    assert.equal(isPermanentWhatsAppReason(reason), true);
    assert.equal(isTransientWhatsAppStatus(503, reason), false);
    assert.deepEqual(
      classifyWhatsAppDeliveryError(new WhatsAppNotAttempted(503, true, reason)),
      { category: 'permanent', status: 503 },
    );
  }

  // Non-WhatsAppNotAttempted errors are unknown (never auto-retried to prevent duplicates).
  assert.deepEqual(classifyWhatsAppDeliveryError(new Error('socket hang up')), {
    category: 'unknown',
  });
  assert.deepEqual(classifyWhatsAppDeliveryError(Object.assign(new Error('gateway'), { status: 502 })), {
    category: 'unknown',
    status: 502,
  });
});

test('permanent errors fail immediately on attempt 1 without retry loop', () => {
  const now = 1_700_000_000_000;
  const authRejected = whatsappDeliveryFailure(new WhatsAppNotAttempted(401, false, 'Accès refusé.'), 1, now);
  assert.equal(authRejected.status, 'FAILED');
  assert.equal(authRejected.nextAttemptAt, null);
  assert.match(authRejected.error, /définitive/i);

  const unregistered = whatsappDeliveryFailure(
    new WhatsAppNotAttempted(503, true, 'Numéro non enregistré'),
    1,
    now,
  );
  assert.equal(unregistered.status, 'FAILED');
  assert.equal(unregistered.nextAttemptAt, null);

  const uncertain = whatsappDeliveryFailure(new Error('network reset after send'), 1, now);
  assert.equal(uncertain.status, 'UNKNOWN');
  assert.equal(uncertain.nextAttemptAt, null);
});

test('transient errors apply bounded exponential backoff and quarantine at max attempts', () => {
  const now = 1_700_000_000_000;
  const transientError = new WhatsAppNotAttempted(503, true, 'WhatsApp est déconnecté.');

  const expectedDelays = [
    WHATSAPP_BACKOFF_BASE_MS,
    WHATSAPP_BACKOFF_BASE_MS * 2,
    WHATSAPP_BACKOFF_BASE_MS * 4,
    WHATSAPP_BACKOFF_BASE_MS * 8,
    WHATSAPP_BACKOFF_BASE_MS * 16,
  ];

  for (let attempt = 1; attempt < WHATSAPP_MAX_RETRY_ATTEMPTS; attempt++) {
    const decision = whatsappDeliveryFailure(transientError, attempt, now);
    assert.equal(decision.status, 'PENDING');
    assert.ok(decision.nextAttemptAt instanceof Date);
    assert.equal(decision.nextAttemptAt.getTime() - now, expectedDelays[attempt - 1]);
    assert.ok(decision.error.includes(`(${attempt}/${WHATSAPP_MAX_RETRY_ATTEMPTS})`));
  }

  // Backoff delay is strictly bounded at WHATSAPP_BACKOFF_MAX_MS.
  assert.equal(whatsappRetryDelayMs(6), WHATSAPP_BACKOFF_MAX_MS);
  assert.equal(whatsappRetryDelayMs(20), WHATSAPP_BACKOFF_MAX_MS);

  // Attempt 6 (cap reached) transitions cleanly to permanent failure / quarantine.
  const quarantined = whatsappDeliveryFailure(transientError, WHATSAPP_MAX_RETRY_ATTEMPTS, now);
  assert.equal(quarantined.status, 'FAILED');
  assert.equal(quarantined.nextAttemptAt, null);
  assert.match(quarantined.error, /quarantaine/i);
  assert.ok(quarantined.error.includes(String(WHATSAPP_MAX_RETRY_ATTEMPTS)));

  // Any attempt above the cap stays quarantined (never loops 382 times).
  let pendingCount = 0;
  for (let attempt = 1; attempt <= 400; attempt++) {
    const d = whatsappDeliveryFailure(transientError, attempt, now);
    if (d.status === 'PENDING') pendingCount++;
  }
  assert.equal(pendingCount, WHATSAPP_MAX_RETRY_ATTEMPTS - 1);

  const directQuarantine = whatsappQuarantineFailure(WHATSAPP_MAX_RETRY_ATTEMPTS);
  assert.equal(directQuarantine.status, 'FAILED');
  assert.equal(directQuarantine.nextAttemptAt, null);
});

test('deduplicates wa_delivery_failed OperationsSignal per unique outbox message within window', async () => {
  const { store, rows } = createMemorySignalStore();
  const t0 = new Date('2026-12-24T12:00:00.000Z');

  // 6 consecutive failures for the same outbox message produce exactly 1 OperationsSignal row.
  const first = await recordDeduplicatedSignal(
    { kind: 'wa_delivery_failed', ref: 'outbox:msg-1', status: 503 },
    { now: t0, secret: TEST_SECRET, store },
  );
  assert.equal(first.recorded, true);
  assert.equal(first.deduplicated, false);
  assert.equal(rows.length, 1);

  for (let i = 1; i < 6; i++) {
    const nextTime = new Date(t0.getTime() + i * 60_000);
    const res = await recordDeduplicatedSignal(
      { kind: 'wa_delivery_failed', ref: 'outbox:msg-1', status: i === 5 ? 504 : 503 },
      { now: nextTime, secret: TEST_SECRET, store },
    );
    assert.equal(res.recorded, true);
    assert.equal(res.deduplicated, true);
    assert.equal(res.id, first.id);
  }
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 504);
  assert.equal(rows[0].createdAt.getTime(), t0.getTime() + 5 * 60_000);

  // A different outbox message creates its own distinct OperationsSignal row.
  const secondMsg = await recordDeduplicatedSignal(
    { kind: 'wa_delivery_failed', ref: 'outbox:msg-2', status: 400 },
    { now: new Date(t0.getTime() + 120_000), secret: TEST_SECRET, store },
  );
  assert.equal(secondMsg.recorded, true);
  assert.equal(secondMsg.deduplicated, false);
  assert.equal(rows.length, 2);

  // After the deduplication window expires, a new incident row is created.
  const afterWindow = await recordDeduplicatedSignal(
    { kind: 'wa_delivery_failed', ref: 'outbox:msg-1', status: 503 },
    { now: new Date(t0.getTime() + 25 * 60 * 60 * 1000), secret: TEST_SECRET, store },
  );
  assert.equal(afterWindow.recorded, true);
  assert.equal(afterWindow.deduplicated, false);
  assert.equal(rows.length, 3);
});

test('deduplicates anonymous fallback signals and swallows store failures safely', async () => {
  const { store, rows } = createMemorySignalStore();
  const t0 = new Date('2026-12-24T12:00:00.000Z');

  // Empty secret -> subject is null, still deduplicated within fallback window.
  const r1 = await recordDeduplicatedSignal(
    { kind: 'wa_delivery_failed', ref: 'outbox:msg-no-secret', status: 503 },
    { now: t0, secret: '', store },
  );
  const r2 = await recordDeduplicatedSignal(
    { kind: 'wa_delivery_failed', ref: 'outbox:msg-no-secret', status: 503 },
    { now: new Date(t0.getTime() + 60_000), secret: '', store },
  );
  assert.equal(r1.deduplicated, false);
  assert.equal(r2.deduplicated, true);
  assert.equal(rows.length, 1);

  // Failing store never throws or blocks delivery workflow.
  const brokenStore: OperationsSignalStore = {
    async findFirst() {
      throw new Error('DB unavailable');
    },
    async update() {
      throw new Error('DB unavailable');
    },
    async create() {
      throw new Error('DB unavailable');
    },
  };
  const failed = await recordDeduplicatedSignal(
    { kind: 'wa_delivery_failed', ref: 'outbox:msg-err', status: 503 },
    { now: t0, secret: TEST_SECRET, store: brokenStore },
  );
  assert.deepEqual(failed, { recorded: false, deduplicated: false });
});
