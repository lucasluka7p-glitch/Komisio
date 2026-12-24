export interface MemorySnapshot {
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
  arrayBuffersBytes: number;
  rssMiB: number;
  heapUsedMiB: number;
  heapTotalMiB: number;
  externalMiB: number;
  arrayBuffersMiB: number;
}

export interface MemoryDelta {
  rssDeltaBytes: number;
  heapUsedDeltaBytes: number;
  externalDeltaBytes: number;
  arrayBuffersDeltaBytes: number;
  rssDeltaMiB: number;
  heapUsedDeltaMiB: number;
  externalDeltaMiB: number;
  arrayBuffersDeltaMiB: number;
}

/**
 * Strictly non-PII metadata allowlist for structured memory telemetry logs.
 * Never log filenames, paths, user IDs, phone numbers, plates, VINs, or document text.
 */
export interface MemoryTelemetryMeta {
  process?: string;
  operation?: string;
  stage?: string;
  mode?: string;
  engine?: string;
  mimeCategory?: "image" | "pdf" | "other";
  pagesProcessed?: number;
  completed?: boolean;
  isolated?: boolean;
  fallbackUsed?: boolean;
  durationMs?: number;
  status?: "ok" | "error";
  activeWorkers?: number;
  queuedWorkers?: number;
  inputBytes?: number;
  outputBytes?: number;
  workerExitCode?: number | null;
  workerSignal?: string | null;
  reason?: string;
  intervalMs?: number;
  uptimeSec?: number;
}

export interface MemoryTelemetryEvent {
  event: string;
  ts: string;
  pid: number;
  process: string;
  memory: MemorySnapshot;
  delta?: MemoryDelta;
  meta?: MemoryTelemetryMeta;
}

const BYTES_PER_MIB = 1024 * 1024;
export const DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS = 10 * 60 * 1000;
const MIN_MEMORY_TELEMETRY_INTERVAL_MS = 1_000;
const MAX_MEMORY_TELEMETRY_INTERVAL_MS = 24 * 60 * 60 * 1000;

const ALLOWED_META_KEYS: ReadonlyArray<keyof MemoryTelemetryMeta> = [
  "process",
  "operation",
  "stage",
  "mode",
  "engine",
  "mimeCategory",
  "pagesProcessed",
  "completed",
  "isolated",
  "fallbackUsed",
  "durationMs",
  "status",
  "activeWorkers",
  "queuedWorkers",
  "inputBytes",
  "outputBytes",
  "workerExitCode",
  "workerSignal",
  "reason",
  "intervalMs",
  "uptimeSec",
];

function toMiB(bytes: number): number {
  return Math.round((bytes / BYTES_PER_MIB) * 100) / 100;
}

export function captureMemorySnapshot(usage: NodeJS.MemoryUsage = process.memoryUsage()): MemorySnapshot {
  return {
    rssBytes: usage.rss,
    heapUsedBytes: usage.heapUsed,
    heapTotalBytes: usage.heapTotal,
    externalBytes: usage.external,
    arrayBuffersBytes: usage.arrayBuffers,
    rssMiB: toMiB(usage.rss),
    heapUsedMiB: toMiB(usage.heapUsed),
    heapTotalMiB: toMiB(usage.heapTotal),
    externalMiB: toMiB(usage.external),
    arrayBuffersMiB: toMiB(usage.arrayBuffers),
  };
}

export function computeMemoryDelta(before: MemorySnapshot, after: MemorySnapshot): MemoryDelta {
  const rssDeltaBytes = after.rssBytes - before.rssBytes;
  const heapUsedDeltaBytes = after.heapUsedBytes - before.heapUsedBytes;
  const externalDeltaBytes = after.externalBytes - before.externalBytes;
  const arrayBuffersDeltaBytes = after.arrayBuffersBytes - before.arrayBuffersBytes;
  return {
    rssDeltaBytes,
    heapUsedDeltaBytes,
    externalDeltaBytes,
    arrayBuffersDeltaBytes,
    rssDeltaMiB: toMiB(rssDeltaBytes),
    heapUsedDeltaMiB: toMiB(heapUsedDeltaBytes),
    externalDeltaMiB: toMiB(externalDeltaBytes),
    arrayBuffersDeltaMiB: toMiB(arrayBuffersDeltaBytes),
  };
}

export function sanitizeMemoryMeta(meta?: Record<string, unknown>): MemoryTelemetryMeta | undefined {
  if (!meta) return undefined;
  const clean: Record<string, unknown> = {};
  for (const key of ALLOWED_META_KEYS) {
    const value = meta[key];
    if (value === undefined) continue;
    if (typeof value === "string") {
      clean[key] = value.slice(0, 64);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      clean[key] = value;
    } else if (typeof value === "boolean" || value === null) {
      clean[key] = value;
    }
  }
  return Object.keys(clean).length ? (clean as MemoryTelemetryMeta) : undefined;
}

export function isMemoryTelemetryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.MEMORY_TELEMETRY_ENABLED?.trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "off" || raw === "no") return false;
  if (raw === "true" || raw === "1" || raw === "on" || raw === "yes") return true;
  return true;
}

export function getMemoryTelemetryIntervalMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.MEMORY_TELEMETRY_INTERVAL_MS;
  if (!raw) return DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS;
  return Math.max(MIN_MEMORY_TELEMETRY_INTERVAL_MS, Math.min(MAX_MEMORY_TELEMETRY_INTERVAL_MS, Math.floor(parsed)));
}

export type TelemetryLogger = (line: string) => void;

const defaultLogger: TelemetryLogger = (line) => {
  console.info(line);
};

export function formatMemoryTelemetryEvent(
  event: string,
  options: {
    processName?: string;
    snapshot?: MemorySnapshot;
    delta?: MemoryDelta;
    meta?: Record<string, unknown>;
  } = {},
): MemoryTelemetryEvent {
  const snapshot = options.snapshot ?? captureMemorySnapshot();
  const payload: MemoryTelemetryEvent = {
    event,
    ts: new Date().toISOString(),
    pid: process.pid,
    process: options.processName || "next-server",
    memory: snapshot,
  };
  if (options.delta) payload.delta = options.delta;
  const meta = sanitizeMemoryMeta(options.meta);
  if (meta) payload.meta = meta;
  return payload;
}

export function logMemorySnapshot(
  event: string,
  options: {
    processName?: string;
    snapshot?: MemorySnapshot;
    delta?: MemoryDelta;
    meta?: Record<string, unknown>;
    env?: Record<string, string | undefined>;
    logger?: TelemetryLogger;
  } = {},
): MemoryTelemetryEvent | null {
  if (!isMemoryTelemetryEnabled(options.env)) return null;
  const payload = formatMemoryTelemetryEvent(event, options);
  (options.logger ?? defaultLogger)(JSON.stringify(payload));
  return payload;
}

export async function measureMemoryOperation<T>(
  operation: string,
  meta: MemoryTelemetryMeta,
  fn: () => Promise<T>,
  options: {
    processName?: string;
    env?: Record<string, string | undefined>;
    logger?: TelemetryLogger;
    extractResultMeta?: (result: T) => MemoryTelemetryMeta;
  } = {},
): Promise<T> {
  const enabled = isMemoryTelemetryEnabled(options.env);
  if (!enabled) return fn();

  const startedAt = Date.now();
  const before = captureMemorySnapshot();
  logMemorySnapshot("memory_operation_start", {
    processName: options.processName,
    snapshot: before,
    meta: { ...meta, operation },
    env: options.env,
    logger: options.logger,
  });

  try {
    const result = await fn();
    const after = captureMemorySnapshot();
    const extraMeta = options.extractResultMeta ? options.extractResultMeta(result) : undefined;
    logMemorySnapshot("memory_operation_end", {
      processName: options.processName,
      snapshot: after,
      delta: computeMemoryDelta(before, after),
      meta: {
        ...meta,
        ...extraMeta,
        operation,
        durationMs: Date.now() - startedAt,
        status: "ok",
      },
      env: options.env,
      logger: options.logger,
    });
    return result;
  } catch (error) {
    const after = captureMemorySnapshot();
    logMemorySnapshot("memory_operation_end", {
      processName: options.processName,
      snapshot: after,
      delta: computeMemoryDelta(before, after),
      meta: {
        ...meta,
        operation,
        durationMs: Date.now() - startedAt,
        status: "error",
      },
      env: options.env,
      logger: options.logger,
    });
    throw error;
  }
}

export interface PeriodicMemoryTelemetryHandle {
  stop: () => void;
  active: boolean;
  intervalMs: number;
}

const activeTimers = new Map<string, PeriodicMemoryTelemetryHandle>();

export function startPeriodicMemoryTelemetry(options: {
  processName?: string;
  intervalMs?: number;
  env?: Record<string, string | undefined>;
  logger?: TelemetryLogger;
  logImmediate?: boolean;
  singletonKey?: string;
} = {}): PeriodicMemoryTelemetryHandle {
  const processName = options.processName || "next-server";
  const key = options.singletonKey;
  if (key && activeTimers.has(key)) {
    return activeTimers.get(key)!;
  }

  const intervalMs = options.intervalMs ?? getMemoryTelemetryIntervalMs(options.env);
  if (!isMemoryTelemetryEnabled(options.env)) {
    return { stop: () => {}, active: false, intervalMs };
  }

  const emit = (event: string) => {
    logMemorySnapshot(event, {
      processName,
      meta: { intervalMs, uptimeSec: Math.floor(process.uptime()) },
      env: options.env,
      logger: options.logger,
    });
  };

  if (options.logImmediate) {
    emit("memory_telemetry_startup");
  }

  const timer = setInterval(() => {
    emit("memory_telemetry_periodic");
  }, intervalMs);
  timer.unref();

  let active = true;
  const handle: PeriodicMemoryTelemetryHandle = {
    intervalMs,
    get active() {
      return active;
    },
    stop() {
      if (!active) return;
      active = false;
      clearInterval(timer);
      if (key && activeTimers.get(key) === handle) {
        activeTimers.delete(key);
      }
    },
  };

  if (key) activeTimers.set(key, handle);
  return handle;
}
