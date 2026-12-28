import { geminiGenerationConfig } from "./gemini-generation-config";
import { supplementGeminiFirst, type GeminiFirstFallbackReason, type ValidatedVision } from "./gemini-first";
import { createSign } from "node:crypto";
import type { DocumentExtraction, DocumentRole, DocumentType } from "../document-extraction";
import { isSupportingDocumentSource } from "../document-prefill";
import { textDate } from "../labelled-text";
import { frenchBirthDistrict } from "../paris-arrondissement";
import { registrationNumber } from "../vehicle-identifiers";
import { classifyPersonType, hasMoraleNameSignal } from "../person-type";

export const VISION_AI_MAX_CONFIDENCE = 88;
export const VISION_AI_DEFAULT_MODEL = "gemini-3.5-flash-lite";
export const VISION_AI_DEFAULT_TIMEOUT_MS = 12_000;
export const VISION_AI_DEFAULT_MAX_CALLS_PER_DRAFT = 3;
export const VISION_AI_DEFAULT_VERTEX_LOCATION = "europe-west1";
export const VISION_AI_LOW_CONFIDENCE_THRESHOLD = 60;
export const VISION_AI_PROTECT_LOCAL_CONFIDENCE = 90;
/** Mode \`always\` : confiance attribuée aux champs Gemini validés (>= 90 pour la priorité CG, < 99 MRZ). */
export const VISION_AI_ALWAYS_FIELD_CONFIDENCE = 92;
export const VISION_AI_DEFAULT_MAX_CALLS_PER_DRAFT_ALWAYS = 10;

export type VisionAiMode = "fallback" | "always";

/** \`OCR_VISION_AI_MODE\` : \`always\` (insensible à la casse, trim) ; toute autre valeur ou absence => \`fallback\`. */
export function parseVisionAiMode(raw: string | undefined): VisionAiMode {
  return raw?.trim().toLowerCase() === "always" ? "always" : "fallback";
}

export type VisionAiDetectedDocumentKind =
  | "registration_certificate"
  | "buyer_identity"
  | "sale_certificate"
  | "address_proof"
  | "supporting_document"
  | "unknown";
const VISION_AI_MAX_INLINE_BYTES = 10 * 1024 * 1024;
const DRAFT_COUNTER_MAX_ENTRIES = 5_000;
const DRAFT_COUNTER_TTL_MS = 24 * 60 * 60 * 1000;
const EU_LOCATION_PATTERN = /^europe-[a-z0-9-]+$/i;

export type VisionAiProvider = "vertex-eu" | "gemini-api";
export type VisionAiTriggerReason = "manual_required" | "low_confidence" | "missing_critical_fields" | "always_mode" | "none";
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
  mode: VisionAiMode;
  strategy?: "gemini_first" | "local_first";
  localOcrSkipped?: boolean;
  localOcrFallbackReason?: GeminiFirstFallbackReason | null;
  totalLatencyMs?: number;
  reclassifiedFrom?: string;
  reclassifiedTo?: string;
  /** Nombre total de tentatives HTTP Gemini lorsque des erreurs transitoires ont été retentées. */
  attempts?: number;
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
  geminiFirst?: boolean;
  ocrStatus?: "DONE" | "MANUAL_REQUIRED";
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  /** Injectable pour des tests déterministes (aucun délai réel). */
  sleepImpl?: (ms: number) => Promise<void>;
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
  mode: VisionAiMode;
  reclassifiedFrom?: string;
  reclassifiedTo?: string;
  geminiValidated?: ValidatedVision;
  requiresLocalOcr?: "special_document" | "multiple_documents";
};

type ServiceAccountCredentials = {
  client_email: string;
  private_key: string;
  token_uri?: string;
};

type ResolvedConfig =
  | {
      enabled: false;
      mode: VisionAiMode;
      model: string;
      timeoutMs: number;
      maxCallsPerDraft: number;
    }
  | {
      enabled: true;
      mode: VisionAiMode;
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
      mode: VisionAiMode;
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
  holderSiret?: string | null;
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
  saleMultipleBuyers?: boolean | null;
  sellerIdentity?: string | null;
  sellerPersonType?: string | null;
  sellerSiret?: string | null;
  buyerLastName?: string | null;
  buyerFirstName?: string | null;
  buyerBirthDate?: string | null;
  buyerBirthPlace?: string | null;
  deliveryAddress?: string | null;
  detectedDocumentKind?: string | null;
  supplementaryLines?: string[] | null;
  specialDocument?: boolean | null;
  multipleDocuments?: boolean | null;
};

const draftCallCounts = new Map<string, { count: number; updatedAt: number }>();
const vertexTokenCache = new Map<string, { token: string; expiresAt: number }>();

/** Resets in-memory per-draft counters and Vertex token cache (for unit tests). */
let retrySleepForTests: ((ms: number) => Promise<void>) | null = null;
/** Tests uniquement : remplace l'attente entre deux tentatives Gemini (aucun délai réel). */
export function setVisionAiRetrySleepForTests(sleep: ((ms: number) => Promise<void>) | null): void {
  retrySleepForTests = sleep;
}

