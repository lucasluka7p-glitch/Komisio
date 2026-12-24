import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import type { DocumentExtraction } from "../lib/document-extraction";
import { mergeOcrSuggestions } from "../lib/document-prefill";
import {
  applyVisionAiFallback,
  resetVisionAiStateForTests,
  VISION_AI_MAX_CONFIDENCE,
  type VisionAiFallbackLog,
} from "../lib/server/vision-ai-fallback";

const SYNTHETIC_IMAGE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function makeLocalExtraction(overrides: Partial<DocumentExtraction> = {}): DocumentExtraction {
  return {
    fields: {},
    confidence: 0,
    fieldConfidence: {},
    warnings: [],
    reviewRequired: true,
    documentType: "unknown",
    conflicts: [],
    ...overrides,
  };
}

function makeGeminiResponse(payload: Record<string, unknown>, status = 200): Response {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify(payload) }],
          },
        },
      ],
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

test("vision-ai-fallback: disabled by default (unset or false) never calls fetch", async () => {
  resetVisionAiStateForTests();
  let fetchCalls = 0;
  const mockFetch: typeof fetch = async () => {
    fetchCalls += 1;
    return makeGeminiResponse({});
  };

  const localResult = makeLocalExtraction({ documentType: "registration", confidence: 20 });

  for (const env of [{}, { OCR_VISION_AI_ENABLED: "false", OCR_VISION_AI_API_KEY: "test-key" }]) {
    const res = await applyVisionAiFallback({
      bytes: SYNTHETIC_IMAGE,
      mimeType: "image/jpeg",
      localResult,
      env,
      fetchImpl: mockFetch,
    });
    assert.equal(res.used, false);
    assert.equal(res.outcome, "skipped_disabled");
    assert.equal(res.extraction, localResult);
  }
  assert.equal(fetchCalls, 0);
});

test("vision-ai-fallback: carte grise fills missing C.1 & formula, caps confidence at 88, preserves MRZ 99", async () => {
  resetVisionAiStateForTests();
  const logs: VisionAiFallbackLog[] = [];
  let requestedUrl = "";
  let requestedHeaders: Record<string, string> = {};

  const mockFetch: typeof fetch = async (input, init) => {
    requestedUrl = String(input);
    requestedHeaders = (init?.headers || {}) as Record<string, string>;
    return makeGeminiResponse({
      documentType: "registration",
      registration: "ZZ-999-ZZ", // must NOT overwrite existing MRZ 99 plate
      vin: "VF1TEST0000000001",
      formulaNumber: "2024AB12345",
      holderIdentity: "MME DUPONT CLAIRE",
      holderAddress: "12 RUE DE LA PAIX 75002 PARIS",
      holderPersonType: "PHYSIQUE",
      firstRegistration: "2020-05-14",
      certificateIssueDate: "2024-02-10",
      fiscalPower: "6 CV",
    });
  };

  const localResult = makeLocalExtraction({
    documentType: "registration",
    confidence: 78,
    fields: {
      registration: "AA-123-BB",
      vin: "VF1TEST0000000001",
    },
    fieldConfidence: {
      registration: 99,
      vin: 95,
    },
    providerFields: {
      registration: "AA-123-BB",
      vin: "VF1TEST0000000001",
    },
    providerConfidence: {
      registration: 99,
      vin: 95,
    },
  });

  const res = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    role: "registration",
    draftId: "draft-cg-1",
    env: {
      OCR_VISION_AI_ENABLED: "true",
      OCR_VISION_AI_PROVIDER: "gemini-api",
      OCR_VISION_AI_API_KEY: "secret-test-key",
    },
    fetchImpl: mockFetch,
    logger: (entry) => logs.push(entry),
  });

  assert.equal(res.used, true);
  assert.equal(res.outcome, "filled");
  assert.equal(res.triggeredReason, "missing_critical_fields");
  assert.equal(res.provider, "gemini-api");

  // API key must be in header only, never in URL query string
  assert.ok(!requestedUrl.includes("secret-test-key"));
  assert.equal(requestedHeaders["x-goog-api-key"], "secret-test-key");

  // High-confidence MRZ/local fields preserved
  assert.equal(res.extraction.fields.registration, "AA-123-BB");
  assert.equal(res.extraction.fieldConfidence.registration, 99);
  assert.equal(res.extraction.fields.vin, "VF1TEST0000000001");
  assert.equal(res.extraction.fieldConfidence.vin, 95);

  // Missing fields filled & validated, confidence strictly capped at 88
  assert.equal(res.extraction.fields.formulaNumber, "2024AB12345");
  assert.equal(res.extraction.fieldConfidence.formulaNumber, VISION_AI_MAX_CONFIDENCE);
  assert.equal(res.extraction.fields.holderIdentity, "DUPONT CLAIRE");
  assert.equal(res.extraction.fieldConfidence.holderIdentity, VISION_AI_MAX_CONFIDENCE);
  assert.equal(res.extraction.providerFields?.holderPersonType, "PHYSIQUE");
  assert.equal(res.extraction.fields.holderAddress, "12 RUE DE LA PAIX 75002 PARIS");
  assert.equal(res.extraction.fields.fiscalPower, "6");
  assert.equal(res.extraction.providerFields?.certificateIssueDate, "2024-02-10");
  assert.ok(res.extraction.confidence <= VISION_AI_MAX_CONFIDENCE);

  // Zero-PII log check
  assert.equal(logs.length, 1);
  const serializedLog = JSON.stringify(logs[0]);
  assert.ok(!serializedLog.includes("DUPONT"));
  assert.ok(!serializedLog.includes("AA-123-BB"));
  assert.ok(!serializedLog.includes("2024AB12345"));
  assert.ok(!serializedLog.includes("secret-test-key"));
  assert.ok(logs[0].filledKeys.includes("holderIdentity"));
});

