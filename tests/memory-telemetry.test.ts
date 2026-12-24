import test from "node:test";
import assert from "node:assert/strict";
import {
  captureMemorySnapshot,
  computeMemoryDelta,
  DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS,
  formatMemoryTelemetryEvent,
  getMemoryTelemetryIntervalMs,
  isMemoryTelemetryEnabled,
  measureMemoryOperation,
  sanitizeMemoryMeta,
  startPeriodicMemoryTelemetry,
} from "../lib/server/memory-telemetry";
import {
  startPeriodicMemoryTelemetry as startWorkerPeriodicMemoryTelemetry,
  isMemoryTelemetryEnabled as isWorkerTelemetryEnabled,
} from "../scripts/memory-telemetry.mjs";

test("captureMemorySnapshot et computeMemoryDelta calculent octets et MiB", () => {
  const before = captureMemorySnapshot({
    rss: 100 * 1024 * 1024,
    heapUsed: 40 * 1024 * 1024,
    heapTotal: 60 * 1024 * 1024,
    external: 10 * 1024 * 1024,
    arrayBuffers: 2 * 1024 * 1024,
  });
  const after = captureMemorySnapshot({
    rss: 112 * 1024 * 1024,
    heapUsed: 42 * 1024 * 1024,
    heapTotal: 64 * 1024 * 1024,
    external: 15 * 1024 * 1024,
    arrayBuffers: 3 * 1024 * 1024,
  });
  assert.equal(before.rssMiB, 100);
  assert.equal(before.heapUsedMiB, 40);
  const delta = computeMemoryDelta(before, after);
  assert.equal(delta.rssDeltaMiB, 12);
  assert.equal(delta.heapUsedDeltaMiB, 2);
  assert.equal(delta.externalDeltaMiB, 5);
  assert.equal(delta.arrayBuffersDeltaMiB, 1);
});

test("télémétrie zéro PII : filtre strictement toute donnée sensible ou non autorisée", () => {
  const clean = sanitizeMemoryMeta({
    operation: "ocr_prepare_image",
    mode: "vision-safe",
    isolated: true,
    inputBytes: 12345,
    // Forbidden PII fields that must be stripped
    filename: "carte-grise-AB-123-CD.jpg",
    plate: "AB-123-CD",
    vin: "VF1AB000123456789",
    phone: "+33612345678",
    userId: "usr_secret_123",
    email: "client@example.com",
    text: "JEAN DUPONT 12 RUE DE LA PAIX",
  });

  assert.deepEqual(clean, {
    operation: "ocr_prepare_image",
    mode: "vision-safe",
    isolated: true,
    inputBytes: 12345,
  });

  const payload = formatMemoryTelemetryEvent("memory_operation_end", {
    processName: "next-server",
    meta: {
      operation: "ocr_extract_document",
      plate: "AB-123-CD",
      vin: "VF1AB000123456789",
      phone: "+33612345678",
    },
  });
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes("AB-123-CD"), false);
  assert.equal(serialized.includes("VF1AB000123456789"), false);
  assert.equal(serialized.includes("+33612345678"), false);
});

test("variables d'environnement MEMORY_TELEMETRY_ENABLED et MEMORY_TELEMETRY_INTERVAL_MS", () => {
  assert.equal(isMemoryTelemetryEnabled({}), true);
  assert.equal(isMemoryTelemetryEnabled({ MEMORY_TELEMETRY_ENABLED: "true" }), true);
  assert.equal(isMemoryTelemetryEnabled({ MEMORY_TELEMETRY_ENABLED: "1" }), true);
  assert.equal(isMemoryTelemetryEnabled({ MEMORY_TELEMETRY_ENABLED: "false" }), false);
  assert.equal(isMemoryTelemetryEnabled({ MEMORY_TELEMETRY_ENABLED: "0" }), false);
  assert.equal(isWorkerTelemetryEnabled({ MEMORY_TELEMETRY_ENABLED: "false" }), false);

  assert.equal(getMemoryTelemetryIntervalMs({}), DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS);
  assert.equal(getMemoryTelemetryIntervalMs({ MEMORY_TELEMETRY_INTERVAL_MS: "invalid" }), DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS);
  assert.equal(getMemoryTelemetryIntervalMs({ MEMORY_TELEMETRY_INTERVAL_MS: "60000" }), 60_000);
  assert.equal(getMemoryTelemetryIntervalMs({ MEMORY_TELEMETRY_INTERVAL_MS: "50" }), 1_000);
});

test("measureMemoryOperation journalise début/fin avec deltas et respecte la désactivation", async () => {
  const logs: string[] = [];
  const res = await measureMemoryOperation(
    "ocr_prepare_image",
    { mode: "0", isolated: true },
    async () => ({ size: 4096 }),
    {
      env: { MEMORY_TELEMETRY_ENABLED: "true" },
      logger: (line) => logs.push(line),
      extractResultMeta: (r) => ({ outputBytes: r.size }),
    },
  );
  assert.equal(res.size, 4096);
  assert.equal(logs.length, 2);
  const startEvent = JSON.parse(logs[0]);
  const endEvent = JSON.parse(logs[1]);
  assert.equal(startEvent.event, "memory_operation_start");
  assert.equal(endEvent.event, "memory_operation_end");
  assert.equal(endEvent.meta.status, "ok");
  assert.equal(endEvent.meta.outputBytes, 4096);
  assert.equal(typeof endEvent.delta.rssDeltaMiB, "number");

  // Disabled via env var -> zero logs
  const disabledLogs: string[] = [];
  await measureMemoryOperation(
    "ocr_prepare_image",
    { mode: "0" },
    async () => "ok",
    {
      env: { MEMORY_TELEMETRY_ENABLED: "false" },
      logger: (line) => disabledLogs.push(line),
    },
  );
  assert.equal(disabledLogs.length, 0);
});

test("startPeriodicMemoryTelemetry (Next et notification-worker) démarre et s'arrête proprement", async () => {
  const nextLogs: string[] = [];
  const nextHandle = startPeriodicMemoryTelemetry({
    processName: "next-server",
    intervalMs: 50,
    env: { MEMORY_TELEMETRY_ENABLED: "true" },
    logger: (line) => nextLogs.push(line),
    logImmediate: true,
  });
  assert.equal(nextHandle.active, true);
  await new Promise((r) => setTimeout(r, 80));
  nextHandle.stop();
  assert.equal(nextHandle.active, false);
  assert.ok(nextLogs.length >= 2);
  assert.equal(JSON.parse(nextLogs[0]).event, "memory_telemetry_startup");
  assert.equal(JSON.parse(nextLogs[1]).event, "memory_telemetry_periodic");

  const workerLogs: string[] = [];
  const workerHandle = startWorkerPeriodicMemoryTelemetry({
    processName: "notification-worker",
    intervalMs: 50,
    env: { MEMORY_TELEMETRY_ENABLED: "true" },
    logger: (line) => workerLogs.push(line),
    logImmediate: true,
  });
  assert.equal(workerHandle.active, true);
  await new Promise((r) => setTimeout(r, 80));
  workerHandle.stop();
  assert.equal(workerHandle.active, false);
  assert.ok(workerLogs.length >= 2);
  assert.equal(JSON.parse(workerLogs[0]).process, "notification-worker");
});
