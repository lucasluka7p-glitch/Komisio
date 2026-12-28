/**
 * Vue admin « En attente » : regroupe tous les dossiers non terminés et les brouillons
 * WhatsApp / web non encore envoyés, avec un motif d'attente lisible.
 * Fonctions pures, sans donnée personnelle : seuls statuts et indicateurs techniques sont lus.
 */
export const TERMINAL_ORDER_STATUSES = ['COMPLETED', 'CANCELLED', 'QUOTE_REJECTED'] as const;
export const ALL_ORDER_STATUSES = [
  'AWAITING_QUOTE', 'QUOTE_PROPOSED', 'QUOTE_REJECTED', 'AWAITING_PAYMENT',
  'PROCESSING', 'ACTION_REQUIRED', 'COMPLETED', 'CANCELLED',
] as const;

export const PENDING_FILTER = 'PENDING_ALL';

export type PendingSubmission = {
  status: string;
  externalStatus: string | null;
  externalReference: string | null;
  error?: string | null;
};

export type PendingOrderInput = {
  status: string;
  billingMode?: string | null;
  presidentSivSubmissions?: PendingSubmission[];
  providerCancellation?: { status: string } | null;
  lastNote?: string | null;
};

export type PendingDraftInput = {
  status: string;
  replacesOrderId?: string | null;
  reviewedVersion?: number | null;
  version: number;
  filesCount?: number;
  manualReview?: boolean;
  pendingAutoResubmit?: boolean;
};

export function isTerminalOrderStatus(status: string) {
  return (TERMINAL_ORDER_STATUSES as readonly string[]).includes(status);
}

/** Tout dossier qui n'est ni terminé, ni annulé, ni refusé au devis est « en attente ». */
export function isPendingOrder(order: { status: string }) {
  return (ALL_ORDER_STATUSES as readonly string[]).includes(order.status) && !isTerminalOrderStatus(order.status);
}

export function isPendingDraft(draft: { status: string; orderId?: string | null }) {
  return ['OPEN', 'SUBMITTING'].includes(draft.status) && !draft.orderId;
}

const SUPPLEMENT_NOTE = 'Komisio a reçu une pièce complémentaire. Elle reste à vérifier par l’équipe.';

export function orderWaitingReason(order: PendingOrderInput): string {
  switch (order.status) {
    case 'AWAITING_QUOTE': return 'En attente de devis (à préparer par l’équipe)';
    case 'QUOTE_PROPOSED': return 'Devis proposé, en attente de validation par le revendeur';
    case 'AWAITING_PAYMENT': return 'En attente de paiement ou de recharge du solde';
    case 'ACTION_REQUIRED': {
      if (order.lastNote === SUPPLEMENT_NOTE) return 'Action requise : complément reçu, à vérifier';
      const row = order.presidentSivSubmissions?.[0];
      if (row?.externalStatus === 'REFUSED') return 'Action requise : dossier refusé par SIV24, correction attendue';
      if (row?.externalStatus === 'FAILED') return 'Action requise : échec du traitement SIV24, correction attendue';
      if (row?.externalStatus === 'NEEDS_MANUAL') return 'Action requise : vérification manuelle demandée par SIV24';
      return 'Action requise : correction ou complément attendu';
    }
    case 'PROCESSING': {
      const cancellation = order.providerCancellation?.status;
      if (cancellation && !['CONFIRMED', 'REFUSED'].includes(cancellation))
        return 'Retrait demandé chez SIV24, confirmation en attente';
      const row = order.presidentSivSubmissions?.[0];
      if (!row) return 'En attente de mise en file de transmission';
      switch (row.status) {
        case 'NEEDS_REVIEW': return 'Révision manuelle avant transmission SIV24';
        case 'WAITING_BILLING': return 'En attente de la configuration de facturation SIV24';
        case 'WAITING_AUTH': return 'En attente de la connexion au site SIV24';
        case 'UNKNOWN': return 'Résultat du dépôt SIV24 incertain, rapprochement attendu';
        case 'SUBMITTING': return 'Transmission à SIV24 en cours';
        case 'REJECTED': return 'Dépôt SIV24 rejeté, nouvelle tentative en attente';
        case 'PENDING': return 'En file d’attente de transmission SIV24';
        case 'CANCELLED': return 'Transmission annulée, dossier encore ouvert';
      }
      switch (row.externalStatus) {
        case 'QUEUED': return 'En file d’attente SIV24';
        case 'ASSIGNED': return 'Attribué chez SIV24, traitement à venir';
        case 'RUNNING': return 'En cours de traitement chez SIV24';
        case 'PAUSED': return 'En pause chez SIV24';
        case 'PENDING': return 'En vérification chez SIV24';
        case 'NEEDS_MANUAL': return 'Vérification manuelle chez SIV24';
        case 'COMPLETED': return 'Terminé chez SIV24, justificatif en attente d’import';
        case 'REFUSED': case 'FAILED': return 'Refus SIV24 en cours de synchronisation';
        case 'CANCELLED': return 'Retiré chez SIV24, mise à jour en attente';
      }
      return row.externalReference ? 'Transmis à SIV24, statut en attente de synchronisation' : 'En attente de transmission SIV24';
    }
    default: return 'En attente';
  }
}

export function draftWaitingReason(draft: PendingDraftInput): string {
  if (draft.status === 'SUBMITTING') return 'Envoi du brouillon en cours';
  if (draft.pendingAutoResubmit) return 'Correction validée, retrait de l’ancien dossier chez SIV24 en attente de confirmation';
  if (draft.replacesOrderId) return 'Correction en cours, renvoi non encore validé';
  if (draft.manualReview) return 'Brouillon en révision manuelle, non envoyé';
  if (!draft.filesCount) return 'Brouillon sans pièce reçue, non envoyé';
  if (draft.reviewedVersion !== draft.version) return 'Brouillon à compléter ou à vérifier, non envoyé';
  return 'Brouillon vérifié, en attente de validation d’envoi';
}

/** Vérifie qu'aucun statut de dossier n'échappe à la fois aux filtres par statut et à « En attente ». */
export function statusesCoveredByFilters(filterStatuses: readonly string[]) {
  return ALL_ORDER_STATUSES.filter(status => !filterStatuses.includes(status));
}