test("vision-ai-fallback: CNI low confidence fills buyer identity, normalizes Paris district, rejects invalid/1-char values", async () => {
  resetVisionAiStateForTests();
  const mockFetch: typeof fetch = async () =>
    makeGeminiResponse({
      documentType: "identity",
      lastName: "MARTIN",
      firstName: "LUCAS",
      birthDate: "1992-08-21",
      birthPlace: "PARIS14EARRONDISSEMENT",
      sex: "M",
      address: "X", // invalid 1-char garbage -> must be rejected
      birthDepartment: "INVALID", // invalid -> falls back to Paris district 75
    });

  const localResult = makeLocalExtraction({
    documentType: "identity",
    confidence: 42,
    fields: { buyerLastName: "M" }, // low confidence 1-char local noise
    fieldConfidence: { buyerLastName: 42 },
  });

  const res = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    identityRole: "buyer_identity",
    draftId: "draft-cni-1",
    env: {
      OCR_VISION_AI_ENABLED: "true",
      OCR_VISION_AI_API_KEY: "test-key",
    },
    fetchImpl: mockFetch,
    logger: () => {},
  });

  assert.equal(res.used, true);
  assert.equal(res.triggeredReason, "low_confidence");
  assert.equal(res.extraction.fields.buyerLastName, "MARTIN");
  assert.equal(res.extraction.fields.buyerFirstName, "LUCAS");
  assert.equal(res.extraction.fields.buyerBirthDate, "1992-08-21");
  assert.equal(res.extraction.fields.buyerBirthPlace, "Paris 14e Arrondissement");
  assert.equal(res.extraction.providerFields?.buyerSex, "M");
  assert.equal(res.extraction.providerFields?.buyerPersonType, "PHYSIQUE");
  assert.equal(res.extraction.providerFields?.buyerBirthDepartment, "75");
  assert.equal(res.extraction.providerFields?.buyerBirthCountry, "FRANCE");
  assert.equal(res.extraction.fields.deliveryAddress, undefined);
  assert.equal(res.extraction.fieldConfidence.buyerLastName, VISION_AI_MAX_CONFIDENCE);
});

test("vision-ai-fallback: sale certificate fills missing saleBuyerFullName & saleDate and rejects invalid plate", async () => {
  resetVisionAiStateForTests();
  const mockFetch: typeof fetch = async () =>
    makeGeminiResponse({
      documentType: "sale",
      registration: "NOT-A-PLATE", // invalid -> rejected
      saleDate: "2026-11-03",
      saleBuyerFullName: "BERNARD SOPHIE",
      buyerLastName: "BERNARD",
      buyerFirstName: "SOPHIE",
    });

  const localResult = makeLocalExtraction({
    documentType: "sale",
    confidence: 74,
    fields: { registration: "CD-456-EF" },
    fieldConfidence: { registration: 91 },
  });

  const res = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/png",
    localResult,
    sourceFieldKey: "sale_certificate",
    draftId: "draft-sale-1",
    env: {
      OCR_VISION_AI_ENABLED: "true",
      OCR_VISION_AI_API_KEY: "test-key",
    },
    fetchImpl: mockFetch,
    logger: () => {},
  });

  assert.equal(res.used, true);
  assert.equal(res.extraction.fields.registration, "CD-456-EF");
  assert.equal(res.extraction.fields.saleDate, "2026-11-03");
  assert.equal(res.extraction.providerFields?.saleBuyerFullName, "BERNARD SOPHIE");
  assert.equal(res.extraction.fields.buyerLastName, "BERNARD");
  assert.equal(res.extraction.fields.buyerFirstName, "SOPHIE");
});

