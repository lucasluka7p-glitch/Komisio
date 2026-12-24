import assert from "node:assert/strict";
import test from "node:test";
import {
  EXCLUDED_HISTORICAL_ORDER_NUMBERS,
  classifyOrdersBatch,
  classifySingleOrder,
  isErrorCauseClassifierEnabled,
  isExcludedHistoricalOrderNumber,
  sanitizeErrorCauseSignals,
  type OrderClassificationInput,
  type OrderErrorCause,
} from "../lib/order-error-cause";
import {
  parseBackfillArgs,
  simulateBackfill,
} from "../scripts/backfill-order-error-causes";

function makeOrder(
  overrides: Partial<OrderClassificationInput> & { number: number },
): OrderClassificationInput {
  const num = overrides.number;
  return {
    id: overrides.id ?? `ord_${num}`,
    number: num,
    userId: overrides.userId ?? "user_1",
    serviceId: overrides.serviceId ?? "svc_cg",
    status: overrides.status ?? "ACTION_REQUIRED",
    fields: overrides.fields ?? {
      registration: `AA-${String(num).padStart(3, "0")}-BB`,
      vin: `VF1000000000000${String(num).padStart(2, "0")}`,
      formulaNumber: `2026AA${String(num).padStart(5, "0")}`,
      holderIdentity: `TITULAIRE_FICTIF_${num}`,
    },
    createdAt: overrides.createdAt ?? new Date(Date.UTC(2026, 10, 1, 10, num)),
    events: overrides.events ?? [
      { status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 10, 1, 10, num)) },
      { status: "ACTION_REQUIRED", createdAt: new Date(Date.UTC(2026, 10, 1, 10, num, 30)) },
    ],
    submission: overrides.submission,
    draft: overrides.draft,
    documents: overrides.documents ?? [
      { fieldKey: "registration_certificate", kind: "ATTACHMENT" },
      { fieldKey: "buyer_identity", kind: "ATTACHMENT" },
    ],
    requiredAttachmentKeys: overrides.requiredAttachmentKeys,
    auditLogs: overrides.auditLogs ?? [],
    errorCause: overrides.errorCause,
    errorCauseConfidence: overrides.errorCauseConfidence,
    errorCauseRule: overrides.errorCauseRule,
    errorCauseLockedByHuman: overrides.errorCauseLockedByHuman ?? false,
    errorCauseVersion: overrides.errorCauseVersion ?? 0,
  };
}

test("feature flag ERROR_CAUSE_CLASSIFIER_ENABLED is off by default and opts in cleanly", () => {
  assert.equal(isErrorCauseClassifierEnabled({}), false);
  assert.equal(isErrorCauseClassifierEnabled({ ERROR_CAUSE_CLASSIFIER_ENABLED: "false" }), false);
  assert.equal(isErrorCauseClassifierEnabled({ ERROR_CAUSE_CLASSIFIER_ENABLED: "0" }), false);
  assert.equal(isErrorCauseClassifierEnabled({ ERROR_CAUSE_CLASSIFIER_ENABLED: "" }), false);
  assert.equal(isErrorCauseClassifierEnabled({ ERROR_CAUSE_CLASSIFIER_ENABLED: "true" }), true);
  assert.equal(isErrorCauseClassifierEnabled({ ERROR_CAUSE_CLASSIFIER_ENABLED: "TRUE" }), true);
  assert.equal(isErrorCauseClassifierEnabled({ ERROR_CAUSE_CLASSIFIER_ENABLED: " 1 " }), true);
});

test("historical dossiers #59, #64, #65, #67 are hard-excluded from classification and chains", () => {
  assert.deepEqual([...EXCLUDED_HISTORICAL_ORDER_NUMBERS], [59, 64, 65, 67]);
  for (const num of [59, 64, 65, 67]) {
    assert.equal(isExcludedHistoricalOrderNumber(num), true);
    const dec = classifySingleOrder(
      makeOrder({
        number: num,
        submission: {
          id: `sub_${num}`,
          status: "UNKNOWN",
          externalReference: null,
          syncError: "HISTORICAL_SYNC_ERROR",
        },
      }),
    );
    assert.equal(dec.excluded, true);
    assert.equal(dec.errorCauseRule, "EXCLUDED");
    assert.equal(dec.errorCause, null);
    assert.equal(dec.submissionDecision, null);
  }
  assert.equal(isExcludedHistoricalOrderNumber(58), false);
  assert.equal(isExcludedHistoricalOrderNumber(68), false);
});

