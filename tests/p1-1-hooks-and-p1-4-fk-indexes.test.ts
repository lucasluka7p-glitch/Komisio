import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import {
  applyManualOrderErrorCause,
  buildFirstFailurePatch,
  classifyAndPersistOrderInTx,
} from "../lib/server/order-error-cause";
import { EXCLUDED_HISTORICAL_ORDER_NUMBERS } from "../lib/order-error-cause";

const REPO_ROOT = path.resolve(__dirname, "..");

function makeMockTx(state: {
  orders: Array<Record<string, unknown>>;
  drafts?: Array<Record<string, unknown>>;
  auditLogs?: Array<Record<string, unknown>>;
}) {
  const calls: Array<{ model: string; op: string; args: unknown }> = [];
  const ordersById = new Map<string, Record<string, unknown>>(
    state.orders.map((o) => [String(o.id), o]),
  );

  const tx = {
    order: {
      findUnique: async (args: { where: { id: string } }) => {
        calls.push({ model: "order", op: "findUnique", args });
        return ordersById.get(args.where.id) ?? null;
      },
      findMany: async (args: { where?: { id?: { in?: string[] } } }) => {
        calls.push({ model: "order", op: "findMany", args });
        const ids = args.where?.id?.in;
        const list = Array.from(ordersById.values()).filter(
          (o) => !EXCLUDED_HISTORICAL_ORDER_NUMBERS.includes(o.number as 59 | 64 | 65 | 67),
        );
        return ids ? list.filter((o) => ids.includes(String(o.id))) : list;
      },
      update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        calls.push({ model: "order", op: "update", args });
        const current = ordersById.get(args.where.id);
        if (current) Object.assign(current, args.data);
        return current;
      },
      updateMany: async (args: {
        where: { id: string; errorCauseLockedByHuman?: boolean };
        data: Record<string, unknown>;
      }) => {
        calls.push({ model: "order", op: "updateMany", args });
        const current = ordersById.get(args.where.id);
        if (!current) return { count: 0 };
        if (
          args.where.errorCauseLockedByHuman === false &&
          current.errorCauseLockedByHuman === true
        ) {
          return { count: 0 };
        }
        Object.assign(current, args.data);
        return { count: 1 };
      },
    },
    presidentSivSubmission: {
      update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        calls.push({ model: "presidentSivSubmission", op: "update", args });
        return args.data;
      },
    },
    whatsAppDraft: {
      findMany: async (args: unknown) => {
        calls.push({ model: "whatsAppDraft", op: "findMany", args });
        return state.drafts ?? [];
      },
    },
    auditLog: {
      findMany: async (args: unknown) => {
        calls.push({ model: "auditLog", op: "findMany", args });
        return state.auditLogs ?? [];
      },
    },
  };

  return { tx: tx as unknown as Prisma.TransactionClient, calls, ordersById };
}

test("P1-1 §2.4: classifyAndPersistOrderInTx is a strict no-op when ERROR_CAUSE_CLASSIFIER_ENABLED is off", async () => {
  const { tx, calls } = makeMockTx({
    orders: [{ id: "ord-1", number: 101, userId: "u1", serviceId: "s1", status: "ACTION_REQUIRED" }],
  });

  assert.equal(await classifyAndPersistOrderInTx(tx, "ord-1", {}), null);
  assert.equal(
    await classifyAndPersistOrderInTx(tx, "ord-1", { ERROR_CAUSE_CLASSIFIER_ENABLED: "false" }),
    null,
  );
  assert.equal(calls.length, 0, "No DB queries should run when the feature flag is off");
});