export function resetVisionAiStateForTests(): void {
  retrySleepForTests = null;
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

/** Gemini-first is limited to the enabled always mode with usable credentials and remaining quota. */
export function isGeminiFirstEligible(options: {
  localOnly?: boolean;
  draftId?: string | null;
  draftVisionAiCalls?: number;
  env?: Record<string, string | undefined>;
}): boolean {
  if (options.localOnly) return false;
  const config = resolveVisionAiConfig(options.env ?? process.env);
  if (!config.enabled || config.mode !== "always" || "configError" in config) return false;
  if (options.draftId && getDraftVisionAiCallCount(options.draftId, options.draftVisionAiCalls ?? 0) >= config.maxCallsPerDraft)
    return false;
  return true;
}

export function geminiFirstIdentityRole(role?: DocumentRole, identityRole?: DocumentRole, sourceFieldKey?: string | null): DocumentRole {
  return effectiveIdentityRole(role, identityRole, sourceFieldKey);
}

export function resolveVisionAiConfig(env: Record<string, string | undefined> = process.env): ResolvedConfig {
  const model = env.OCR_VISION_AI_MODEL?.trim() || VISION_AI_DEFAULT_MODEL;
  const timeoutMs = parseBoundedInt(env.OCR_VISION_AI_TIMEOUT_MS, VISION_AI_DEFAULT_TIMEOUT_MS, 1_000, 60_000);
  const mode = parseVisionAiMode(env.OCR_VISION_AI_MODE);
  const maxCallsPerDraft = parseBoundedInt(
    env.OCR_VISION_AI_MAX_CALLS_PER_DRAFT,
    mode === "always" ? VISION_AI_DEFAULT_MAX_CALLS_PER_DRAFT_ALWAYS : VISION_AI_DEFAULT_MAX_CALLS_PER_DRAFT,
    1,
    20,
  );

  if (env.OCR_VISION_AI_ENABLED !== "true") {
    return { enabled: false, mode, model, timeoutMs, maxCallsPerDraft };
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
      mode,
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
      mode,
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
        mode,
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
        mode,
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
      mode,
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
      mode,
      provider: "gemini-api",
      model,
      timeoutMs,
      maxCallsPerDraft,
      configError: "missing_credentials",
    };
  }

  return {
    enabled: true,
    mode,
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
    if (!providerFields.holderIdentity?.trim() && !fields.holderIdentity?.trim()) missing.push("holderIdentity");
    if (!providerFields.holderPersonType?.trim()) missing.push("holderPersonType");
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

function buildResponseSchema(
  targetType: "registration" | "identity" | "sale" | "unknown",
  includeDetectedKind = false,
): Record<string, unknown> {
  const nullableString = { type: "STRING", nullable: true };
  const baseProps: Record<string, unknown> = {
    documentType: {
      type: "STRING",
      enum: ["registration", "identity", "sale", "other"],
    },
  };

  if (includeDetectedKind) {
    // Mode always : classification explicite du type de pièce (nullable si indéterminé).
    baseProps.detectedDocumentKind = {
      type: "STRING",
      enum: [
        "registration_certificate",
        "buyer_identity",
        "sale_certificate",
        "address_proof",
        "supporting_document",
        "unknown",
      ],
      nullable: true,
    };
  }

  if (targetType === "registration" || targetType === "unknown") {
    Object.assign(baseProps, {
      registration: nullableString,
      vin: nullableString,
      formulaNumber: nullableString,
      holderIdentity: nullableString,
      holderAddress: nullableString,
      holderPersonType: { type: "STRING", enum: ["PHYSIQUE", "MORALE"], nullable: true },
      holderSiret: nullableString,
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
      sellerIdentity: nullableString,
      sellerPersonType: { type: "STRING", enum: ["PHYSIQUE", "MORALE"], nullable: true },
      sellerSiret: nullableString,
      saleMultipleBuyers: { type: "BOOLEAN", nullable: true },
    });
  }

  return {
    type: "OBJECT",
    properties: baseProps,
    required: ["documentType"],
  };
}

function buildPrompt(targetType: "registration" | "identity" | "sale" | "unknown", includeDetectedKind = false): string {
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
      "Document attendu : Certificat d'immatriculation (carte grise). Extraire A (registration), E (vin), numéro de formule (formulaNumber), C.1 (holderIdentity sans civilité M./Mme), C.3 (holderAddress complète avec CP 5 chiffres et ville), holderPersonType, holderSiret, B (firstRegistration), I (certificateIssueDate), P.6 (fiscalPower entier). holderPersonType : PHYSIQUE uniquement si C.1 est une personne individuelle (prénom + nom, ou civilité M./MR/MME/MLLE + nom de personne). holderPersonType : MORALE pour toute société, entreprise, commerce, établissement, enseigne, camping, club, hôtel, résidence, association, mairie/commune, administration, garage, concession, holding, fondation, syndicat, même SANS forme juridique SAS/SARL/SA/EURL/SCI, et dès qu'un tampon commercial, SIRET, SIREN, RCS, CEDEX ou BP est visible sur le document. holderSiret : numéro SIRET (14 chiffres) ou SIREN (9 chiffres) visible sur le document ou son tampon si le titulaire est une personne morale, chiffres uniquement, sinon null. Plaque FNI (ancien format avant 2009, ex. 1234 AB 75) : ces cartes grises n'ont pas de numéro de formule ; extraire alors certificateIssueDate (champ I, date d'émission du certificat) si lisible.",
    );
  } else if (targetType === "identity") {
    sharedRules.push(
      "Document attendu : Pièce d'identité française/européenne (CNI, passeport, permis). Extraire nom de famille (lastName), prénom(s) (firstName), date de naissance (birthDate), lieu de naissance (birthPlace), sexe M ou F (sex), adresse si verso visible (address), département/pays de naissance si visibles.",
    );
  } else if (targetType === "sale") {
    sharedRules.push(
      "Document attendu : Certificat de cession (Cerfa 15776). Extraire plaque (registration), VIN (vin), date de cession (saleDate), nom complet de l'acquéreur (saleBuyerFullName), nom/prénom/naissance/adresse de l'acquéreur (section NOUVEAU PROPRIÉTAIRE uniquement, jamais le vendeur).",
      "Sur un Certificat de cession (Cerfa 15776), la section « Ancien propriétaire » désigne l'ancien titulaire (équivalent C.1 de la carte grise). Extraire uniquement depuis cette section : sellerIdentity (raison sociale complète, ou nom et prénom d'un particulier, sans civilité), sellerPersonType (MORALE si la case « Personne morale » est cochée ; PHYSIQUE si la case « Personne physique ou entreprise individuelle » est cochée ; si aucune case n'est lisible, MORALE pour une société, entreprise, commerce, association ou établissement, ou si un SIRET/SIREN ou un tampon commercial de l'ancien propriétaire est visible), sellerSiret (SIRET 14 chiffres ou SIREN 9 chiffres réellement inscrit dans la case de l'ancien propriétaire ou sur son tampon, chiffres uniquement). Ne jamais attribuer à l'ancien propriétaire les informations du nouveau propriétaire, et inversement. Les libellés imprimés vides ne sont pas des valeurs. saleMultipleBuyers : true uniquement si la section « Nouveau propriétaire » indique clairement plusieurs acquéreurs distincts ou un cotitulaire ; false si un seul acquéreur est lisible ; null si incertain. Ignorer les libellés génériques imprimés du formulaire.",
    );
  } else {
    sharedRules.push(
      "Identifie d'abord documentType ('registration' pour carte grise, 'identity' pour CNI/passeport/permis, 'sale' pour certificat de cession, 'other' sinon) puis remplis uniquement les champs lisibles correspondants et null pour tout le reste.",
      "Sur un Certificat de cession (Cerfa 15776), la section « Ancien propriétaire » désigne l'ancien titulaire (équivalent C.1 de la carte grise). Extraire uniquement depuis cette section : sellerIdentity (raison sociale complète, ou nom et prénom d'un particulier, sans civilité), sellerPersonType (MORALE si la case « Personne morale » est cochée ; PHYSIQUE si la case « Personne physique ou entreprise individuelle » est cochée ; si aucune case n'est lisible, MORALE pour une société, entreprise, commerce, association ou établissement, ou si un SIRET/SIREN ou un tampon commercial de l'ancien propriétaire est visible), sellerSiret (SIRET 14 chiffres ou SIREN 9 chiffres réellement inscrit dans la case de l'ancien propriétaire ou sur son tampon, chiffres uniquement). Ne jamais attribuer à l'ancien propriétaire les informations du nouveau propriétaire, et inversement. Les libellés imprimés vides ne sont pas des valeurs. saleMultipleBuyers : true uniquement si la section « Nouveau propriétaire » indique clairement plusieurs acquéreurs distincts ou un cotitulaire ; false si un seul acquéreur est lisible ; null si incertain. Ignorer les libellés génériques imprimés du formulaire.",
    );
  }

  if (includeDetectedKind) {
    sharedRules.push(
      "detectedDocumentKind : 'registration_certificate' (carte grise), 'buyer_identity' (CNI/passeport/permis/titre de séjour), 'sale_certificate' (certificat de cession), 'address_proof' (justificatif de domicile ou attestation d'hébergement), 'supporting_document' (autre pièce), ou null si indéterminable. Ne classe une pièce structurée que si c'est certain.",
    );
    if (targetType === "unknown") {
      sharedRules.push(
        "Si la pièce est un justificatif de domicile, extrais uniquement l'adresse complète visible (address) du titulaire du justificatif.",
      );
    }
  }

  return sharedRules.join("\n");
}