test("R00: human lock preserves existing cause and MANUAL_VERIFIED even over R01 bug", () => {
  const order = makeOrder({
    number: 100,
    errorCauseLockedByHuman: true,
    errorCause: "RESELLER_HUMAN_ERROR",
    errorCauseConfidence: "MANUAL_VERIFIED",
    submission: {
      id: "sub_100",
      status: "UNKNOWN",
      externalReference: null,
    },
  });
  const dec = classifySingleOrder(order);
  assert.equal(dec.lockedByHuman, true);
  assert.equal(dec.errorCauseRule, "R00");
  assert.equal(dec.errorCause, "RESELLER_HUMAN_ERROR");
  assert.equal(dec.errorCauseConfidence, "MANUAL_VERIFIED");
});

test("R01, R02, R03: KOMISIO_BUG rules and precedence over CANCELLED (R06)", () => {
  // R01: UNKNOWN without externalReference
  const r01 = classifySingleOrder(
    makeOrder({
      number: 101,
      status: "CANCELLED",
      submission: { id: "sub_101", status: "UNKNOWN", externalReference: null },
    }),
  );
  assert.equal(r01.errorCauseRule, "R01");
  assert.equal(r01.errorCause, "KOMISIO_BUG");
  assert.equal(r01.errorCauseConfidence, "AUTO_CONFIRMED");

  // R02: HTTP 409 ACCOUNTING_CUSTOMER_REQUIRED (direct)
  const r02Direct = classifySingleOrder(
    makeOrder({
      number: 102,
      status: "CANCELLED",
      submission: {
        id: "sub_102",
        status: "FAILED",
        responseHttpStatus: 409,
        responseCode: "ACCOUNTING_CUSTOMER_REQUIRED",
      },
    }),
  );
  assert.equal(r02Direct.errorCauseRule, "R02");
  assert.equal(r02Direct.errorCause, "KOMISIO_BUG");
  assert.equal(r02Direct.errorCauseConfidence, "AUTO_CONFIRMED");

  // R02: AuditLog after code overwritten by replay (#25 pattern)
  const r02Audit = classifySingleOrder(
    makeOrder({
      number: 103,
      submission: {
        id: "sub_103",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-103",
        responseHttpStatus: 201,
        responseCode: null,
        externalError: "IDENTITE_TITULAIRE_INVALIDE",
      },
      auditLogs: [
        {
          action: "PRESIDENTSIV_SUBMISSION_UNCONFIRMED",
          targetId: "sub_103",
          details: { code: "ACCOUNTING_CUSTOMER_REQUIRED", httpStatus: 409 },
        },
      ],
    }),
  );
  assert.equal(r02Audit.errorCauseRule, "R02");
  assert.equal(r02Audit.errorCause, "KOMISIO_BUG");
  assert.equal(r02Audit.errorCauseSignals.auditCode, "ACCOUNTING_CUSTOMER_REQUIRED");

  // R03: HTTP 500 -> AUTO_CONFIRMED
  const r03Http = classifySingleOrder(
    makeOrder({
      number: 104,
      submission: { id: "sub_104", status: "FAILED", responseHttpStatus: 502 },
    }),
  );
  assert.equal(r03Http.errorCauseRule, "R03");
  assert.equal(r03Http.errorCause, "KOMISIO_BUG");
  assert.equal(r03Http.errorCauseConfidence, "AUTO_CONFIRMED");

  // R03: syncError on non-historical dossier -> AUTO_CONFIRMED
  const r03Sync = classifySingleOrder(
    makeOrder({
      number: 105,
      submission: { id: "sub_105", status: "SUBMITTED", syncError: "TIMEOUT" },
    }),
  );
  assert.equal(r03Sync.errorCauseRule, "R03");
  assert.equal(r03Sync.errorCause, "KOMISIO_BUG");
  assert.equal(r03Sync.errorCauseConfidence, "AUTO_CONFIRMED");

  // R03: internal parsing exception -> AUTO_PRESUMED
  const r03Parse = classifySingleOrder(
    makeOrder({
      number: 106,
      submission: {
        id: "sub_106",
        status: "FAILED",
        error: "SyntaxError: Unexpected token < in JSON.parse",
      },
    }),
  );
  assert.equal(r03Parse.errorCauseRule, "R03");
  assert.equal(r03Parse.errorCause, "KOMISIO_BUG");
  assert.equal(r03Parse.errorCauseConfidence, "AUTO_PRESUMED");

  // R03: status inconsistency -> AUTO_PRESUMED
  const r03Inconsistent = classifySingleOrder(
    makeOrder({
      number: 107,
      status: "COMPLETED",
      submission: {
        id: "sub_107",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-107",
        externalError: "DOSSIER_INTROUVABLE",
      },
    }),
  );
  assert.equal(r03Inconsistent.errorCauseRule, "R03");
  assert.equal(r03Inconsistent.errorCause, "KOMISIO_BUG");
  assert.equal(r03Inconsistent.errorCauseConfidence, "AUTO_PRESUMED");
});