test("P1-1 §2.4: classifyAndPersistOrderInTx classifies and persists submission + order when flag is enabled", async () => {
  const { tx, calls, ordersById } = makeMockTx({
    orders: [
      {
        id: "ord-102",
        number: 102,
        userId: "u1",
        serviceId: "s1",
        status: "ACTION_REQUIRED",
        fields: {},
        createdAt: new Date("2026-12-20T10:00:00Z"),
        errorCause: null,
        errorCauseConfidence: null,
        errorCauseRule: null,
        errorCauseLockedByHuman: false,
        errorCauseVersion: null,
        events: [{ status: "ACTION_REQUIRED", createdAt: new Date("2026-12-20T10:05:00Z") }],
        documents: [],
        presidentSivSubmissions: [
          {
            id: "sub-102",
            status: "REJECTED",
            externalStatus: null,
            externalReference: null,
            externalError: null,
            error: "ACCOUNTING_CUSTOMER_REQUIRED",
            syncError: null,
            responseHttpStatus: 409,
            responseCode: "ACCOUNTING_CUSTOMER_REQUIRED",
            firstFailureHttpStatus: null,
            firstFailureCode: null,
            reviewRequired: false,
            issues: [],
            missing: [],
            sourceFields: {},
            overrides: {},
            payload: {},
            submittedAt: null,
          },
        ],
      },
    ],
  });

  const decision = await classifyAndPersistOrderInTx(tx, "ord-102", {
    ERROR_CAUSE_CLASSIFIER_ENABLED: "true",
  });

  assert.ok(decision);
  assert.equal(decision.errorCause, "KOMISIO_BUG");
  assert.equal(decision.errorCauseRule, "R02");

  const updatedOrder = ordersById.get("ord-102")!;
  assert.equal(updatedOrder.errorCause, "KOMISIO_BUG");
  assert.equal(updatedOrder.status, "ACTION_REQUIRED", "Classifier must never mutate Order.status");

  const subUpdate = calls.find(
    (c) => c.model === "presidentSivSubmission" && c.op === "update",
  );
  assert.ok(subUpdate, "Submission errorCause should be persisted");
  const subData = (subUpdate.args as { data: Record<string, unknown> }).data;
  assert.equal(subData.firstFailureHttpStatus, 409);
  assert.equal(subData.firstFailureCode, "ACCOUNTING_CUSTOMER_REQUIRED");
});

test("P1-1 §2.4: buildFirstFailurePatch records first failure once and never overwrites it", () => {
  assert.deepEqual(
    buildFirstFailurePatch(
      { firstFailureHttpStatus: null, firstFailureCode: null },
      { httpStatus: 409, code: "ACCOUNTING_CUSTOMER_REQUIRED" },
    ),
    { firstFailureHttpStatus: 409, firstFailureCode: "ACCOUNTING_CUSTOMER_REQUIRED" },
  );

  assert.deepEqual(
    buildFirstFailurePatch(
      { firstFailureHttpStatus: 409, firstFailureCode: "ACCOUNTING_CUSTOMER_REQUIRED" },
      { httpStatus: 500, code: "LATER_ERROR" },
    ),
    {},
  );

  assert.deepEqual(
    buildFirstFailurePatch(
      { firstFailureHttpStatus: null, firstFailureCode: null },
      { httpStatus: 200, code: "  " },
    ),
    {},
  );
});

