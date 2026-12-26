// P1-1 — Moteur déterministe de taxonomie des 9 causes d'erreur des dossiers Komisio.
// Aucun appel réseau, aucune écriture DB, aucune PII dans errorCauseSignals.
import { criticalReadingIssues } from "./provider-arbitration";

export const ORDER_ERROR_CAUSE_VERSION = 1;

/**
 * Dossiers historiques strictement exclus du classifieur et du backfill (CDC P1-1 §2.4 & §4.1).
 * Liste codée en dur pour empêcher tout retraitement accidentel.
 */
export const EXCLUDED_HISTORICAL_ORDER_NUMBERS = [59, 64, 65, 67] as const;

const EXCLUDED_HISTORICAL_ORDER_SET = new Set<number>(EXCLUDED_HISTORICAL_ORDER_NUMBERS);

export function isExcludedHistoricalOrderNumber(orderNumber: number): boolean {
  return EXCLUDED_HISTORICAL_ORDER_SET.has(orderNumber);
}

/**
 * Feature flag de double écriture (CDC P1-1 §1.6).
 * Désactivé par défaut tant que ERROR_CAUSE_CLASSIFIER_ENABLED !== "true" / "1".
 */
export function isErrorCauseClassifierEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.ERROR_CAUSE_CLASSIFIER_ENABLED?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export const ORDER_ERROR_CAUSES = [
  "RESELLER_HUMAN_ERROR",
  "OCR_ERROR",
  "HOLDER_MISMATCH",
  "MISSING_OR_INVALID_DOCUMENT",
  "LEGITIMATE_SIV24_REFUSAL",
  "KOMISIO_BUG",
  "DUPLICATE_RETRY_ATTEMPT",
  "ABANDONED_ORDER",
  "CORRECTED_AND_ACCEPTED",
] as const;

export type OrderErrorCause = (typeof ORDER_ERROR_CAUSES)[number];

export const ERROR_CAUSE_CONFIDENCES = [
  "AUTO_CONFIRMED",
  "AUTO_PRESUMED",
  "MANUAL_VERIFIED",
] as const;

export type ErrorCauseConfidence = (typeof ERROR_CAUSE_CONFIDENCES)[number];

export type ErrorCauseRuleId =
  | "R00"
  | "R01"
  | "R02"
  | "R03"
  | "R04"
  | "R05"
  | "R06"
  | "R07"
  | "R08"
  | "R09"
  | "R10"
  | "R11"
  | "R12"
  | "R13"
  | "R14"
  | "EXCLUDED";

export type OcrDiffField = "registration" | "vin" | "formulaNumber" | "holderIdentity";

export const OCR_DIFF_FIELDS: readonly OcrDiffField[] = [
  "registration",
  "vin",
  "formulaNumber",
  "holderIdentity",
] as const;

export type TechnicalErrorKind =
  | "HTTP_5XX"
  | "SYNC_ERROR"
  | "INTERNAL_EXCEPTION"
  | "STATUS_INCONSISTENCY";

export interface ErrorCauseSignals {
  submissionStatus?: string;
  externalStatus?: string;
  externalErrorCode?: string;
  responseHttpStatus?: number;
  responseCode?: string;
  ocrRegistration?: "MANUAL_REQUIRED_EMPTY" | "MANUAL_REQUIRED" | "DONE" | "DONE_EMPTY" | "PENDING";
  holderLen?: number;
  holderType?: "MORALE" | "PHYSIQUE" | "UNKNOWN";
  replacesOrderNumber?: number;
  chainRootNumber?: number;
  criteriaUnchanged?: boolean;
  auditCode?: string;
  missingCount?: number;
  missingAttachmentKeys?: string[];
  ocrDiffFields?: OcrDiffField[];
  technicalErrorKind?: TechnicalErrorKind;
  preflightIssueOnExtractedField?: boolean;
  /** Champs critiques (VIN, C.1) dont la lecture OCR était divergente ou peu sûre avant la soumission. */
  ocrConflictFields?: CriticalOcrField[];
  /** Champs critiques corrigés par rapport à la tentative précédente, la valeur initiale venant de l'OCR. */
  ocrCorrectionFields?: CriticalOcrField[];
}

export type CriticalOcrField = "vin" | "holderIdentity";
export const CRITICAL_OCR_FIELDS: readonly CriticalOcrField[] = ["vin", "holderIdentity"] as const;

export interface OrderEventInput {
  status: string;
  createdAt: Date | string;
}

export interface SubmissionInput {
  id: string;
  status: string;
  externalStatus?: string | null;
  externalReference?: string | null;
  externalError?: string | null;
  error?: string | null;
  syncError?: string | null;
  responseHttpStatus?: number | null;
  responseCode?: string | null;
  firstFailureHttpStatus?: number | null;
  firstFailureCode?: string | null;
  reviewRequired?: boolean;
  issues?: unknown;
  missing?: unknown;
  sourceFields?: unknown;
  overrides?: unknown;
  payload?: unknown;
  submittedAt?: Date | string | null;
}

export interface WhatsAppFileInput {
  fieldKey?: string | null;
  ocrStatus: string;
  extraction?: unknown;
}

export interface WhatsAppDraftInput {
  id?: string;
  number?: number;
  status?: string;
  orderId?: string | null;
  replacesOrderId?: string | null;
  ocrState?: unknown;
  fields?: unknown;
  files?: WhatsAppFileInput[];
}

export interface DocumentInput {
  fieldKey: string;
  kind: string;
}

export interface AuditLogInput {
  action: string;
  targetId: string;
  details?: unknown;
}

export interface OrderClassificationInput {
  id: string;
  number: number;
  userId: string;
  serviceId: string;
  status: string;
  fields?: unknown;
  createdAt: Date | string;
  errorCause?: OrderErrorCause | null;
  errorCauseConfidence?: ErrorCauseConfidence | null;
  errorCauseRule?: string | null;
  errorCauseLockedByHuman?: boolean;
  errorCauseVersion?: number;
  events?: OrderEventInput[];
  submission?: SubmissionInput | null;
  draft?: WhatsAppDraftInput | null;
  documents?: DocumentInput[];
  /** Optional list of required attachment fieldKeys for this service/form. */
  requiredAttachmentKeys?: string[];
  auditLogs?: AuditLogInput[];
}

export interface SubmissionCauseDecision {
  errorCause: OrderErrorCause | null;
  errorCauseConfidence: ErrorCauseConfidence | null;
  errorCauseRule: ErrorCauseRuleId;
  errorCauseSignals: ErrorCauseSignals;
  firstFailureHttpStatus: number | null;
  firstFailureCode: string | null;
}