test("R04: posterior COMPLETED order reclassifies prior failed chain links to CORRECTED_AND_ACCEPTED", () => {
  const o1 = makeOrder({
    number: 201,
    status: "CANCELLED",
    submission: {
      id: "sub_201",
      status: "SUBMITTED",
      externalStatus: "FAILED",
      externalReference: "EXT-201",
      externalError: "IDENTITE_TITULAIRE_INVALIDE",
    },
  });
  const o2 = makeOrder({
    number: 202,
    status: "COMPLETED",
    events: [
      { status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 10, 2, 10, 0)) },
      { status: "COMPLETED", createdAt: new Date(Date.UTC(2026, 10, 2, 11, 0)) },
    ],
    draft: { orderId: "ord_202", replacesOrderId: "ord_201" },
    submission: {
      id: "sub_202",
      status: "SUBMITTED",
      externalStatus: "COMPLETED",
      externalReference: "EXT-202",
    },
  });

  const batch = classifyOrdersBatch([o1, o2]);
  const d1 = batch.get("ord_201")!;
  const d2 = batch.get("ord_202")!;
  assert.equal(d1.errorCauseRule, "R04");
  assert.equal(d1.errorCause, "CORRECTED_AND_ACCEPTED");
  assert.equal(d1.errorCauseConfidence, "AUTO_CONFIRMED");
  assert.equal(d1.underlyingErrorCause, "LEGITIMATE_SIV24_REFUSAL");
  assert.equal(d1.rootOrderId, "ord_201");
  assert.equal(d2.rootOrderId, "ord_201");
  assert.equal(d2.errorCause, null);
  assert.equal(d2.errorCauseRule, "R14");
});

test("R05 & R06: duplicate without replacesOrderId beats R12; replacesOrderId keeps own cause; CANCELLED without replacement -> R06", () => {
  const sharedFields = {
    registration: "CC-301-DD",
    vin: "VF1DUP00000000301",
    formulaNumber: "2026CC00301",
    holderIdentity: "SOCIETE ALPHA",
  };
  const o1 = makeOrder({
    number: 301,
    status: "ACTION_REQUIRED",
    fields: sharedFields,
    createdAt: new Date(Date.UTC(2026, 10, 3, 10, 0)),
    events: [
      { status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 10, 3, 10, 0)) },
      { status: "ACTION_REQUIRED", createdAt: new Date(Date.UTC(2026, 10, 3, 10, 2)) },
    ],
    submission: {
      id: "sub_301",
      status: "SUBMITTED",
      externalStatus: "FAILED",
      externalReference: "EXT-301",
      externalError: "DOSSIER_INTROUVABLE",
    },
  });
  const o2 = makeOrder({
    number: 302,
    status: "ACTION_REQUIRED",
    fields: sharedFields,
    createdAt: new Date(Date.UTC(2026, 10, 3, 10, 8)),
    events: [
      { status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 10, 3, 10, 8)) },
      { status: "ACTION_REQUIRED", createdAt: new Date(Date.UTC(2026, 10, 3, 10, 10)) },
    ],
    submission: {
      id: "sub_302",
      status: "SUBMITTED",
      externalStatus: "FAILED",
      externalReference: "EXT-302",
      externalError: "DOSSIER_INTROUVABLE",
    },
  });

  const batch = classifyOrdersBatch([o1, o2]);
  assert.equal(batch.get("ord_301")!.errorCauseRule, "R12");
  const d2 = batch.get("ord_302")!;
  assert.equal(d2.errorCauseRule, "R05");
  assert.equal(d2.errorCause, "DUPLICATE_RETRY_ATTEMPT");
  assert.equal(d2.errorCauseConfidence, "AUTO_CONFIRMED");
  assert.equal(d2.underlyingErrorCause, "LEGITIMATE_SIV24_REFUSAL");
  assert.equal(d2.errorCauseSignals.criteriaUnchanged, true);

  // R06: CANCELLED after ACTION_REQUIRED without replacement
  const abandoned = classifySingleOrder(
    makeOrder({
      number: 303,
      status: "CANCELLED",
      submission: {
        id: "sub_303",
        status: "CANCELLED",
        externalStatus: "FAILED",
        externalReference: "EXT-303",
        externalError: "IDENTITE_TITULAIRE_INVALIDE",
      },
    }),
  );
  assert.equal(abandoned.errorCauseRule, "R06");
  assert.equal(abandoned.errorCause, "ABANDONED_ORDER");
  assert.equal(abandoned.errorCauseConfidence, "AUTO_PRESUMED");
  assert.equal(abandoned.underlyingErrorCause, "LEGITIMATE_SIV24_REFUSAL");
});

