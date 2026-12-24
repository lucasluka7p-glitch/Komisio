import { createSign } from "node:crypto";
import type { DocumentExtraction, DocumentRole, DocumentType } from "../document-extraction";
import { isSupportingDocumentSource } from "../document-prefill";
import { textDate } from "../labelled-text";
import { frenchBirthDistrict } from "../paris-arrondissement";
import { registrationNumber } from "../vehicle-identifiers";

export const VISION_AI_MAX_CONFIDENCE = 88;
export const VISION_AI_DEFAULT_MODEL = "gemini-2.5-flash";
export const VISION_AI_DEFAULT_TIMEOUT_MS = 12_000;
export const VISION_AI_DEFAULT_MAX_CALLS_PER_DRAFT = 3;
export const VISION_AI_DEFAULT_VERTEX_LOCATION = "europe-west1";
export const VISION_AI_LOW_CONFIDENCE_THRESHOLD = 60;
export const VISION_AI_PROTECT_LOCAL_CONFIDENCE = 90;
const VISION_AI_MAX_INLINE_BYTES = 10 * 1024 * 1024;
const DRAFT_COUNTER_MAX_ENTRIES = 5_000;
const DRAFT_COUNTER_TTL_MS = 24 * 60 * 60 * 1000;
const EU_LOCATION_PATTERN = /^europe-[a-z0-9-]+$/i;

export type VisionAiProvider = "vertex-eu" | "gemini-api";
export type VisionAiTriggerReason = "manual_required" | "low_confidence" | "missing_critical_fields" | "none";
export type VisionAiOutcome =
  | "filled"
  | "no_gain"
  | "skipped_cap"
  | "skipped_disabled"
  | "skipped_supporting_document"
  | "error"
  | "timeout";

export type VisionAiFallbackLog = {
  event: "whatsapp_ocr_vision_ai_fallback";
  provider: VisionAiProvider | "none";
  model: string;
  location?: string;
  documentType: string;
  triggeredReason: VisionAiTriggerReason;
  outcome: VisionAiOutcome;
  latencyMs: number;
  filledKeysCount: number;
  filledKeys: string[];
  errorCode?: string;
};

export type VisionAiFallbackOptions = {
  bytes: Uint8Array;
  mimeType: string;
  localResult: DocumentExtraction & { completed?: boolean };
  role?: DocumentRole;
  identityRole?: DocumentRole;
  draftId?: string | null;
  draftVisionAiCalls?: number;
  sourceFieldKey?: string | null;
  localOnly?: boolean;
  ocrStatus?: "DONE" | "MANUAL_REQUIRED";
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  logger?: (entry: VisionAiFallbackLog) => void;
};

export type VisionAiFallbackResult = {
  extraction: DocumentExtraction;
  used: boolean;
  outcome: VisionAiOutcome;
  triggeredReason: VisionAiTriggerReason;
  filledKeys: string[];
  provider: VisionAiProvider | "none";
  model: string;
  errorCode?: string;
};

type ServiceAccountCredentials = {
  client_email: string;
  private_key: string;
  token_uri?: string;
};

type ResolvedConfig =
  | {
      enabled: false;
      model: string;
      timeoutMs: number;
      maxCallsPerDraft: number;
    }
  | {
      enabled: true;
      provider: VisionAiProvider;
      model: string;
      timeoutMs: number;
      maxCallsPerDraft: number;
      location?: string;
      projectId?: string;
      serviceAccount?: ServiceAccountCredentials;
      accessToken?: string;
      apiKey?: string;
    }
  | {
      enabled: true;
      provider: VisionAiProvider | "none";
      model: string;
      timeoutMs: number;
      maxCallsPerDraft: number;
      location?: string;
      configError: string;
    };

type RawVisionPayload = {
  documentType?: string | null;
  registration?: string | null;
  vin?: string | null;
  formulaNumber?: string | null;
  holderIdentity?: string | null;
  holderAddress?: string | null;
  holderPersonType?: string | null;
  firstRegistration?: string | null;
  certificateIssueDate?: string | null;
  fiscalPower?: string | null;
  lastName?: string | null;
  firstName?: string | null;
  birthDate?: string | null;
  birthPlace?: string | null;
  sex?: string | null;
  address?: string | null;
  birthDepartment?: string | null;
  birthCountry?: string | null;
  saleDate?: string | null;
  saleBuyerFullName?: string | null;
  buyerLastName?: string | null;
  buyerFirstName?: string | null;
  buyerBirthDate?: string | null;
  buyerBirthPlace?: string | null;
  deliveryAddress?: string | null;
};

const draftCallCounts = new Map<string, { count: number; updatedAt: number }>();
const vertexTokenCache = new Map<string, { token: string; expiresAt: number }>();

/** Resets in-memory per-draft counters and Vertex token cache (for unit tests). */
export function resetVisionAiStateForTests(): void {
  draftCallCounts.clear();
  vertexTokenCache.clear();
}

function pruneDraftCallCounts(now: number): void {
  if (draftCallCounts.size < DRAFT_COUNTER_MAX_ENTRIES) return;
  for (const [key, entry] of draftCallCounts.entries()) {
    if (now - entry.updatedAt > DRAFT_COUNTER_TTL_MS) draftCallCounts.delete(key);
  }
  while (draftCallCounts.size >= DRAFT_COUNTER_MAX_ENTRIES) {
    const oldest = draftCallCounts.keys().next().value;
    if (!oldest) break;
    draftCallCounts.delete(oldest);
  }
}

