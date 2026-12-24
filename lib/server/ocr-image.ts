import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, stat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { logMemorySnapshot, measureMemoryOperation } from "./memory-telemetry";

const MAX_PIXELS = 20_000_000;
const MAX_SIDE = 7000;
const DEFAULT_MAX_CONCURRENCY = 1;
const MAX_ALLOWED_CONCURRENCY = 4;
const DEFAULT_MAX_INPUT_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_WORKER_RSS_KB = 192 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const KILL_GRACE_MS = 1_000;
const MAX_STDOUT_BYTES = 16 * 1024;

export interface PreparedOcrImageInfo {
  format: string;
  width: number;
  height: number;
  channels: number;
  premultiplied: boolean;
  size: number;
}

export interface OcrImageWorkerOptions {
  isolate?: boolean;
  allowFallback?: boolean;
  workerScriptPath?: string;
  timeoutMs?: number;
  maxInputBytes?: number;
  maxOutputBytes?: number;
  maxConcurrency?: number;
}

class WorkerSpawnFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerSpawnFallbackError";
  }
}

let activeWorkers = 0;
const waitQueue: Array<() => void> = [];

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function isIsolationEnabled(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  const raw = process.env.OCR_SHARP_ISOLATE?.trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "off" || raw === "no") return false;
  return true;
}

function isFallbackAllowed(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  const raw = process.env.OCR_SHARP_ALLOW_INPROCESS_FALLBACK?.trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "off" || raw === "no") return false;
  return true;
}

function getMaxConcurrency(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 1) {
    return Math.max(1, Math.min(MAX_ALLOWED_CONCURRENCY, Math.floor(override)));
  }
  return parsePositiveInt(process.env.OCR_SHARP_MAX_CONCURRENCY, DEFAULT_MAX_CONCURRENCY, 1, MAX_ALLOWED_CONCURRENCY);
}

function getMaxInputBytes(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) return Math.floor(override);
  return parsePositiveInt(process.env.OCR_SHARP_MAX_INPUT_BYTES, DEFAULT_MAX_INPUT_BYTES, 1024, 50 * 1024 * 1024);
}

function getMaxOutputBytes(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) return Math.floor(override);
  return parsePositiveInt(process.env.OCR_SHARP_MAX_OUTPUT_BYTES, DEFAULT_MAX_OUTPUT_BYTES, 1024, 100 * 1024 * 1024);
}

function getWorkerTimeoutMs(seconds: number, override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) {
    return Math.max(100, Math.min(60_000, Math.floor(override)));
  }
  const envTimeout = parsePositiveInt(process.env.OCR_SHARP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 500, 60_000);
  const derived = Math.max(2_000, (Math.max(1, Math.min(10, seconds)) + 5) * 1000);
  return Math.min(envTimeout, derived);
}

export function getOcrImageWorkerStats(): { activeWorkers: number; queuedWorkers: number; maxConcurrency: number } {
  return {
    activeWorkers,
    queuedWorkers: waitQueue.length,
    maxConcurrency: getMaxConcurrency(),
  };
}

async function withWorkerSlot<T>(maxConcurrency: number, fn: () => Promise<T>): Promise<T> {
  if (activeWorkers >= maxConcurrency) {
    await new Promise<void>((resolveSlot) => {
      waitQueue.push(resolveSlot);
    });
  }
  activeWorkers++;
  try {
    return await fn();
  } finally {
    activeWorkers--;
    const next = waitQueue.shift();
    if (next) next();
  }
}

