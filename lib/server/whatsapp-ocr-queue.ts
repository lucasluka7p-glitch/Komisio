import { recordDeduplicatedSignal, type OperationsSignalStore } from './operations-signals';

export type WhatsAppJobLane = 'text' | 'ocr';
export type WhatsAppMessageType = 'text' | 'image' | 'pdf' | 'video' | 'ocr_repair' | 'media';
export type WhatsAppSlowCause = 'queue_delay' | 'processing' | 'queue_and_processing';

export type WhatsAppJobDescriptor = {
  id: string;
  bindingId: string;
  status: string;
  payload: unknown;
  messageAt: Date;
  createdAt: Date;
};

export const WHATSAPP_OCR_MAX_CONCURRENCY = 1;
export const WA_SLOW_EPISODE_WINDOW_MS = 15 * 60 * 1000;

export const WA_SLOW_THRESHOLDS = {
  text: { queueDelayMs: 5_000, durationMs: 5_000 },
  ocr: { queueDelayMs: 30_000, durationMs: 45_000 },
} as const;

const MESSAGE_TYPE_CODE: Record<WhatsAppMessageType, number> = {
  text: 1,
  image: 2,
  pdf: 3,
  video: 4,
  ocr_repair: 5,
  media: 6,
};

const CODE_TO_MESSAGE_TYPE: Record<number, WhatsAppMessageType> = {
  1: 'text',
  2: 'image',
  3: 'pdf',
  4: 'video',
  5: 'ocr_repair',
  6: 'media',
};

const CAUSE_BASE_CODE: Record<WhatsAppSlowCause, number> = {
  queue_delay: 100,
  processing: 200,
  queue_and_processing: 300,
};

const BASE_TO_CAUSE: Record<number, WhatsAppSlowCause> = {
  100: 'queue_delay',
  200: 'processing',
  300: 'queue_and_processing',
};

/**
 * Classifies an inbound WhatsApp job into a bounded, zero-PII message type.
 */
export function classifyWhatsAppMessageType(job: Pick<WhatsAppJobDescriptor, 'id' | 'status' | 'payload'>): WhatsAppMessageType {
  if (job.id.startsWith('ocr-repair:') || job.status === 'OCR_REPAIR' || job.status === 'OCR_READING') {
    return 'ocr_repair';
  }
  const payload = (job.payload && typeof job.payload === 'object' ? job.payload : null) as {
    type?: unknown;
    mimeType?: unknown;
    fileName?: unknown;
    reprocessFileId?: unknown;
  } | null;

  const type = typeof payload?.type === 'string' ? payload.type.toLowerCase() : '';
  const mime = typeof payload?.mimeType === 'string' ? payload.mimeType.toLowerCase() : '';
  const fileName = typeof payload?.fileName === 'string' ? payload.fileName.toLowerCase() : '';
  const hasReprocess = typeof payload?.reprocessFileId === 'string' && payload.reprocessFileId.length > 0;

  if (type === 'text' && !hasReprocess) return 'text';
  if (type === 'video' || mime.startsWith('video/')) return 'video';
  if (mime === 'application/pdf' || fileName.endsWith('.pdf')) return 'pdf';
  if (type === 'image' || mime.startsWith('image/')) return 'image';
  if (type === 'document' || hasReprocess) return 'media';
  return 'media';
}

/**
 * Routes fast text messages to the 'text' lane and all heavy media/OCR/repair
 * jobs to the dedicated concurrency-1 'ocr' lane.
 */
export function classifyWhatsAppJobLane(job: Pick<WhatsAppJobDescriptor, 'id' | 'status' | 'payload'>): WhatsAppJobLane {
  return classifyWhatsAppMessageType(job) === 'text' ? 'text' : 'ocr';
}

/**
 * Selects eligible head-of-line jobs while strictly preserving per-binding FIFO
 * order for chat messages:
 * - For each binding, the earliest PENDING chat message is its head-of-line job,
 *   so a later text command (e.g. /valider) never overtakes an earlier media job
 *   on the same conversation/draft.
 * - Background OCR_REPAIR jobs only run when the binding has no earlier PENDING
 *   chat message waiting.
 * - Cross-binding isolation: a pending or in-flight OCR job on binding A never
 *   blocks a head-of-line text message on binding B.
 * - In 'all' mode (standalone cron), eligible text jobs are prioritized before
 *   OCR jobs so text latency stays low even without a separate OCR loop.
 */