test("vision-ai-fallback: timeout, HTTP 500, and malformed JSON fail gracefully without throwing", async () => {
  resetVisionAiStateForTests();
  const localResult = makeLocalExtraction({
    documentType: "registration",
    confidence: 30,
    fields: { registration: "EF-789-GH" },
    fieldConfidence: { registration: 70 },
  });

  // 1. Timeout (AbortError)
  const timeoutLogs: VisionAiFallbackLog[] = [];
  const abortFetch: typeof fetch = async (_input, init) => {
    const err = new Error("The operation was aborted");
    err.name = "AbortError";
    if (init?.signal) {
      throw err;
    }
    throw err;
  };
  const timeoutRes = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    env: { OCR_VISION_AI_ENABLED: "true", OCR_VISION_AI_API_KEY: "test-key", OCR_VISION_AI_TIMEOUT_MS: "1000" },
    fetchImpl: abortFetch,
    logger: (e) => timeoutLogs.push(e),
  });
  assert.equal(timeoutRes.used, false);
  assert.equal(timeoutRes.outcome, "timeout");
  assert.equal(timeoutRes.errorCode, "timeout");
  assert.equal(timeoutRes.extraction, localResult);
  assert.equal(timeoutLogs[0].outcome, "timeout");

  // 2. HTTP 500
  const http500Res = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    env: { OCR_VISION_AI_ENABLED: "true", OCR_VISION_AI_API_KEY: "test-key" },
    fetchImpl: async () => new Response("internal failure with sensitive text", { status: 500 }),
    logger: (entry) => {
      assert.ok(!JSON.stringify(entry).includes("sensitive"));
    },
  });
  assert.equal(http500Res.used, false);
  assert.equal(http500Res.outcome, "error");
  assert.equal(http500Res.errorCode, "http_500");
  assert.equal(http500Res.extraction, localResult);

  // 3. Malformed JSON in candidate text
  const badJsonRes = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    env: { OCR_VISION_AI_ENABLED: "true", OCR_VISION_AI_API_KEY: "test-key" },
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "{not-valid-json" }] } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    logger: () => {},
  });
  assert.equal(badJsonRes.used, false);
  assert.equal(badJsonRes.outcome, "error");
  assert.equal(badJsonRes.errorCode, "invalid_json");
  assert.equal(badJsonRes.extraction, localResult);
});

test("vision-ai-fallback: enforces per-draft cap (default 3 calls; 4th skipped cleanly with zero fetch)", async () => {
  resetVisionAiStateForTests();
  let fetchCalls = 0;
  const mockFetch: typeof fetch = async () => {
    fetchCalls += 1;
    return makeGeminiResponse({ documentType: "registration", holderIdentity: "LEFEBVRE PAUL" });
  };
  const localResult = makeLocalExtraction({ documentType: "registration", confidence: 20 });
  const env = {
    OCR_VISION_AI_ENABLED: "true",
    OCR_VISION_AI_API_KEY: "test-key",
    OCR_VISION_AI_MAX_CALLS_PER_DRAFT: "3",
  };

  for (let i = 1; i <= 3; i++) {
    const res = await applyVisionAiFallback({
      bytes: SYNTHETIC_IMAGE,
      mimeType: "image/jpeg",
      localResult,
      draftId: "draft-cap-1",
      env,
      fetchImpl: mockFetch,
      logger: () => {},
    });
    assert.equal(res.used, true);
  }
  assert.equal(fetchCalls, 3);

  // 4th call on same draft is blocked by cap
  const fourth = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    draftId: "draft-cap-1",
    env,
    fetchImpl: mockFetch,
    logger: () => {},
  });
  assert.equal(fourth.used, false);
  assert.equal(fourth.outcome, "skipped_cap");
  assert.equal(fetchCalls, 3);

  // Persisted draftVisionAiCalls=3 also enforces cap even on a fresh draftId
  const persistedCap = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    draftId: "draft-cap-persisted",
    draftVisionAiCalls: 3,
    env,
    fetchImpl: mockFetch,
    logger: () => {},
  });
  assert.equal(persistedCap.used, false);
  assert.equal(persistedCap.outcome, "skipped_cap");
  assert.equal(fetchCalls, 3);
});

