const BYTES_PER_MIB = 1024 * 1024;
export const DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS = 10 * 60 * 1000;
const MIN_MEMORY_TELEMETRY_INTERVAL_MS = 1_000;
const MAX_MEMORY_TELEMETRY_INTERVAL_MS = 24 * 60 * 60 * 1000;

function toMiB(bytes) {
  return Math.round((bytes / BYTES_PER_MIB) * 100) / 100;
}

/** @param {Record<string, string | undefined>} [env] */
export function isMemoryTelemetryEnabled(env = process.env) {
  const raw = env.MEMORY_TELEMETRY_ENABLED?.trim().toLowerCase();
  if (raw === 'false' || raw === '0' || raw === 'off' || raw === 'no') return false;
  if (raw === 'true' || raw === '1' || raw === 'on' || raw === 'yes') return true;
  return true;
}

/** @param {Record<string, string | undefined>} [env] */
export function getMemoryTelemetryIntervalMs(env = process.env) {
  const raw = env.MEMORY_TELEMETRY_INTERVAL_MS;
  if (!raw) return DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS;
  return Math.max(MIN_MEMORY_TELEMETRY_INTERVAL_MS, Math.min(MAX_MEMORY_TELEMETRY_INTERVAL_MS, Math.floor(parsed)));
}

export function captureMemorySnapshot(usage = process.memoryUsage()) {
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

/** @param {{ processName?: string; intervalMs?: number; env?: Record<string, string | undefined>; logger?: (line: string) => void; logImmediate?: boolean }} [options] */
export function startPeriodicMemoryTelemetry({
  processName = 'notification-worker',
  intervalMs,
  env = process.env,
  logger = (line) => console.info(line),
  logImmediate = false,
} = {}) {
  const resolvedIntervalMs = intervalMs ?? getMemoryTelemetryIntervalMs(env);
  if (!isMemoryTelemetryEnabled(env)) {
    return { stop: () => {}, active: false, intervalMs: resolvedIntervalMs };
  }

  const emit = (event) => {
    logger(JSON.stringify({
      event,
      ts: new Date().toISOString(),
      pid: process.pid,
      process: processName,
      memory: captureMemorySnapshot(),
      meta: { intervalMs: resolvedIntervalMs, uptimeSec: Math.floor(process.uptime()) },
    }));
  };

  if (logImmediate) emit('memory_telemetry_startup');

  const timer = setInterval(() => emit('memory_telemetry_periodic'), resolvedIntervalMs);
  timer.unref();

  let active = true;
  return {
    intervalMs: resolvedIntervalMs,
    get active() {
      return active;
    },
    stop() {
      if (!active) return;
      active = false;
      clearInterval(timer);
    },
  };
}
