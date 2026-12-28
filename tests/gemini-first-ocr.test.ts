import assert from "node:assert/strict";
import test, { before, beforeEach, after } from "node:test";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { syncBuiltinESMExports, createRequire } from "node:module";
import { mrzCheckDigit } from "../lib/document-mrz";

function png(width = 1600, height = 1000): Buffer {
  // Header is sufficient: image decoding and all OCR engines are mocked.
  const b = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b[24] = 8; b[25] = 2;
  return b;
}
const IMAGE = png();
const PDF = Buffer.from("%PDF-1.4\nsynthetic test document\n");

const registration = {
  documentType: "registration",
  detectedDocumentKind: "registration_certificate",
  registration: "AB-123-CD",
  vin: "VF1TEST0000000001",
  formulaNumber: "2024AB12345",
  holderIdentity: "MME EXEMPLE CLAIRE",
  holderPersonType: "PHYSIQUE",
  holderAddress: "12 RUE DES LILAS 75002 PARIS",
  firstRegistration: "2020-05-14",
  certificateIssueDate: "2024-02-10",
};
const identity = {
  documentType: "identity",
  detectedDocumentKind: "buyer_identity",
  lastName: "EXEMPLE",
  firstName: "LUCAS",
  birthDate: "1990-04-12",
  birthPlace: "PARIS14EARRONDISSEMENT",
  sex: "M",
};
const sale = {
  documentType: "sale",
  detectedDocumentKind: "sale_certificate",
  registration: "AB-123-CD",
  vin: "VF1TEST0000000001",
  saleDate: "2026-03-02",
  saleBuyerFullName: "EXEMPLE LUCAS",
  buyerLastName: "EXEMPLE",
  buyerFirstName: "LUCAS",
  sellerIdentity: "CAMPING SOLEIL DES PINS",
  sellerPersonType: "MORALE",
  sellerSiret: "12345678900012",
};

const localRegistration = [
  "CERTIFICAT D IMMATRICULATION",
  "A. AB-123-CD",
  "C.1 MME EXEMPLE CLAIRE",
  "C.3 12 RUE DES LILAS 75002 PARIS",
  "E. VF1TEST0000000001",
  "NUMERO DE FORMULE : 2024AB12345",
].join("\n");

function vehicleMrz(plate = "AB123CD", vin = "VF1TEST0000000001") {
  const date = "230115";
  return "CRFRA" + plate + mrzCheckDigit(plate) + vin + mrzCheckDigit(vin) + date + mrzCheckDigit(date) + "X<<<<";
}
function identityMrz() {
  const doc = "12AB34567";
  const line1 = ("IDFRA" + doc + mrzCheckDigit(doc)).padEnd(30, "<");
  const birth = "900412", exp = "320412";
  const base = birth + mrzCheckDigit(birth) + "M" + exp + mrzCheckDigit(exp) + "FRA" + "<".repeat(11);
  const line2 = base + mrzCheckDigit(line1.slice(5) + base.slice(0, 7) + base.slice(8, 15) + base.slice(18, 29));
  return [line1, line2, "EXEMPLE<<LUCAS".padEnd(30, "<")];
}

let events: string[] = [];
let logs: Record<string, unknown>[] = [];
let requests: { mimeType: string; prompt: string; properties: Record<string, unknown> }[] = [];
let localText = localRegistration;
let localConfidence = 95;
let pdfText = "";
let responder: (init?: RequestInit) => Promise<Response>;
let extractDocument: typeof import("../lib/server/document-ocr").extractDocument;
let ai: typeof import("../lib/server/vision-ai-fallback");

const require = createRequire(import.meta.url);
const cp = require("node:child_process") as typeof childProcess;
const originalExec = cp.execFile;
const originalFetch = globalThis.fetch;
const originalInfo = console.info;
const originalWarn = console.warn;
const envKeys = [
  "OCR_VISION_AI_ENABLED", "OCR_VISION_AI_MODE", "OCR_VISION_AI_API_KEY", "OCR_VISION_AI_PROVIDER",
  "OCR_VISION_AI_MAX_CALLS_PER_DRAFT", "OCR_VISION_AI_TIMEOUT_MS", "OCR_VISION_AI_MODEL",
  "OCR_VISION_AI_VERTEX_PROJECT_ID", "OCR_VISION_AI_VERTEX_SERVICE_ACCOUNT_JSON", "OCR_VISION_AI_VERTEX_ACCESS_TOKEN",
  "WHATSAPP_OCR_ENABLED",
  "WHATSAPP_ENABLED", "WHATSAPP_BRIDGE_SECRET", "WHATSAPP_BRIDGE_URL", "MEMORY_TELEMETRY_ENABLED",
  "KOMISIO_VISION_LOCAL_PYTHON",
];
const savedEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));