test("P1-1 §2.4: human lock prevents online classifier from overwriting Order.errorCause", async () => {
  const { tx, ordersById } = makeMockTx({
    orders: [
      {
        id: "ord-103",
        number: 103,
        userId: "u1",
        serviceId: "s1",
        status: "ACTION_REQUIRED",
        fields: {},
        createdAt: new Date("2026-12-20T10:00:00Z"),
        errorCause: "HOLDER_MISMATCH",
        errorCauseConfidence: "MANUAL_VERIFIED",
        errorCauseRule: "R00",
        errorCauseLockedByHuman: true,
        errorCauseVersion: 1,
        events: [{ status: "ACTION_REQUIRED", createdAt: new Date("2026-12-20T10:05:00Z") }],
        documents: [],
        presidentSivSubmissions: [
          {
            id: "sub-103",
            status: "REJECTED",
            externalStatus: null,
            externalReference: null,
            externalError: null,
            error: "ACCOUNTING_CUSTOMER_REQUIRED",
            syncError: null,
            responseHttpStatus: 409,
            responseCode: "ACCOUNTING_CUSTOMER_REQUIRED",
            firstFailureHttpStatus: 409,
            firstFailureCode: "ACCOUNTING_CUSTOMER_REQUIRED",
            reviewRequired: false,
            issues: [],
            missing: [],
            sourceFields: {},
            overrides: {},
            payload: {},
            submittedAt: null,
          },
        ],
      },
    ],
  });

  await classifyAndPersistOrderInTx(tx, "ord-103", { ERROR_CAUSE_CLASSIFIER_ENABLED: "true" });
  const order = ordersById.get("ord-103")!;
  assert.equal(order.errorCause, "HOLDER_MISMATCH");
  assert.equal(order.errorCauseConfidence, "MANUAL_VERIFIED");
  assert.equal(order.errorCauseLockedByHuman, true);
});

test("P1-1 §2.4: applyManualOrderErrorCause sets MANUAL_VERIFIED + lock and rejects excluded historical orders", async () => {
  const { tx, ordersById } = makeMockTx({
    orders: [
      { id: "ord-200", number: 200, errorCause: null, errorCauseLockedByHuman: false },
      ...EXCLUDED_HISTORICAL_ORDER_NUMBERS.map((n) => ({
        id: `ord-${n}`,
        number: n,
        errorCause: null,
        errorCauseLockedByHuman: false,
      })),
    ],
  });

  const ok = await applyManualOrderErrorCause(tx, {
    orderId: "ord-200",
    errorCause: "LEGITIMATE_SIV24_REFUSAL",
    reviewedById: "admin-1",
    underlyingErrorCause: "RESELLER_HUMAN_ERROR",
  });
  assert.equal(ok.updated, true);
  assert.equal(ordersById.get("ord-200")!.errorCause, "LEGITIMATE_SIV24_REFUSAL");
  assert.equal(ordersById.get("ord-200")!.errorCauseConfidence, "MANUAL_VERIFIED");
  assert.equal(ordersById.get("ord-200")!.errorCauseRule, "R00");
  assert.equal(ordersById.get("ord-200")!.errorCauseLockedByHuman, true);
  assert.equal(ordersById.get("ord-200")!.errorCauseReviewedById, "admin-1");
  assert.equal(ordersById.get("ord-200")!.underlyingErrorCause, "RESELLER_HUMAN_ERROR");

  for (const n of EXCLUDED_HISTORICAL_ORDER_NUMBERS) {
    const res = await applyManualOrderErrorCause(tx, {
      orderId: `ord-${n}`,
      errorCause: "RESELLER_HUMAN_ERROR",
      reviewedById: "admin-1",
    });
    assert.equal(res.updated, false, `Order #${n} must be excluded from manual classification`);
    const online = await classifyAndPersistOrderInTx(tx, `ord-${n}`, {
      ERROR_CAUSE_CLASSIFIER_ENABLED: "true",
    });
    assert.equal(online, null, `Order #${n} must be excluded from online classification`);
  }
});