export function resolveSharpWorkerScript(explicitPath?: string): string | null {
  if (explicitPath) {
    const resolved = resolve(explicitPath);
    return existsSync(resolved) ? resolved : null;
  }
  const cwd = process.cwd();
  const candidates = [
    join(cwd, "scripts", "prepare-ocr-image.mjs"),
    join(cwd, ".next", "standalone", "scripts", "prepare-ocr-image.mjs"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function assertInputFileWithinLimit(inputPath: string, maxInputBytes: number): Promise<number> {
  const info = await stat(inputPath);
  if (!info.isFile() || info.size <= 0) throw new Error("Image input empty");
  if (info.size > maxInputBytes) throw new Error("Image input size limit");
  return info.size;
}

function buildWorkerEnv(maxInputBytes: number, maxOutputBytes: number): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV ?? "production",
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    VIPS_CONCURRENCY: "1",
    MALLOC_ARENA_MAX: "2",
    OCR_SHARP_MAX_INPUT_BYTES: String(maxInputBytes),
    OCR_SHARP_MAX_OUTPUT_BYTES: String(maxOutputBytes),
  };
}

function runSharpWorkerJson<T>(
  args: string[],
  options: {
    workerScriptPath?: string;
    timeoutMs: number;
    maxInputBytes: number;
    maxOutputBytes: number;
    maxConcurrency: number;
  },
): Promise<{ result: T; exitCode: number | null; signal: string | null }> {
  const scriptPath = resolveSharpWorkerScript(options.workerScriptPath);
  if (!scriptPath) {
    return Promise.reject(new WorkerSpawnFallbackError("Sharp worker script not found"));
  }

  return withWorkerSlot(options.maxConcurrency, () => new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timedOut = false;
    let rssExceeded = false;
    let stdout = "";
    let killTimer: NodeJS.Timeout | undefined;
    let rssMonitor: NodeJS.Timeout | undefined;

    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: process.cwd(),
      env: buildWorkerEnv(options.maxInputBytes, options.maxOutputBytes),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const cleanupTimers = () => {
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (rssMonitor) clearInterval(rssMonitor);
    };

    const terminateChild = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill("SIGTERM");
      } catch {
        return;
      }
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {}
        }
      }, KILL_GRACE_MS);
      killTimer.unref();
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateChild();
    }, options.timeoutMs);
    timeoutTimer.unref();

    const maxRssKb = parsePositiveInt(process.env.OCR_SHARP_MAX_RSS_KB, DEFAULT_MAX_WORKER_RSS_KB, 32 * 1024, 1024 * 1024);
    if (process.platform === "linux" && child.pid) {
      rssMonitor = setInterval(() => {
        void readFile(`/proc/${child.pid}/status`, "utf8")
          .then((status) => {
            const rssKb = Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] || 0);
            if (rssKb > maxRssKb) {
              rssExceeded = true;
              try {
                child.kill("SIGKILL");
              } catch {}
            }
          })
          .catch(() => {});
      }, 150);
      rssMonitor.unref();
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < MAX_STDOUT_BYTES) {
        stdout += chunk.slice(0, MAX_STDOUT_BYTES - stdout.length);
      }
    });
    // Drain stderr without retaining untrusted/PII output.
    child.stderr.resume();

    child.once("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      if (error.code === "ENOENT" || error.code === "EACCES" || error.code === "EPERM") {
        rejectPromise(new WorkerSpawnFallbackError(`Sharp worker spawn failed: ${error.code}`));
      } else {
        rejectPromise(new Error("Image worker spawn error"));
      }
    });

    child.once("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      if (timedOut) {
        rejectPromise(new Error("Image worker timeout"));
        return;
      }
      if (rssExceeded) {
        rejectPromise(new Error("Image worker memory limit"));
        return;
      }
      if (exitCode !== 0) {
        rejectPromise(new Error(`Image worker exited with code ${exitCode ?? "null"}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as T;
        resolvePromise({ result: parsed, exitCode, signal });
      } catch {
        rejectPromise(new Error("Image worker invalid response"));
      }
    });
  }));
}

async function loadSharpInProcess() {
  const mod = await import("sharp");
  const sharp = mod.default;
  sharp.cache(false);
  sharp.concurrency(1);
  return sharp;
}

async function measureTiltInProcess(input: string, limit = 14): Promise<number> {
  const sharp = await loadSharpInProcess();
  const open = () =>
    sharp(input, { limitInputPixels: MAX_PIXELS, sequentialRead: true, failOn: "error" })
      .greyscale()
      .resize({ width: 700, height: 700, fit: "inside", withoutEnlargement: true })
      .timeout({ seconds: 3 });
  const { data, info } = await open().raw().toBuffer({ resolveWithObject: true });
  const around = await open().blur(6).raw().toBuffer();
  const xs: number[] = [];
  const ys: number[] = [];
  // Ink is darker than its own surroundings: a dark table behind the page does not count.
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = y * info.width + x;
      if (data[i] < around[i] - 22) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < 400) return 0;
  const size = info.width + info.height;
  const score = (degrees: number) => {
    const sin = Math.sin((degrees * Math.PI) / 180);
    const cos = Math.cos((degrees * Math.PI) / 180);
    const rows = new Uint32Array(size * 2);
    for (let i = 0; i < xs.length; i++) rows[Math.round(ys[i] * cos - xs[i] * sin) + size]++;
    let total = 0;
    for (const count of rows) total += count * count;
    return total;
  };
  let best = 0;
  let top = score(0);
  const flat = top;
  for (let degrees = -limit; degrees <= limit; degrees += 0.5) {
    const value = score(degrees);
    if (value > top) {
      top = value;
      best = degrees;
    }
  }
  return top > flat * 1.12 ? best : 0;
}

async function prepareOcrImageInProcess(
  input: string,
  output: string,
  mode = "0",
  extra = "false",
  seconds = 4,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
): Promise<PreparedOcrImageInfo> {
  const sharp = await loadSharpInProcess();
  const image = sharp(input, { limitInputPixels: MAX_PIXELS, sequentialRead: true, failOn: "error" });
  const meta = await image.metadata();
  if (!meta.width || !meta.height || meta.width > MAX_SIDE || meta.height > MAX_SIDE) {
    throw new Error("Image dimensions");
  }
  const small = Math.max(meta.width, meta.height) < 1000;
  let pipeline;
  if (mode === "lighting") {
    const { data, info } = await image
      .rotate()
      .resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" })
      .greyscale()
      .timeout({ seconds })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const raw = { width: info.width, height: info.height, channels: 1 as const };
    const background = await sharp(data, { raw })
      .greyscale()
      .blur(Math.max(5, Math.min(18, Math.max(info.width, info.height) / 95)))
      .timeout({ seconds })
      .raw()
      .toBuffer();
    for (let i = 0; i < data.length; i++) {
      const paper = background[i];
      const ink = Math.max(0, paper - data[i] - 3);
      data[i] = Math.max(0, 255 - Math.round((ink * 360) / Math.max(35, paper)));
    }
    pipeline = sharp(data, { raw }).greyscale();
  } else if (mode === "vision-region") {
    const region = JSON.parse(extra);
    const rotated = [5, 6, 7, 8].includes(meta.orientation || 0);
    const width = rotated ? meta.height : meta.width;
    const height = rotated ? meta.width : meta.height;
    if (
      !Array.isArray(region) ||
      region.length !== 4 ||
      region.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
      region[2] < 0.2 ||
      region[3] < 0.2 ||
      region[0] + region[2] > 1.001 ||
      region[1] + region[3] > 1.001
    ) {
      throw new Error("Image region");
    }
    const left = Math.floor(region[0] * width);
    const top = Math.floor(region[1] * height);
    pipeline = image
      .rotate()
      .extract({
        left,
        top,
        width: Math.min(width - left, Math.floor(region[2] * width)),
        height: Math.min(height - top, Math.floor(region[3] * height)),
      })
      .resize({ width: 960, height: 960, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" });
  } else if (mode === "vision-registration-tail") {
    const rotated = [5, 6, 7, 8].includes(meta.orientation || 0);
    const width = rotated ? meta.height : meta.width;
    const height = rotated ? meta.width : meta.height;
    const top = Math.floor(height * 0.6);
    pipeline = image
      .rotate()
      .extract({ left: 0, top, width, height: height - top })
      .resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" });
  } else if (mode === "deskew") {
    const angle = Number(extra);
    if (!Number.isFinite(angle) || Math.abs(angle) > 20) throw new Error("Image angle");
    pipeline = image.rotate(angle, { background: "white" }).flatten({ background: "white" }).greyscale();
  } else if (mode === "vision-safe") {
    pipeline = image
      .rotate()
      .resize({ width: 960, height: 960, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" });
  } else {
    if (!["0", "90", "180", "270"].includes(mode)) throw new Error("Image rotation");
    pipeline = image
      .rotate(mode === "0" ? undefined : Number(mode))
      .resize({
        width: small ? 1600 : 2000,
        height: small ? 1600 : 2000,
        fit: "inside",
        withoutEnlargement: !small,
      })
      .flatten({ background: "white" })
      .greyscale()
      .normalise()
      .sharpen({ sigma: 0.6 });
  }
  if (extra === "true") pipeline = pipeline.threshold(150);
  const info = await pipeline
    .timeout({ seconds: Math.max(1, Math.min(4, seconds)) })
    .png({ compressionLevel: 1 })
    .toFile(output);
  if (info.size > maxOutputBytes) {
    await unlink(output).catch(() => {});
    throw new Error("Image output size limit");
  }
  return info;
}

/** Check sharp/libvips availability without loading libvips into the main Next.js process. */
export async function checkOcrPreprocessing(options: OcrImageWorkerOptions = {}): Promise<boolean> {
  const isolate = isIsolationEnabled(options.isolate);
  const allowFallback = isFallbackAllowed(options.allowFallback);
  if (isolate) {
    try {
      const { result } = await runSharpWorkerJson<{ ready: boolean }>(["--check"], {
        workerScriptPath: options.workerScriptPath,
        timeoutMs: options.timeoutMs ?? 5_000,
        maxInputBytes: getMaxInputBytes(options.maxInputBytes),
        maxOutputBytes: getMaxOutputBytes(options.maxOutputBytes),
        maxConcurrency: getMaxConcurrency(options.maxConcurrency),
      });
      return !!result.ready;
    } catch (error) {
      if (!(error instanceof WorkerSpawnFallbackError) || !allowFallback) {
        return false;
      }
      logMemorySnapshot("ocr_sharp_fallback", {
        meta: { operation: "check_preprocessing", isolated: false, fallbackUsed: true, reason: "worker_spawn_failed" },
      });
    }
  }
  try {
    const sharp = await loadSharpInProcess();
    return !!sharp.versions?.vips;
  } catch {
    return false;
  }
}

/** Tilt of the printed rows in degrees, measured on a small copy in an isolated child process. */
export async function measureTilt(
  input: string,
  limit = 14,
  options: OcrImageWorkerOptions = {},
): Promise<number> {
  const maxInputBytes = getMaxInputBytes(options.maxInputBytes);
  const maxOutputBytes = getMaxOutputBytes(options.maxOutputBytes);
  const inputBytes = await assertInputFileWithinLimit(input, maxInputBytes);
  const isolate = isIsolationEnabled(options.isolate);
  const allowFallback = isFallbackAllowed(options.allowFallback);

  return measureMemoryOperation(
    "ocr_measure_tilt",
    {
      isolated: isolate,
      inputBytes,
      activeWorkers,
      queuedWorkers: waitQueue.length,
    },
    async () => {
      if (isolate) {
        try {
          const { result } = await runSharpWorkerJson<{ tilt: number }>(
            ["--measure-tilt", input, String(limit)],
            {
              workerScriptPath: options.workerScriptPath,
              timeoutMs: getWorkerTimeoutMs(3, options.timeoutMs),
              maxInputBytes,
              maxOutputBytes,
              maxConcurrency: getMaxConcurrency(options.maxConcurrency),
            },
          );
          return typeof result.tilt === "number" && Number.isFinite(result.tilt) ? result.tilt : 0;
        } catch (error) {
          if (!(error instanceof WorkerSpawnFallbackError) || !allowFallback) {
            throw error;
          }
          logMemorySnapshot("ocr_sharp_fallback", {
            meta: { operation: "measure_tilt", isolated: false, fallbackUsed: true, reason: "worker_spawn_failed" },
          });
        }
      }
      return measureTiltInProcess(input, limit);
    },
  );
}

/**
 * Bounded image preparation executed in an ephemeral Node child process so the OS
 * immediately reclaims native libvips allocations when each job exits.
 */
export async function prepareOcrImage(
  input: string,
  output: string,
  mode = "0",
  extra = "false",
  seconds = 4,
  options: OcrImageWorkerOptions = {},
): Promise<PreparedOcrImageInfo> {
  const maxInputBytes = getMaxInputBytes(options.maxInputBytes);
  const maxOutputBytes = getMaxOutputBytes(options.maxOutputBytes);
  const inputBytes = await assertInputFileWithinLimit(input, maxInputBytes);
  const isolate = isIsolationEnabled(options.isolate);
  const allowFallback = isFallbackAllowed(options.allowFallback);

  return measureMemoryOperation(
    "ocr_prepare_image",
    {
      mode,
      isolated: isolate,
      inputBytes,
      activeWorkers,
      queuedWorkers: waitQueue.length,
    },
    async () => {
      if (isolate) {
        try {
          const { result } = await runSharpWorkerJson<PreparedOcrImageInfo>(
            ["--prepare", input, output, mode, extra, String(seconds)],
            {
              workerScriptPath: options.workerScriptPath,
              timeoutMs: getWorkerTimeoutMs(seconds, options.timeoutMs),
              maxInputBytes,
              maxOutputBytes,
              maxConcurrency: getMaxConcurrency(options.maxConcurrency),
            },
          );
          return result;
        } catch (error) {
          if (!(error instanceof WorkerSpawnFallbackError) || !allowFallback) {
            throw error;
          }
          logMemorySnapshot("ocr_sharp_fallback", {
            meta: { operation: "prepare_image", mode, isolated: false, fallbackUsed: true, reason: "worker_spawn_failed" },
          });
        }
      }
      return prepareOcrImageInProcess(input, output, mode, extra, seconds, maxOutputBytes);
    },
    {
      extractResultMeta: (info) => ({ outputBytes: info.size }),
    },
  );
}