const DETECTED_KIND_TO_DOCUMENT_TYPE: Partial<Record<VisionAiDetectedDocumentKind, DocumentType>> = {
  registration_certificate: "registration",
  buyer_identity: "identity",
  sale_certificate: "sale",
  address_proof: "address",
};

/** Normalise detectedDocumentKind (ou, à défaut, documentType) renvoyé par Gemini. */
function normalizeDetectedKind(payload: RawVisionPayload): VisionAiDetectedDocumentKind | null {
  const raw = typeof payload.detectedDocumentKind === "string" ? payload.detectedDocumentKind.trim().toLowerCase() : "";
  const aliases: Record<string, VisionAiDetectedDocumentKind> = {
    registration_certificate: "registration_certificate",
    registration: "registration_certificate",
    buyer_identity: "buyer_identity",
    identity_document: "buyer_identity",
    identity: "buyer_identity",
    sale_certificate: "sale_certificate",
    sale: "sale_certificate",
    address_proof: "address_proof",
    address: "address_proof",
    supporting_document: "supporting_document",
    other: "supporting_document",
    unknown: "unknown",
  };
  if (raw) return aliases[raw] ?? null;
  if (payload.documentType === "registration") return "registration_certificate";
  if (payload.documentType === "identity") return "buyer_identity";
  if (payload.documentType === "sale") return "sale_certificate";
  return null;
}