export function getDraftVisionAiCallCount(draftId: string, persistedCount = 0): number {
  const entry = draftCallCounts.get(draftId);
  const inMemory = entry && Date.now() - entry.updatedAt <= DRAFT_COUNTER_TTL_MS ? entry.count : 0;
  return Math.max(inMemory, Number.isFinite(persistedCount) && persistedCount > 0 ? Math.floor(persistedCount) : 0);
}

function incrementDraftVisionAiCallCount(draftId: string, persistedCount = 0): number {
  const now = Date.now();
  pruneDraftCallCounts(now);
  const next = getDraftVisionAiCallCount(draftId, persistedCount) + 1;
  draftCallCounts.set(draftId, { count: next, updatedAt: now });
  return next;
}

function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw?.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseServiceAccountJson(raw: string | undefined): ServiceAccountCredentials | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  if (!trimmed.startsWith("{")) {
    try {
      candidates.push(Buffer.from(trimmed, "base64").toString("utf8"));
    } catch {
      // Ignore invalid base64; handled below.
    }
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Partial<ServiceAccountCredentials>;
      if (
        typeof parsed.client_email === "string" &&
        parsed.client_email.includes("@") &&
        typeof parsed.private_key === "string" &&
        parsed.private_key.includes("PRIVATE KEY")
      ) {
        return {
          client_email: parsed.client_email.trim(),
          private_key: parsed.private_key.replace(/\\n/g, "\n"),
          token_uri: typeof parsed.token_uri === "string" && parsed.token_uri.startsWith("https://")
            ? parsed.token_uri
            : "https://oauth2.googleapis.com/token",
        };
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export function resolveVisionAiConfig(env: Record<string, string | undefined> = process.env): ResolvedConfig {
  const model = env.OCR_VISION_AI_MODEL?.trim() || VISION_AI_DEFAULT_MODEL;
  const timeoutMs = parseBoundedInt(env.OCR_VISION_AI_TIMEOUT_MS, VISION_AI_DEFAULT_TIMEOUT_MS, 1_000, 60_000);
  const maxCallsPerDraft = parseBoundedInt(
    env.OCR_VISION_AI_MAX_CALLS_PER_DRAFT,
    VISION_AI_DEFAULT_MAX_CALLS_PER_DRAFT,
    1,
    20,
  );

  if (env.OCR_VISION_AI_ENABLED !== "true") {
    return { enabled: false, model, timeoutMs, maxCallsPerDraft };
  }

  const explicitProvider = env.OCR_VISION_AI_PROVIDER?.trim().toLowerCase();
  const projectId = env.OCR_VISION_AI_VERTEX_PROJECT_ID?.trim() || "";
  const location = env.OCR_VISION_AI_VERTEX_LOCATION?.trim() || VISION_AI_DEFAULT_VERTEX_LOCATION;
  const serviceAccount = parseServiceAccountJson(env.OCR_VISION_AI_VERTEX_SERVICE_ACCOUNT_JSON);
  const accessToken = env.OCR_VISION_AI_VERTEX_ACCESS_TOKEN?.trim() || "";
  const apiKey = env.OCR_VISION_AI_API_KEY?.trim() || "";

  let provider: VisionAiProvider | null = null;
  if (explicitProvider === "vertex-eu" || explicitProvider === "vertex") {
    provider = "vertex-eu";
  } else if (explicitProvider === "gemini-api" || explicitProvider === "gemini") {
    provider = "gemini-api";
  } else if (explicitProvider) {
    return {
      enabled: true,
      provider: "none",
      model,
      timeoutMs,
      maxCallsPerDraft,
      configError: "invalid_provider",
    };
  } else if (projectId || serviceAccount || accessToken) {
    provider = "vertex-eu";
  } else if (apiKey) {
    provider = "gemini-api";
  }

  if (!provider) {
    return {
      enabled: true,
      provider: "none",
      model,
      timeoutMs,
      maxCallsPerDraft,
      configError: "missing_credentials",
    };
  }

  if (provider === "vertex-eu") {
    if (!EU_LOCATION_PATTERN.test(location)) {
      return {
        enabled: true,
        provider: "vertex-eu",
        model,
        timeoutMs,
        maxCallsPerDraft,
        location,
        configError: "non_eu_location",
      };
    }
    if (!projectId || (!serviceAccount && !accessToken)) {
      return {
        enabled: true,
        provider: "vertex-eu",
        model,
        timeoutMs,
        maxCallsPerDraft,
        location,
        configError: "missing_credentials",
      };
    }
    return {
      enabled: true,
      provider: "vertex-eu",
      model,
      timeoutMs,
      maxCallsPerDraft,
      location,
      projectId,
      serviceAccount: serviceAccount ?? undefined,
      accessToken: accessToken || undefined,
    };
  }

  if (!apiKey) {
    return {
      enabled: true,
      provider: "gemini-api",
      model,
      timeoutMs,
      maxCallsPerDraft,
      configError: "missing_credentials",
    };
  }

  return {
    enabled: true,
    provider: "gemini-api",
    model,
    timeoutMs,
    maxCallsPerDraft,
    apiKey,
  };
}

function effectiveDocumentType(
  localResult: DocumentExtraction,
  role?: DocumentRole,
  sourceFieldKey?: string | null,
): "registration" | "identity" | "sale" | "unknown" {
  if (localResult.documentType === "registration") return "registration";
  if (localResult.documentType === "identity") return "identity";
  if (localResult.documentType === "sale") return "sale";
  if (role === "registration" || sourceFieldKey === "registration_certificate") return "registration";
  if (
    role === "buyer_identity" ||
    role === "holder_identity" ||
    role === "requester_identity" ||
    sourceFieldKey === "buyer_identity" ||
    sourceFieldKey === "holder_identity" ||
    sourceFieldKey === "requester_identity"
  ) {
    return "identity";
  }
  if (sourceFieldKey === "sale_certificate") return "sale";
  return "unknown";
}

function effectiveIdentityRole(role?: DocumentRole, identityRole?: DocumentRole, sourceFieldKey?: string | null): DocumentRole {
  if (role && role !== "unknown" && role !== "registration") return role;
  if (sourceFieldKey === "buyer_identity" || sourceFieldKey === "holder_identity" || sourceFieldKey === "requester_identity") {
    return sourceFieldKey;
  }
  if (identityRole && identityRole !== "unknown" && identityRole !== "registration") return identityRole;
  return "buyer_identity";
}

export function missingCriticalFieldsForDocument(
  localResult: DocumentExtraction,
  targetType: "registration" | "identity" | "sale" | "unknown",
  idRole: DocumentRole,
): string[] {
  const fields = localResult.fields || {};
  const providerFields = localResult.providerFields || {};
  const missing: string[] = [];

  if (targetType === "registration") {
    if (!fields.registration?.trim()) missing.push("registration");
    if (!fields.vin?.trim()) missing.push("vin");
    if (!fields.formulaNumber?.trim()) missing.push("formulaNumber");
    if (!fields.holderIdentity?.trim()) missing.push("holderIdentity");
    return missing;
  }

  if (targetType === "identity") {
    if (idRole === "holder_identity") {
      if (!fields.holderIdentity?.trim()) missing.push("holderIdentity");
      if (!providerFields.birthDate?.trim() && !fields.birthDate?.trim()) missing.push("birthDate");
    } else {
      if (!fields.buyerLastName?.trim() && !fields.lastName?.trim()) missing.push("buyerLastName");
      if (!fields.buyerFirstName?.trim() && !fields.firstName?.trim()) missing.push("buyerFirstName");
      if (!fields.buyerBirthDate?.trim() && !fields.birthDate?.trim()) missing.push("buyerBirthDate");
    }
    return missing;
  }

  if (targetType === "sale") {
    if (!fields.registration?.trim()) missing.push("registration");
    if (!fields.saleDate?.trim()) missing.push("saleDate");
    if (!providerFields.saleBuyerFullName?.trim() && !fields.buyerLastName?.trim()) {
      missing.push("saleBuyerFullName");
    }
    return missing;
  }

  return missing;
}

export function evaluateVisionAiTrigger(options: {
  localResult: DocumentExtraction & { completed?: boolean };
  role?: DocumentRole;
  identityRole?: DocumentRole;
  sourceFieldKey?: string | null;
  ocrStatus?: "DONE" | "MANUAL_REQUIRED";
}): { trigger: boolean; reason: VisionAiTriggerReason; targetType: "registration" | "identity" | "sale" | "unknown" } {
  const { localResult, role, identityRole, sourceFieldKey, ocrStatus } = options;
  const targetType = effectiveDocumentType(localResult, role, sourceFieldKey);

  // Skip non-target document categories that were already confidently classified.
  if (
    targetType === "unknown" &&
    ["address", "registration_request", "vehicle_record", "purchase_declaration", "provisional_registration"].includes(
      localResult.documentType,
    )
  ) {
    return { trigger: false, reason: "none", targetType };
  }

  const hasAnyField =
    Object.keys(localResult.fields || {}).length > 0 ||
    Object.keys(localResult.providerFields || {}).length > 0;
  const isManualRequired =
    ocrStatus === "MANUAL_REQUIRED" ||
    localResult.completed === false ||
    !hasAnyField;

  if (isManualRequired) {
    return { trigger: true, reason: "manual_required", targetType };
  }

  if ((localResult.confidence ?? 0) < VISION_AI_LOW_CONFIDENCE_THRESHOLD) {
    return { trigger: true, reason: "low_confidence", targetType };
  }

  const idRole = effectiveIdentityRole(role, identityRole, sourceFieldKey);
  const missing = missingCriticalFieldsForDocument(localResult, targetType, idRole);
  if (missing.length > 0) {
    return { trigger: true, reason: "missing_critical_fields", targetType };
  }

  return { trigger: false, reason: "none", targetType };
}

function buildResponseSchema(targetType: "registration" | "identity" | "sale" | "unknown"): Record<string, unknown> {
  const nullableString = { type: "STRING", nullable: true };
  const baseProps: Record<string, unknown> = {
    documentType: {
      type: "STRING",
      enum: ["registration", "identity", "sale", "other"],
    },
  };

  if (targetType === "registration" || targetType === "unknown") {
    Object.assign(baseProps, {
      registration: nullableString,
      vin: nullableString,
      formulaNumber: nullableString,
      holderIdentity: nullableString,
      holderAddress: nullableString,
      holderPersonType: { type: "STRING", enum: ["PHYSIQUE", "MORALE"], nullable: true },
      firstRegistration: nullableString,
      certificateIssueDate: nullableString,
      fiscalPower: nullableString,
    });
  }

  if (targetType === "identity" || targetType === "unknown") {
    Object.assign(baseProps, {
      lastName: nullableString,
      firstName: nullableString,
      birthDate: nullableString,
      birthPlace: nullableString,
      sex: { type: "STRING", enum: ["M", "F"], nullable: true },
      address: nullableString,
      birthDepartment: nullableString,
      birthCountry: nullableString,
    });
  }

  if (targetType === "sale" || targetType === "unknown") {
    Object.assign(baseProps, {
      registration: nullableString,
      vin: nullableString,
      saleDate: nullableString,
      saleBuyerFullName: nullableString,
      buyerLastName: nullableString,
      buyerFirstName: nullableString,
      buyerBirthDate: nullableString,
      buyerBirthPlace: nullableString,
      deliveryAddress: nullableString,
    });
  }

  return {
    type: "OBJECT",
    properties: baseProps,
    required: ["documentType"],
  };
}

function buildPrompt(targetType: "registration" | "identity" | "sale" | "unknown"): string {
  const sharedRules = [
    "Tu es un extracteur OCR strict pour des pièces administratives françaises d'immatriculation.",
    "Lis UNIQUEMENT les valeurs clairement visibles et lisibles sur l'image.",
    "RÈGLE ABSOLUE : si un champ est absent, flou, coupé, masqué ou incertain, retourne null. N'invente et ne devine JAMAIS aucun caractère.",
    "Dates au format YYYY-MM-DD uniquement (sinon null).",
    "Plaque SIV au format AA-123-AA (ou FNI sans espace si ancien format).",
    "VIN : exactement 17 caractères alphanumériques (sans I, O, Q).",
    "Numéro de formule (carte grise) : format YYYYXX12345 (11 caractères).",
    "Retourne uniquement l'objet JSON conforme au schéma.",
  ];

  if (targetType === "registration") {
    sharedRules.push(
      "Document attendu : Certificat d'immatriculation (carte grise). Extraire A (registration), E (vin), numéro de formule (formulaNumber), C.1 (holderIdentity sans civilité M./Mme), C.3 (holderAddress complète avec CP 5 chiffres et ville), holderPersonType (PHYSIQUE ou MORALE), B (firstRegistration), I (certificateIssueDate), P.6 (fiscalPower entier).",
    );
  } else if (targetType === "identity") {
    sharedRules.push(
      "Document attendu : Pièce d'identité française/européenne (CNI, passeport, permis). Extraire nom de famille (lastName), prénom(s) (firstName), date de naissance (birthDate), lieu de naissance (birthPlace), sexe M ou F (sex), adresse si verso visible (address), département/pays de naissance si visibles.",
    );
  } else if (targetType === "sale") {
    sharedRules.push(
      "Document attendu : Certificat de cession (Cerfa 15776). Extraire plaque (registration), VIN (vin), date de cession (saleDate), nom complet de l'acquéreur (saleBuyerFullName), nom/prénom/naissance/adresse de l'acquéreur (section NOUVEAU PROPRIÉTAIRE uniquement, jamais le vendeur).",
    );
  } else {
    sharedRules.push(
      "Identifie d'abord documentType ('registration' pour carte grise, 'identity' pour CNI/passeport/permis, 'sale' pour certificat de cession, 'other' sinon) puis remplis uniquement les champs lisibles correspondants et null pour tout le reste.",
    );
  }

  return sharedRules.join("\n");
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function getVertexAccessToken(
  credentials: ServiceAccountCredentials,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<string> {
  const cached = vertexTokenCache.get(credentials.client_email);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.token;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const tokenUri = credentials.token_uri || "https://oauth2.googleapis.com/token";
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: credentials.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const signingInput = `${header}.${claim}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(credentials.private_key));
  const assertion = `${signingInput}.${signature}`;

  const response = await fetchImpl(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
    signal,
  });

  if (!response.ok) {
    throw new VisionFallbackError(`oauth_http_${response.status}`);
  }

  const data = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new VisionFallbackError("oauth_invalid_token");
  }
  const expiresInSec = typeof data.expires_in === "number" && Number.isFinite(data.expires_in) ? data.expires_in : 3600;
  vertexTokenCache.set(credentials.client_email, {
    token: data.access_token,
    expiresAt: Date.now() + expiresInSec * 1000,
  });
  return data.access_token;
}

class VisionFallbackError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "VisionFallbackError";
    this.code = code;
  }
}

const normalizeUpper = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘]/g, "'")
    .toUpperCase();

const tidy = (value: string) =>
  value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const DISALLOWED_NAME_WORDS =
  /^(?:NOM|PRENOM|PRENOMS|SURNAME|LAST NAME|GIVEN NAMES?|FIRST NAMES?|USAGE|D'USAGE|TITULAIRE|ACQUEREUR|NULL|NONE|N\/A|INCONNU|ILLISIBLE)$/i;

function validatePersonalName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = tidy(raw.replace(/[,;]/g, " "));
  if (clean.length < 2 || clean.length > 100) return null;
  if (!/^[\p{L}][\p{L}\s'’-]{1,99}$/u.test(clean)) return null;
  if (DISALLOWED_NAME_WORDS.test(normalizeUpper(clean))) return null;
  return clean;
}

function validateHolderIdentity(raw: unknown): { value: string; inferredPersonType?: "PHYSIQUE" | "MORALE" } | null {
  if (typeof raw !== "string") return null;
  let clean = tidy(raw);
  let inferredPersonType: "PHYSIQUE" | "MORALE" | undefined;
  if (/^(?:M\.?|MR\.?|MME\.?|MLLE\.?|MONSIEUR|MADAME)\s+/i.test(clean)) {
    inferredPersonType = "PHYSIQUE";
    clean = tidy(clean.replace(/^(?:M\.?|MR\.?|MME\.?|MLLE\.?|MONSIEUR|MADAME)\s+/i, ""));
  }
  if (clean.length < 2 || clean.length > 150) return null;
  if (!/[\p{L}]{2}/u.test(clean)) return null;
  if (DISALLOWED_NAME_WORDS.test(normalizeUpper(clean))) return null;
  if (/\b(?:SARL|SASU?|EURL|SCI|SNC|SA|SOCIETE|ASSOCIATION|GARAGE|AUTO(?:MOBILES?)?|ETS)\b/i.test(normalizeUpper(clean))) {
    inferredPersonType = "MORALE";
  }
  return { value: clean, inferredPersonType };
}

function validateVin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const compact = normalizeUpper(raw).replace(/[\s-]/g, "");
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(compact)) return null;
  if (!/[A-Z]/.test(compact) || !/\d/.test(compact)) return null;
  return compact;
}

function validateFormulaNumber(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const compact = normalizeUpper(raw).replace(/[\s-]/g, "");
  return /^[12]\d{3}[A-Z]{2}\d{5}$/.test(compact) ? compact : null;
}

function validateDate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return textDate(tidy(raw));
}

function validateFiscalPower(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const str = tidy(String(raw)).replace(/\s*(?:CV|CH)$/i, "");
  if (!/^\d{1,3}$/.test(str)) return null;
  const num = Number(str);
  return Number.isInteger(num) && num >= 1 && num <= 1000 ? String(num) : null;
}

function validateSex(raw: unknown): "M" | "F" | null {
  if (typeof raw !== "string") return null;
  const norm = normalizeUpper(tidy(raw));
  if (/^(?:M|MASCULIN|H|HOMME)$/.test(norm)) return "M";
  if (/^(?:F|FEMININ|FEMME)$/.test(norm)) return "F";
  return null;
}

function validateDepartment(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = normalizeUpper(tidy(raw));
  return /^(?:0[1-9]|[1-9]\d|2[AB]|9\d{2})$/.test(code) ? code : null;
}

function validatePlace(raw: unknown): { place: string; department?: string; country?: string } | null {
  if (typeof raw !== "string") return null;
  const clean = tidy(raw);
  if (clean.length < 2 || clean.length > 150) return null;
  if (!/^[\p{L}][\p{L}\d\s'’()./-]{1,149}$/u.test(clean)) return null;
  if (DISALLOWED_NAME_WORDS.test(normalizeUpper(clean))) return null;
  const district = frenchBirthDistrict(clean);
  if (district) {
    return {
      place: district.nom,
      department: district.codeDepartement,
      country: "FRANCE",
    };
  }
  const deptMatch = clean.match(/\((\d{2,3}|2[AB])\)\s*$/i);
  return {
    place: clean,
    department: deptMatch ? validateDepartment(deptMatch[1]) ?? undefined : undefined,
  };
}

function validateAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let clean = tidy(raw)
    .replace(/[’‘]/g, "'")
    .replace(/^(?:ADRESSE|DOMICILE|ADDRESS)\s*[:=-]?\s*/i, "")
    .replace(/\b(\d{5})(?=\p{L}{2})/gu, "$1 ")
    .replace(/^(\d{1,5})(?=\p{L})/u, "$1 ");
  clean = tidy(clean);
  if (clean.length < 5 || clean.length > 500) return null;
  if (!/\b\d{5}\b/.test(clean) || !/\p{L}{2}/u.test(clean)) return null;
  if (/https?:|[<>{}]/i.test(clean)) return null;
  return clean;
}

function extractGeminiJsonText(responseBody: unknown): string | null {
  if (!responseBody || typeof responseBody !== "object") return null;
  const candidates = (responseBody as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const first = candidates[0] as { content?: { parts?: Array<{ text?: unknown }> } };
  const parts = first?.content?.parts;
  if (!Array.isArray(parts)) return null;
  const textPart = parts.find((p) => typeof p?.text === "string" && p.text.trim().length > 0);
  if (!textPart || typeof textPart.text !== "string") return null;
  const trimmed = textPart.text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function mapAndValidateVisionPayload(
  payload: RawVisionPayload,
  targetType: "registration" | "identity" | "sale" | "unknown",
  idRole: DocumentRole,
): {
  documentType: DocumentType;
  fields: Record<string, string>;
  providerFields: Record<string, string>;
} {
  const fields: Record<string, string> = {};
  const providerFields: Record<string, string> = {};

  const detected: DocumentType =
    payload.documentType === "registration" ||
    payload.documentType === "identity" ||
    payload.documentType === "sale"
      ? payload.documentType
      : targetType !== "unknown"
        ? targetType
        : "unknown";

  if (detected === "registration") {
    const plate = typeof payload.registration === "string" ? registrationNumber(payload.registration) : null;
    if (plate) {
      fields.registration = plate;
      providerFields.registration = plate;
    }
    const vin = validateVin(payload.vin);
    if (vin) {
      fields.vin = vin;
      providerFields.vin = vin;
    }
    const formula = validateFormulaNumber(payload.formulaNumber);
    if (formula) {
      fields.formulaNumber = formula;
      providerFields.formulaNumber = formula;
    }
    const holder = validateHolderIdentity(payload.holderIdentity);
    if (holder) {
      fields.holderIdentity = holder.value;
      providerFields.holderIdentity = holder.value;
      const explicitType =
        payload.holderPersonType === "PHYSIQUE" || payload.holderPersonType === "MORALE"
          ? payload.holderPersonType
          : holder.inferredPersonType;
      if (explicitType) providerFields.holderPersonType = explicitType;
    } else if (payload.holderPersonType === "PHYSIQUE" || payload.holderPersonType === "MORALE") {
      providerFields.holderPersonType = payload.holderPersonType;
    }
    const holderAddress = validateAddress(payload.holderAddress);
    if (holderAddress) {
      fields.holderAddress = holderAddress;
      providerFields.holderAddress = holderAddress;
    }
    const firstReg = validateDate(payload.firstRegistration);
    if (firstReg) {
      fields.firstRegistration = firstReg;
      providerFields.firstRegistration = firstReg;
    }
    const issueDate = validateDate(payload.certificateIssueDate);
    if (issueDate) {
      providerFields.certificateIssueDate = issueDate;
    }
    const power = validateFiscalPower(payload.fiscalPower);
    if (power) {
      fields.fiscalPower = power;
      providerFields.fiscalPower = power;
    }
    return { documentType: "registration", fields, providerFields };
  }

  if (detected === "identity") {
    const lastName = validatePersonalName(payload.lastName ?? payload.buyerLastName);
    const firstName = validatePersonalName(payload.firstName ?? payload.buyerFirstName);
    const birthDate = validateDate(payload.birthDate ?? payload.buyerBirthDate);
    const birthPlace = validatePlace(payload.birthPlace ?? payload.buyerBirthPlace);
    const sex = validateSex(payload.sex);
    const address = validateAddress(payload.address ?? payload.deliveryAddress);
    const dept = validateDepartment(payload.birthDepartment) ?? birthPlace?.department ?? null;
    const country = validatePersonalName(payload.birthCountry) ?? birthPlace?.country ?? null;

    if (idRole === "holder_identity") {
      if (lastName && firstName) {
        fields.holderIdentity = `${lastName} ${firstName}`;
        providerFields.holderIdentity = fields.holderIdentity;
      }
      if (lastName) providerFields.lastName = lastName;
      if (firstName) providerFields.firstName = firstName;
      if (birthDate) providerFields.birthDate = birthDate;
      if (birthPlace) providerFields.holderBirthPlace = birthPlace.place;
      if (sex) providerFields.holderSex = sex;
      if (dept) providerFields.holderBirthDepartment = dept;
      if (country) providerFields.holderBirthCountry = country;
      if (address) {
        fields.holderAddress = address;
        providerFields.holderAddress = address;
      }
    } else if (idRole === "requester_identity") {
      if (lastName) {
        fields.lastName = lastName;
        providerFields.lastName = lastName;
      }
      if (firstName) {
        fields.firstName = firstName;
        providerFields.firstName = firstName;
      }
      if (birthDate) {
        fields.birthDate = birthDate;
        providerFields.birthDate = birthDate;
      }
    } else {
      if (lastName) {
        fields.buyerLastName = lastName;
        providerFields.buyerLastName = lastName;
      }
      if (firstName) {
        fields.buyerFirstName = firstName;
        providerFields.buyerFirstName = firstName;
      }
      if (lastName && firstName) {
        providerFields.buyerPersonType = "PHYSIQUE";
      }
      if (birthDate) {
        fields.buyerBirthDate = birthDate;
        providerFields.buyerBirthDate = birthDate;
      }
      if (birthPlace) {
        fields.buyerBirthPlace = birthPlace.place;
        providerFields.buyerBirthPlace = birthPlace.place;
      }
      if (sex) providerFields.buyerSex = sex;
      if (dept) providerFields.buyerBirthDepartment = dept;
      if (country) providerFields.buyerBirthCountry = country;
      if (address) {
        fields.deliveryAddress = address;
        providerFields.deliveryAddress = address;
      }
    }
    return { documentType: "identity", fields, providerFields };
  }

  if (detected === "sale") {
    const plate = typeof payload.registration === "string" ? registrationNumber(payload.registration) : null;
    if (plate) {
      fields.registration = plate;
      providerFields.registration = plate;
    }
    const vin = validateVin(payload.vin);
    if (vin) {
      fields.vin = vin;
      providerFields.vin = vin;
    }
    const saleDate = validateDate(payload.saleDate);
    if (saleDate) {
      fields.saleDate = saleDate;
    }
    const fullName = validatePersonalName(payload.saleBuyerFullName);
    if (fullName) {
      providerFields.saleBuyerFullName = fullName;
    }
    const buyerLastName = validatePersonalName(payload.buyerLastName ?? payload.lastName);
    const buyerFirstName = validatePersonalName(payload.buyerFirstName ?? payload.firstName);
    if (buyerLastName) {
      fields.buyerLastName = buyerLastName;
      providerFields.buyerLastName = buyerLastName;
    }
    if (buyerFirstName) {
      fields.buyerFirstName = buyerFirstName;
      providerFields.buyerFirstName = buyerFirstName;
    }
    const buyerBirthDate = validateDate(payload.buyerBirthDate ?? payload.birthDate);
    if (buyerBirthDate) {
      fields.buyerBirthDate = buyerBirthDate;
      providerFields.buyerBirthDate = buyerBirthDate;
    }
    const buyerBirthPlace = validatePlace(payload.buyerBirthPlace ?? payload.birthPlace);
    if (buyerBirthPlace) {
      fields.buyerBirthPlace = buyerBirthPlace.place;
      providerFields.buyerBirthPlace = buyerBirthPlace.place;
      if (buyerBirthPlace.department) providerFields.buyerBirthDepartment = buyerBirthPlace.department;
      if (buyerBirthPlace.country) providerFields.buyerBirthCountry = buyerBirthPlace.country;
    }
    const deliveryAddress = validateAddress(payload.deliveryAddress ?? payload.address);
    if (deliveryAddress) {
      fields.deliveryAddress = deliveryAddress;
      providerFields.deliveryAddress = deliveryAddress;
    }
    return { documentType: "sale", fields, providerFields };
  }

  return { documentType: "unknown", fields, providerFields };
}

function mergeWithLocalExtraction(
  localResult: DocumentExtraction,
  validated: { documentType: DocumentType; fields: Record<string, string>; providerFields: Record<string, string> },
): { merged: DocumentExtraction; filledKeys: string[] } {
  const fields = { ...localResult.fields };
  const fieldConfidence = { ...localResult.fieldConfidence };
  const conflicts = new Set(localResult.conflicts || []);
  const providerFields = { ...(localResult.providerFields || {}) };
  const providerConfidence = { ...(localResult.providerConfidence || {}) };
  const providerConflicts = new Set(localResult.providerConflicts || []);
  const filledKeys = new Set<string>();

  for (const [key, value] of Object.entries(validated.fields)) {
    const existingValue = fields[key]?.trim();
    const existingConfidence = fieldConfidence[key] ?? 0;
    // Never overwrite an already-valid high-confidence local OCR or MRZ field.
    if (existingValue && existingConfidence >= VISION_AI_PROTECT_LOCAL_CONFIDENCE) continue;
    // Fill missing field, or replace low-confidence local field (< 60).
    if (!existingValue || existingConfidence < VISION_AI_LOW_CONFIDENCE_THRESHOLD) {
      fields[key] = value;
      fieldConfidence[key] = VISION_AI_MAX_CONFIDENCE;
      if (existingConfidence < VISION_AI_PROTECT_LOCAL_CONFIDENCE) conflicts.delete(key);
      filledKeys.add(key);
    }
  }

  for (const [key, value] of Object.entries(validated.providerFields)) {
    const existingValue = providerFields[key]?.trim();
    const existingConfidence = providerConfidence[key] ?? 0;
    if (existingValue && existingConfidence >= VISION_AI_PROTECT_LOCAL_CONFIDENCE) continue;
    if (!existingValue || existingConfidence < VISION_AI_LOW_CONFIDENCE_THRESHOLD) {
      providerFields[key] = value;
      providerConfidence[key] = VISION_AI_MAX_CONFIDENCE;
      if (existingConfidence < VISION_AI_PROTECT_LOCAL_CONFIDENCE) providerConflicts.delete(key);
      filledKeys.add(key);
    }
  }

  const filledList = [...filledKeys];
  if (!filledList.length) {
    return { merged: localResult, filledKeys: [] };
  }

  const documentType: DocumentType =
    localResult.documentType !== "unknown" ? localResult.documentType : validated.documentType;
  const nextConfidence = Math.min(
    VISION_AI_MAX_CONFIDENCE,
    Math.max(localResult.confidence ?? 0, 82),
  );
  const warnings = [...new Set([...localResult.warnings, "Lecture complémentaire assistée : valeurs à vérifier avant validation."])];

  return {
    merged: {
      ...localResult,
      documentType,
      fields,
      fieldConfidence,
      conflicts: [...conflicts],
      confidence: nextConfidence,
      warnings,
      ...(Object.keys(providerFields).length || providerConflicts.size
        ? {
            providerFields,
            providerConfidence,
            providerConflicts: [...providerConflicts],
          }
        : {}),
    },
    filledKeys: filledList,
  };
}

function defaultLogger(entry: VisionAiFallbackLog): void {
  if (entry.outcome === "error" || entry.outcome === "timeout") {
    console.warn(JSON.stringify(entry));
  } else {
    console.info(JSON.stringify(entry));
  }
}

export async function applyVisionAiFallback(options: VisionAiFallbackOptions): Promise<VisionAiFallbackResult> {
  const started = Date.now();
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const logger = options.logger ?? defaultLogger;
  const config = resolveVisionAiConfig(env);

  const emit = (
    outcome: VisionAiOutcome,
    triggeredReason: VisionAiTriggerReason,
    filledKeys: string[],
    docType: string,
    errorCode?: string,
  ): VisionAiFallbackResult => {
    const provider: VisionAiProvider | "none" = config.enabled ? config.provider : "none";
    const entry: VisionAiFallbackLog = {
      event: "whatsapp_ocr_vision_ai_fallback",
      provider,
      model: config.model,
      ...(config.enabled && "location" in config && config.location ? { location: config.location } : {}),
      documentType: docType,
      triggeredReason,
      outcome,
      latencyMs: Math.max(0, Date.now() - started),
      filledKeysCount: filledKeys.length,
      filledKeys,
      ...(errorCode ? { errorCode } : {}),
    };
    logger(entry);
    return {
      extraction: options.localResult,
      used: outcome === "filled",
      outcome,
      triggeredReason,
      filledKeys,
      provider,
      model: config.model,
      ...(errorCode ? { errorCode } : {}),
    };
  };

  if (options.localOnly || !config.enabled) {
    return {
      extraction: options.localResult,
      used: false,
      outcome: "skipped_disabled",
      triggeredReason: "none",
      filledKeys: [],
      provider: "none",
      model: config.model,
    };
  }

  if (isSupportingDocumentSource(options.sourceFieldKey)) {
    return emit("skipped_supporting_document", "none", [], options.localResult.documentType);
  }

  const triggerEval = evaluateVisionAiTrigger({
    localResult: options.localResult,
    role: options.role,
    identityRole: options.identityRole,
    sourceFieldKey: options.sourceFieldKey,
    ocrStatus: options.ocrStatus,
  });

  if (!triggerEval.trigger) {
    return {
      extraction: options.localResult,
      used: false,
      outcome: "no_gain",
      triggeredReason: "none",
      filledKeys: [],
      provider: config.provider,
      model: config.model,
    };
  }

  if ("configError" in config) {
    return emit("error", triggerEval.reason, [], triggerEval.targetType, config.configError);
  }

  if (!options.bytes.byteLength || options.bytes.byteLength > VISION_AI_MAX_INLINE_BYTES) {
    return emit("error", triggerEval.reason, [], triggerEval.targetType, "payload_too_large");
  }

  if (options.draftId) {
    const currentCalls = getDraftVisionAiCallCount(options.draftId, options.draftVisionAiCalls ?? 0);
    if (currentCalls >= config.maxCallsPerDraft) {
      return emit("skipped_cap", triggerEval.reason, [], triggerEval.targetType);
    }
    incrementDraftVisionAiCallCount(options.draftId, options.draftVisionAiCalls ?? 0);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const base64Data = Buffer.from(options.bytes.buffer, options.bytes.byteOffset, options.bytes.byteLength).toString("base64");
    const requestBody = {
      contents: [
        {
          role: "user",
          parts: [
            { text: buildPrompt(triggerEval.targetType) },
            { inlineData: { mimeType: options.mimeType, data: base64Data } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: buildResponseSchema(triggerEval.targetType),
      },
    };

    let url: string;
    const headers: Record<string, string> = { "content-type": "application/json" };

    if (config.provider === "vertex-eu") {
      const token = config.accessToken
        ? config.accessToken
        : await getVertexAccessToken(config.serviceAccount!, fetchImpl, controller.signal);
      url = `https://${config.location}-aiplatform.googleapis.com/v1/projects/${encodeURIComponent(config.projectId!)}/locations/${encodeURIComponent(config.location!)}/publishers/google/models/${encodeURIComponent(config.model)}:generateContent`;
      headers.authorization = `Bearer ${token}`;
    } else {
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent`;
      headers["x-goog-api-key"] = config.apiKey!;
    }

    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new VisionFallbackError(`http_${response.status}`);
    }

    let responseJson: unknown;
    try {
      responseJson = await response.json();
    } catch {
      throw new VisionFallbackError("invalid_response_json");
    }

    const jsonText = extractGeminiJsonText(responseJson);
    if (!jsonText) {
      throw new VisionFallbackError("empty_response");
    }

    let parsedPayload: RawVisionPayload;
    try {
      const raw = JSON.parse(jsonText);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("not_object");
      }
      parsedPayload = raw as RawVisionPayload;
    } catch {
      throw new VisionFallbackError("invalid_json");
    }

    const idRole = effectiveIdentityRole(options.role, options.identityRole, options.sourceFieldKey);
    const validated = mapAndValidateVisionPayload(parsedPayload, triggerEval.targetType, idRole);
    const { merged, filledKeys } = mergeWithLocalExtraction(options.localResult, validated);

    if (!filledKeys.length) {
      return emit("no_gain", triggerEval.reason, [], validated.documentType);
    }

    const res = emit("filled", triggerEval.reason, filledKeys, merged.documentType);
    return { ...res, extraction: merged, used: true };
  } catch (error) {
    const isAbort =
      controller.signal.aborted ||
      (error instanceof Error && (error.name === "AbortError" || error.message.toLowerCase().includes("abort")));
    if (isAbort) {
      return emit("timeout", triggerEval.reason, [], triggerEval.targetType, "timeout");
    }
    const code = error instanceof VisionFallbackError ? error.code : "network_error";
    return emit("error", triggerEval.reason, [], triggerEval.targetType, code);
  } finally {
    clearTimeout(timer);
  }
}