test("R07, R08, R09, R10, R11, R12, R13, R14 individual rules", () => {
  // R07: ocrRegEmpty + IDENTITE_TITULAIRE_INVALIDE
  const r07 = classifySingleOrder(
    makeOrder({
      number: 407,
      draft: {
        orderId: "ord_407",
        files: [
          {
            fieldKey: "registration_certificate",
            ocrStatus: "MANUAL_REQUIRED",
            extraction: { fields: {} },
          },
        ],
      },
      submission: {
        id: "sub_407",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-407",
        externalError: "IDENTITE_TITULAIRE_INVALIDE",
      },
    }),
  );
  assert.equal(r07.errorCauseRule, "R07");
  assert.equal(r07.errorCause, "OCR_ERROR");
  assert.equal(r07.errorCauseConfidence, "AUTO_PRESUMED");

  // R08: MORALE with holderLen < 3, and holderLen = 0
  const r08Morale = classifySingleOrder(
    makeOrder({
      number: 408,
      submission: {
        id: "sub_408",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-408",
        externalError: "DOSSIER_INTROUVABLE",
        payload: { ancienTitulaire: { typePersonne: "MORALE", nomOuRaisonSociale: "AB" } },
      },
    }),
  );
  assert.equal(r08Morale.errorCauseRule, "R08");
  assert.equal(r08Morale.errorCause, "OCR_ERROR");

  const r08Empty = classifySingleOrder(
    makeOrder({
      number: 409,
      submission: {
        id: "sub_409",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-409",
        externalError: "DOSSIER_INTROUVABLE",
        payload: { ancienTitulaire: { typePersonne: "PHYSIQUE", nomOuRaisonSociale: "   " } },
      },
    }),
  );
  assert.equal(r08Empty.errorCauseRule, "R08");
  assert.equal(r08Empty.errorCause, "OCR_ERROR");

  // R09: ACQUEREUR_REFUSE & D1_ACQUEREUR_REFUSE
  const r09 = classifySingleOrder(
    makeOrder({
      number: 410,
      submission: {
        id: "sub_410",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-410",
        externalError: "D1_ACQUEREUR_REFUSE",
      },
    }),
  );
  assert.equal(r09.errorCauseRule, "R09");
  assert.equal(r09.errorCause, "HOLDER_MISMATCH");
  assert.equal(r09.errorCauseConfidence, "AUTO_CONFIRMED");

  // R10: explicit PIECE_* code -> AUTO_CONFIRMED; missing array -> AUTO_PRESUMED
  const r10Code = classifySingleOrder(
    makeOrder({
      number: 411,
      submission: {
        id: "sub_411",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-411",
        externalError: "PIECE_IDENTITE_EXPIREE",
      },
    }),
  );
  assert.equal(r10Code.errorCauseRule, "R10");
  assert.equal(r10Code.errorCause, "MISSING_OR_INVALID_DOCUMENT");
  assert.equal(r10Code.errorCauseConfidence, "AUTO_CONFIRMED");

  const r10Missing = classifySingleOrder(
    makeOrder({
      number: 412,
      submission: {
        id: "sub_412",
        status: "NEEDS_REVIEW",
        missing: ["sale_certificate"],
      },
    }),
  );
  assert.equal(r10Missing.errorCauseRule, "R10");
  assert.equal(r10Missing.errorCause, "MISSING_OR_INVALID_DOCUMENT");
  assert.equal(r10Missing.errorCauseConfidence, "AUTO_PRESUMED");

  // R11: OCR vs submitted diff on registration (non-empty OCR), buyer_* ignored
  const r11 = classifySingleOrder(
    makeOrder({
      number: 413,
      draft: {
        orderId: "ord_413",
        ocrState: { automatic: { registration: "AA-111-BB" } },
        files: [
          {
            fieldKey: "registration_certificate",
            ocrStatus: "DONE",
            extraction: { fields: { registration: "AA-111-BB" } },
          },
        ],
      },
      submission: {
        id: "sub_413",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-413",
        externalError: "DOSSIER_INTROUVABLE",
        sourceFields: { registration: "AA-999-ZZ" },
      },
    }),
  );
  assert.equal(r11.errorCauseRule, "R11");
  assert.equal(r11.errorCause, "RESELLER_HUMAN_ERROR");
  assert.equal(r11.errorCauseConfidence, "AUTO_PRESUMED");
  assert.deepEqual(r11.errorCauseSignals.ocrDiffFields, ["registration"]);

  // buyer_* diff must NOT trigger R11 -> falls through to R12
  const buyerDiffIgnored = classifySingleOrder(
    makeOrder({
      number: 414,
      draft: {
        orderId: "ord_414",
        ocrState: { automatic: { buyer_given_names: "JEAN", registration: "AA-414-BB" } },
        files: [
          {
            fieldKey: "registration_certificate",
            ocrStatus: "DONE",
            extraction: { fields: { registration: "AA-414-BB" } },
          },
        ],
      },
      submission: {
        id: "sub_414",
        status: "SUBMITTED",
        externalStatus: "FAILED",
        externalReference: "EXT-414",
        externalError: "IDENTITE_TITULAIRE_INVALIDE",
        sourceFields: { buyer_given_names: "PAUL", registration: "AA-414-BB" },
      },
    }),
  );
  assert.equal(buyerDiffIgnored.errorCauseRule, "R12");
  assert.equal(buyerDiffIgnored.errorCause, "LEGITIMATE_SIV24_REFUSAL");

  // R13: internalPreflightBlock (NEEDS_REVIEW + submittedAt=null) -> Sub only
  const r13 = classifySingleOrder(
    makeOrder({
      number: 10,
      status: "PROCESSING",
      events: [{ status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 10, 1, 9, 0)) }],
      submission: {
        id: "sub_10",
        status: "NEEDS_REVIEW",
        submittedAt: null,
        issues: [{ field: "birthDepartment", message: "Code département invalide" }],
      },
    }),
  );
  assert.equal(r13.errorCauseRule, "R13");
  assert.equal(r13.errorCause, null);
  assert.equal(r13.submissionDecision?.errorCause, "OCR_ERROR");
  assert.equal(r13.submissionDecision?.errorCauseConfidence, "AUTO_PRESUMED");

  // R14: no rule matches
  const r14 = classifySingleOrder(
    makeOrder({
      number: 415,
      status: "PROCESSING",
      events: [{ status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 10, 1, 9, 0)) }],
      submission: null,
    }),
  );
  assert.equal(r14.errorCauseRule, "R14");
  assert.equal(r14.errorCause, null);
  assert.equal(r14.errorCauseConfidence, null);
});