test("vision-ai-fallback: vertex-eu signs RS256 JWT, exchanges OAuth token, calls EU endpoint, and rejects non-EU location", async () => {
  resetVisionAiStateForTests();
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });

  const serviceAccountJson = JSON.stringify({
    client_email: "komisio-ocr-test@komisio-eu-project.iam.gserviceaccount.com",
    private_key: privateKey,
    token_uri: "https://oauth2.googleapis.com/token",
  });

  const calledUrls: string[] = [];
  let authHeader = "";
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    calledUrls.push(url);
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "ya29.synthetic-eu-token", expires_in: 3600 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    authHeader = ((init?.headers || {}) as Record<string, string>).authorization || "";
    return makeGeminiResponse({
      documentType: "registration",
      registration: "GH-321-JK",
      vin: "VF1TEST0000000002",
      formulaNumber: "2025CD54321",
      holderIdentity: "MOREAU ANNE",
    });
  };

  const localResult = makeLocalExtraction({ documentType: "unknown", confidence: 0 });
  const vertexRes = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    draftId: "draft-vertex-1",
    env: {
      OCR_VISION_AI_ENABLED: "true",
      OCR_VISION_AI_PROVIDER: "vertex-eu",
      OCR_VISION_AI_VERTEX_PROJECT_ID: "komisio-eu-project",
      OCR_VISION_AI_VERTEX_LOCATION: "europe-west9",
      OCR_VISION_AI_VERTEX_SERVICE_ACCOUNT_JSON: Buffer.from(serviceAccountJson).toString("base64"),
    },
    fetchImpl: mockFetch,
    logger: () => {},
  });

  assert.equal(vertexRes.used, true);
  assert.equal(vertexRes.provider, "vertex-eu");
  assert.equal(calledUrls.length, 2);
  assert.equal(calledUrls[0], "https://oauth2.googleapis.com/token");
  assert.equal(
    calledUrls[1],
    "https://europe-west9-aiplatform.googleapis.com/v1/projects/komisio-eu-project/locations/europe-west9/publishers/google/models/gemini-2.5-flash:generateContent",
  );
  assert.equal(authHeader, "Bearer ya29.synthetic-eu-token");
  assert.equal(vertexRes.extraction.fields.registration, "GH-321-JK");
  assert.equal(vertexRes.extraction.fields.holderIdentity, "MOREAU ANNE");

  // Non-EU location must be refused without calling fetch
  const nonEuRes = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    env: {
      OCR_VISION_AI_ENABLED: "true",
      OCR_VISION_AI_PROVIDER: "vertex-eu",
      OCR_VISION_AI_VERTEX_PROJECT_ID: "komisio-eu-project",
      OCR_VISION_AI_VERTEX_LOCATION: "us-central1",
      OCR_VISION_AI_VERTEX_ACCESS_TOKEN: "ya29.unused",
    },
    fetchImpl: mockFetch,
    logger: () => {},
  });
  assert.equal(nonEuRes.used, false);
  assert.equal(nonEuRes.outcome, "error");
  assert.equal(nonEuRes.errorCode, "non_eu_location");
  assert.equal(calledUrls.length, 2);
});

test("vision-ai-fallback: supporting_document never triggers Vision AI and never overwrites primary fields", async () => {
  resetVisionAiStateForTests();
  let fetchCalls = 0;
  const mockFetch: typeof fetch = async () => {
    fetchCalls += 1;
    return makeGeminiResponse({ documentType: "identity", lastName: "OTHER" });
  };

  const localResult = makeLocalExtraction({ documentType: "unknown", confidence: 10 });
  const res = await applyVisionAiFallback({
    bytes: SYNTHETIC_IMAGE,
    mimeType: "image/jpeg",
    localResult,
    sourceFieldKey: "supporting_document",
    env: { OCR_VISION_AI_ENABLED: "true", OCR_VISION_AI_API_KEY: "test-key" },
    fetchImpl: mockFetch,
    logger: () => {},
  });

  assert.equal(res.used, false);
  assert.equal(res.outcome, "skipped_supporting_document");
  assert.equal(fetchCalls, 0);

  // Also verify mergeOcrSuggestions preserves existing primary fields for supporting_document
  const merged = mergeOcrSuggestions(
    { registration: "AA-123-BB", buyerLastName: "DUPONT" },
    { automatic: { registration: "AA-123-BB", buyerLastName: "DUPONT" }, priorities: { registration: 3, buyerLastName: 2 } },
    { registration: "ZZ-999-ZZ", buyerLastName: "OTHER" },
    [],
    { registration: 2, buyerLastName: 2 },
    { sourceFieldKey: "supporting_document" },
  );
  assert.equal(merged.fields.registration, "AA-123-BB");
  assert.equal(merged.fields.buyerLastName, "DUPONT");
});
