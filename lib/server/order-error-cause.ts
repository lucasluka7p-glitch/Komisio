import { Prisma, type PrismaClient } from "@prisma/client";
import {
  EXCLUDED_HISTORICAL_ORDER_NUMBERS,
  ORDER_ERROR_CAUSE_VERSION,
  classifyOrdersBatch,
  isErrorCauseClassifierEnabled,
  isExcludedHistoricalOrderNumber,
  type ErrorCauseSignals,
  type OrderCauseDecision,
  type OrderClassificationInput,
  type OrderErrorCause,
} from "../order-error-cause";
import { db } from "./db";

type DbClient = PrismaClient | Prisma.TransactionClient;

/**
 * Prépare la mémorisation du premier code d'échec HTTP / fournisseur sur une soumission
 * (CDC §1.3 & §2.4 : préserve le code 409 ACCOUNTING_CUSTOMER_REQUIRED même après rejeu).
 */
export function buildFirstFailurePatch(current: {
  firstFailureHttpStatus?: number | null;
  firstFailureCode?: string | null;
}, failure: {
  httpStatus?: number | null;
  code?: string | null;
}): {
  firstFailureHttpStatus?: number;
  firstFailureCode?: string;
} {
  const patch: { firstFailureHttpStatus?: number; firstFailureCode?: string } = {};
  if (
    current.firstFailureHttpStatus == null &&
    typeof failure.httpStatus === "number" &&
    failure.httpStatus >= 400
  ) {
    patch.firstFailureHttpStatus = failure.httpStatus;
  }
  const cleanCode = failure.code?.trim();
  if (!current.firstFailureCode && cleanCode) {
    patch.firstFailureCode = cleanCode;
  }
  return patch;
}

/**
 * Charge depuis la base les données nécessaires à la classification d'un ensemble de dossiers.
 * Exclut systématiquement les dossiers historiques #59, #64, #65, #67.
 */
export async function loadClassificationInputs(
  client: DbClient = db,
  options?: { orderIds?: string[] },
): Promise<OrderClassificationInput[]> {
  const where: Prisma.OrderWhereInput = {
    number: { notIn: [...EXCLUDED_HISTORICAL_ORDER_NUMBERS] },
    ...(options?.orderIds && options.orderIds.length > 0
      ? { id: { in: options.orderIds } }
      : {}),
  };

  const orders = await client.order.findMany({
    where,
    orderBy: { number: "asc" },
    select: {
      id: true,
      number: true,
      userId: true,
      serviceId: true,
      status: true,
      fields: true,
      createdAt: true,
      errorCause: true,
      errorCauseConfidence: true,
      errorCauseRule: true,
      errorCauseLockedByHuman: true,
      errorCauseVersion: true,
      events: {
        select: { status: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      },
      documents: {
        select: { fieldKey: true, kind: true },
      },
      presidentSivSubmissions: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          status: true,
          externalStatus: true,
          externalReference: true,
          externalError: true,
          error: true,
          syncError: true,
          responseHttpStatus: true,
          responseCode: true,
          firstFailureHttpStatus: true,
          firstFailureCode: true,
          reviewRequired: true,
          issues: true,
          missing: true,
          sourceFields: true,
          overrides: true,
          payload: true,
          submittedAt: true,
        },
      },
    },
  });

  if (orders.length === 0) return [];

  const orderIds = orders.map((o) => o.id);
  const submissionIds = orders
    .map((o) => o.presidentSivSubmissions[0]?.id)
    .filter((id): id is string => Boolean(id));

  const [drafts, auditLogs] = await Promise.all([
    client.whatsAppDraft.findMany({
      where: {
        OR: [{ orderId: { in: orderIds } }, { replacesOrderId: { in: orderIds } }],
      },
      select: {
        id: true,
        number: true,
        status: true,
        orderId: true,
        replacesOrderId: true,
        ocrState: true,
        fields: true,
        files: {
          select: {
            fieldKey: true,
            ocrStatus: true,
            extraction: true,
          },
        },
      },
    }),
    client.auditLog.findMany({
      where: {
        targetId: { in: [...orderIds, ...submissionIds] },
        action: {
          in: ["PRESIDENTSIV_SUBMISSION_UNCONFIRMED", "PRESIDENTSIV_BILLING_BLOCK_NOTIFIED"],
        },
      },
      select: {
        action: true,
        targetId: true,
        details: true,
      },
    }),
  ]);

  const draftByOrderId = new Map<string, (typeof drafts)[number]>();
  for (const d of drafts) {
    if (d.orderId) draftByOrderId.set(d.orderId, d);
  }

  return orders.map((o) => {
    const sub = o.presidentSivSubmissions[0] ?? null;
    const targetIds = new Set<string>([o.id]);
    if (sub) targetIds.add(sub.id);

    return {
      id: o.id,
      number: o.number,
      userId: o.userId,
      serviceId: o.serviceId,
      status: o.status,
      fields: o.fields,
      createdAt: o.createdAt,
      errorCause: o.errorCause,
      errorCauseConfidence: o.errorCauseConfidence,
      errorCauseRule: o.errorCauseRule,
      errorCauseLockedByHuman: o.errorCauseLockedByHuman,
      errorCauseVersion: o.errorCauseVersion,
      events: o.events,
      documents: o.documents,
      submission: sub,
      draft: draftByOrderId.get(o.id) ?? null,
      auditLogs: auditLogs.filter((l) => targetIds.has(l.targetId)),
    };
  });
}