test("chain edge cases: #47 vs #76 (different holder) and #10 vs #11 (#10 never ACTION_REQUIRED)", () => {
  const o47 = makeOrder({
    number: 47,
    fields: { registration: "EE-047-FF", vin: "VF100000000000047", formulaNumber: "2026EE00047", holderIdentity: "HOLDER_A" },
    submission: { id: "sub_47", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "EXT-47", externalError: "IDENTITE_TITULAIRE_INVALIDE" },
  });
  const o76 = makeOrder({
    number: 76,
    fields: { registration: "EE-047-FF", vin: "VF100000000000047", formulaNumber: "2026EE00047", holderIdentity: "HOLDER_B" },
    submission: { id: "sub_76", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "EXT-76", externalError: "IDENTITE_TITULAIRE_INVALIDE" },
  });
  const b1 = classifyOrdersBatch([o47, o76]);
  assert.equal(b1.get("ord_47")!.rootOrderId, null);
  assert.equal(b1.get("ord_76")!.rootOrderId, null);

  const shared1011 = { registration: "GG-010-HH", vin: "VF100000000000010", formulaNumber: "2026GG00010", holderIdentity: "HOLDER_10" };
  const o10 = makeOrder({
    number: 10,
    status: "PROCESSING",
    fields: shared1011,
    events: [{ status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 10, 1, 9, 0)) }],
    submission: { id: "sub_10", status: "NEEDS_REVIEW", submittedAt: null, issues: ["birthDepartment"] },
  });
  const o11 = makeOrder({
    number: 11,
    status: "ACTION_REQUIRED",
    fields: shared1011,
    submission: { id: "sub_11", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "EXT-11", externalError: "IDENTITE_TITULAIRE_INVALIDE" },
  });
  const b2 = classifyOrdersBatch([o10, o11]);
  assert.equal(b2.get("ord_10")!.rootOrderId, null);
  assert.equal(b2.get("ord_11")!.rootOrderId, null);
  assert.equal(b2.get("ord_11")!.errorCauseRule, "R12");
});