export function selectEligibleWhatsAppJobs<T extends WhatsAppJobDescriptor>(
  candidates: readonly T[],
  lane: 'all' | WhatsAppJobLane,
): T[] {
  const ordered = [...candidates].sort((a, b) => {
    const byMsg = a.messageAt.getTime() - b.messageAt.getTime();
    if (byMsg !== 0) return byMsg;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });

  const headPendingByBinding = new Map<string, T>();
  const headRepairByBinding = new Map<string, T>();

  for (const job of ordered) {
    if (job.status === 'PENDING') {
      if (!headPendingByBinding.has(job.bindingId)) headPendingByBinding.set(job.bindingId, job);
    } else if (job.status === 'OCR_REPAIR' && job.id.startsWith('ocr-repair:')) {
      if (!headRepairByBinding.has(job.bindingId)) headRepairByBinding.set(job.bindingId, job);
    }
  }

  const bindingHeads: T[] = [];
  const seenBindings = new Set<string>();
  for (const job of ordered) {
    if (seenBindings.has(job.bindingId)) continue;
    seenBindings.add(job.bindingId);
    const head = headPendingByBinding.get(job.bindingId) ?? headRepairByBinding.get(job.bindingId);
    if (head) bindingHeads.push(head);
  }
  bindingHeads.sort((a, b) => {
    const byMsg = a.messageAt.getTime() - b.messageAt.getTime();
    if (byMsg !== 0) return byMsg;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });

  if (lane === 'text') {
    return bindingHeads.filter((job) => classifyWhatsAppJobLane(job) === 'text');
  }
  if (lane === 'ocr') {
    return bindingHeads.filter((job) => classifyWhatsAppJobLane(job) === 'ocr');
  }

  const textHeads = bindingHeads.filter((job) => classifyWhatsAppJobLane(job) === 'text');
  const ocrHeads = bindingHeads.filter((job) => classifyWhatsAppJobLane(job) === 'ocr');
  return [...textHeads, ...ocrHeads];
}

export class OcrQueueTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`OCR queue job timed out after ${timeoutMs}ms`);
    this.name = 'OcrQueueTimeoutError';
  }
}

export type WhatsAppOcrQueueStats = {
  maxConcurrency: 1;
  active: boolean;
  inFlight: number;
  queued: number;
  maxObservedConcurrency: number;
  completed: number;
  failed: number;
};

export type WhatsAppOcrQueue = {
  enqueue<T>(
    task: (meta: { queueDelayMs: number }) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T>;
  tryRunExclusive<T>(task: () => Promise<T>): Promise<{ busy: true } | { busy: false; result: T }>;
  stats(): WhatsAppOcrQueueStats;
};

/**
 * Dedicated concurrency-1 queue for WhatsApp media/OCR processing.
 * Strictly bounds simultaneous OCR jobs to 1 in-process to keep RSS safe on
 * the 512 MiB Render plan, with clean timeout and error recovery.
 */
export function createWhatsAppOcrQueue(options?: { now?: () => number }): WhatsAppOcrQueue {
  const now = options?.now ?? (() => Date.now());
  let inFlight = 0;
  let queued = 0;
  let maxObservedConcurrency = 0;
  let completed = 0;
  let failed = 0;
  let tail: Promise<void> = Promise.resolve();

  const runWithOptionalTimeout = async <T>(
    fn: () => Promise<T>,
    timeoutMs?: number,
  ): Promise<T> => {
    if (!timeoutMs || timeoutMs <= 0) return fn();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new OcrQueueTimeoutError(timeoutMs)), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    enqueue<T>(
      task: (meta: { queueDelayMs: number }) => Promise<T>,
      taskOptions?: { timeoutMs?: number },
    ): Promise<T> {
      const enqueuedAt = now();
      queued += 1;

      const execution = tail.then(async () => {
        queued = Math.max(0, queued - 1);
        inFlight += 1;
        if (inFlight > maxObservedConcurrency) maxObservedConcurrency = inFlight;
        const queueDelayMs = Math.max(0, Math.round(now() - enqueuedAt));
        try {
          const result = await runWithOptionalTimeout(() => task({ queueDelayMs }), taskOptions?.timeoutMs);
          completed += 1;
          return result;
        } catch (error) {
          failed += 1;
          throw error;
        } finally {
          inFlight = Math.max(0, inFlight - 1);
        }
      });

      // Keep the tail chain alive even when an individual task rejects.
      tail = execution.then(
        () => undefined,
        () => undefined,
      );

      return execution;
    },

    async tryRunExclusive<T>(task: () => Promise<T>): Promise<{ busy: true } | { busy: false; result: T }> {
      if (inFlight > 0 || queued > 0) return { busy: true };
      const result = await this.enqueue(() => task());
      return { busy: false, result };
    },

    stats(): WhatsAppOcrQueueStats {
      return {
        maxConcurrency: WHATSAPP_OCR_MAX_CONCURRENCY,
        active: inFlight > 0,
        inFlight,
        queued,
        maxObservedConcurrency,
        completed,
        failed,
      };
    },
  };
}

