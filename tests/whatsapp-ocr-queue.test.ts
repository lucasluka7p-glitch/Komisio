import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyWhatsAppJobLane,
  classifyWhatsAppMessageType,
  createWhatsAppOcrQueue,
  decodeWaSlowStatus,
  encodeWaSlowStatus,
  evaluateWhatsAppSlowSignal,
  OcrQueueTimeoutError,
  recordWhatsAppSlowSignal,
  selectEligibleWhatsAppJobs,
  WA_SLOW_EPISODE_WINDOW_MS,
  type WhatsAppJobDescriptor,
} from '../lib/server/whatsapp-ocr-queue';
import type { OperationsSignalStore } from '../lib/server/operations-signals';

const TEST_SECRET = 'test-secret-for-whatsapp-ocr-queue-unit-tests-0123456789';

function makeJob(
  overrides: Partial<WhatsAppJobDescriptor> & { id: string; bindingId: string },
): WhatsAppJobDescriptor {
  return {
    status: 'PENDING',
    payload: { type: 'text', text: 'bonjour' },
    messageAt: new Date('2026-12-24T10:00:00.000Z'),
    createdAt: new Date('2026-12-24T10:00:00.000Z'),
    ...overrides,
  };
}

function createMemorySignalStore() {
  const rows: Array<{
    id: string;
    kind: string;
    subject: string | null;
    status: number | null;
    elapsedMs: number | null;
    createdAt: Date;
  }> = [];
  let seq = 0;

  const store: OperationsSignalStore = {
    async findFirst({ where }) {
      const matches = rows
        .filter(
          (r) =>
            r.kind === where.kind &&
            r.subject === where.subject &&
            r.createdAt.getTime() >= where.createdAt.gte.getTime(),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const first = matches[0];
      return first ? { id: first.id, status: first.status, elapsedMs: first.elapsedMs } : null;
    },
    async update({ where, data }) {
      const row = rows.find((r) => r.id === where.id);
      if (row) {
        row.status = data.status;
        row.elapsedMs = data.elapsedMs;
        row.createdAt = data.createdAt;
      }
    },
    async create({ data }) {
      const id = `sig_${++seq}`;
      rows.push({ id, ...data });
      return { id };
    },
  };

  return { rows, store };
}

test('classifyWhatsAppMessageType and classifyWhatsAppJobLane separate text from media/OCR jobs', () => {
  const textJob = makeJob({ id: 'm1', bindingId: 'b1', payload: { type: 'text', text: '/voir' } });
  const imageJob = makeJob({ id: 'm2', bindingId: 'b1', payload: { type: 'image', mimeType: 'image/jpeg' } });
  const pdfJob = makeJob({
    id: 'm3',
    bindingId: 'b1',
    payload: { type: 'document', mimeType: 'application/pdf', fileName: 'cg.pdf' },
  });
  const pdfByExt = makeJob({
    id: 'm4',
    bindingId: 'b1',
    payload: { type: 'document', fileName: 'FACTURE.PDF' },
  });
  const videoJob = makeJob({ id: 'm5', bindingId: 'b1', payload: { type: 'video', mimeType: 'video/mp4' } });
  const repairJob = makeJob({
    id: 'ocr-repair:file1',
    bindingId: 'b1',
    status: 'OCR_REPAIR',
    payload: { fileId: 'file1', version: 2 },
  });
  const reprocessJob = makeJob({
    id: 'reprocess:file2',
    bindingId: 'b1',
    payload: { type: 'document', reprocessFileId: 'file2' },
  });

  assert.equal(classifyWhatsAppMessageType(textJob), 'text');
  assert.equal(classifyWhatsAppJobLane(textJob), 'text');

  assert.equal(classifyWhatsAppMessageType(imageJob), 'image');
  assert.equal(classifyWhatsAppJobLane(imageJob), 'ocr');

  assert.equal(classifyWhatsAppMessageType(pdfJob), 'pdf');
  assert.equal(classifyWhatsAppJobLane(pdfJob), 'ocr');

  assert.equal(classifyWhatsAppMessageType(pdfByExt), 'pdf');
  assert.equal(classifyWhatsAppJobLane(pdfByExt), 'ocr');

  assert.equal(classifyWhatsAppMessageType(videoJob), 'video');
  assert.equal(classifyWhatsAppJobLane(videoJob), 'ocr');

  assert.equal(classifyWhatsAppMessageType(repairJob), 'ocr_repair');
  assert.equal(classifyWhatsAppJobLane(repairJob), 'ocr');

  assert.equal(classifyWhatsAppMessageType(reprocessJob), 'media');
  assert.equal(classifyWhatsAppJobLane(reprocessJob), 'ocr');
});

test('OCR queue enforces strict concurrency = 1 across simultaneous media jobs', async () => {
  const queue = createWhatsAppOcrQueue();
  let currentActive = 0;
  let peakActive = 0;
  const order: string[] = [];

  const runJob = (label: string, delayMs: number) =>
    queue.enqueue(async () => {
      currentActive += 1;
      peakActive = Math.max(peakActive, currentActive);
      order.push(`start:${label}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      order.push(`end:${label}`);
      currentActive -= 1;
      return label;
    });

  const results = await Promise.all([runJob('img1', 25), runJob('pdf2', 20), runJob('img3', 15)]);

  assert.deepEqual(results, ['img1', 'pdf2', 'img3']);
  assert.equal(peakActive, 1);
  assert.equal(queue.stats().maxObservedConcurrency, 1);
  assert.equal(queue.stats().maxConcurrency, 1);
  assert.equal(queue.stats().inFlight, 0);
  assert.equal(queue.stats().queued, 0);
  assert.equal(queue.stats().completed, 3);
  assert.deepEqual(order, [
    'start:img1',
    'end:img1',
    'start:pdf2',
    'end:pdf2',
    'start:img3',
    'end:img3',
  ]);
});

test('OCR queue tryRunExclusive rejects overlapping polls while busy and recovers cleanly after error or timeout', async () => {
  const queue = createWhatsAppOcrQueue();
  let releaseFirst!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    void queue.tryRunExclusive(async () => {
      resolve();
      await new Promise<void>((done) => {
        releaseFirst = done;
      });
      return 'first';
    });
  });

  await firstStarted;
  const overlap = await queue.tryRunExclusive(async () => 'should-not-run');
  assert.deepEqual(overlap, { busy: true });

  releaseFirst();
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Throwing task must release slot.
  await assert.rejects(
    queue.enqueue(async () => {
      throw new Error('ocr_boom');
    }),
    /ocr_boom/,
  );

  // Timed-out task must reject with OcrQueueTimeoutError and release slot.
  await assert.rejects(
    queue.enqueue(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return 'late';
      },
      { timeoutMs: 15 },
    ),
    OcrQueueTimeoutError,
  );

  const afterRecovery = await queue.tryRunExclusive(async () => 'recovered');
  assert.deepEqual(afterRecovery, { busy: false, result: 'recovered' });
  assert.equal(queue.stats().inFlight, 0);
  assert.equal(queue.stats().failed, 2);
});

test('text messages on another binding complete immediately while a slow OCR job is in flight', async () => {
  const ocrQueue = createWhatsAppOcrQueue();
  const events: string[] = [];

  const bindingAImage = makeJob({
    id: 'img-a',
    bindingId: 'binding-a',
    payload: { type: 'image', mimeType: 'image/jpeg' },
    messageAt: new Date('2026-12-24T10:00:00.000Z'),
  });
  const bindingBText = makeJob({
    id: 'txt-b',
    bindingId: 'binding-b',
    payload: { type: 'text', text: '/voir' },
    messageAt: new Date('2026-12-24T10:00:01.000Z'),
  });

  const ocrEligible = selectEligibleWhatsAppJobs([bindingAImage, bindingBText], 'ocr');
  const textEligible = selectEligibleWhatsAppJobs([bindingAImage, bindingBText], 'text');
  assert.deepEqual(ocrEligible.map((j) => j.id), ['img-a']);
  assert.deepEqual(textEligible.map((j) => j.id), ['txt-b']);

  let finishOcr!: () => void;
  const ocrStarted = new Promise<void>((resolve) => {
    void ocrQueue.enqueue(async () => {
      events.push('ocr:start');
      resolve();
      await new Promise<void>((done) => {
        finishOcr = done;
      });
      events.push('ocr:end');
    });
  });

  await ocrStarted;

  // Text lane runs independently of the concurrency-1 OCR queue.
  events.push('text:start');
  await new Promise((resolve) => setTimeout(resolve, 5));
  events.push('text:end');

  finishOcr();
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.deepEqual(events, ['ocr:start', 'text:start', 'text:end', 'ocr:end']);
});

test('per-binding FIFO ordering is strictly preserved so /valider never overtakes an earlier media job on the same draft', () => {
  const imgA = makeJob({
    id: 'a-1-img',
    bindingId: 'binding-a',
    payload: { type: 'image', mimeType: 'image/jpeg' },
    messageAt: new Date('2026-12-24T10:00:00.000Z'),
    createdAt: new Date('2026-12-24T10:00:00.000Z'),
  });
  const validateA = makeJob({
    id: 'a-2-valider',
    bindingId: 'binding-a',
    payload: { type: 'text', text: '/valider' },
    messageAt: new Date('2026-12-24T10:00:02.000Z'),
    createdAt: new Date('2026-12-24T10:00:02.000Z'),
  });
  const textB = makeJob({
    id: 'b-1-text',
    bindingId: 'binding-b',
    payload: { type: 'text', text: '/voir' },
    messageAt: new Date('2026-12-24T10:00:03.000Z'),
    createdAt: new Date('2026-12-24T10:00:03.000Z'),
  });
  const repairC = makeJob({
    id: 'ocr-repair:c1',
    bindingId: 'binding-c',
    status: 'OCR_REPAIR',
    payload: { fileId: 'c1', version: 1 },
    messageAt: new Date('2026-12-24T09:59:00.000Z'),
    createdAt: new Date('2026-12-24T09:59:00.000Z'),
  });
  const textC = makeJob({
    id: 'c-2-text',
    bindingId: 'binding-c',
    payload: { type: 'text', text: 'bonjour' },
    messageAt: new Date('2026-12-24T10:00:04.000Z'),
    createdAt: new Date('2026-12-24T10:00:04.000Z'),
  });

  // While a-1-img is still pending, a-2-valider MUST NOT be selected by the text lane.
  const textSelected = selectEligibleWhatsAppJobs([imgA, validateA, textB, repairC, textC], 'text');
  assert.deepEqual(textSelected.map((j) => j.id), ['b-1-text', 'c-2-text']);

  // OCR lane picks a-1-img (and NOT repairC while binding-c has a pending chat message).
  const ocrSelected = selectEligibleWhatsAppJobs([imgA, validateA, textB, repairC, textC], 'ocr');
  assert.deepEqual(ocrSelected.map((j) => j.id), ['a-1-img']);

  // In 'all' mode, eligible text heads are prioritized ahead of OCR heads.
  const allSelected = selectEligibleWhatsAppJobs([imgA, validateA, textB, repairC, textC], 'all');
  assert.deepEqual(allSelected.map((j) => j.id), ['b-1-text', 'c-2-text', 'a-1-img']);

  // Once a-1-img finishes, a-2-valider becomes head-of-line for binding-a and is selected by text lane.
  const afterImageDone = selectEligibleWhatsAppJobs([validateA], 'text');
  assert.deepEqual(afterImageDone.map((j) => j.id), ['a-2-valider']);
});

test('wa_slow evaluation separates queueDelayMs, durationMs, and messageType without conflating normal OCR with text starvation', () => {
  // Normal 25s image OCR should NOT trigger wa_slow.
  const normalImage = evaluateWhatsAppSlowSignal({
    messageType: 'image',
    queueDelayMs: 1_200,
    durationMs: 25_000,
  });
  assert.equal(normalImage.slow, false);

  // Text queued 6s (e.g. starvation) MUST trigger wa_slow as queue_delay for text.
  const textQueueSlow = evaluateWhatsAppSlowSignal({
    messageType: 'text',
    queueDelayMs: 6_500,
    durationMs: 350,
  });
  assert.equal(textQueueSlow.slow, true);
  assert.equal(textQueueSlow.cause, 'queue_delay');
  assert.equal(textQueueSlow.status, encodeWaSlowStatus('queue_delay', 'text'));
  assert.deepEqual(decodeWaSlowStatus(textQueueSlow.status), { cause: 'queue_delay', messageType: 'text' });
  assert.equal(textQueueSlow.elapsedMs, 6_500);
  assert.equal(textQueueSlow.episodeRef, 'wa-slow:text:queue_delay');

  // Slow image OCR (>45s) triggers processing cause for image.
  const slowImageOcr = evaluateWhatsAppSlowSignal({
    messageType: 'image',
    queueDelayMs: 800,
    durationMs: 52_000,
  });
  assert.equal(slowImageOcr.slow, true);
  assert.equal(slowImageOcr.cause, 'processing');
  assert.deepEqual(decodeWaSlowStatus(slowImageOcr.status), { cause: 'processing', messageType: 'image' });
  assert.equal(slowImageOcr.elapsedMs, 52_000);

  // PDF slow in both queue and processing triggers queue_and_processing.
  const slowPdfBoth = evaluateWhatsAppSlowSignal({
    messageType: 'pdf',
    queueDelayMs: 35_000,
    durationMs: 48_000,
  });
  assert.equal(slowPdfBoth.slow, true);
  assert.equal(slowPdfBoth.cause, 'queue_and_processing');
  assert.deepEqual(decodeWaSlowStatus(slowPdfBoth.status), {
    cause: 'queue_and_processing',
    messageType: 'pdf',
  });
  assert.equal(slowPdfBoth.elapsedMs, 83_000);
});

test('recordWhatsAppSlowSignal deduplicates per episode with strictly zero PII', async () => {
  const { rows, store } = createMemorySignalStore();
  const t0 = new Date('2026-12-24T12:00:00.000Z');
  const t1 = new Date(t0.getTime() + 2 * 60 * 1000); // within 15 min episode
  const t2 = new Date(t1.getTime() + WA_SLOW_EPISODE_WINDOW_MS + 60 * 1000); // new episode after window

  const first = await recordWhatsAppSlowSignal(
    { messageType: 'text', queueDelayMs: 8_000, durationMs: 400 },
    { now: t0, secret: TEST_SECRET, store },
  );
  assert.equal(first.recorded, true);
  assert.equal(first.deduplicated, false);
  assert.equal(rows.length, 1);

  // Second slow text queue event in same episode deduplicates into the existing row.
  const second = await recordWhatsAppSlowSignal(
    { messageType: 'text', queueDelayMs: 12_000, durationMs: 300 },
    { now: t1, secret: TEST_SECRET, store },
  );
  assert.equal(second.recorded, true);
  assert.equal(second.deduplicated, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].elapsedMs, 12_000);

  // Different messageType/cause (image processing) is tracked separately.
  const imageSlow = await recordWhatsAppSlowSignal(
    { messageType: 'image', queueDelayMs: 500, durationMs: 50_000 },
    { now: t1, secret: TEST_SECRET, store },
  );
  assert.equal(imageSlow.recorded, true);
  assert.equal(imageSlow.deduplicated, false);
  assert.equal(rows.length, 2);

  // After episode window expires, a new episode row is created.
  const nextEpisode = await recordWhatsAppSlowSignal(
    { messageType: 'text', queueDelayMs: 9_000, durationMs: 350 },
    { now: t2, secret: TEST_SECRET, store },
  );
  assert.equal(nextEpisode.recorded, true);
  assert.equal(nextEpisode.deduplicated, false);
  assert.equal(rows.length, 3);

  // Verify zero PII in stored rows (opaque 24-hex HMAC subject only).
  for (const row of rows) {
    assert.equal(row.kind, 'wa_slow');
    assert.match(row.subject!, /^[0-9a-f]{24}$/);
    assert.doesNotMatch(JSON.stringify(row), /binding|phone|group|@|pdf|jpg/i);
  }
});