test("CDC Section 3 validation: 28/28 anonymized ACTION_REQUIRED fixtures + exact distribution + zero PII", () => {
  const shared5657 = { registration: "XX-056-YY", vin: "VF100000000000056", formulaNumber: "2026XX00056", holderIdentity: "HOLDER_56" };
  const shared6162 = { registration: "XX-061-YY", vin: "VF100000000000061", formulaNumber: "2026XX00061", holderIdentity: "HOLDER_61" };
  const shared7071 = { registration: "XX-070-YY", vin: "VF100000000000070", formulaNumber: "2026XX00070", holderIdentity: "HOLDER_70" };
  const shared7980 = { registration: "XX-078-YY", vin: "VF100000000000078", formulaNumber: "2026XX00078", holderIdentity: "HOLDER_79" };

  const fixtures: OrderClassificationInput[] = [
    makeOrder({ number: 11, submission: { id: "s11", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E11", externalError: "IDENTITE_TITULAIRE_INVALIDE" }, draft: { orderId: "ord_11", files: [{ fieldKey: "registration_certificate", ocrStatus: "DONE", extraction: { fields: { registration: "AA-011-BB" } } }] } }),
    makeOrder({ number: 13, submission: { id: "s13", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E13", externalError: "ACQUEREUR_REFUSE" } }),
    makeOrder({ number: 14, submission: { id: "s14", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E14", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 15, submission: { id: "s15", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E15", externalError: "DOSSIER_INTROUVABLE" } }),
    makeOrder({ number: 16, submission: { id: "s16", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E16", externalError: "IDENTITE_TITULAIRE_INVALIDE" }, draft: { orderId: "ord_16", files: [{ fieldKey: "registration_certificate", ocrStatus: "MANUAL_REQUIRED", extraction: { fields: {} } }] } }),
    makeOrder({ number: 17, submission: { id: "s17", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E17", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 18, submission: { id: "s18", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E18", externalError: "DOSSIER_INTROUVABLE" } }),
    makeOrder({ number: 20, submission: { id: "s20", status: "UNKNOWN", externalReference: null, error: "Soumission non confirmée" } }),
    makeOrder({ number: 24, submission: { id: "s24", status: "FAILED", responseHttpStatus: 409, responseCode: "ACCOUNTING_CUSTOMER_REQUIRED", error: "Client facturation manquant" } }),
    makeOrder({ number: 25, status: "CANCELLED", submission: { id: "s25", status: "CANCELLED", externalStatus: "CANCELLED", externalReference: "E25", responseHttpStatus: 201, responseCode: null }, auditLogs: [{ action: "PRESIDENTSIV_SUBMISSION_UNCONFIRMED", targetId: "s25", details: { code: "ACCOUNTING_CUSTOMER_REQUIRED", httpStatus: 409 } }] }),
    makeOrder({ number: 26, status: "CANCELLED", submission: { id: "s26", status: "CANCELLED", externalStatus: "CANCELLED", externalReference: "E26", responseHttpStatus: 201 }, auditLogs: [{ action: "PRESIDENTSIV_BILLING_BLOCK_NOTIFIED", targetId: "s26", details: {} }] }),
    makeOrder({ number: 33, draft: null, submission: { id: "s33", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E33", externalError: "IDENTITE_TITULAIRE_INVALIDE", sourceFields: {}, overrides: { holderIdentity: "HOLDER_33" } } }),
    makeOrder({ number: 38, submission: { id: "s38", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E38", externalError: "DOSSIER_INTROUVABLE" }, draft: { orderId: "ord_38", files: [{ fieldKey: "registration_certificate", ocrStatus: "MANUAL_REQUIRED", extraction: { fields: {} } }] } }),
    makeOrder({ number: 47, submission: { id: "s47", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E47", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 52, submission: { id: "s52", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E52", externalError: "ACQUEREUR_REFUSE" } }),
    makeOrder({ number: 54, submission: { id: "s54", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E54", externalError: "D1_ACQUEREUR_REFUSE" } }),
    makeOrder({ number: 56, fields: shared5657, createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0)), events: [{ status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0)) }, { status: "ACTION_REQUIRED", createdAt: new Date(Date.UTC(2026, 11, 1, 10, 2)) }], submission: { id: "s56", status: "NEEDS_REVIEW", externalStatus: "FAILED", externalReference: "E56", externalError: "DOSSIER_INTROUVABLE", error: "Vérification document", submittedAt: new Date(Date.UTC(2026, 11, 1, 10, 1)), missing: [] } }),
    makeOrder({ number: 57, fields: shared5657, createdAt: new Date(Date.UTC(2026, 11, 1, 10, 8)), events: [{ status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 11, 1, 10, 8)) }, { status: "ACTION_REQUIRED", createdAt: new Date(Date.UTC(2026, 11, 1, 10, 10)) }], submission: { id: "s57", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E57", externalError: "DOSSIER_INTROUVABLE" } }),
    makeOrder({ number: 61, fields: shared6162, createdAt: new Date(Date.UTC(2026, 11, 2, 10, 0)), events: [{ status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 11, 2, 10, 0)) }, { status: "ACTION_REQUIRED", createdAt: new Date(Date.UTC(2026, 11, 2, 10, 5)) }, { status: "CANCELLED", createdAt: new Date(Date.UTC(2026, 11, 2, 10, 10)) }], submission: { id: "s61", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E61", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 62, status: "CANCELLED", fields: shared6162, createdAt: new Date(Date.UTC(2026, 11, 2, 11, 0)), events: [{ status: "PROCESSING", createdAt: new Date(Date.UTC(2026, 11, 2, 11, 0)) }, { status: "ACTION_REQUIRED", createdAt: new Date(Date.UTC(2026, 11, 2, 11, 5)) }, { status: "CANCELLED", createdAt: new Date(Date.UTC(2026, 11, 2, 11, 10)) }], submission: { id: "s62", status: "CANCELLED", externalStatus: "FAILED", externalReference: "E62", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 63, submission: { id: "s63", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E63", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 68, submission: { id: "s68", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E68", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 69, submission: { id: "s69", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E69", externalError: "DOSSIER_INTROUVABLE", payload: { ancienTitulaire: { typePersonne: "MORALE", nomOuRaisonSociale: "SA" } } } }),
    makeOrder({ number: 70, status: "CANCELLED", fields: shared7071, submission: { id: "s70", status: "CANCELLED", externalStatus: "FAILED", externalReference: "E70", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 71, fields: shared7071, draft: { orderId: "ord_71", replacesOrderId: "ord_70" }, submission: { id: "s71", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E71", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 78, status: "CANCELLED", fields: { registration: "XX-078-YY", vin: "VF100000000000078", formulaNumber: "2026XX00078", holderIdentity: "HOLDER_78" }, submission: { id: "s78", status: "CANCELLED", externalStatus: "FAILED", externalReference: "E78", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 79, status: "CANCELLED", fields: shared7980, draft: { orderId: "ord_79", replacesOrderId: "ord_78" }, submission: { id: "s79", status: "CANCELLED", externalStatus: "FAILED", externalReference: "E79", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    makeOrder({ number: 80, fields: shared7980, draft: { orderId: "ord_80", replacesOrderId: "ord_79" }, submission: { id: "s80", status: "SUBMITTED", externalStatus: "FAILED", externalReference: "E80", externalError: "IDENTITE_TITULAIRE_INVALIDE" } }),
    // Excluded historical dossiers included in the input batch to verify strict exclusion
    makeOrder({ number: 59, submission: { id: "s59", status: "SUBMITTED", syncError: "HISTORICAL" } }),
    makeOrder({ number: 64, submission: { id: "s64", status: "SUBMITTED", syncError: "HISTORICAL" } }),
    makeOrder({ number: 65, submission: { id: "s65", status: "SUBMITTED", syncError: "HISTORICAL" } }),
    makeOrder({ number: 67, submission: { id: "s67", status: "SUBMITTED", syncError: "HISTORICAL" } }),
  ];

  const expected: Record<number, [string, OrderErrorCause, "AUTO_CONFIRMED" | "AUTO_PRESUMED"]> = {
    11: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    13: ["R09", "HOLDER_MISMATCH", "AUTO_CONFIRMED"],
    14: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    15: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    16: ["R07", "OCR_ERROR", "AUTO_PRESUMED"],
    17: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    18: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    20: ["R01", "KOMISIO_BUG", "AUTO_CONFIRMED"],
    24: ["R02", "KOMISIO_BUG", "AUTO_CONFIRMED"],
    25: ["R02", "KOMISIO_BUG", "AUTO_CONFIRMED"],
    26: ["R02", "KOMISIO_BUG", "AUTO_CONFIRMED"],
    33: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    38: ["R07", "OCR_ERROR", "AUTO_PRESUMED"],
    47: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    52: ["R09", "HOLDER_MISMATCH", "AUTO_CONFIRMED"],
    54: ["R09", "HOLDER_MISMATCH", "AUTO_CONFIRMED"],
    56: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    57: ["R05", "DUPLICATE_RETRY_ATTEMPT", "AUTO_CONFIRMED"],
    61: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    62: ["R06", "ABANDONED_ORDER", "AUTO_PRESUMED"],
    63: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    68: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    69: ["R08", "OCR_ERROR", "AUTO_PRESUMED"],
    70: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    71: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    78: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    79: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
    80: ["R12", "LEGITIMATE_SIV24_REFUSAL", "AUTO_PRESUMED"],
  };

  const decisions = classifyOrdersBatch(fixtures);
  let autoConfirmed = 0;
  let autoPresumed = 0;

  for (const [numStr, [rule, cause, confidence]] of Object.entries(expected)) {
    const num = Number(numStr);
    const dec = decisions.get(`ord_${num}`)!;
    assert.equal(dec.errorCauseRule, rule, `Order #${num} expected rule ${rule}, got ${dec.errorCauseRule}`);
    assert.equal(dec.errorCause, cause, `Order #${num} expected cause ${cause}, got ${dec.errorCause}`);
    assert.equal(dec.errorCauseConfidence, confidence, `Order #${num} expected confidence ${confidence}, got ${dec.errorCauseConfidence}`);
    if (confidence === "AUTO_CONFIRMED") autoConfirmed++;
    if (confidence === "AUTO_PRESUMED") autoPresumed++;
  }

  assert.equal(autoConfirmed, 8);
  assert.equal(autoPresumed, 20);
  assert.equal(decisions.get("ord_71")!.errorCauseSignals.criteriaUnchanged, true);
  assert.equal(decisions.get("ord_80")!.errorCauseSignals.criteriaUnchanged, true);

  // Backfill dry-run simulation must match exact distribution 16/4/3/3/1/1/0/0/0 and skip 4 excluded
  const summary = simulateBackfill(fixtures);
  assert.equal(summary.mode, "dry-run");
  assert.equal(summary.qualifiedCount, 28);
  assert.equal(summary.actionRequiredQualifiedCount, 28);
  assert.equal(summary.skippedExcluded, 4);
  assert.equal(summary.updatedOrders, 0);
  assert.deepEqual(summary.byCause, {
    LEGITIMATE_SIV24_REFUSAL: 16,
    KOMISIO_BUG: 4,
    OCR_ERROR: 3,
    HOLDER_MISMATCH: 3,
    DUPLICATE_RETRY_ATTEMPT: 1,
    ABANDONED_ORDER: 1,
    RESELLER_HUMAN_ERROR: 0,
    MISSING_OR_INVALID_DOCUMENT: 0,
    CORRECTED_AND_ACCEPTED: 0,
  });
});

test("zero PII in errorCauseSignals and strict sanitizer enforcement", () => {
  const order = makeOrder({
    number: 901,
    fields: {
      registration: "AB-123-CD",
      vin: "VF1SECRET98765432",
      formulaNumber: "2026SECRET01",
      holderIdentity: "Jean Dupont 12 rue de Paris jean@example.com 0612345678",
    },
    submission: {
      id: "sub_901",
      status: "SUBMITTED",
      externalStatus: "FAILED",
      externalReference: "EXT-901",
      externalError: "IDENTITE_TITULAIRE_INVALIDE : Jean Dupont (AB-123-CD, 0612345678)",
      error: "free text with jean@example.com",
      payload: {
        ancienTitulaire: {
          typePersonne: "PHYSIQUE",
          nomOuRaisonSociale: "Jean Dupont",
        },
      },
    },
  });

  const dec = classifySingleOrder(order);
  const serialized = JSON.stringify(dec.errorCauseSignals);
  assert.doesNotMatch(serialized, /Dupont|AB-123-CD|VF1SECRET|jean@example|0612345678|Paris/i);
  assert.equal(dec.errorCauseSignals.externalErrorCode, "IDENTITE_TITULAIRE_INVALIDE");

  // Direct sanitizer test strips free text / invalid tokens
  const sanitized = sanitizeErrorCauseSignals({
    externalErrorCode: "Jean Dupont free text",
    responseCode: "invalid lower",
    responseHttpStatus: 9999,
    missingAttachmentKeys: ["registration_certificate", "Jean Dupont.pdf"],
    ocrDiffFields: ["registration", "buyer_name" as never],
  });
  assert.equal(sanitized.externalErrorCode, undefined);
  assert.equal(sanitized.responseCode, undefined);
  assert.equal(sanitized.responseHttpStatus, undefined);
  assert.deepEqual(sanitized.missingAttachmentKeys, ["registration_certificate"]);
  assert.deepEqual(sanitized.ocrDiffFields, ["registration"]);
});

test("backfill CLI defaults to dry-run and requires explicit --apply", () => {
  const def = parseBackfillArgs([]);
  assert.equal(def.apply, false);
  assert.equal(def.batchSize, 50);

  const explicitDry = parseBackfillArgs(["--dry-run", "--batch-size", "25"]);
  assert.equal(explicitDry.apply, false);
  assert.equal(explicitDry.batchSize, 25);

  const applyOpts = parseBackfillArgs(["--apply", "--statement-timeout-ms", "20000"]);
  assert.equal(applyOpts.apply, true);
  assert.equal(applyOpts.statementTimeoutMs, 20000);
});