function response(payload: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }), {
    status, headers: { "content-type": "application/json" },
  });
}
function reply(payload: Record<string, unknown>) {
  responder = async () => response(payload);
}
const count = (name: string) => events.filter(e => e === name).length;
const localCalls = () => count("rapidocr") + count("tesseract") + count("render");
const visionLogs = () => logs.filter(l => l.event === "whatsapp_ocr_vision_ai_fallback");

before(async () => {
  const mocked = ((command: string, args: string[], _options: unknown, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    const index = args.indexOf("--");
    const cmd = index >= 0 ? args[index + 1] : command;
    const rest = index >= 0 ? args.slice(index + 2) : args;
    let output = "";
    let error: Error | null = null;
    if (cmd === "tesseract" && rest[0] === "--list-langs") {
      output = "List of available languages (2):\nfra\neng\n";
    } else if (["pdfinfo", "pdftotext", "pdftoppm"].includes(cmd) && rest[0] === "-v") {
      output = "mock";
    } else if (cmd === "pdfinfo") {
      events.push("pdfinfo");
      output = "Pages: 1\n";
    } else if (cmd === "pdftotext") {
      events.push("pdftotext");
      output = pdfText;
    } else if (cmd === "pdftoppm") {
      events.push("render");
      writeFileSync(rest[rest.length - 1] + ".png", IMAGE);
    } else if (cmd === "tesseract") {
      events.push("tesseract");
      const rows = ["level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext"];
      localText.split("\n").forEach((line, i) => {
        line.split(/\s+/).forEach((word, j) => {
          if (word) rows.push(["5", "1", "1", "1", String(i + 1), String(j + 1), String(20 + j * 100), String(30 + i * 60), "90", "25", String(localConfidence), word].join("\t"));
        });
      });
      output = rest.includes("osd") ? "" : rows.join("\n");
    } else {
      // Disable image preprocessing so tests never decode the synthetic header.
      error = new Error("mock preprocessing disabled");
    }
    queueMicrotask(() => callback(error, output, ""));
    return new EventEmitter();
  }) as unknown as typeof childProcess.execFile;
  cp.execFile = mocked;
  syncBuiltinESMExports();

  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("http://localhost:9999/capabilities")) return new Response(JSON.stringify({ vision: true }));
    if (url.startsWith("http://localhost:9999/ocr")) {
      events.push("rapidocr");
      const lines = localText.split("\n").filter(Boolean).map((text, i) => ({
        text, confidence: localConfidence,
        box: [[20, 30 + i * 60], [1400, 30 + i * 60], [1400, 60 + i * 60], [20, 60 + i * 60]],
      }));
      return new Response(JSON.stringify({ lines }));
    }
    if (url.includes(":generateContent")) {
      events.push("gemini");
      const body = JSON.parse(String(init?.body));
      requests.push({
        mimeType: body.contents[0].parts[1].inlineData.mimeType,
        prompt: body.contents[0].parts[0].text,
        properties: body.generationConfig.responseSchema.properties,
      });
      return responder(init);
    }
    throw new Error("Unexpected network request in synthetic test");
  };
  const capture = (...args: unknown[]) => {
    if (typeof args[0] === "string") {
      try { logs.push(JSON.parse(args[0])); } catch { /* ignore non-JSON output */ }
    }
  };
  console.info = capture;
  console.warn = capture;
  ({ extractDocument } = await import("../lib/server/document-ocr"));
  ai = await import("../lib/server/vision-ai-fallback");
});

beforeEach(() => {
  for (const key of envKeys) delete process.env[key];
  Object.assign(process.env, {
    OCR_VISION_AI_ENABLED: "true",
    OCR_VISION_AI_MODE: "always",
    OCR_VISION_AI_API_KEY: "synthetic-test-key",
    WHATSAPP_OCR_ENABLED: "true",
    WHATSAPP_ENABLED: "true",
    WHATSAPP_BRIDGE_SECRET: "synthetic-bridge-secret-0123456789abcdef",
    WHATSAPP_BRIDGE_URL: "http://localhost:9999",
    MEMORY_TELEMETRY_ENABLED: "false",
  });
  ai.resetVisionAiStateForTests();
  events = []; logs = []; requests = [];
  localText = localRegistration;
  localConfidence = 95;
  pdfText = "";
  reply(registration);
});