export interface OrderCauseDecision {
  orderId: string;
  orderNumber: number;
  excluded: boolean;
  lockedByHuman: boolean;
  errorCause: OrderErrorCause | null;
  errorCauseConfidence: ErrorCauseConfidence | null;
  errorCauseRule: ErrorCauseRuleId;
  errorCauseSignals: ErrorCauseSignals;
  underlyingErrorCause: OrderErrorCause | null;
  rootOrderId: string | null;
  submissionDecision: SubmissionCauseDecision | null;
}

const CODE_TOKEN_RE = /^[A-Z][A-Z0-9_]{2,80}$/;
const EXT_CODE_EXTRACT_RE = /\b([A-Z][A-Z0-9_]{3,})\b/;
const FIELD_KEY_RE = /^[a-z][a-z0-9_]{1,60}$/;
const DOCUMENT_REFUSAL_CODE_RE = /^(PIECE_|DOCUMENT_|JUSTIFICATIF_)/;
const INTERNAL_EXCEPTION_RE =
  /\b(TypeError|SyntaxError|ReferenceError|RangeError|URIError|PrismaClient|JSON\.parse|Unexpected token|Cannot read propert|invalid payload|mapping error|parse error|internal error|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b/i;

const EXTRACTED_ISSUE_KEY_RE =
  /(registration|vin|formula|holder|titulaire|birth|naissance|department|departement|buyer|acquereur|given_?name|surname|prenom|nom|address|adresse|postal|city|commune|date|ocr)/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toTimestamp(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * Normalise une valeur de critère pour comparaison (minuscules, sans espaces).
 */
export function normalizeCriterionValue(value: unknown): string | null {
  const s = asTrimmedString(value);
  if (!s) return null;
  const normalized = s.toLowerCase().replace(/\s+/g, "");
  return normalized.length > 0 ? normalized : null;
}

/**
 * Extrait le premier code technique [A-Z][A-Z0-9_]{3,} de externalError (CDC §2.1).
 */
export function extractExternalErrorCode(externalError?: string | null): string | null {
  if (!externalError) return null;
  const match = EXT_CODE_EXTRACT_RE.exec(externalError);
  return match ? match[1] : null;
}

/**
 * Détermine l'état OCR de la carte grise sur les WhatsAppFile du brouillon lié (CDC §2.1).
 */
export function inspectOcrRegistration(
  files?: WhatsAppFileInput[] | null,
): {
  ocrRegEmpty: boolean;
  ocrRegistration?: ErrorCauseSignals["ocrRegistration"];
} {
  if (!files || files.length === 0) return { ocrRegEmpty: false };
  const regFiles = files.filter((f) => f.fieldKey === "registration_certificate");
  if (regFiles.length === 0) return { ocrRegEmpty: false };

  let anyManualRequiredEmpty = false;
  let anyManualRequired = false;
  let anyDone = false;
  let anyDoneEmpty = false;
  let anyPending = false;

  for (const file of regFiles) {
    const extraction = asRecord(file.extraction);
    const fields = asRecord(extraction?.fields);
    const hasExtractedValue =
      fields !== null &&
      Object.values(fields).some((v) => asTrimmedString(v) !== null);

    if (file.ocrStatus === "MANUAL_REQUIRED") {
      anyManualRequired = true;
      if (!hasExtractedValue) anyManualRequiredEmpty = true;
    } else if (file.ocrStatus === "DONE") {
      if (hasExtractedValue) anyDone = true;
      else anyDoneEmpty = true;
    } else if (file.ocrStatus === "PENDING") {
      anyPending = true;
    }
  }

  if (anyManualRequiredEmpty) {
    return { ocrRegEmpty: true, ocrRegistration: "MANUAL_REQUIRED_EMPTY" };
  }
  if (anyDone) return { ocrRegEmpty: false, ocrRegistration: "DONE" };
  if (anyDoneEmpty) return { ocrRegEmpty: false, ocrRegistration: "DONE_EMPTY" };
  if (anyManualRequired) return { ocrRegEmpty: false, ocrRegistration: "MANUAL_REQUIRED" };
  if (anyPending) return { ocrRegEmpty: false, ocrRegistration: "PENDING" };
  return { ocrRegEmpty: false };
}

/**
 * Extrait longueur et type du titulaire depuis payload.ancienTitulaire (CDC §2.1).
 */
export function extractHolderMetrics(payload: unknown): {
  holderLen: number | null;
  holderType: "MORALE" | "PHYSIQUE" | "UNKNOWN" | null;
  holderValue: string | null;
} {
  const root = asRecord(payload);
  const ancien = asRecord(root?.ancienTitulaire);
  if (!ancien) {
    return { holderLen: null, holderType: null, holderValue: null };
  }

  const rawName = ancien.nomOuRaisonSociale;
  const trimmedName = typeof rawName === "string" ? rawName.trim() : "";
  const hasNameProp = "nomOuRaisonSociale" in ancien;
  const holderLen = hasNameProp ? trimmedName.length : null;

  const rawType = asTrimmedString(ancien.typePersonne)?.toUpperCase();
  let holderType: "MORALE" | "PHYSIQUE" | "UNKNOWN" | null = null;
  if (rawType === "MORALE" || rawType === "PM" || rawType === "PERSONNE_MORALE") {
    holderType = "MORALE";
  } else if (rawType === "PHYSIQUE" || rawType === "PP" || rawType === "PERSONNE_PHYSIQUE") {
    holderType = "PHYSIQUE";
  } else if (rawType) {
    holderType = "UNKNOWN";
  }

  return {
    holderLen,
    holderType,
    holderValue: trimmedName.length > 0 ? trimmedName : null,
  };
}

/**
 * Détecte un blocage facturation dans AuditLog (CDC §2.1, cas #25 et #26).
 */
export function detectAuditAccounting(
  auditLogs: AuditLogInput[] | undefined,
  submissionId: string | undefined,
  orderId: string,
): { matched: boolean; auditCode?: string } {
  if (!auditLogs || auditLogs.length === 0) return { matched: false };
  const validTargets = new Set<string>([orderId]);
  if (submissionId) validTargets.add(submissionId);

  for (const log of auditLogs) {
    if (!validTargets.has(log.targetId)) continue;
    if (log.action === "PRESIDENTSIV_BILLING_BLOCK_NOTIFIED") {
      return { matched: true, auditCode: "PRESIDENTSIV_BILLING_BLOCK_NOTIFIED" };
    }
    if (log.action === "PRESIDENTSIV_SUBMISSION_UNCONFIRMED") {
      const details = asRecord(log.details);
      const code = asTrimmedString(details?.code);
      if (code === "ACCOUNTING_CUSTOMER_REQUIRED") {
        return { matched: true, auditCode: "ACCOUNTING_CUSTOMER_REQUIRED" };
      }
    }
  }
  return { matched: false };
}

function getOrderField(order: OrderClassificationInput, key: OcrDiffField): string | null {
  const fields = asRecord(order.fields);
  const direct = asTrimmedString(fields?.[key]);
  if (direct) return direct;
  if (key === "holderIdentity") {
    return extractHolderMetrics(order.submission?.payload).holderValue;
  }
  return null;
}

/**
 * Compare les critères métier de deux dossiers (CDC §2.1).
 * Même userId, même serviceId, et égalité normalisée de vin, registration, formulaNumber, holderIdentity.
 * Si holderIdentity est nul d'un côté, fallback sur payload.ancienTitulaire.nomOuRaisonSociale.
 */
export function sameCriteria(a: OrderClassificationInput, b: OrderClassificationInput): boolean {
  if (a.userId !== b.userId || a.serviceId !== b.serviceId) return false;

  const vinA = normalizeCriterionValue(getOrderField(a, "vin"));
  const vinB = normalizeCriterionValue(getOrderField(b, "vin"));
  const regA = normalizeCriterionValue(getOrderField(a, "registration"));
  const regB = normalizeCriterionValue(getOrderField(b, "registration"));
  const holderA = normalizeCriterionValue(getOrderField(a, "holderIdentity"));
  const holderB = normalizeCriterionValue(getOrderField(b, "holderIdentity"));
  const formulaA = normalizeCriterionValue(getOrderField(a, "formulaNumber"));
  const formulaB = normalizeCriterionValue(getOrderField(b, "formulaNumber"));

  if (!vinA || !vinB || vinA !== vinB) return false;
  if (!regA || !regB || regA !== regB) return false;
  if (!holderA || !holderB || holderA !== holderB) return false;

  // formulaNumber: if present on one side, must match the other side.
  if (formulaA !== formulaB) return false;

  return true;
}

export function hasPassedThroughActionRequired(order: OrderClassificationInput): boolean {
  if (order.status === "ACTION_REQUIRED") return true;
  if (!order.events) return false;
  return order.events.some((e) => e.status === "ACTION_REQUIRED");
}

function wasInActionRequiredAt(order: OrderClassificationInput, atTimeMs: number): boolean {
  if (!order.events || order.events.length === 0) {
    return order.status === "ACTION_REQUIRED";
  }
  const sorted = [...order.events].sort(
    (x, y) => toTimestamp(x.createdAt) - toTimestamp(y.createdAt),
  );
  let latestStatus: string | null = null;
  for (const ev of sorted) {
    if (toTimestamp(ev.createdAt) <= atTimeMs) {
      latestStatus = ev.status;
    } else {
      break;
    }
  }
  if (latestStatus !== null) {
    return latestStatus === "ACTION_REQUIRED";
  }
  return order.status === "ACTION_REQUIRED";
}

function extractSubmittedFieldValue(
  submission: SubmissionInput | null | undefined,
  key: OcrDiffField,
): string | null {
  if (!submission) return null;
  const sourceFields = asRecord(submission.sourceFields);
  const overrides = asRecord(submission.overrides);
  const fromOverride = asTrimmedString(overrides?.[key]);
  if (fromOverride) return fromOverride;
  const fromSource = asTrimmedString(sourceFields?.[key]);
  if (fromSource) return fromSource;

  const payload = asRecord(submission.payload);
  if (!payload) return null;
  if (key === "holderIdentity") {
    return extractHolderMetrics(payload).holderValue;
  }
  const vehicule = asRecord(payload.vehicule);
  if (key === "registration") {
    return (
      asTrimmedString(vehicule?.immatriculation) ??
      asTrimmedString(payload.immatriculation) ??
      asTrimmedString(payload.registration)
    );
  }
  if (key === "vin") {
    return (
      asTrimmedString(vehicule?.vin) ??
      asTrimmedString(payload.vin)
    );
  }
  if (key === "formulaNumber") {
    return (
      asTrimmedString(vehicule?.numeroFormule) ??
      asTrimmedString(payload.numeroFormule) ??
      asTrimmedString(payload.formulaNumber)
    );
  }
  return null;
}

function extractOcrFieldValue(
  draft: WhatsAppDraftInput | null | undefined,
  key: OcrDiffField,
): string | null {
  if (!draft) return null;
  const ocrState = asRecord(draft.ocrState);
  const automatic = asRecord(ocrState?.automatic);
  const fromAuto = asTrimmedString(automatic?.[key]);
  if (fromAuto) return fromAuto;

  const files = draft.files ?? [];
  for (const file of files) {
    // Only compare registration_certificate OCR fields for vehicle/holder keys (never buyer_* documents).
    if (file.fieldKey && file.fieldKey !== "registration_certificate") continue;
    const extraction = asRecord(file.extraction);
    const fields = asRecord(extraction?.fields);
    const val = asTrimmedString(fields?.[key]);
    if (val) return val;
  }
  return null;
}

/**
 * Détecte un écart explicite OCR vs valeur soumise sur les 4 champs autorisés (CDC §2.2 R11 & §2.3).
 * Exclut strictement tous les champs buyer_*.
 */
export function detectOcrResellerDiffs(
  order: OrderClassificationInput,
  ocrRegEmpty: boolean,
): OcrDiffField[] {
  if (ocrRegEmpty) return [];
  const diffs: OcrDiffField[] = [];
  for (const key of OCR_DIFF_FIELDS) {
    const ocrVal = normalizeCriterionValue(extractOcrFieldValue(order.draft, key));
    const subVal = normalizeCriterionValue(extractSubmittedFieldValue(order.submission, key));
    if (ocrVal && subVal && ocrVal !== subVal) {
      diffs.push(key);
    }
  }
  return diffs;
}

/** Lectures OCR concurrentes, conflit interne ou confiance limite sur le VIN ou C.1 (ancien titulaire). */
export function detectCriticalOcrConflicts(order: OrderClassificationInput): CriticalOcrField[] {
  const files = order.draft?.files ?? [];
  if (!files.length) return [];
  try {
    // Une confirmation du revendeur ne supprime pas le conflit OCR qui précédait la soumission.
    return criticalReadingIssues(files.map((file) => ({ fieldKey: file.fieldKey, extraction: file.extraction }))).map((issue) => issue.key);
  } catch {
    return [];
  }
}

const HOLDER_OVERRIDE_KEYS = ["holderIdentity", "ancienNom", "titulaireNom", "identiteTitulaire", "nomOuRaisonSociale", "champIdentite", "identiteProfessionnel", "nomPrenom"];
const VIN_OVERRIDE_KEYS = ["vin", "numeroSerie", "confirmerNumeroSerie"];

function submittedCriticalValue(order: OrderClassificationInput, key: CriticalOcrField): string | null {
  const overrides = asRecord(order.submission?.overrides);
  if (overrides) {
    for (const alias of key === "vin" ? VIN_OVERRIDE_KEYS : HOLDER_OVERRIDE_KEYS) {
      const v = asTrimmedString(overrides[alias]);
      if (v) return v;
    }
  }
  return extractSubmittedFieldValue(order.submission, key) ?? asTrimmedString(asRecord(order.fields)?.[key]);
}

function ocrCriticalReadings(order: OrderClassificationInput, key: CriticalOcrField): string[] {
  const out: string[] = [];
  const automatic = asRecord(asRecord(order.draft?.ocrState)?.automatic);
  const auto = asTrimmedString(automatic?.[key]);
  if (auto) out.push(auto);
  for (const file of order.draft?.files ?? []) {
    if (file.fieldKey === "excluded_document" || file.fieldKey === "buyer_identity") continue;
    const extraction = asRecord(file.extraction);
    for (const record of [asRecord(extraction?.fields), asRecord(extraction?.providerFields)]) {
      const v = asTrimmedString(record?.[key]);
      if (v) out.push(v);
    }
  }
  return out;
}

const criticalNorm = (key: CriticalOcrField, value: string | null) => {
  const n = normalizeCriterionValue(value);
  return n && key === "vin" ? n.replace(/[^A-Z0-9]/g, "") : n;
};

/** Correction d'une lecture OCR du VIN ou de C.1 entre deux tentatives :
 * la valeur soumise change par rapport à la tentative précédente, et la valeur précédente
 * correspond à une lecture OCR (précédente ou courante) ou ce champ avait un conflit OCR. */
export function detectOcrCorrectionsBetweenAttempts(
  order: OrderClassificationInput,
  previous: OrderClassificationInput | null | undefined,
): CriticalOcrField[] {
  if (!previous) return [];
  const conflicts = new Set([...detectCriticalOcrConflicts(order), ...detectCriticalOcrConflicts(previous)]);
  const corrected: CriticalOcrField[] = [];
  for (const key of CRITICAL_OCR_FIELDS) {
    const before = criticalNorm(key, submittedCriticalValue(previous, key));
    const after = criticalNorm(key, submittedCriticalValue(order, key));
    if (!before || !after || before === after) continue;
    const readings = [...ocrCriticalReadings(previous, key), ...ocrCriticalReadings(order, key)].map((v) => criticalNorm(key, v));
    if (readings.includes(before) || conflicts.has(key)) corrected.push(key);
  }
  return corrected;
}

function countNonEmptyArray(value: unknown): number {
  if (!Array.isArray(value)) return 0;
  return value.filter((item) => {
    if (typeof item === "string") return item.trim().length > 0;
    return item !== null && item !== undefined;
  }).length;
}

function hasExtractedFieldIssue(issues: unknown): boolean {
  if (!Array.isArray(issues)) return false;
  for (const issue of issues) {
    if (typeof issue === "string") {
      if (EXTRACTED_ISSUE_KEY_RE.test(issue)) return true;
      continue;
    }
    const obj = asRecord(issue);
    if (!obj) continue;
    const candidates = [obj.field, obj.fieldKey, obj.key, obj.code, obj.message];
    for (const c of candidates) {
      if (typeof c === "string" && EXTRACTED_ISSUE_KEY_RE.test(c)) {
        return true;
      }
    }
  }
  return false;
}

function detectStatusInconsistency(order: OrderClassificationInput): boolean {
  const sub = order.submission;
  if (!sub) return false;
  if (sub.externalStatus === "FAILED" && order.status === "COMPLETED") {
    return true;
  }
  if (
    sub.status === "SUBMITTED" &&
    sub.externalStatus === "COMPLETED" &&
    order.status === "ACTION_REQUIRED"
  ) {
    return true;
  }
  return false;
}

/**
 * Filtre strictement les signaux pour garantir zéro PII (CDC §1.5).
 */
export function sanitizeErrorCauseSignals(raw: ErrorCauseSignals): ErrorCauseSignals {
  const out: ErrorCauseSignals = {};

  if (typeof raw.submissionStatus === "string" && CODE_TOKEN_RE.test(raw.submissionStatus)) {
    out.submissionStatus = raw.submissionStatus;
  }
  if (typeof raw.externalStatus === "string" && CODE_TOKEN_RE.test(raw.externalStatus)) {
    out.externalStatus = raw.externalStatus;
  }
  if (typeof raw.externalErrorCode === "string" && CODE_TOKEN_RE.test(raw.externalErrorCode)) {
    out.externalErrorCode = raw.externalErrorCode;
  }
  if (
    typeof raw.responseHttpStatus === "number" &&
    Number.isInteger(raw.responseHttpStatus) &&
    raw.responseHttpStatus >= 100 &&
    raw.responseHttpStatus <= 599
  ) {
    out.responseHttpStatus = raw.responseHttpStatus;
  }
  if (typeof raw.responseCode === "string" && CODE_TOKEN_RE.test(raw.responseCode)) {
    out.responseCode = raw.responseCode;
  }
  if (
    raw.ocrRegistration === "MANUAL_REQUIRED_EMPTY" ||
    raw.ocrRegistration === "MANUAL_REQUIRED" ||
    raw.ocrRegistration === "DONE" ||
    raw.ocrRegistration === "DONE_EMPTY" ||
    raw.ocrRegistration === "PENDING"
  ) {
    out.ocrRegistration = raw.ocrRegistration;
  }
  if (typeof raw.holderLen === "number" && Number.isInteger(raw.holderLen) && raw.holderLen >= 0) {
    out.holderLen = raw.holderLen;
  }
  if (raw.holderType === "MORALE" || raw.holderType === "PHYSIQUE" || raw.holderType === "UNKNOWN") {
    out.holderType = raw.holderType;
  }
  if (
    typeof raw.replacesOrderNumber === "number" &&
    Number.isInteger(raw.replacesOrderNumber) &&
    raw.replacesOrderNumber > 0
  ) {
    out.replacesOrderNumber = raw.replacesOrderNumber;
  }
  if (
    typeof raw.chainRootNumber === "number" &&
    Number.isInteger(raw.chainRootNumber) &&
    raw.chainRootNumber > 0
  ) {
    out.chainRootNumber = raw.chainRootNumber;
  }
  if (typeof raw.criteriaUnchanged === "boolean") {
    out.criteriaUnchanged = raw.criteriaUnchanged;
  }
  if (typeof raw.auditCode === "string" && CODE_TOKEN_RE.test(raw.auditCode)) {
    out.auditCode = raw.auditCode;
  }
  if (
    typeof raw.missingCount === "number" &&
    Number.isInteger(raw.missingCount) &&
    raw.missingCount >= 0
  ) {
    out.missingCount = raw.missingCount;
  }
  if (Array.isArray(raw.missingAttachmentKeys)) {
    const safeKeys = raw.missingAttachmentKeys.filter(
      (k): k is string => typeof k === "string" && FIELD_KEY_RE.test(k),
    );
    if (safeKeys.length > 0) out.missingAttachmentKeys = safeKeys;
  }
  if (Array.isArray(raw.ocrDiffFields)) {
    const allowed = new Set<string>(OCR_DIFF_FIELDS);
    const safeFields = raw.ocrDiffFields.filter(
      (k): k is OcrDiffField => typeof k === "string" && allowed.has(k),
    );
    if (safeFields.length > 0) out.ocrDiffFields = safeFields;
  }
  if (
    raw.technicalErrorKind === "HTTP_5XX" ||
    raw.technicalErrorKind === "SYNC_ERROR" ||
    raw.technicalErrorKind === "INTERNAL_EXCEPTION" ||
    raw.technicalErrorKind === "STATUS_INCONSISTENCY"
  ) {
    out.technicalErrorKind = raw.technicalErrorKind;
  }
  if (typeof raw.preflightIssueOnExtractedField === "boolean") {
    out.preflightIssueOnExtractedField = raw.preflightIssueOnExtractedField;
  }
  for (const signal of ["ocrConflictFields", "ocrCorrectionFields"] as const) {
    const list = raw[signal];
    if (Array.isArray(list)) {
      const safe = list.filter((k): k is CriticalOcrField => k === "vin" || k === "holderIdentity");
      if (safe.length > 0) out[signal] = [...new Set(safe)];
    }
  }

  return out;
}

export interface RetryChainMetadata {
  /** Null if standalone order (chain size < 2); otherwise id of smallest-number order in chain. */
  rootOrderId: string | null;
  chainRootNumber: number | null;
  /** Ordered list of order IDs in this chain (sorted by number ascending). */
  memberOrderIds: string[];
  /** Order ID that this order explicitly replaces via WhatsAppDraft.replacesOrderId. */
  replacesOrderId: string | null;
  replacesOrderNumber: number | null;
  /** Order ID of a subsequent submitted order that replaces this order via replacesOrderId. */
  replacedByOrderId: string | null;
  /** Previous order in chain (by number ascending), if any. */
  previousOrderId: string | null;
  /** Whether criteria are identical to the previous/replaced order. */
  criteriaUnchanged: boolean | null;
  /** Whether any posterior order in the chain is COMPLETED or externalStatus='COMPLETED'. */
  hasPosteriorCompleted: boolean;
}

/**
 * Construit les chaînes de tentatives (composantes connexes via replacesOrderId + sameCriteria
 * quand le dossier antérieur est passé par ACTION_REQUIRED) — CDC §2.1 & §2.3.
 */
export function buildRetryChains(
  orders: OrderClassificationInput[],
): Map<string, RetryChainMetadata> {
  const byId = new Map<string, OrderClassificationInput>();
  for (const o of orders) {
    if (!isExcludedHistoricalOrderNumber(o.number)) {
      byId.set(o.id, o);
    }
  }

  const eligible = [...byId.values()].sort((a, b) => a.number - b.number);
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let cur = parent.get(id) ?? id;
    while (cur !== (parent.get(cur) ?? cur)) {
      cur = parent.get(cur) ?? cur;
    }
    parent.set(id, cur);
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const oa = byId.get(ra)!;
    const ob = byId.get(rb)!;
    if (oa.number <= ob.number) parent.set(rb, ra);
    else parent.set(ra, rb);
  };

  for (const o of eligible) parent.set(o.id, o.id);

  const replacedByMap = new Map<string, string>();
  const replacesMap = new Map<string, string>();

  // 1. Edges from WhatsAppDraft.replacesOrderId
  for (const o of eligible) {
    const targetId = o.draft?.replacesOrderId ?? null;
    if (targetId && byId.has(targetId) && targetId !== o.id) {
      union(targetId, o.id);
      replacesMap.set(o.id, targetId);
      replacedByMap.set(targetId, o.id);
    }
  }

  // 2. Edges from sameCriteria where earlier order passed through ACTION_REQUIRED
  for (let i = 0; i < eligible.length; i++) {
    const earlier = eligible[i];
    if (!hasPassedThroughActionRequired(earlier)) continue;
    for (let j = i + 1; j < eligible.length; j++) {
      const later = eligible[j];
      if (sameCriteria(earlier, later)) {
        union(earlier.id, later.id);
      }
    }
  }

  // Group into connected components
  const groups = new Map<string, OrderClassificationInput[]>();
  for (const o of eligible) {
    const root = find(o.id);
    const list = groups.get(root) ?? [];
    list.push(o);
    groups.set(root, list);
  }

  const result = new Map<string, RetryChainMetadata>();
  for (const members of groups.values()) {
    members.sort((a, b) => a.number - b.number);
    const isChain = members.length >= 2;
    const root = members[0];
    const memberIds = members.map((m) => m.id);

    for (let idx = 0; idx < members.length; idx++) {
      const cur = members[idx];
      const prev = idx > 0 ? members[idx - 1] : null;
      const replacesId = replacesMap.get(cur.id) ?? null;
      const replacesOrder = replacesId ? byId.get(replacesId) ?? null : null;
      const replacedById = replacedByMap.get(cur.id) ?? null;

      const compareTarget = replacesOrder ?? prev;
      const criteriaUnchanged = compareTarget ? sameCriteria(compareTarget, cur) : null;

      const hasPosteriorCompleted = members
        .slice(idx + 1)
        .some(
          (later) =>
            later.status === "COMPLETED" || later.submission?.externalStatus === "COMPLETED",
        );

      result.set(cur.id, {
        rootOrderId: isChain ? root.id : null,
        chainRootNumber: isChain ? root.number : null,
        memberOrderIds: memberIds,
        replacesOrderId: replacesId,
        replacesOrderNumber: replacesOrder ? replacesOrder.number : null,
        replacedByOrderId: replacedById,
        previousOrderId: prev ? prev.id : null,
        criteriaUnchanged,
        hasPosteriorCompleted,
      });
    }
  }

  return result;
}

/**
 * Évalue les règles de tentative de soumission (R01–R03, R07–R14) indépendamment des règles
 * de cycle de vie Order (R00, R04, R05, R06).
 */
export function classifySubmissionAttempt(
  order: OrderClassificationInput,
  chainMeta?: RetryChainMetadata,
  previousAttempt?: OrderClassificationInput | null,
): SubmissionCauseDecision {
  const sub = order.submission ?? null;
  const extCode = extractExternalErrorCode(sub?.externalError);
  const { ocrRegEmpty, ocrRegistration } = inspectOcrRegistration(order.draft?.files);
  const { holderLen, holderType } = extractHolderMetrics(sub?.payload);
  const auditAccounting = detectAuditAccounting(order.auditLogs, sub?.id, order.id);

  const effectiveHttpStatus = sub?.responseHttpStatus ?? sub?.firstFailureHttpStatus ?? null;
  const effectiveResponseCode = sub?.responseCode ?? sub?.firstFailureCode ?? null;

  const firstFailureHttpStatus =
    sub?.firstFailureHttpStatus ??
    (sub?.responseHttpStatus && sub.responseHttpStatus >= 400 ? sub.responseHttpStatus : null);
  const firstFailureCode =
    sub?.firstFailureCode ??
    (sub?.responseCode && sub.responseCode.trim().length > 0 ? sub.responseCode.trim() : null) ??
    (auditAccounting.matched ? auditAccounting.auditCode ?? null : null);

  const baseSignals: ErrorCauseSignals = {
    submissionStatus: sub?.status,
    externalStatus: sub?.externalStatus ?? undefined,
    externalErrorCode: extCode ?? undefined,
    responseHttpStatus: effectiveHttpStatus ?? undefined,
    responseCode: effectiveResponseCode ?? undefined,
    ocrRegistration,
    holderLen: holderLen ?? undefined,
    holderType: holderType ?? undefined,
    replacesOrderNumber: chainMeta?.replacesOrderNumber ?? undefined,
    chainRootNumber: chainMeta?.chainRootNumber ?? undefined,
    criteriaUnchanged: chainMeta?.criteriaUnchanged ?? undefined,
    auditCode: auditAccounting.auditCode,
  };

  // R01: submission.status='UNKNOWN' et externalReference IS NULL
  if (sub && sub.status === "UNKNOWN" && !asTrimmedString(sub.externalReference)) {
    return {
      errorCause: "KOMISIO_BUG",
      errorCauseConfidence: "AUTO_CONFIRMED",
      errorCauseRule: "R01",
      errorCauseSignals: sanitizeErrorCauseSignals(baseSignals),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  // R02: 409 ACCOUNTING_CUSTOMER_REQUIRED ou auditAccounting
  const isAccounting409 =
    (sub?.responseHttpStatus === 409 && sub.responseCode === "ACCOUNTING_CUSTOMER_REQUIRED") ||
    (sub?.firstFailureHttpStatus === 409 &&
      sub.firstFailureCode === "ACCOUNTING_CUSTOMER_REQUIRED");
  if (isAccounting409 || auditAccounting.matched) {
    return {
      errorCause: "KOMISIO_BUG",
      errorCauseConfidence: "AUTO_CONFIRMED",
      errorCauseRule: "R02",
      errorCauseSignals: sanitizeErrorCauseSignals(baseSignals),
      firstFailureHttpStatus: firstFailureHttpStatus ?? (isAccounting409 ? 409 : null),
      firstFailureCode: firstFailureCode ?? "ACCOUNTING_CUSTOMER_REQUIRED",
    };
  }

  // R03: HTTP >= 500, syncError technique (hors historiques déjà exclus), erreur parsing/mapping interne, incohérence statut
  if (effectiveHttpStatus !== null && effectiveHttpStatus >= 500) {
    return {
      errorCause: "KOMISIO_BUG",
      errorCauseConfidence: "AUTO_CONFIRMED",
      errorCauseRule: "R03",
      errorCauseSignals: sanitizeErrorCauseSignals({
        ...baseSignals,
        technicalErrorKind: "HTTP_5XX",
      }),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }
  if (sub && asTrimmedString(sub.syncError)) {
    return {
      errorCause: "KOMISIO_BUG",
      errorCauseConfidence: "AUTO_CONFIRMED",
      errorCauseRule: "R03",
      errorCauseSignals: sanitizeErrorCauseSignals({
        ...baseSignals,
        technicalErrorKind: "SYNC_ERROR",
      }),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }
  if (sub?.error && INTERNAL_EXCEPTION_RE.test(sub.error)) {
    return {
      errorCause: "KOMISIO_BUG",
      errorCauseConfidence: "AUTO_PRESUMED",
      errorCauseRule: "R03",
      errorCauseSignals: sanitizeErrorCauseSignals({
        ...baseSignals,
        technicalErrorKind: "INTERNAL_EXCEPTION",
      }),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }
  if (detectStatusInconsistency(order)) {
    return {
      errorCause: "KOMISIO_BUG",
      errorCauseConfidence: "AUTO_PRESUMED",
      errorCauseRule: "R03",
      errorCauseSignals: sanitizeErrorCauseSignals({
        ...baseSignals,
        technicalErrorKind: "STATUS_INCONSISTENCY",
      }),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  // R07: ocrRegEmpty et extCode IN ('IDENTITE_TITULAIRE_INVALIDE','DOSSIER_INTROUVABLE')
  if (
    ocrRegEmpty &&
    (extCode === "IDENTITE_TITULAIRE_INVALIDE" || extCode === "DOSSIER_INTROUVABLE")
  ) {
    return {
      errorCause: "OCR_ERROR",
      errorCauseConfidence: "AUTO_PRESUMED",
      errorCauseRule: "R07",
      errorCauseSignals: sanitizeErrorCauseSignals(baseSignals),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  // R08: holderType='MORALE' et holderLen < 3, ou holderLen = 0
  if (
    holderLen !== null &&
    ((holderType === "MORALE" && holderLen < 3) || holderLen === 0)
  ) {
    return {
      errorCause: "OCR_ERROR",
      errorCauseConfidence: "AUTO_PRESUMED",
      errorCauseRule: "R08",
      errorCauseSignals: sanitizeErrorCauseSignals(baseSignals),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  // R09: extCode IN ('ACQUEREUR_REFUSE','D1_ACQUEREUR_REFUSE') (motifs %ACQUEREUR_REFUSE)
  if (extCode && extCode.endsWith("ACQUEREUR_REFUSE")) {
    return {
      errorCause: "HOLDER_MISMATCH",
      errorCauseConfidence: "AUTO_CONFIRMED",
      errorCauseRule: "R09",
      errorCauseSignals: sanitizeErrorCauseSignals(baseSignals),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  // R10: submission.missing non vide, pièce exigée absente des Document ATTACHMENT, ou code SIV24 pièce
  const missingCount = countNonEmptyArray(sub?.missing);
  const attachmentKeys = new Set(
    (order.documents ?? [])
      .filter((d) => d.kind === "ATTACHMENT")
      .map((d) => d.fieldKey),
  );
  const missingAttachmentKeys = (order.requiredAttachmentKeys ?? []).filter(
    (key) => !attachmentKeys.has(key),
  );
  const hasExplicitDocRefusalCode = Boolean(extCode && DOCUMENT_REFUSAL_CODE_RE.test(extCode));

  if (hasExplicitDocRefusalCode || missingCount > 0 || missingAttachmentKeys.length > 0) {
    return {
      errorCause: "MISSING_OR_INVALID_DOCUMENT",
      errorCauseConfidence: hasExplicitDocRefusalCode ? "AUTO_CONFIRMED" : "AUTO_PRESUMED",
      errorCauseRule: "R10",
      errorCauseSignals: sanitizeErrorCauseSignals({
        ...baseSignals,
        missingCount: missingCount > 0 ? missingCount : undefined,
        missingAttachmentKeys:
          missingAttachmentKeys.length > 0 ? missingAttachmentKeys : undefined,
      }),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  const ocrConflictFields = detectCriticalOcrConflicts(order);
  const ocrCorrectionFields = detectOcrCorrectionsBetweenAttempts(order, previousAttempt);

  // R11: Écart explicite OCR vs soumis sur registration, vin, formulaNumber, holderIdentity (sans ocrRegEmpty, jamais buyer_*)
  // Affinage P2 : si chaque écart porte sur le VIN ou C.1 et corrige une lecture OCR (conflit OCR sur ce champ,
  // ou valeur de la tentative précédente issue de l'OCR puis corrigée), la cause est l'erreur OCR, pas le revendeur.
  const ocrDiffFields = detectOcrResellerDiffs(order, ocrRegEmpty);
  if (ocrDiffFields.length > 0) {
    const ocrExplained = ocrDiffFields.every(
      (field) =>
        (field === "vin" || field === "holderIdentity") &&
        (ocrConflictFields.includes(field) || ocrCorrectionFields.includes(field)),
    );
    if (ocrExplained) {
      return {
        errorCause: "OCR_ERROR",
        errorCauseConfidence: "AUTO_PRESUMED",
        errorCauseRule: "R11",
        errorCauseSignals: sanitizeErrorCauseSignals({
          ...baseSignals,
          ocrDiffFields,
          ocrConflictFields,
          ocrCorrectionFields,
        }),
        firstFailureHttpStatus,
        firstFailureCode,
      };
    }
    return {
      errorCause: "RESELLER_HUMAN_ERROR",
      errorCauseConfidence: "AUTO_PRESUMED",
      errorCauseRule: "R11",
      errorCauseSignals: sanitizeErrorCauseSignals({
        ...baseSignals,
        ocrDiffFields,
      }),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  // R12: externalStatus='FAILED' et code métier SIV24 non technique
  // Affinage P2 : un refus précédé d'un conflit OCR (ou d'une lecture peu sûre) sur le VIN ou C.1,
  // ou qui suit la correction d'une lecture OCR entre deux tentatives, n'est pas présumé légitime.
  if (sub?.externalStatus === "FAILED" && extCode && (ocrConflictFields.length > 0 || ocrCorrectionFields.length > 0)) {
    return {
      errorCause: "OCR_ERROR",
      errorCauseConfidence: "AUTO_PRESUMED",
      errorCauseRule: "R12",
      errorCauseSignals: sanitizeErrorCauseSignals({
        ...baseSignals,
        ocrConflictFields,
        ocrCorrectionFields,
      }),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }
  if (sub?.externalStatus === "FAILED" && extCode) {
    return {
      errorCause: "LEGITIMATE_SIV24_REFUSAL",
      errorCauseConfidence: "AUTO_PRESUMED",
      errorCauseRule: "R12",
      errorCauseSignals: sanitizeErrorCauseSignals(baseSignals),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  // R13: internalPreflightBlock (NEEDS_REVIEW et submittedAt IS NULL) -> Sub uniquement
  if (sub && sub.status === "NEEDS_REVIEW" && !sub.submittedAt) {
    const issueOnExtracted = hasExtractedFieldIssue(sub.issues);
    return {
      errorCause: issueOnExtracted ? "OCR_ERROR" : null,
      errorCauseConfidence: issueOnExtracted ? "AUTO_PRESUMED" : null,
      errorCauseRule: "R13",
      errorCauseSignals: sanitizeErrorCauseSignals({
        ...baseSignals,
        preflightIssueOnExtractedField: issueOnExtracted,
      }),
      firstFailureHttpStatus,
      firstFailureCode,
    };
  }

  // R14: Aucune règle
  return {
    errorCause: null,
    errorCauseConfidence: null,
    errorCauseRule: "R14",
    errorCauseSignals: sanitizeErrorCauseSignals(baseSignals),
    firstFailureHttpStatus,
    firstFailureCode,
  };
}

/**
 * Classifie un ensemble de dossiers (avec calcul des chaînes de tentatives R04/R05/rootOrderId).
 * Respecte strictement :
 * - l'exclusion en dur des dossiers historiques #59, #64, #65, #67
 * - le verrou humain R00 (errorCauseLockedByHuman = true)
 * - l'ordre de priorité R00 -> R14 (CDC P1-1 §2.2).
 */
export function classifyOrdersBatch(
  orders: OrderClassificationInput[],
): Map<string, OrderCauseDecision> {
  const byId = new Map<string, OrderClassificationInput>();
  for (const o of orders) byId.set(o.id, o);

  const chains = buildRetryChains(orders);
  const sorted = [...orders].sort((a, b) => a.number - b.number);

  // First pass: evaluate attempt-level cause for every eligible order so R04/R05/R06 can reference underlyingErrorCause.
  const subDecisions = new Map<string, SubmissionCauseDecision>();
  for (const order of sorted) {
    if (isExcludedHistoricalOrderNumber(order.number)) continue;
    const meta = chains.get(order.id);
    const previousId = meta?.replacesOrderId ?? meta?.previousOrderId ?? null;
    const previous = previousId && previousId !== order.id ? byId.get(previousId) ?? null : null;
    subDecisions.set(order.id, classifySubmissionAttempt(order, meta, previous));
  }

  const results = new Map<string, OrderCauseDecision>();

  for (const order of sorted) {
    // Hard-coded exclusion of historical orders #59, #64, #65, #67
    if (isExcludedHistoricalOrderNumber(order.number)) {
      results.set(order.id, {
        orderId: order.id,
        orderNumber: order.number,
        excluded: true,
        lockedByHuman: Boolean(order.errorCauseLockedByHuman),
        errorCause: order.errorCause ?? null,
        errorCauseConfidence: order.errorCauseConfidence ?? null,
        errorCauseRule: "EXCLUDED",
        errorCauseSignals: {},
        underlyingErrorCause: null,
        rootOrderId: null,
        submissionDecision: null,
      });
      continue;
    }

    const meta = chains.get(order.id);
    const subDecision = subDecisions.get(order.id)!;

    // R00: Verrou humain prioritaire sur tout
    if (order.errorCauseLockedByHuman) {
      results.set(order.id, {
        orderId: order.id,
        orderNumber: order.number,
        excluded: false,
        lockedByHuman: true,
        errorCause: order.errorCause ?? null,
        errorCauseConfidence: "MANUAL_VERIFIED",
        errorCauseRule: "R00",
        errorCauseSignals: subDecision.errorCauseSignals,
        underlyingErrorCause: null,
        rootOrderId: meta?.rootOrderId ?? null,
        submissionDecision: order.submission ? subDecision : null,
      });
      continue;
    }

    // R01, R02, R03 (KOMISIO_BUG) take priority over lifecycle rules R04, R05, R06
    if (
      subDecision.errorCauseRule === "R01" ||
      subDecision.errorCauseRule === "R02" ||
      subDecision.errorCauseRule === "R03"
    ) {
      results.set(order.id, {
        orderId: order.id,
        orderNumber: order.number,
        excluded: false,
        lockedByHuman: false,
        errorCause: subDecision.errorCause,
        errorCauseConfidence: subDecision.errorCauseConfidence,
        errorCauseRule: subDecision.errorCauseRule,
        errorCauseSignals: subDecision.errorCauseSignals,
        underlyingErrorCause: null,
        rootOrderId: meta?.rootOrderId ?? null,
        submissionDecision: order.submission ? subDecision : null,
      });
      continue;
    }

    const passedActionRequired = hasPassedThroughActionRequired(order);

    // R04: Chaîne avec un dossier postérieur COMPLETED (ou externalStatus='COMPLETED'),
    // et le dossier lui-même est passé par ACTION_REQUIRED ou a été remplacé.
    if (
      meta?.hasPosteriorCompleted &&
      (passedActionRequired || meta.replacedByOrderId !== null)
    ) {
      results.set(order.id, {
        orderId: order.id,
        orderNumber: order.number,
        excluded: false,
        lockedByHuman: false,
        errorCause: "CORRECTED_AND_ACCEPTED",
        errorCauseConfidence: "AUTO_CONFIRMED",
        errorCauseRule: "R04",
        errorCauseSignals: subDecision.errorCauseSignals,
        underlyingErrorCause: subDecision.errorCause,
        rootOrderId: meta.rootOrderId,
        submissionDecision: order.submission ? subDecision : null,
      });
      continue;
    }

    // R05: Maillon non racine, sameCriteria avec le maillon précédent passé par ACTION_REQUIRED,
    // créé alors que le précédent était encore ACTION_REQUIRED (redépôt sans lien replacesOrderId).
    if (meta && meta.previousOrderId && !meta.replacesOrderId) {
      const prevOrder = byId.get(meta.previousOrderId);
      if (
        prevOrder &&
        hasPassedThroughActionRequired(prevOrder) &&
        sameCriteria(prevOrder, order) &&
        wasInActionRequiredAt(prevOrder, toTimestamp(order.createdAt))
      ) {
        const prevResult = results.get(prevOrder.id);
        const prevUnderlying =
          prevResult?.underlyingErrorCause ??
          prevResult?.errorCause ??
          subDecisions.get(prevOrder.id)?.errorCause ??
          null;

        results.set(order.id, {
          orderId: order.id,
          orderNumber: order.number,
          excluded: false,
          lockedByHuman: false,
          errorCause: "DUPLICATE_RETRY_ATTEMPT",
          errorCauseConfidence: "AUTO_CONFIRMED",
          errorCauseRule: "R05",
          errorCauseSignals: sanitizeErrorCauseSignals({
            ...subDecision.errorCauseSignals,
            criteriaUnchanged: true,
            chainRootNumber: meta.chainRootNumber ?? undefined,
          }),
          underlyingErrorCause: prevUnderlying,
          rootOrderId: meta.rootOrderId,
          submissionDecision: order.submission ? subDecision : null,
        });
        continue;
      }
    }

    // R06: Order.status='CANCELLED', passé par ACTION_REQUIRED, annulé sans lien de remplacement
    // vers un dossier suivant soumis, sans R01-R03.
    if (
      order.status === "CANCELLED" &&
      passedActionRequired &&
      !meta?.replacedByOrderId
    ) {
      results.set(order.id, {
        orderId: order.id,
        orderNumber: order.number,
        excluded: false,
        lockedByHuman: false,
        errorCause: "ABANDONED_ORDER",
        errorCauseConfidence: "AUTO_PRESUMED",
        errorCauseRule: "R06",
        errorCauseSignals: subDecision.errorCauseSignals,
        underlyingErrorCause: subDecision.errorCause,
        rootOrderId: meta?.rootOrderId ?? null,
        submissionDecision: order.submission ? subDecision : null,
      });
      continue;
    }

    // R13 applies to Submission only (order stays unclassified, rule R13)
    if (subDecision.errorCauseRule === "R13") {
      results.set(order.id, {
        orderId: order.id,
        orderNumber: order.number,
        excluded: false,
        lockedByHuman: false,
        errorCause: null,
        errorCauseConfidence: null,
        errorCauseRule: "R13",
        errorCauseSignals: subDecision.errorCauseSignals,
        underlyingErrorCause: null,
        rootOrderId: meta?.rootOrderId ?? null,
        submissionDecision: order.submission ? subDecision : null,
      });
      continue;
    }

    // R07..R12, R14: propagated from submission attempt decision
    results.set(order.id, {
      orderId: order.id,
      orderNumber: order.number,
      excluded: false,
      lockedByHuman: false,
      errorCause: subDecision.errorCause,
      errorCauseConfidence: subDecision.errorCauseConfidence,
      errorCauseRule: subDecision.errorCauseRule,
      errorCauseSignals: subDecision.errorCauseSignals,
      underlyingErrorCause: null,
      rootOrderId: meta?.rootOrderId ?? null,
      submissionDecision: order.submission ? subDecision : null,
    });
  }

  return results;
}

/**
 * Classifie un dossier isolé (raccourci pratique autour de classifyOrdersBatch).
 */
export function classifySingleOrder(
  order: OrderClassificationInput,
  relatedOrders: OrderClassificationInput[] = [],
): OrderCauseDecision {
  const all = [order, ...relatedOrders.filter((r) => r.id !== order.id)];
  return classifyOrdersBatch(all).get(order.id)!;
}
