export type PendingAutoResubmit = {
  version: number;
  actorId: string;
  admin: boolean;
  viaDossierLink: boolean;
  requestedAt: string;
};

export type CancellationStepDecision =
  | { outcome: 'CONFIRMED' }
  | { outcome: 'WITHDRAW' }
  | { outcome: 'REFUSED'; reason: string }
  | { outcome: 'UNCERTAIN'; reason: string };

export const CANCELLATION_REFUSED_COMPLETED =
  'Le dossier est déjà traité chez le fournisseur : annulation impossible.';
export const CANCELLATION_REFUSED_IN_PROGRESS =
  'Le fournisseur ne permet le retrait que pour un dossier encore en file d’attente.';
export const CANCELLATION_REFUSED_ALREADY_REJECTED =
  'Le dossier a déjà reçu un refus ou un échec chez le fournisseur. Actualisez le dossier puis validez à nouveau le renvoi corrigé.';
export const CANCELLATION_REFUSED_BY_PROVIDER =
  'Le fournisseur a refusé le retrait. Le dossier conserve son suivi.';
export const CANCELLATION_UNCERTAIN_MESSAGE =
  'Confirmation du retrait attendue.';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

export function readPendingAutoResubmit(ocrState: unknown): PendingAutoResubmit | null {
  const state = asRecord(ocrState);
  const raw = state.pendingAutoResubmit;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.version !== 'number' ||
    !Number.isInteger(record.version) ||
    record.version < 0 ||
    typeof record.actorId !== 'string' ||
    !record.actorId.trim() ||
    typeof record.admin !== 'boolean' ||
    typeof record.viaDossierLink !== 'boolean' ||
    typeof record.requestedAt !== 'string'
  ) {
    return null;
  }
  return {
    version: record.version,
    actorId: record.actorId,
    admin: record.admin,
    viaDossierLink: record.viaDossierLink,
    requestedAt: record.requestedAt,
  };
}

export function withPendingAutoResubmit(
  ocrState: unknown,
  intent: PendingAutoResubmit,
): Record<string, unknown> {
  return {
    ...asRecord(ocrState),
    pendingAutoResubmit: intent,
  };
}

export function withoutPendingAutoResubmit(ocrState: unknown): Record<string, unknown> {
  const next = asRecord(ocrState);
  delete next.pendingAutoResubmit;
  return next;
}

export function canAutoResubmitDraft(draft: {
  status: string;
  version: number;
  reviewedVersion: number | null;
  replacesOrderId: string | null;
  orderId: string | null;
  ocrState: unknown;
}): PendingAutoResubmit | null {
  if (draft.status !== 'OPEN' || !draft.replacesOrderId || draft.orderId) return null;
  const intent = readPendingAutoResubmit(draft.ocrState);
  if (!intent) return null;
  if (draft.version !== intent.version || draft.reviewedVersion !== intent.version) return null;
  return intent;
}

export function isEligibleForPendingCancellation(order: {
  billingMode: string;
  paidAt: Date | null;
  walletReservation?: { status: string } | null;
}): boolean {
  if (order.billingMode === 'DIRECT') return true;
  if (order.billingMode === 'PREPAID') {
    return !order.paidAt && order.walletReservation?.status === 'RESERVED';
  }
  return false;
}

export function evaluateBeforeWithdraw(params: {
  externalStatus: string | null;
  cancellationStatus: string;
}): CancellationStepDecision {
  const { externalStatus, cancellationStatus } = params;
  if (externalStatus === 'CANCELLED') {
    return { outcome: 'CONFIRMED' };
  }
  if (externalStatus === 'COMPLETED') {
    return { outcome: 'REFUSED', reason: CANCELLATION_REFUSED_COMPLETED };
  }
  if (externalStatus === 'FAILED' || externalStatus === 'REFUSED') {
    return { outcome: 'REFUSED', reason: CANCELLATION_REFUSED_ALREADY_REJECTED };
  }
  if (externalStatus && externalStatus !== 'QUEUED') {
    return { outcome: 'REFUSED', reason: CANCELLATION_REFUSED_IN_PROGRESS };
  }
  if (externalStatus !== 'QUEUED' || cancellationStatus === 'UNCERTAIN') {
    return { outcome: 'UNCERTAIN', reason: CANCELLATION_UNCERTAIN_MESSAGE };
  }
  return { outcome: 'WITHDRAW' };
}

export function evaluateAfterWithdraw(params: {
  responseHttpStatus: number;
  verifiedStatus: string | null;
}): CancellationStepDecision {
  const { responseHttpStatus, verifiedStatus } = params;
  if (verifiedStatus === 'CANCELLED') {
    return { outcome: 'CONFIRMED' };
  }
  if (verifiedStatus === 'COMPLETED') {
    return { outcome: 'REFUSED', reason: CANCELLATION_REFUSED_COMPLETED };
  }
  if (responseHttpStatus >= 400 && responseHttpStatus < 500) {
    return { outcome: 'REFUSED', reason: CANCELLATION_REFUSED_BY_PROVIDER };
  }
  return { outcome: 'UNCERTAIN', reason: CANCELLATION_UNCERTAIN_MESSAGE };
}

/**
 * Renvoi financé (PREPAID, même dossier) : un retrait refusé par SIV24 ne bloque pas,
 * car le dossier suit alors son cours normal jusqu'à un éventuel refus définitif.
 * Tout autre état de retrait (en cours, incertain, confirmé) bloque le renvoi.
 */
export function fundedRetryCancellationAllowed(
  cancellation: { status: string } | null | undefined,
): boolean {
  return !cancellation || cancellation.status === 'REFUSED';
}

/**
 * Reprise après interruption : le retrait est confirmé mais le brouillon de correction
 * armé n'a pas encore été renvoyé (redémarrage entre la confirmation et le renvoi).
 */
export function isRecoverableAutoResubmit(
  cancellation: { status: string },
  order: { status: string },
  draft: {
    status: string;
    version: number;
    reviewedVersion: number | null;
    replacesOrderId: string | null;
    orderId: string | null;
    ocrState: unknown;
  } | null,
): boolean {
  if (cancellation.status !== 'CONFIRMED' || order.status !== 'CANCELLED' || !draft) return false;
  return canAutoResubmitDraft(draft) !== null;
}