after(() => {
  cp.execFile = originalExec;
  syncBuiltinESMExports();
  globalThis.fetch = originalFetch;
  console.info = originalInfo;
  console.warn = originalWarn;
  for (const key of envKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

for (const [name, payload, type] of [
  ["carte grise", registration, "registration"],
  ["CNI", identity, "identity"],
  ["cession", sale, "sale"],
] as const) {
  test("gemini-first: " + name + " is read first and skips local OCR", async () => {
    reply(payload);
    const result = await extractDocument(IMAGE, "image/png", "synthetic.png", { identityRole: "buyer_identity", draftId: "draft-success" });
    assert.deepEqual(events, ["gemini"]);
    assert.equal(localCalls(), 0);
    assert.equal(result.completed, true);
    assert.equal(result.engine, "vision-ai-fallback");
    assert.equal(result.documentType, type);
    assert.equal(result.documents[0].documentType, type);
    assert.ok(Object.keys(result.fields).length >= 3);
    assert.ok(requests[0].properties.detectedDocumentKind);
    assert.equal(ai.getDraftVisionAiCallCount("draft-success"), 1);
    assert.equal(visionLogs().length, 1);
    assert.equal(visionLogs()[0].strategy, "gemini_first");
    assert.equal(visionLogs()[0].localOcrSkipped, true);
    assert.equal(visionLogs()[0].localOcrFallbackReason, null);
    if (type === "registration") {
      assert.equal(result.fields.registration, "AB-123-CD");
      assert.equal(result.providerFields?.holderPersonType, "PHYSIQUE");
    } else if (type === "identity") {
      assert.equal(result.fields.buyerBirthPlace, "Paris 14e Arrondissement");
    } else {
      assert.equal(result.fields.holderIdentity, "CAMPING SOLEIL DES PINS");
      assert.equal(result.providerFields?.holderPersonType, "MORALE");
      assert.equal(result.providerFields?.holderSiret, "12345678900012");
    }
  });
}

for (const failure of ["timeout", "http500", "malformed", "network"] as const) {
  test("gemini-first: " + failure + " falls back to RapidOCR without a second Gemini call", async () => {
    process.env.OCR_VISION_AI_TIMEOUT_MS = "1000";
    responder = async init => {
      if (failure === "http500") return new Response("error", { status: 500 });
      if (failure === "malformed") return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{invalid" }] } }] }));
      if (failure === "network") throw new Error("synthetic network failure");
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    };
    const result = await extractDocument(IMAGE, "image/png", undefined, { draftId: "draft-failure" });
    assert.equal(events[0], "gemini");
    assert.equal(count("gemini"), 1);
    assert.ok(count("rapidocr") >= 1);
    assert.equal(result.fields.registration, "AB-123-CD");
    assert.equal(result.fields.vin, "VF1TEST0000000001");
    assert.equal(result.engine, "hybrid-local");
    assert.equal(visionLogs().length, 1);
    assert.equal(visionLogs()[0].localOcrSkipped, false);
    assert.equal(visionLogs()[0].localOcrFallbackReason, failure === "timeout" ? "timeout" : "error");
  });
}

test("gemini-first: empty or entirely invalid Gemini result falls back to local OCR", async () => {
  for (const payload of [
    {},
    { documentType: "other", detectedDocumentKind: "unknown" },
    { documentType: "registration", registration: "INVALID", vin: "SHORT", holderIdentity: "X" },
  ]) {
    events = []; logs = [];
    reply(payload);
    const result = await extractDocument(IMAGE, "image/png");
    assert.equal(events[0], "gemini");
    assert.equal(count("gemini"), 1);
    assert.ok(count("rapidocr") >= 1);
    assert.equal(result.fields.registration, "AB-123-CD");
    assert.equal(visionLogs()[0].localOcrFallbackReason, "empty_result");
  }
});

test("gemini-first: partial result merges with local OCR and preserves checked MRZ", async () => {
  localText = localRegistration + "\n" + vehicleMrz();
  reply({ documentType: "registration", registration: "GH-321-JK", holderAddress: "8 RUE DES FLEURS 69003 LYON" });
  const result = await extractDocument(IMAGE, "image/png");
  assert.equal(count("gemini"), 1);
  assert.ok(count("rapidocr") >= 1);
  assert.equal(result.fields.registration, "AB-123-CD");
  assert.equal(result.fieldConfidence.registration, 99);
  assert.equal(result.fields.vin, "VF1TEST0000000001");
  assert.equal(visionLogs()[0].localOcrFallbackReason, "missing_critical_fields");

  events = [];
  localText = "CERTIFICAT D IMMATRICULATION\nA. AB-123-CD\nE. VF1TEST0000000001";
  reply({ documentType: "registration", holderIdentity: "CAMPING SOLEIL DES PINS", holderPersonType: "MORALE" });
  const merged = await extractDocument(IMAGE, "image/png");
  assert.equal(merged.fields.holderIdentity, "CAMPING SOLEIL DES PINS");
  assert.equal(merged.fields.registration, "AB-123-CD");
  assert.equal(merged.providerFields?.holderPersonType, "MORALE");
  assert.equal(count("gemini"), 1);
});

test("gemini-first: default cap of 10 sends the eleventh document directly to local OCR", async () => {
  for (let i = 0; i < 10; i++) {
    const result = await extractDocument(IMAGE, "image/png", undefined, { draftId: "draft-cap" });
    assert.equal(result.engine, "vision-ai-fallback");
  }
  assert.equal(count("gemini"), 10);
  assert.equal(localCalls(), 0);
  events = []; logs = [];
  const capped = await extractDocument(IMAGE, "image/png", undefined, { draftId: "draft-cap" });
  assert.equal(count("gemini"), 0);
  assert.ok(count("rapidocr") >= 1);
  assert.equal(capped.fields.registration, "AB-123-CD");
  assert.equal(visionLogs()[0].outcome, "skipped_cap");
  assert.equal(visionLogs()[0].strategy, "local_first");
  assert.equal(ai.getDraftVisionAiCallCount("draft-cap"), 10);

  events = [];
  process.env.OCR_VISION_AI_MAX_CALLS_PER_DRAFT = "2";
  await extractDocument(IMAGE, "image/png", undefined, { draftId: "draft-persisted", draftVisionAiCalls: 2 });
  assert.equal(count("gemini"), 0);
  assert.ok(count("rapidocr") >= 1);
});

test("gemini-first: fallback mode and disabled mode preserve local-first behavior", async () => {
  process.env.OCR_VISION_AI_MODE = "fallback";
  const complete = await extractDocument(IMAGE, "image/png");
  assert.equal(events[0], "rapidocr");
  assert.equal(count("gemini"), 0);
  assert.equal(complete.fields.registration, "AB-123-CD");

  events = []; logs = [];
  localText = "CERTIFICAT D IMMATRICULATION\nA. AB-123-CD";
  const partial = await extractDocument(IMAGE, "image/png");
  assert.equal(events[0], "rapidocr");
  assert.equal(events[events.length - 1], "gemini");
  assert.equal(count("gemini"), 1);
  assert.equal(partial.fieldConfidence.vin, 88);
  assert.equal(visionLogs()[0].strategy, "local_first");
  assert.equal(requests[0] && requests[requests.length - 1].properties.supplementaryLines, undefined);

  for (const setup of ["disabled", "missing_credentials", "local_only"] as const) {
    events = [];
    process.env.OCR_VISION_AI_MODE = "always";
    process.env.OCR_VISION_AI_ENABLED = setup === "disabled" ? "false" : "true";
    if (setup === "missing_credentials") delete process.env.OCR_VISION_AI_API_KEY;
    else process.env.OCR_VISION_AI_API_KEY = "synthetic-test-key";
    localText = localRegistration;
    const result = await extractDocument(IMAGE, "image/png", undefined, { localOnly: setup === "local_only" });
    assert.equal(count("gemini"), 0, setup);
    assert.ok(localCalls() > 0, setup);
    assert.equal(result.fields.registration, "AB-123-CD");
    if (setup === "local_only") assert.equal(count("rapidocr"), 0);
  }
});

test("gemini-first: text and scanned PDFs skip image OCR; scanned PDF failure falls back", async () => {
  pdfText = localRegistration;
  const textPdf = await extractDocument(PDF, "application/pdf");
  assert.deepEqual(events, ["pdfinfo", "pdftotext", "gemini"]);
  assert.equal(requests[0].mimeType, "application/pdf");
  assert.equal(textPdf.fields.registration, "AB-123-CD");
  assert.equal(textPdf.completed, true);

  events = [];
  responder = async () => new Response("error", { status: 500 });
  const nativeFallback = await extractDocument(PDF, "application/pdf");
  assert.deepEqual(events, ["pdfinfo", "pdftotext", "gemini"]);
  assert.equal(nativeFallback.fields.vin, "VF1TEST0000000001");

  events = [];
  pdfText = "";
  reply(sale);
  const scanned = await extractDocument(PDF, "application/pdf");
  assert.deepEqual(events, ["pdfinfo", "pdftotext", "gemini"]);
  assert.equal(scanned.documentType, "sale");
  assert.equal(scanned.pagesProcessed, 1);

  events = [];
  responder = async () => new Response("error", { status: 500 });
  const scannedFallback = await extractDocument(PDF, "application/pdf");
  assert.deepEqual(events.slice(0, 5), ["pdfinfo", "pdftotext", "gemini", "render", "rapidocr"]);
  assert.equal(count("gemini"), 1);
  assert.equal(scannedFallback.fields.registration, "AB-123-CD");
});

test("gemini-first: deterministic validation, person types, MRZ and technical data", async () => {
  reply({
    ...registration,
    holderIdentity: "CAMPING SOLEIL DES PINS",
    holderPersonType: "MORALE",
    holderSiret: "123",
    firstRegistration: "not-a-date",
    holderAddress: "X",
    supplementaryLines: ["D.1: EXEMPLE", "P.3: ES", "S.1: 5", "C.4.1: 2", vehicleMrz()],
  });
  const company = await extractDocument(IMAGE, "image/png");
  assert.equal(localCalls(), 0);
  assert.equal(company.providerFields?.holderPersonType, "MORALE");
  assert.equal(company.providerFields?.holderSiret, undefined);
  assert.equal(company.fields.firstRegistration, undefined);
  assert.equal(company.fields.holderAddress, undefined);
  assert.equal(company.providerFields?.marque, "EXEMPLE");
  assert.equal(company.providerFields?.oldCoHolderCount, "2");
  assert.equal(company.fieldConfidence.registration, 99);

  reply({ ...registration, registration: "BAD", vin: "INVALID", holderSiret: "12AB" });
  const invalid = await extractDocument(IMAGE, "image/png");
  assert.notEqual(invalid.fields.registration, "BAD");
  assert.notEqual(invalid.fields.vin, "INVALID");
  assert.equal(invalid.providerFields?.holderSiret, undefined);

  events = [];
  reply({ ...identity, birthDate: "1991-01-01", supplementaryLines: identityMrz() });
  const id = await extractDocument(IMAGE, "image/png", undefined, { identityRole: "buyer_identity" });
  assert.equal(localCalls(), 0);
  assert.equal(id.fields.buyerBirthDate, "1990-04-12");
  assert.equal(id.fieldConfidence.buyerBirthDate, 99);

  reply({ ...registration, registration: "1234 AB 75", formulaNumber: null });
  const fni = await extractDocument(IMAGE, "image/png");
  assert.equal(fni.engine, "vision-ai-fallback");
  assert.equal(fni.fields.formulaNumber, undefined);
  assert.equal(fni.providerFields?.certificateIssueDate, "2024-02-10");

  reply({ documentType: "other", detectedDocumentKind: "address_proof", address: "8 RUE DES LILAS 75014 PARIS" });
  const address = await extractDocument(IMAGE, "image/png", undefined, { sourceFieldKey: "supporting_document" });
  assert.equal(address.documentType, "address");
  assert.equal(address.fields.deliveryAddress, "8 RUE DES LILAS 75014 PARIS");

  const serialized = JSON.stringify(visionLogs());
  for (const secret of ["EXEMPLE", "LUCAS", "CLAIRE", "AB-123-CD", "VF1TEST", "LILAS", "CAMPING", "123456789", "synthetic-test-key", "CRFRA", "IDFRA"])
    assert.equal(serialized.includes(secret), false, secret);
  for (const log of visionLogs()) {
    assert.ok(log.strategy === "gemini_first" || log.strategy === "local_first");
    assert.equal(typeof log.localOcrSkipped, "boolean");
  }
});

test("gemini-first: specialized documents retain local classification", async () => {
  localText = [
    "CERTIFICAT PROVISOIRE D'IMMATRICULATION WW",
    "DATE DU CPI : 01/02/2026",
    "WW-123-AB",
    "VF1TEST0000000001",
  ].join("\n");
  reply({ ...registration, registration: "WW-123-AB", specialDocument: true });
  const result = await extractDocument(IMAGE, "image/png");
  assert.equal(count("gemini"), 1);
  assert.ok(count("rapidocr") >= 1);
  assert.equal(result.documentType, "provisional_registration");
  assert.equal(visionLogs()[0].localOcrFallbackReason, "special_document");
});

test("gemini-first: preliminary WhatsApp intake uses Gemini and keeps its original local fallback", async () => {
  const result = await extractDocument(IMAGE, "image/png", undefined, { localOnly: true, preliminaryGeminiFirst: true });
  assert.deepEqual(events, ["gemini"]);
  assert.equal(result.engine, "vision-ai-fallback");

  events = [];
  responder = async () => new Response("error", { status: 500 });
  const fallback = await extractDocument(IMAGE, "image/png", undefined, { localOnly: true, preliminaryGeminiFirst: true });
  assert.equal(count("gemini"), 1);
  assert.equal(count("rapidocr"), 0);
  assert.ok(count("tesseract") > 0);
  assert.equal(fallback.fields.registration, "AB-123-CD");
});

test("gemini-first: explicitly disabled document OCR never sends the document to Gemini", async () => {
  process.env.WHATSAPP_OCR_ENABLED = "false";
  await assert.rejects(extractDocument(IMAGE, "image/png"), /désactivée/);
  assert.deepEqual(events, []);
});

// --- Dossier #124 : retry Gemini sur erreur transitoire et pièce « spéciale » lue par Gemini ---

const sivSheet = {
  ...registration,
  fiscalPower: "6",
  specialDocument: true,
};

for (const status of [503, 429, 502, 504]) {
  test("gemini-first: transient http_" + status + " is retried with short backoff then succeeds without local OCR", async () => {
    const delays: number[] = [];
    ai.setVisionAiRetrySleepForTests(async ms => { delays.push(ms); });
    let calls = 0;
    responder = async () => (++calls === 1 ? new Response("unavailable", { status }) : response(registration));
    const result = await extractDocument(IMAGE, "image/png");
    assert.equal(count("gemini"), 2);
    assert.equal(localCalls(), 0);
    assert.deepEqual(delays, [500]);
    assert.equal(result.engine, "vision-ai-fallback");
    assert.equal(result.fields.vin, "VF1TEST0000000001");
    assert.equal(visionLogs()[0].outcome, "filled");
    assert.equal(visionLogs()[0].attempts, 2);
    assert.equal(visionLogs()[0].localOcrSkipped, true);
  });
}

test("gemini-first: transient network error is retried twice then succeeds", async () => {
  const delays: number[] = [];
  ai.setVisionAiRetrySleepForTests(async ms => { delays.push(ms); });
  let calls = 0;
  responder = async () => {
    calls++;
    if (calls <= 2) throw new TypeError("fetch failed");
    return response(registration);
  };
  const result = await extractDocument(IMAGE, "image/png");
  assert.equal(count("gemini"), 3);
  assert.equal(localCalls(), 0);
  assert.deepEqual(delays, [500, 1100]);
  assert.equal(result.fields.registration, "AB-123-CD");
});

test("gemini-first: short Retry-After is respected, long Retry-After falls back to the default backoff", async () => {
  const delays: number[] = [];
  ai.setVisionAiRetrySleepForTests(async ms => { delays.push(ms); });
  let calls = 0;
  responder = async () => (++calls === 1
    ? new Response("slow down", { status: 429, headers: { "retry-after": "1" } })
    : response(registration));
  await extractDocument(IMAGE, "image/png");
  assert.deepEqual(delays, [1000]);

  events = []; delays.length = 0; calls = 0;
  responder = async () => (++calls === 1
    ? new Response("slow down", { status: 503, headers: { "retry-after": "120" } })
    : response(registration));
  await extractDocument(IMAGE, "image/png");
  assert.equal(count("gemini"), 2);
  assert.deepEqual(delays, [500]);
});

for (const status of [400, 401, 403, 404, 422, 500]) {
  test("gemini-first: non-transient http_" + status + " is not retried and falls back to local OCR", async () => {
    const delays: number[] = [];
    ai.setVisionAiRetrySleepForTests(async ms => { delays.push(ms); });
    responder = async () => new Response("error", { status });
    const result = await extractDocument(IMAGE, "image/png");
    assert.equal(count("gemini"), 1);
    assert.deepEqual(delays, []);
    assert.ok(count("rapidocr") >= 1);
    assert.equal(result.fields.registration, "AB-123-CD");
    assert.equal(visionLogs()[0].errorCode, "http_" + status);
    assert.equal(visionLogs()[0].attempts, undefined);
  });
}

test("gemini-first: exhausted transient retries fall back cleanly to local OCR", async () => {
  const delays: number[] = [];
  ai.setVisionAiRetrySleepForTests(async ms => { delays.push(ms); });
  responder = async () => new Response("unavailable", { status: 503 });
  const result = await extractDocument(IMAGE, "image/png");
  assert.equal(count("gemini"), 3);
  assert.deepEqual(delays, [500, 1100]);
  assert.ok(count("rapidocr") >= 1);
  assert.equal(result.fields.registration, "AB-123-CD");
  assert.equal(result.fields.vin, "VF1TEST0000000001");
  assert.equal(visionLogs()[0].errorCode, "http_503");
  assert.equal(visionLogs()[0].attempts, 3);
  assert.equal(visionLogs()[0].localOcrFallbackReason, "error");
});

test("gemini-first: retries never exceed the overall Gemini time budget", async () => {
  process.env.OCR_VISION_AI_TIMEOUT_MS = "1500";
  const delays: number[] = [];
  ai.setVisionAiRetrySleepForTests(async ms => { delays.push(ms); });
  responder = async () => new Response("unavailable", { status: 503 });
  const result = await extractDocument(IMAGE, "image/png");
  assert.equal(count("gemini"), 1);
  assert.deepEqual(delays, []);
  assert.ok(count("rapidocr") >= 1);
  assert.equal(result.fields.vin, "VF1TEST0000000001");
});

test("gemini-first: SIV sheet flagged specialDocument but fully read by Gemini skips the slow local OCR", async () => {
  reply(sivSheet);
  const result = await extractDocument(IMAGE, "image/png", "synthetic.png", { role: "registration" });
  assert.deepEqual(events, ["gemini"]);
  assert.equal(localCalls(), 0);
  assert.equal(result.engine, "vision-ai-fallback");
  assert.equal(result.documentType, "registration");
  assert.equal(result.fields.registration, "AB-123-CD");
  assert.equal(result.fields.vin, "VF1TEST0000000001");
  assert.equal(result.fields.formulaNumber, "2024AB12345");
  assert.match(result.fields.holderIdentity, /EXEMPLE CLAIRE$/);
  assert.equal(visionLogs()[0].reclassifiedFrom, "unknown");
  assert.equal(visionLogs()[0].reclassifiedTo, "registration");
  assert.equal(visionLogs()[0].localOcrSkipped, true);
  assert.equal(visionLogs()[0].localOcrFallbackReason, null);
});

test("gemini-first: specialDocument with missing essential fields still uses local OCR", async () => {
  reply({ documentType: "registration", detectedDocumentKind: "registration_certificate", registration: "AB-123-CD", specialDocument: true });
  const result = await extractDocument(IMAGE, "image/png");
  assert.equal(count("gemini"), 1);
  assert.ok(count("rapidocr") >= 1);
  assert.equal(result.fields.vin, "VF1TEST0000000001");
  assert.equal(visionLogs()[0].localOcrFallbackReason, "special_document");
});

test("gemini-first: provisional WW registration flagged specialDocument keeps the local classification", async () => {
  localText = ["CERTIFICAT PROVISOIRE D'IMMATRICULATION WW", "DATE DU CPI : 01/02/2026", "WW-123-AB", "VF1TEST0000000001"].join("\n");
  reply({ ...registration, registration: "WW-123-AB", specialDocument: true });
  const result = await extractDocument(IMAGE, "image/png");
  assert.ok(count("rapidocr") >= 1);
  assert.equal(result.documentType, "provisional_registration");
});

test("gemini-first: multipleDocuments still runs local OCR and keeps Gemini fields", async () => {
  localConfidence = 48;
  localText = "E. VF1TEST0000000099";
  reply({ ...registration, multipleDocuments: true });
  const result = await extractDocument(IMAGE, "image/png");
  assert.equal(count("gemini"), 1);
  assert.ok(localCalls() >= 1);
  assert.equal(visionLogs()[0].localOcrFallbackReason, "multiple_documents");
  assert.equal(result.fields.vin, "VF1TEST0000000001");
  assert.equal(result.fields.registration, "AB-123-CD");
  assert.match(result.fields.holderIdentity, /EXEMPLE CLAIRE$/);
  assert.equal(result.documentType, "registration");
  assert.equal(result.engine, "vision-ai-fallback");
});

test("gemini-first merge: weak local reading never overwrites Gemini fields nor its reclassification", async () => {
  const geminiFields = {
    registration: "AB-123-CD", vin: "VF1TEST0000000001", formulaNumber: "2024AB12345",
    holderIdentity: "MME EXEMPLE CLAIRE", holderAddress: "12 RUE DES LILAS 75002 PARIS",
  };
  const geminiConfidence = Object.fromEntries(Object.keys(geminiFields).map(key => [key, 92]));
  const first: import("../lib/server/vision-ai-fallback").VisionAiFallbackResult = {
    extraction: {
      documentType: "registration", fields: geminiFields, fieldConfidence: geminiConfidence,
      confidence: 92, warnings: [], reviewRequired: true as const,
    },
    used: true, outcome: "filled", triggeredReason: "always_mode", filledKeys: Object.keys(geminiFields),
    provider: "gemini-api", model: "synthetic-model", mode: "always",
    reclassifiedFrom: "unknown", reclassifiedTo: "registration",
    requiresLocalOcr: "special_document",
    geminiValidated: { documentType: "registration", fields: geminiFields, providerFields: { holderPersonType: "PHYSIQUE" } },
  };
  const weakLocal = {
    documentType: "unknown" as const, fields: { vin: "VF1TEST0000000099" }, fieldConfidence: { vin: 48 },
    confidence: 48, warnings: [], reviewRequired: true as const,
  };
  const merged = ai.mergeGeminiFirstWithLocal(weakLocal, first);
  assert.equal(merged.used, true);
  assert.equal(merged.extraction.documentType, "registration");
  assert.equal(merged.extraction.fields.vin, "VF1TEST0000000001");
  for (const [key, value] of Object.entries(geminiFields)) assert.equal(merged.extraction.fields[key], value, key);
  assert.ok(merged.extraction.confidence >= 82);

  const emptyLocal = { documentType: "unknown" as const, fields: {}, fieldConfidence: {}, confidence: 0, warnings: [], reviewRequired: true as const };
  const fromEmpty = ai.mergeGeminiFirstWithLocal(emptyLocal, first);
  assert.equal(fromEmpty.extraction.fields.vin, "VF1TEST0000000001");
  assert.equal(fromEmpty.extraction.documentType, "registration");

  // Une zone MRZ contrôlée (confiance 99) lue localement reste prioritaire.
  const checkedLocal = {
    documentType: "registration" as const, fields: { registration: "AB-123-CD" }, fieldConfidence: { registration: 99 },
    confidence: 99, warnings: [], reviewRequired: true as const,
  };
  const checked = ai.mergeGeminiFirstWithLocal(checkedLocal, {
    ...first,
    geminiValidated: { documentType: "registration", fields: { ...geminiFields, registration: "GH-321-JK" }, providerFields: {} },
  });
  assert.equal(checked.extraction.fields.registration, "AB-123-CD");
  assert.equal(checked.extraction.fields.vin, "VF1TEST0000000001");
});

// --- Revue PR #23 : multipleDocuments prioritaire et filtrage des champs Gemini sur pièce spécialisée ---

test("gemini-first: specialDocument + multipleDocuments never skips local OCR", async () => {
  reply({ ...sivSheet, multipleDocuments: true });
  const result = await extractDocument(IMAGE, "image/png", "synthetic.png", { role: "registration" });
  assert.equal(count("gemini"), 1);
  assert.ok(localCalls() >= 1);
  assert.equal(visionLogs()[0].localOcrSkipped, false);
  assert.equal(visionLogs()[0].localOcrFallbackReason, "multiple_documents");
  assert.equal(result.fields.vin, "VF1TEST0000000001");
});

test("gemini-first: CPI WW detected locally never imports Gemini holderIdentity or formulaNumber", async () => {
  localText = [
    "CERTIFICAT PROVISOIRE D'IMMATRICULATION WW",
    "DATE DU CPI : 01/02/2026",
    "WW-123-AB",
    "VF1TEST0000000001",
  ].join("\n");
  reply({
    ...registration,
    registration: "WW-123-AB",
    holderIdentity: "MME EXEMPLE CLAIRE",
    formulaNumber: "2024AB12345",
    holderPersonType: "PHYSIQUE",
    specialDocument: true,
  });
  const result = await extractDocument(IMAGE, "image/png");
  assert.ok(count("rapidocr") >= 1);
  assert.equal(result.documentType, "provisional_registration");
  assert.equal(result.fields.holderIdentity, undefined);
  assert.equal(result.fields.formulaNumber, undefined);
  assert.equal(result.providerFields?.holderIdentity, undefined);
  assert.equal(result.providerFields?.formulaNumber, undefined);
  assert.equal(result.providerFields?.holderPersonType, undefined);
  assert.equal(result.providerFields?.holderSiret, undefined);
  assert.equal(result.fields.registration, "WW-123-AB");
  assert.equal(result.fields.vin, "VF1TEST0000000001");
  for (const doc of result.documents) {
    assert.equal(doc.fields.holderIdentity, undefined);
    assert.equal(doc.fields.formulaNumber, undefined);
  }
});

test("gemini-first merge: specialized local types only receive the fields their own parser produces", async () => {
  const geminiFields = {
    registration: "WW-123-AB", vin: "VF1TEST0000000001", formulaNumber: "2024AB12345",
    holderIdentity: "MME EXEMPLE CLAIRE", holderAddress: "12 RUE DES LILAS 75002 PARIS", firstRegistration: "2020-03-02",
  };
  const base: import("../lib/server/vision-ai-fallback").VisionAiFallbackResult = {
    extraction: {
      documentType: "registration", fields: geminiFields, fieldConfidence: {}, confidence: 92, warnings: [], reviewRequired: true as const,
    },
    used: true, outcome: "filled", triggeredReason: "always_mode", filledKeys: Object.keys(geminiFields),
    provider: "gemini-api", model: "synthetic-model", mode: "always",
    geminiValidated: {
      documentType: "registration", fields: geminiFields,
      providerFields: { holderPersonType: "PHYSIQUE", holderSiret: "12345678900012", certificateIssueDate: "2026-02-01" },
    },
  };
  const cpi = ai.mergeGeminiFirstWithLocal({
    documentType: "provisional_registration", fields: { registration: "WW-123-AB" }, fieldConfidence: { registration: 90 },
    confidence: 90, warnings: [], reviewRequired: true as const,
  }, base);
  assert.equal(cpi.extraction.documentType, "provisional_registration");
  assert.equal(cpi.extraction.fields.holderIdentity, undefined);
  assert.equal(cpi.extraction.fields.formulaNumber, undefined);
  assert.equal(cpi.extraction.fields.holderAddress, undefined);
  assert.equal(cpi.extraction.providerFields?.holderPersonType, undefined);
  assert.equal(cpi.extraction.providerFields?.holderSiret, undefined);
  assert.equal(cpi.extraction.fields.vin, "VF1TEST0000000001");
  assert.equal(cpi.extraction.fields.firstRegistration, "2020-03-02");
  assert.equal(cpi.extraction.providerFields?.certificateIssueDate, "2026-02-01");

  const request = ai.mergeGeminiFirstWithLocal({
    documentType: "registration_request", fields: {}, fieldConfidence: {}, confidence: 70, warnings: [], reviewRequired: true as const,
  }, base);
  assert.equal(request.extraction.documentType, "registration_request");
  assert.deepEqual(request.extraction.fields, {});

  const purchase = ai.mergeGeminiFirstWithLocal({
    documentType: "purchase_declaration", fields: { registration: "WW-123-AB" }, fieldConfidence: { registration: 90 },
    confidence: 90, warnings: [], reviewRequired: true as const,
  }, base);
  assert.equal(purchase.extraction.fields.holderIdentity, undefined);
  assert.equal(purchase.extraction.fields.formulaNumber, undefined);
  assert.equal(purchase.extraction.fields.vin, "VF1TEST0000000001");
});
