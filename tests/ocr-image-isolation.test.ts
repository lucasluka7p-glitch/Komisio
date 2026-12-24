import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  checkOcrPreprocessing,
  getOcrImageWorkerStats,
  measureTilt,
  prepareOcrImage,
  resolveSharpWorkerScript,
} from "../lib/server/ocr-image";

/** Build a valid RGB PNG buffer in pure JS (no sharp import in main process). */
function createTestPng(width: number, height: number): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const typeBuf = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter none
    const darkRow = y >= 40 && y <= 55;
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3;
      const val = darkRow && x >= 20 && x <= width - 20 ? 30 : 245;
      raw[px] = val;
      raw[px + 1] = val;
      raw[px + 2] = val;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("ocr-image et document-ocr n'importent pas sharp au top-level", async () => {
  const [ocrImageSrc, documentOcrSrc] = await Promise.all([
    readFile(join(process.cwd(), "lib", "server", "ocr-image.ts"), "utf8"),
    readFile(join(process.cwd(), "lib", "server", "document-ocr.ts"), "utf8"),
  ]);
  assert.equal(/^s*imports+sharp/m.test(ocrImageSrc), false);
  assert.equal(/imports*(s*['"]sharp['"]s*)/.test(documentOcrSrc), false);
  assert.ok(resolveSharpWorkerScript(), "Le script worker scripts/prepare-ocr-image.mjs doit être résolu");
});

test("worker enfant sharp : checkOcrPreprocessing, prepareOcrImage et measureTilt avec vrai PNG", async () => {
  const prevTelemetry = process.env.MEMORY_TELEMETRY_ENABLED;
  process.env.MEMORY_TELEMETRY_ENABLED = "false";
  const dir = await mkdtemp(join(tmpdir(), "komisio-sharp-test-"));
  try {
    assert.equal(await checkOcrPreprocessing({ isolate: true, allowFallback: false }), true);

    const inputPath = join(dir, "sample.png");
    await writeFile(inputPath, createTestPng(320, 200));

    const out0 = join(dir, "out-0.png");
    const info0 = await prepareOcrImage(inputPath, out0, "0", "false", 4, { isolate: true, allowFallback: false });
    assert.equal(info0.format, "png");
    assert.ok(info0.width > 0 && info0.height > 0);
    const outStat = await stat(out0);
    assert.ok(outStat.size > 0);
    const magic = (await readFile(out0)).subarray(0, 8);
    assert.deepEqual([...magic], [137, 80, 78, 71, 13, 10, 26, 10]);

    const outVisionSafe = join(dir, "out-vision-safe.png");
    const infoSafe = await prepareOcrImage(inputPath, outVisionSafe, "vision-safe", "false", 4, { isolate: true, allowFallback: false });
    assert.equal(infoSafe.width, 320);
    assert.equal(infoSafe.height, 200);

    const outLighting = join(dir, "out-lighting.png");
    const infoLight = await prepareOcrImage(inputPath, outLighting, "lighting", "false", 4, { isolate: true, allowFallback: false });
    assert.ok(infoLight.width > 0 && infoLight.height > 0);

    const outRegion = join(dir, "out-region.png");
    const infoRegion = await prepareOcrImage(inputPath, outRegion, "vision-region", JSON.stringify([0.1, 0.1, 0.5, 0.5]), 4, { isolate: true, allowFallback: false });
    assert.equal(infoRegion.width, 160);
    assert.equal(infoRegion.height, 100);

    const outTail = join(dir, "out-tail.png");
    const infoTail = await prepareOcrImage(inputPath, outTail, "vision-registration-tail", "false", 4, { isolate: true, allowFallback: false });
    assert.equal(infoTail.width, 320);
    assert.equal(infoTail.height, 80);

    const outDeskew = join(dir, "out-deskew.png");
    const infoDeskew = await prepareOcrImage(inputPath, outDeskew, "deskew", "2.5", 4, { isolate: true, allowFallback: false });
    assert.ok(infoDeskew.width >= 320);

    const tilt = await measureTilt(inputPath, 14, { isolate: true, allowFallback: false });
    assert.equal(typeof tilt, "number");
    assert.ok(Number.isFinite(tilt));

    const stats = getOcrImageWorkerStats();
    assert.equal(stats.activeWorkers, 0);
    assert.equal(stats.queuedWorkers, 0);
  } finally {
    process.env.MEMORY_TELEMETRY_ENABLED = prevTelemetry;
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrence bornée : maxConcurrency=1 sérialise les workers enfants sans chevauchement", async () => {
  const prevTelemetry = process.env.MEMORY_TELEMETRY_ENABLED;
  process.env.MEMORY_TELEMETRY_ENABLED = "false";
  const dir = await mkdtemp(join(tmpdir(), "komisio-sharp-conc-"));
  try {
    const inputPath = join(dir, "sample.png");
    await writeFile(inputPath, createTestPng(64, 64));

    const logFile = join(dir, "events.log");
    const fakeWorker = join(dir, "slow-worker.mjs");
    await writeFile(
      fakeWorker,
      [
        "import { appendFileSync } from 'node:fs';",
        "const id = process.argv[4];",
        `appendFileSync(${JSON.stringify(logFile)}, 'start:' + id + '\\n');`,
        "setTimeout(() => {",
        `  appendFileSync(${JSON.stringify(logFile)}, 'end:' + id + '\\n');`,
        "  console.log(JSON.stringify({ format: 'png', width: 64, height: 64, channels: 1, premultiplied: false, size: 128 }));",
        "}, 120);",
      ].join("\n"),
    );

    const [a, b, c] = await Promise.all([
      prepareOcrImage(inputPath, join(dir, "1.png"), "0", "false", 4, { isolate: true, allowFallback: false, workerScriptPath: fakeWorker, maxConcurrency: 1 }),
      prepareOcrImage(inputPath, join(dir, "2.png"), "0", "false", 4, { isolate: true, allowFallback: false, workerScriptPath: fakeWorker, maxConcurrency: 1 }),
      prepareOcrImage(inputPath, join(dir, "3.png"), "0", "false", 4, { isolate: true, allowFallback: false, workerScriptPath: fakeWorker, maxConcurrency: 1 }),
    ]);
    assert.equal(a.width, 64);
    assert.equal(b.width, 64);
    assert.equal(c.width, 64);

    const lines = (await readFile(logFile, "utf8")).trim().split(/\r?\n/);
    assert.equal(lines.length, 6);
    // Strict alternation start/end proves concurrency never exceeded 1
    for (let i = 0; i < lines.length; i += 2) {
      assert.ok(lines[i].startsWith("start:"), `Expected start at ${i}, got ${lines[i]}`);
      assert.ok(lines[i + 1].startsWith("end:"), `Expected end at ${i + 1}, got ${lines[i + 1]}`);
      assert.equal(lines[i].slice(6), lines[i + 1].slice(4));
    }
    assert.equal(getOcrImageWorkerStats().activeWorkers, 0);
  } finally {
    process.env.MEMORY_TELEMETRY_ENABLED = prevTelemetry;
    await rm(dir, { recursive: true, force: true });
  }
});

test("gestion des erreurs : timeout, crash worker, entrée invalide et limite de taille", async () => {
  const prevTelemetry = process.env.MEMORY_TELEMETRY_ENABLED;
  process.env.MEMORY_TELEMETRY_ENABLED = "false";
  const dir = await mkdtemp(join(tmpdir(), "komisio-sharp-err-"));
  try {
    const inputPath = join(dir, "sample.png");
    await writeFile(inputPath, createTestPng(64, 64));

    // 1. Timeout on hanging worker (must NOT silently fall back)
    const hangWorker = join(dir, "hang-worker.mjs");
    await writeFile(hangWorker, "setInterval(() => {}, 1000);\n");
    await assert.rejects(
      () => prepareOcrImage(inputPath, join(dir, "out-hang.png"), "0", "false", 4, {
        isolate: true,
        allowFallback: true,
        workerScriptPath: hangWorker,
        timeoutMs: 250,
      }),
      /Image worker timeout/,
    );

    // 2. Non-zero exit / crash worker (must NOT silently fall back)
    const crashWorker = join(dir, "crash-worker.mjs");
    await writeFile(crashWorker, "process.exit(3);\n");
    await assert.rejects(
      () => prepareOcrImage(inputPath, join(dir, "out-crash.png"), "0", "false", 4, {
        isolate: true,
        allowFallback: true,
        workerScriptPath: crashWorker,
      }),
      /Image worker exited with code 3/,
    );

    // 3. Corrupt image file rejected by real worker
    const corruptPath = join(dir, "corrupt.png");
    await writeFile(corruptPath, Buffer.from("not-a-valid-png-payload"));
    await assert.rejects(
      () => prepareOcrImage(corruptPath, join(dir, "out-corrupt.png"), "0", "false", 4, {
        isolate: true,
        allowFallback: false,
      }),
      /Image worker exited/,
    );

    // 4. Input size limit guardrail
    await assert.rejects(
      () => prepareOcrImage(inputPath, join(dir, "out-limit.png"), "0", "false", 4, {
        isolate: true,
        allowFallback: false,
        maxInputBytes: 10,
      }),
      /Image input size limit/,
    );

    assert.equal(getOcrImageWorkerStats().activeWorkers, 0);
  } finally {
    process.env.MEMORY_TELEMETRY_ENABLED = prevTelemetry;
    await rm(dir, { recursive: true, force: true });
  }
});

test("fallback propre lorsque le script worker est introuvable", async () => {
  const prevTelemetry = process.env.MEMORY_TELEMETRY_ENABLED;
  process.env.MEMORY_TELEMETRY_ENABLED = "false";
  const dir = await mkdtemp(join(tmpdir(), "komisio-sharp-fallback-"));
  try {
    const inputPath = join(dir, "sample.png");
    await writeFile(inputPath, createTestPng(80, 60));
    const missingScript = join(dir, "does-not-exist.mjs");

    // Fallback disabled -> rejects
    await assert.rejects(
      () => prepareOcrImage(inputPath, join(dir, "out-no-fb.png"), "0", "false", 4, {
        isolate: true,
        allowFallback: false,
        workerScriptPath: missingScript,
      }),
      /Sharp worker script not found/,
    );

    // Fallback enabled -> succeeds cleanly in-process
    const outFb = join(dir, "out-fb.png");
    const info = await prepareOcrImage(inputPath, outFb, "vision-safe", "false", 4, {
      isolate: true,
      allowFallback: true,
      workerScriptPath: missingScript,
    });
    assert.equal(info.width, 80);
    assert.equal(info.height, 60);
  } finally {
    process.env.MEMORY_TELEMETRY_ENABLED = prevTelemetry;
    await rm(dir, { recursive: true, force: true });
  }
});
