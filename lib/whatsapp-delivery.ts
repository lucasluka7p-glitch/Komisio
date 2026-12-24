/**
 * WhatsApp outbox delivery error taxonomy, bounded exponential backoff, and quarantine policy.
 * Only an authenticated connector's explicit pre-send refusal (attempted: false) can be retried.
 */
export const WHATSAPP_MAX_RETRY_ATTEMPTS = 6;
export const WHATSAPP_BACKOFF_BASE_MS = 30_000;
export const WHATSAPP_BACKOFF_MAX_MS = 900_000;

export type WhatsAppErrorCategory = 'transient' | 'permanent' | 'unknown';

export type WhatsAppDeliveryDecision = {
  status: 'PENDING' | 'FAILED' | 'UNKNOWN';
  nextAttemptAt: Date | null;
  error: string;
};

export class WhatsAppNotAttempted extends Error {
  constructor(
    readonly status: number,
    readonly retryable: boolean,
    readonly reason?: string,
  ) {
    super('Le connecteur confirme qu’aucun message n’a été envoyé.');
  }
}

const PERMANENT_REASON_PATTERNS = [
  /invalid.*(?:number|phone|jid|recipient|group|payload|token)/,
  /(?:not.?registered|unregistered|non.?enregistre)/,
  /numero.*(?:invalide|introuvable|inconnu|refuse|interdit)/,
  /destinataire.*(?:invalide|introuvable|inconnu|refuse|interdit)/,
  /groupe.*(?:invalide|introuvable|inconnu)/,
  /(?:auth_failed|authentification echouee|acces refuse|unauthorized|forbidden)/,
  /session.*(?:revoquee|invalide|expiree)/,
  /(?:malformed|bad request|payload.*invalide|trop volumineux)/,
];

function normalizeReason(reason?: string): string {
  return (reason || '')
    .slice(0, 500)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function isPermanentWhatsAppReason(reason?: string): boolean {
  const normalized = normalizeReason(reason);
  if (!normalized) return false;
  return PERMANENT_REASON_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isTransientWhatsAppStatus(status: number, reason?: string): boolean {
  if (isPermanentWhatsAppReason(reason)) return false;
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

export function classifyWhatsAppDeliveryError(error: unknown): {
  category: WhatsAppErrorCategory;
  status?: number;
} {
  if (error instanceof WhatsAppNotAttempted) {
    const transient = error.retryable && isTransientWhatsAppStatus(error.status, error.reason);
    return {
      category: transient ? 'transient' : 'permanent',
      status: Number.isSafeInteger(error.status) ? error.status : undefined,
    };
  }
  const rawStatus =
    typeof error === 'object' && error !== null && 'status' in error
      ? (error as { status?: unknown }).status
      : undefined;
  const status =
    typeof rawStatus === 'number' && Number.isSafeInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
      ? rawStatus
      : undefined;
  return status !== undefined ? { category: 'unknown', status } : { category: 'unknown' };
}

export function whatsappRetryDelayMs(attempts: number): number {
  const step = Math.min(Math.max(0, Math.floor(attempts) - 1), 10);
  return Math.min(WHATSAPP_BACKOFF_MAX_MS, WHATSAPP_BACKOFF_BASE_MS * 2 ** step);
}

export function whatsappQuarantineFailure(attempts: number): WhatsAppDeliveryDecision {
  return {
    status: 'FAILED',
    nextAttemptAt: null,
    error: `Envoi mis en quarantaine après ${attempts} tentatives infructueuses (connecteur temporairement indisponible). Vérifiez WhatsApp avant toute reprise manuelle.`,
  };
}

export function whatsappDeliveryFailure(
  error: unknown,
  attempts: number,
  now = Date.now(),
  maxAttempts = WHATSAPP_MAX_RETRY_ATTEMPTS,
): WhatsAppDeliveryDecision {
  const { category } = classifyWhatsAppDeliveryError(error);
  if (category === 'transient') {
    if (attempts >= maxAttempts) {
      return whatsappQuarantineFailure(attempts);
    }
    return {
      status: 'PENDING',
      nextAttemptAt: new Date(now + whatsappRetryDelayMs(attempts)),
      error: `Connecteur temporairement indisponible. Aucun envoi tenté ; nouvelle tentative programmée (${attempts}/${maxAttempts}).`,
    };
  }
  if (category === 'permanent') {
    return {
      status: 'FAILED',
      nextAttemptAt: null,
      error: 'Envoi refusé de manière définitive avant transmission. Aucun message envoyé ; configuration ou destinataire à vérifier.',
    };
  }
  return {
    status: 'UNKNOWN',
    nextAttemptAt: null,
    error: 'Résultat d’envoi inconnu. Vérifiez le connecteur avant de renvoyer ; aucun renvoi automatique.',
  };
}