/** Pièce localement non classée : type unknown ou déposée comme pièce complémentaire. */
function isLocallyUnclassified(localResult: DocumentExtraction): boolean {
  return localResult.documentType === "unknown";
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

/** Erreurs Gemini transitoires : surcharge, limitation de débit, passerelle. Jamais 400/401/403/404/422 ni 500. */
export const VISION_AI_TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);
/** 1 appel + 2 nouvelles tentatives courtes au maximum. */
export const VISION_AI_MAX_ATTEMPTS = 3;
const VISION_AI_RETRY_BACKOFF_MS = [500, 1100];
/** Un en-tête Retry-After n'est respecté que s'il reste court. */
const VISION_AI_MAX_RETRY_AFTER_MS = 2_000;
/** Temps minimal conservé pour la tentative suivante. */
const VISION_AI_RETRY_MIN_ATTEMPT_MS = 1_500;

export function isTransientVisionAiNetworkError(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof VisionFallbackError) return false;
  if (error.name === "AbortError" || error.name === "TimeoutError") return false;
  const code = String((error as { code?: unknown }).code ?? (error.cause as { code?: unknown } | undefined)?.code ?? "");
  if (/^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/.test(code)) return true;
  // fetch (undici) signale une panne réseau par un TypeError "fetch failed".
  return error instanceof TypeError || /fetch failed|network|socket hang up/i.test(error.message);
}