export const whatsappOcrQueue = createWhatsAppOcrQueue();

export function encodeWaSlowStatus(cause: WhatsAppSlowCause, messageType: WhatsAppMessageType): number {
  return CAUSE_BASE_CODE[cause] + MESSAGE_TYPE_CODE[messageType];
}

export function decodeWaSlowStatus(
  status: number | null | undefined,
): { cause: WhatsAppSlowCause; messageType: WhatsAppMessageType } | null {
  if (typeof status !== 'number' || !Number.isSafeInteger(status)) return null;
  const base = Math.floor(status / 100) * 100;
  const unit = status % 100;
  const cause = BASE_TO_CAUSE[base];
  const messageType = CODE_TO_MESSAGE_TYPE[unit];
  if (!cause || !messageType) return null;
  return { cause, messageType };
}

export type WaSlowEvaluation =
  | {
      slow: false;
      lane: WhatsAppJobLane;
      messageType: WhatsAppMessageType;
      queueDelayMs: number;
      durationMs: number;
    }
  | {
      slow: true;
      lane: WhatsAppJobLane;
      messageType: WhatsAppMessageType;
      cause: WhatsAppSlowCause;
      status: number;
      elapsedMs: number;
      queueDelayMs: number;
      durationMs: number;
      episodeRef: string;
    };

/**
 * Evaluates whether a WhatsApp job warrants a deduplicated wa_slow signal.
 * Separates queueDelayMs, durationMs, and messageType (text vs image/pdf/media)
 * with distinct thresholds so normal OCR work is not conflated with text-queue
 * starvation, and produces a strictly zero-PII episode reference.
 */
export function evaluateWhatsAppSlowSignal(input: {
  messageType: WhatsAppMessageType;
  queueDelayMs: number;
  durationMs: number;
}): WaSlowEvaluation {
  const queueDelayMs = Math.max(0, Math.round(input.queueDelayMs));
  const durationMs = Math.max(0, Math.round(input.durationMs));
  const lane: WhatsAppJobLane = input.messageType === 'text' ? 'text' : 'ocr';
  const threshold = WA_SLOW_THRESHOLDS[lane];

  const queueSlow = queueDelayMs > threshold.queueDelayMs;
  const processingSlow = durationMs > threshold.durationMs;

  if (!queueSlow && !processingSlow) {
    return {
      slow: false,
      lane,
      messageType: input.messageType,
      queueDelayMs,
      durationMs,
    };
  }

  const cause: WhatsAppSlowCause =
    queueSlow && processingSlow
      ? 'queue_and_processing'
      : queueSlow
        ? 'queue_delay'
        : 'processing';

  const elapsedMs = Math.min(
    600_000,
    cause === 'queue_delay'
      ? queueDelayMs
      : cause === 'processing'
        ? durationMs
        : queueDelayMs + durationMs,
  );

  return {
    slow: true,
    lane,
    messageType: input.messageType,
    cause,
    status: encodeWaSlowStatus(cause, input.messageType),
    elapsedMs,
    queueDelayMs,
    durationMs,
    // Strictly zero PII: no bindingId, phone, group, filename, or message content.
    episodeRef: `wa-slow:${input.messageType}:${cause}`,
  };
}

/**
 * Records a deduplicated wa_slow OperationsSignal per episode (15-minute window
 * per messageType + cause) with strictly zero PII.
 */
export async function recordWhatsAppSlowSignal(
  input: {
    messageType: WhatsAppMessageType;
    queueDelayMs: number;
    durationMs: number;
  },
  options?: {
    windowMs?: number;
    now?: Date;
    secret?: string;
    store?: OperationsSignalStore;
  },
): Promise<{ evaluation: WaSlowEvaluation; recorded: boolean; deduplicated: boolean }> {
  const evaluation = evaluateWhatsAppSlowSignal(input);
  if (!evaluation.slow) {
    return { evaluation, recorded: false, deduplicated: false };
  }
  const outcome = await recordDeduplicatedSignal(
    {
      kind: 'wa_slow',
      ref: evaluation.episodeRef,
      status: evaluation.status,
      elapsedMs: evaluation.elapsedMs,
    },
    {
      windowMs: options?.windowMs ?? WA_SLOW_EPISODE_WINDOW_MS,
      now: options?.now,
      secret: options?.secret,
      store: options?.store,
    },
  );
  return {
    evaluation,
    recorded: outcome.recorded,
    deduplicated: outcome.deduplicated,
  };
}