function toJsonValue(signals: ErrorCauseSignals): Prisma.InputJsonValue {
  return signals as unknown as Prisma.InputJsonValue;
}

/**
 * Persiste une décision de classification dans une transaction existante.
 * Ne modifie jamais status, ne déclenche aucune sync/resoumission/notification.
 * Respecte strictement le verrou humain et la liste d'exclusion en dur.
 */
export async function persistOrderCauseDecisionInTx(
  tx: Prisma.TransactionClient,
  order: OrderClassificationInput,
  decision: OrderCauseDecision,
  options?: { now?: Date; forceOverwriteVersion?: boolean },
): Promise<{ orderUpdated: boolean; submissionUpdated: boolean }> {
  if (decision.excluded || isExcludedHistoricalOrderNumber(order.number)) {
    return { orderUpdated: false, submissionUpdated: false };
  }

  const now = options?.now ?? new Date();
  let submissionUpdated = false;
  let orderUpdated = false;

  if (order.submission && decision.submissionDecision) {
    const subDec = decision.submissionDecision;
    await tx.presidentSivSubmission.update({
      where: { id: order.submission.id },
      data: {
        errorCause: subDec.errorCause,
        errorCauseConfidence: subDec.errorCauseConfidence,
        errorCauseRule: subDec.errorCauseRule,
        errorCauseSignals: toJsonValue(subDec.errorCauseSignals),
        errorCauseUpdatedAt: now,
        ...buildFirstFailurePatch(order.submission, {
          httpStatus: subDec.firstFailureHttpStatus,
          code: subDec.firstFailureCode,
        }),
      },
    });
    submissionUpdated = true;
  }

  if (decision.lockedByHuman || order.errorCauseLockedByHuman) {
    return { orderUpdated: false, submissionUpdated };
  }

  const shouldWriteOrder =
    options?.forceOverwriteVersion ||
    order.errorCause == null ||
    (order.errorCauseVersion ?? 0) < ORDER_ERROR_CAUSE_VERSION;

  if (shouldWriteOrder) {
    const updated = await tx.order.updateMany({
      where: {
        id: order.id,
        errorCauseLockedByHuman: false,
        number: { notIn: [...EXCLUDED_HISTORICAL_ORDER_NUMBERS] },
      },
      data: {
        errorCause: decision.errorCause,
        errorCauseConfidence: decision.errorCauseConfidence,
        errorCauseRule: decision.errorCauseRule,
        errorCauseSignals: toJsonValue(decision.errorCauseSignals),
        errorCauseUpdatedAt: now,
        errorCauseVersion: ORDER_ERROR_CAUSE_VERSION,
        rootOrderId: decision.rootOrderId,
        underlyingErrorCause: decision.underlyingErrorCause,
      },
    });
    orderUpdated = updated.count > 0;
  }

  return { orderUpdated, submissionUpdated };
}

/**
 * Point d'entrée transactionnel pour la double écriture en ligne (CDC §1.6 & §2.4).
 * No-op tant que ERROR_CAUSE_CLASSIFIER_ENABLED n'est pas activé.
 */
export async function classifyAndPersistOrderInTx(
  tx: Prisma.TransactionClient,
  orderId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<OrderCauseDecision | null> {
  if (!isErrorCauseClassifierEnabled(env)) return null;

  const target = await tx.order.findUnique({
    where: { id: orderId },
    select: { id: true, number: true, userId: true, serviceId: true },
  });
  if (!target || isExcludedHistoricalOrderNumber(target.number)) return null;

  // Load candidate orders for same user/service to resolve retry chains accurately.
  const siblings = await tx.order.findMany({
    where: {
      userId: target.userId,
      serviceId: target.serviceId,
      number: { notIn: [...EXCLUDED_HISTORICAL_ORDER_NUMBERS] },
    },
    select: { id: true },
  });

  const inputs = await loadClassificationInputs(tx, {
    orderIds: siblings.map((s) => s.id),
  });
  const decisions = classifyOrdersBatch(inputs);
  const now = new Date();

  for (const input of inputs) {
    const dec = decisions.get(input.id);
    if (!dec) continue;
    await persistOrderCauseDecisionInTx(tx, input, dec, {
      now,
      forceOverwriteVersion: true,
    });
  }

  return decisions.get(orderId) ?? null;
}

/**
 * Qualification manuelle par un admin (CDC §2.4) : pose MANUAL_VERIFIED + errorCauseLockedByHuman=true.
 */
export async function applyManualOrderErrorCause(
  tx: Prisma.TransactionClient,
  params: {
    orderId: string;
    errorCause: OrderErrorCause;
    reviewedById: string;
    underlyingErrorCause?: OrderErrorCause | null;
  },
): Promise<{ updated: boolean }> {
  const order = await tx.order.findUnique({
    where: { id: params.orderId },
    select: { number: true },
  });
  if (!order || isExcludedHistoricalOrderNumber(order.number)) {
    return { updated: false };
  }

  await tx.order.update({
    where: { id: params.orderId },
    data: {
      errorCause: params.errorCause,
      errorCauseConfidence: "MANUAL_VERIFIED",
      errorCauseRule: "R00",
      errorCauseLockedByHuman: true,
      errorCauseReviewedById: params.reviewedById,
      errorCauseUpdatedAt: new Date(),
      errorCauseVersion: ORDER_ERROR_CAUSE_VERSION,
      ...(params.underlyingErrorCause !== undefined
        ? { underlyingErrorCause: params.underlyingErrorCause }
        : {}),
    },
  });

  return { updated: true };
}