function retryAfterMs(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - Date.now();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms <= VISION_AI_MAX_RETRY_AFTER_MS ? ms : null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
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

function validateCompanyIdentifier(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const digits = String(raw).replace(/\D/g, "");
  return /^(?:\d{9}|\d{14})$/.test(digits) ? digits : null;
}

function hasCivilityPrefix(raw: unknown): boolean {
  return typeof raw === "string" && /^(?:M\.?|MR\.?|MME\.?|MLLE\.?|MONSIEUR|MADAME)\s+/i.test(raw.trim());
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
  const classified = classifyPersonType(clean, { civilityFound: inferredPersonType === "PHYSIQUE" });
  if (classified === "MORALE") inferredPersonType = "MORALE";
  else if (!inferredPersonType && classified) inferredPersonType = classified;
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
  addressProof = false,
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
    const holderSiret = validateCompanyIdentifier(payload.holderSiret);
    if (holderSiret) {
      providerFields.holderSiret = holderSiret;
      // Un SIRET/SIREN lu sur la carte grise établit une personne morale, sauf civilité explicite.
      if (providerFields.holderPersonType !== "MORALE" && !(holder && hasCivilityPrefix(payload.holderIdentity))) {
        providerFields.holderPersonType = "MORALE";
      }
    }
    // Un nom d'entreprise reconnu ne peut pas être rétrogradé en personne physique par Gemini.
    if (providerFields.holderPersonType === "PHYSIQUE" && holder && hasMoraleNameSignal(holder.value)) {
      providerFields.holderPersonType = "MORALE";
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
    let fullName = validatePersonalName(payload.saleBuyerFullName);
    if (!fullName && typeof payload.saleBuyerFullName === "string") {
      const parts = tidy(payload.saleBuyerFullName).split(/\s*(?:&|\+|\/|;)\s*/);
      const validatedParts = parts.map(part => validatePersonalName(part));
      if (parts.length === 2 && validatedParts.every((part): part is string => !!part && !/^(?:M|MR|MME|MLLE|MONSIEUR|MADAME|MADEMOISELLE)$/i.test(part))) {
        fullName = validatedParts.join(" et ");
      }
    }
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
    const sellerRaw = payload.sellerIdentity ?? payload.holderIdentity;
    const sellerClean = typeof sellerRaw === "string" ? tidy(sellerRaw) : "";
    const sellerLabel = /^(?:ANCIEN PROPRIETAIRE|NOUVEAU PROPRIETAIRE|JE SOUSSIGNE.*|NOM,? NOM D'USAGE.*|RAISON SOCIALE|PERSONNE MORALE|PERSONNE PHYSIQUE.*)$/i.test(normalizeUpper(sellerClean));
    const seller = sellerClean && !sellerLabel && !/[<>{}]|https?:/i.test(sellerClean) ? validateHolderIdentity(sellerClean) : null;
    const sellerIdRaw = payload.sellerSiret ?? payload.holderSiret;
    const sellerId =
      typeof sellerIdRaw === "string" && /^[\d\s.\-]+$/.test(sellerIdRaw.trim())
        ? validateCompanyIdentifier(sellerIdRaw)
        : null;
    const sellerExplicit = payload.sellerPersonType ?? payload.holderPersonType;
    let sellerType: "PHYSIQUE" | "MORALE" | undefined =
      sellerExplicit === "PHYSIQUE" || sellerExplicit === "MORALE" ? sellerExplicit : undefined;
    if (!sellerType) {
      if (sellerId) sellerType = "MORALE";
      else sellerType = seller?.inferredPersonType;
    }
    if (seller) {
      fields.holderIdentity = seller.value;
      providerFields.holderIdentity = seller.value;
    }
    if (sellerType) providerFields.holderPersonType = sellerType;
    if (sellerId) providerFields.holderSiret = sellerId;
    return { documentType: "sale", fields, providerFields };
  }

  if (addressProof) {
    // Justificatif de domicile : seule l'adresse (validée : CP 5 chiffres) est exploitée.
    const address = validateAddress(payload.address ?? payload.deliveryAddress ?? payload.holderAddress);
    if (address) {
      if (idRole === "holder_identity") {
        fields.holderAddress = address;
        providerFields.holderAddress = address;
      } else {
        fields.deliveryAddress = address;
        providerFields.deliveryAddress = address;
      }
    }
    return { documentType: "address", fields, providerFields };
  }

  return { documentType: "unknown", fields, providerFields };
}

function mergeWithLocalExtraction(
  localResult: DocumentExtraction,
  validated: { documentType: DocumentType; fields: Record<string, string>; providerFields: Record<string, string> },
  mode: VisionAiMode = "fallback",
): { merged: DocumentExtraction; filledKeys: string[] } {
  const always = mode === "always";
  const assignedConfidence = always ? VISION_AI_ALWAYS_FIELD_CONFIDENCE : VISION_AI_MAX_CONFIDENCE;
  // fallback : ne remplace qu'un champ local < 60 ; always : remplace tout champ local absent ou incertain (< 90).
  const replaceBelow = always ? VISION_AI_PROTECT_LOCAL_CONFIDENCE : VISION_AI_LOW_CONFIDENCE_THRESHOLD;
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
    // Fill missing field, or replace low-confidence local field (< 60 ; < 90 en mode always).
    if (!existingValue || existingConfidence < replaceBelow) {
      fields[key] = value;
      fieldConfidence[key] = assignedConfidence;
      if (existingConfidence < VISION_AI_PROTECT_LOCAL_CONFIDENCE) conflicts.delete(key);
      filledKeys.add(key);
    }
  }

  for (const [key, value] of Object.entries(validated.providerFields)) {
    const existingValue = providerFields[key]?.trim();
    const existingConfidence = providerConfidence[key] ?? 0;
    // holderPersonType : un MORALE lu par Gemini l'emporte sur un PHYSIQUE local issu d'une heuristique
    // (confiance <= 90 sur #90), dans les deux modes. L'inverse n'est jamais appliqué.
    if (
      key === "holderPersonType" &&
      value === "MORALE" &&
      existingValue === "PHYSIQUE" &&
      existingConfidence < 99
    ) {
      providerFields[key] = value;
      providerConfidence[key] = Math.max(assignedConfidence, existingConfidence);
      providerConflicts.delete(key);
      filledKeys.add(key);
      continue;
    }
    if (existingValue && existingConfidence >= VISION_AI_PROTECT_LOCAL_CONFIDENCE) continue;
    if (!existingValue || existingConfidence < replaceBelow) {
      providerFields[key] = value;
      providerConfidence[key] = assignedConfidence;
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
  const nextConfidence = always
    ? Math.max(
        localResult.confidence ?? 0,
        Math.min(VISION_AI_ALWAYS_FIELD_CONFIDENCE, Math.max(localResult.confidence ?? 0, 82)),
      )
    : Math.min(VISION_AI_MAX_CONFIDENCE, Math.max(localResult.confidence ?? 0, 82));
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
  const sleepImpl = options.sleepImpl ?? retrySleepForTests ?? defaultSleep;
  const logger = options.logger ?? defaultLogger;
  let attempts = 0;
  const config = resolveVisionAiConfig(env);
  const mode = config.mode;
  const always = mode === "always";

  const emit = (
    outcome: VisionAiOutcome,
    triggeredReason: VisionAiTriggerReason,
    filledKeys: string[],
    docType: string,
    errorCode?: string,
    reclassification?: { from: string; to: string },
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
      mode,
      ...(reclassification ? { reclassifiedFrom: reclassification.from, reclassifiedTo: reclassification.to } : {}),
      ...(attempts > 1 ? { attempts } : {}),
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
      mode,
      ...(reclassification ? { reclassifiedFrom: reclassification.from, reclassifiedTo: reclassification.to } : {}),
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
      mode,
    };
  }

  // Mode fallback : protection supporting_document inchangée (PR #14).
  // Mode always : la pièce complémentaire est analysée pour permettre un reclassement.
  if (!always && isSupportingDocumentSource(options.sourceFieldKey)) {
    return emit("skipped_supporting_document", "none", [], options.localResult.documentType);
  }

  let triggerEval = evaluateVisionAiTrigger({
    localResult: options.localResult,
    role: options.role,
    identityRole: options.identityRole,
    sourceFieldKey: options.sourceFieldKey,
    ocrStatus: options.ocrStatus,
  });

  if (always && !triggerEval.trigger) {
    // Mode always : chaque document passe par Gemini, même si l'OCR local est complet.
    triggerEval = { ...triggerEval, trigger: true, reason: "always_mode" };
  }

  if (!triggerEval.trigger) {
    return {
      extraction: options.localResult,
      used: false,
      outcome: "no_gain",
      triggeredReason: "none",
      filledKeys: [],
      provider: config.provider,
      model: config.model,
      mode,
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
  const deadlineAt = Date.now() + config.timeoutMs;
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  const locallyUnclassified = always && isLocallyUnclassified(options.localResult);
  // En mode always, une pièce non classée localement reçoit le schéma complet + detectedDocumentKind.
  const requestTargetType = locallyUnclassified ? "unknown" : triggerEval.targetType;

  try {
    const base64Data = Buffer.from(options.bytes.buffer, options.bytes.byteOffset, options.bytes.byteLength).toString("base64");
    const requestBody = {
      contents: [
        {
          role: "user",
          parts: [
            { text: buildPrompt(requestTargetType, always) + (options.geminiFirst ? GEMINI_FIRST_PROMPT : "") },
            { inlineData: { mimeType: options.mimeType, data: base64Data } },
          ],
        },
      ],
      generationConfig: geminiGenerationConfig(config.model, {
        responseMimeType: "application/json",
        responseSchema: options.geminiFirst
          ? addGeminiFirstSchema(buildResponseSchema(requestTargetType, always))
          : buildResponseSchema(requestTargetType, always),
      }),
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

    // Tentatives courtes sur erreur transitoire (429/502/503/504, réseau), bornées par le délai global.
    let response: Response;
    for (;;) {
      attempts++;
      let transient = false;
      let retryAfter: number | null = null;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers,
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted || attempts >= VISION_AI_MAX_ATTEMPTS || !isTransientVisionAiNetworkError(error)) throw error;
        transient = true;
        response = undefined as unknown as Response;
      }
      if (!transient) {
        if (response.ok) break;
        if (attempts >= VISION_AI_MAX_ATTEMPTS || !VISION_AI_TRANSIENT_HTTP_STATUSES.has(response.status)) {
          throw new VisionFallbackError(`http_${response.status}`);
        }
        retryAfter = retryAfterMs(response);
        try { await response.body?.cancel(); } catch { /* corps d'erreur ignoré */ }
      }
      const delay = retryAfter ?? VISION_AI_RETRY_BACKOFF_MS[Math.min(attempts - 1, VISION_AI_RETRY_BACKOFF_MS.length - 1)];
      if (deadlineAt - Date.now() < delay + VISION_AI_RETRY_MIN_ATTEMPT_MS) {
        if (!transient) throw new VisionFallbackError(`http_${response.status}`);
        throw new VisionFallbackError("network_error");
      }
      await sleepImpl(delay);
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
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

    // Reclassement automatique (mode always uniquement) d'une pièce localement non classée.
    let reclassifiedTo: DocumentType | null = null;
    if (locallyUnclassified) {
      const kind = normalizeDetectedKind(parsedPayload);
      const mapped = kind ? DETECTED_KIND_TO_DOCUMENT_TYPE[kind] : undefined;
      if (mapped && mapped !== options.localResult.documentType) reclassifiedTo = mapped;
    }

    const mappingTarget = reclassifiedTo
      ? reclassifiedTo === "registration"
        ? "registration"
        : reclassifiedTo === "identity"
          ? "identity"
          : reclassifiedTo === "sale"
            ? "sale"
            : "unknown"
      : requestTargetType;
    const validated = mapAndValidateVisionPayload(
      parsedPayload,
      mappingTarget,
      idRole,
      reclassifiedTo === "address",
    );
    const visionMerge = mergeWithLocalExtraction(options.localResult, validated, mode);
    const filledKeys = visionMerge.filledKeys;
    const multipleBuyers = validated.documentType === "sale" && parsedPayload.saleMultipleBuyers === true;
    const merged = multipleBuyers ? { ...visionMerge.merged } : visionMerge.merged;
    if (multipleBuyers) {
      // Persist a real multi-buyer signal using the existing co-holder conflict.
      merged.providerFields = { ...(merged.providerFields || {}) };
      merged.providerConflicts = [...new Set([...(merged.providerConflicts || []), "saleBuyerFullName"])];
      merged.providerConfidence = {
        ...(merged.providerConfidence || {}),
        saleBuyerFullName: always ? VISION_AI_ALWAYS_FIELD_CONFIDENCE : VISION_AI_MAX_CONFIDENCE,
      };
      if (!filledKeys.includes("saleBuyerFullName")) filledKeys.push("saleBuyerFullName");
    }

    let finalExtraction = merged;
    let reclassification: { from: string; to: string } | undefined;
    if (reclassifiedTo) {
      const hasValidatedFields =
        Object.keys(validated.fields).length > 0 || Object.keys(validated.providerFields).length > 0;
      // Reclasser seulement si Gemini a fourni au moins une valeur validée (classement « clair »).
      if (hasValidatedFields || filledKeys.length > 0) {
        finalExtraction = { ...merged, documentType: reclassifiedTo };
        reclassification = {
          from: isSupportingDocumentSource(options.sourceFieldKey)
            ? "supporting_document"
            : options.localResult.documentType,
          to: reclassifiedTo,
        };
      }
    }

    if (options.geminiFirst) {
      const supplemented = supplementGeminiFirst(validated, parsedPayload.supplementaryLines, idRole);
      const captured: ValidatedVision = { ...supplemented, ...(multipleBuyers ? { multipleBuyers: true } : {}) };
      const combined = mergeGeminiFirstData(options.localResult, captured);
      // Plusieurs pièces dans un même fichier priment : les autres pièces doivent être inspectées localement,
      // même si Gemini signale aussi une pièce « spéciale ».
      const requiresLocalOcr = parsedPayload.multipleDocuments === true
        ? "multiple_documents" as const
        : parsedPayload.specialDocument === true ? "special_document" as const : undefined;
      const hasData = Object.keys(captured.fields).length > 0 || Object.keys(captured.providerFields).length > 0;
      if (!hasData && !multipleBuyers) {
        const res = emit("no_gain", triggerEval.reason, [], validated.documentType);
        return { ...res, ...(requiresLocalOcr ? { requiresLocalOcr } : {}) };
      }
      const extraction = { ...combined.extraction };
      if (reclassifiedTo) extraction.documentType = reclassifiedTo;
      const res = emit("filled", triggerEval.reason, combined.filledKeys, extraction.documentType, undefined, reclassification);
      return {
        ...res,
        extraction,
        used: true,
        geminiValidated: captured,
        ...(requiresLocalOcr ? { requiresLocalOcr } : {}),
      };
    }

    if (!filledKeys.length && !reclassification) {
      return emit("no_gain", triggerEval.reason, [], validated.documentType);
    }

    const res = emit(
      "filled",
      triggerEval.reason,
      filledKeys,
      finalExtraction.documentType,
      undefined,
      reclassification,
    );
    return { ...res, extraction: finalExtraction, used: true };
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

const GEMINI_FIRST_PROMPT = [
  "",
  "supplementaryLines : recopier uniquement les lignes supplémentaires clairement visibles suivantes, sans rien inventer.",
  "Sur une carte grise : C.4.1 (nombre de cotitulaires) et caractéristiques techniques D.1, D.2, D.3, J, J.1, J.2, J.3, P.1, P.2, P.3, F.1, F.2, F.3, G, G.1, S.1, S.2, K, U.1, U.2, V.7, au format 'CODE: valeur', une par ligne.",
  "Sur une carte grise ou une pièce d'identité : recopier aussi exactement chaque ligne de la zone MRZ si elle est visible. Sinon, liste vide.",
  "specialDocument : true pour un certificat provisoire WW, une déclaration d'achat, une fiche d'identification du véhicule, un contrôle technique, une demande de certificat d'immatriculation, un accusé d'enregistrement de cession ou un écran de démarche SIV ; false sinon.",
  "multipleDocuments : true si le fichier contient plusieurs pièces différentes (par exemple carte grise et pièce d'identité, ou plusieurs véhicules ou personnes dans des pièces distinctes) ; false sinon.",
].join("\n");

function addGeminiFirstSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return {
    ...schema,
    properties: {
      ...(schema.properties as Record<string, unknown>),
      supplementaryLines: { type: "ARRAY", items: { type: "STRING" }, nullable: true },
      specialDocument: { type: "BOOLEAN", nullable: true },
      multipleDocuments: { type: "BOOLEAN", nullable: true },
    },
  };
}

function mergeGeminiFirstData(
  local: DocumentExtraction,
  validated: ValidatedVision,
): { extraction: DocumentExtraction; filledKeys: string[] } {
  const base = mergeWithLocalExtraction(local, validated, "always");
  const extraction: DocumentExtraction = {
    ...base.merged,
    fields: { ...base.merged.fields },
    fieldConfidence: { ...base.merged.fieldConfidence },
    conflicts: [...(base.merged.conflicts || [])],
  };
  const filled = new Set(base.filledKeys);
  const providerFields = { ...(base.merged.providerFields || {}) };
  const providerConfidence = { ...(base.merged.providerConfidence || {}) };
  const providerConflicts = new Set(base.merged.providerConflicts || []);

  for (const key of Object.keys(validated.checkedFields || {})) {
    const value = validated.fields[key];
    if (!value) continue;
    if (local.fields[key] && (local.fieldConfidence[key] ?? 0) >= 99) continue;
    extraction.fields[key] = value;
    extraction.fieldConfidence[key] = 99;
    extraction.conflicts = extraction.conflicts!.filter(item => item !== key);
    filled.add(key);
  }
  for (const key of Object.keys(validated.checkedProviderFields || {})) {
    const value = validated.providerFields[key];
    if (!value) continue;
    if (local.providerFields?.[key] && (local.providerConfidence?.[key] ?? 0) >= 99) continue;
    providerFields[key] = value;
    providerConfidence[key] = 99;
    providerConflicts.delete(key);
    filled.add(key);
  }
  if (validated.multipleBuyers) {
    providerConflicts.add("saleBuyerFullName");
    providerConfidence.saleBuyerFullName = VISION_AI_ALWAYS_FIELD_CONFIDENCE;
    filled.add("saleBuyerFullName");
  }
  if (Object.keys(providerFields).length || providerConflicts.size) {
    extraction.providerFields = providerFields;
    extraction.providerConfidence = providerConfidence;
    extraction.providerConflicts = [...providerConflicts];
  }
  if (extraction.documentType === "unknown") extraction.documentType = validated.documentType;
  if (filled.size) {
    extraction.confidence = Math.max(local.confidence ?? 0, 82);
    extraction.warnings = [...new Set([
      ...extraction.warnings,
      "Lecture complémentaire assistée : valeurs à vérifier avant validation.",
    ])];
  }
  return { extraction, filledKeys: [...filled] };
}

/**
 * Champs que l'analyseur local produit lui-même pour chaque pièce spécialisée.
 * CPI WW : le titulaire provisoire (C.1) n'est pas l'ancien titulaire et le numéro d'ordre n'est pas une formule ;
 * holderIdentity, formulaNumber, holderPersonType et holderSiret ne sont donc jamais repris de Gemini.
 */
const SPECIALIZED_LOCAL_FIELDS: Record<string, { fields: readonly string[]; providerFields: readonly string[] }> = {
  provisional_registration: {
    fields: ["registration", "vin", "firstRegistration"],
    providerFields: ["cpiOrderNumber", "certificateIssueDate", "lastName", "firstName", "holderAddress"],
  },
  purchase_declaration: {
    fields: ["registration", "vin"],
    providerFields: ["purchaseRegistration", "purchaseVin", "purchaseProfessionalName", "purchaseProfessionalSiret"],
  },
  vehicle_record: {
    fields: ["registration", "vin", "formulaNumber"],
    providerFields: [],
  },
  // Demande manuscrite : l'analyseur local n'en tire aucune valeur.
  registration_request: { fields: [], providerFields: [] },
};

function specializedCompatibleVision(localType: string, validated: ValidatedVision): ValidatedVision {
  const allowed = SPECIALIZED_LOCAL_FIELDS[localType];
  if (!allowed) return validated;
  const pick = <T,>(source: Record<string, T> | undefined, keys: readonly string[]) =>
    Object.fromEntries(Object.entries(source || {}).filter(([key]) => keys.includes(key)));
  return {
    ...validated,
    fields: pick(validated.fields, allowed.fields),
    providerFields: pick(validated.providerFields, allowed.providerFields),
    checkedFields: pick(validated.checkedFields, allowed.fields),
    checkedProviderFields: pick(validated.checkedProviderFields, allowed.providerFields),
    multipleBuyers: false,
  };
}

/** Reuse the first Gemini response after local OCR; never performs another API call. */
export function mergeGeminiFirstWithLocal(
  local: DocumentExtraction,
  first: VisionAiFallbackResult,
): { extraction: DocumentExtraction; used: boolean } {
  const validated = first.geminiValidated;
  if (!validated) return { extraction: local, used: false };
  const specializedLocal = ["provisional_registration", "registration_request", "purchase_declaration", "vehicle_record"]
    .includes(local.documentType);
  // Une lecture locale vide, faible ou partielle ne doit jamais faire perdre les champs déjà validés par Gemini,
  // y compris lorsque Gemini a demandé l'OCR local (special_document / multiple_documents).
  // mergeGeminiFirstData conserve les champs locaux déterministes (>= 90, MRZ contrôlée à 99).
  // Une pièce spécialisée reconnue localement ne reçoit de Gemini que les champs que son propre analyseur produit.
  const compatible = specializedLocal ? specializedCompatibleVision(local.documentType, validated) : validated;
  const merged = mergeGeminiFirstData(local, compatible);
  const extraction: DocumentExtraction = { ...merged.extraction };
  // Specialized local classifications must not be overwritten by a generic Gemini reading.
  if (specializedLocal) extraction.documentType = local.documentType;
  else if (extraction.documentType === "unknown" && first.extraction.documentType !== "unknown" && first.used)
    extraction.documentType = first.extraction.documentType;
  if (specializedLocal && !merged.filledKeys.length) return { extraction: local, used: false };
  const geminiHasData = Object.keys(validated.fields).length > 0 || Object.keys(validated.providerFields).length > 0;
  return { extraction, used: !specializedLocal || geminiHasData };
}

export function writeVisionAiLog(entry: VisionAiFallbackLog): void {
  defaultLogger(entry);
}