test("P1-1 §2.4: all lifecycle trigger points wire the online classifier hooks", () => {
  const wiredFiles: Array<{ relPath: string; expectedSymbol: string }> = [
    { relPath: "lib/server/presidentsiv.ts", expectedSymbol: "buildFirstFailurePatch" },
    { relPath: "lib/server/presidentsiv.ts", expectedSymbol: "classifyAndPersistOrderInTx" },
    { relPath: "lib/server/presidentsiv-sync.ts", expectedSymbol: "classifyAndPersistOrderInTx" },
    { relPath: "lib/server/provider-transmission.ts", expectedSymbol: "classifyAndPersistOrderInTx" },
    { relPath: "lib/server/provider-cancellation.ts", expectedSymbol: "classifyAndPersistOrderInTx" },
    { relPath: "lib/server/orders.ts", expectedSymbol: "classifyAndPersistOrderInTx" },
    { relPath: "lib/server/whatsapp-drafts.ts", expectedSymbol: "classifyAndPersistOrderInTx" },
    { relPath: "lib/server/funded-correction.ts", expectedSymbol: "classifyAndPersistOrderInTx" },
    { relPath: "app/api/admin/orders/[id]/route.ts", expectedSymbol: "classifyAndPersistOrderInTx" },
    { relPath: "app/api/admin/orders/[id]/error-cause/route.ts", expectedSymbol: "applyManualOrderErrorCause" },
  ];

  for (const item of wiredFiles) {
    const content = fs.readFileSync(path.join(REPO_ROOT, item.relPath), "utf8");
    assert.ok(
      content.includes(item.expectedSymbol),
      `Expected ${item.relPath} to reference ${item.expectedSymbol}`,
    );
  }
});

test("P1-4: all 15 FK indexes are aligned across prisma/schema.prisma and migration SQL", () => {
  const expectedIndexes: Array<{ model: string; column: string; name: string }> = [
    // Priorité HAUTE
    { model: "WhatsAppInbound", column: "bindingId", name: "WhatsAppInbound_bindingId_idx" },
    // Priorité MOYENNE
    { model: "Document", column: "orderId", name: "Document_orderId_idx" },
    { model: "ClientServicePrice", column: "serviceId", name: "ClientServicePrice_serviceId_idx" },
    { model: "AuditLog", column: "actorId", name: "AuditLog_actorId_idx" },
    // Priorité BASSE
    { model: "WhatsAppDraft", column: "serviceId", name: "WhatsAppDraft_serviceId_idx" },
    { model: "Order", column: "serviceId", name: "Order_serviceId_idx" },
    { model: "WhatsAppBinding", column: "userId", name: "WhatsAppBinding_userId_idx" },
    { model: "Document", column: "serviceId", name: "Document_serviceId_idx" },
    { model: "LedgerEntry", column: "orderId", name: "LedgerEntry_orderId_idx" },
    { model: "SupplierMessage", column: "documentId", name: "SupplierMessage_documentId_idx" },
    { model: "SupplierDispatch", column: "botId", name: "SupplierDispatch_botId_idx" },
    { model: "WorkflowSettings", column: "supplierBotId", name: "WorkflowSettings_supplierBotId_idx" },
    { model: "Payment", column: "orderId", name: "Payment_orderId_idx" },
    { model: "DossierRestriction", column: "bindingId", name: "DossierRestriction_bindingId_idx" },
    { model: "DossierRestriction", column: "userId", name: "DossierRestriction_userId_idx" },
  ];

  const schema = fs.readFileSync(path.join(REPO_ROOT, "prisma/schema.prisma"), "utf8");
  const migration = fs.readFileSync(
    path.join(REPO_ROOT, "prisma/migrations/20261224153000_p1_4_fk_indexes/migration.sql"),
    "utf8",
  );

  // Prisma migrate deploy runs inside a transaction, so migration SQL must NOT execute CONCURRENTLY
  const sqlStatements = migration
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.ok(
    !sqlStatements.includes("CONCURRENTLY"),
    "Prisma migration SQL must not use CONCURRENTLY inside transactional migrate deploy",
  );

  for (const idx of expectedIndexes) {
    const schemaDecl = `@@index([${idx.column}], map: "${idx.name}")`;
    assert.ok(
      schema.includes(schemaDecl),
      `Missing ${schemaDecl} in prisma/schema.prisma`,
    );

    const sqlDecl = `CREATE INDEX IF NOT EXISTS "${idx.name}" ON "${idx.model}"("${idx.column}");`;
    assert.ok(
      sqlStatements.includes(sqlDecl),
      `Missing ${sqlDecl} in P1-4 migration SQL`,
    );
  }
});
