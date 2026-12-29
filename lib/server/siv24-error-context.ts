import { db } from './db';
import { criticalReadingIssues } from '../provider-arbitration';
import { hasExtractedOcrFields } from '../siv24-guardrails';
import { isProviderFailure } from '../provider-feedback';
import { explainSiv24Return, type ExplanationOptions, type ExplanationResult } from './siv24-error-explanation';
import { deterministicSiv24Explanation, type Siv24Channel, type Siv24ExplanationInput } from '../siv24-error-catalog';

type SubmissionLike = {
  status: string;
  externalStatus: string | null;
  externalError: string | null;
  error: string | null;
  submittedAt: Date | null;
  responseCode: string | null;
};

export type Siv24SnapshotOverride = { externalStatus: string | null; externalError: string | null };

export type EventLike = { status: string; createdAt: Date; note: string | null };

/**
 * Notes des événements créés lors de l'ajout d'une pièce complémentaire :
 * - app/api/documents/route.ts : « Une pièce complémentaire a été ajoutée. »
 * - portail dossier (supplements) : « Komisio a reçu une pièce complémentaire. Elle reste à vérifier par l'équipe. »
 * Ces événements reprennent le statut ACTION_REQUIRED sans être un refus.
 */
export function isSupplementEvent(event: { note: string | null }): boolean {
  return /pi[eè]ce compl[ée]mentaire/i.test(event.note || '');
}

/**
 * Vrai si une pièce complémentaire a été ajoutée après le dernier vrai refus.
 * Le refus de référence est le dernier événement ACTION_REQUIRED qui n'est pas un événement de complément.
 */
export function detectSupplementAfterRefusal(events: readonly EventLike[]): boolean {
  const sorted = [...events].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  let refusalAt: number | null = null;
  for (const event of sorted) {
    if (event.status === 'ACTION_REQUIRED' && !isSupplementEvent(event)) refusalAt = event.createdAt.getTime();
  }
  if (refusalAt === null) return false;
  return sorted.some(event => isSupplementEvent(event) && event.createdAt.getTime() > (refusalAt as number));
}

/** Statuts pouvant porter un refus SIV24, une attente CT_DETECTE ou un blocage interne. */
export const EXPLANATION_ELIGIBLE_STATUSES = ['ACTION_REQUIRED', 'PROCESSING'] as const;

export function isExplanationEligibleStatus(status: string | null | undefined): boolean {
  return !!status && (EXPLANATION_ELIGIBLE_STATUSES as readonly string[]).includes(status);
}

type OrderRow = {
  id: string;
  number: number;
  status: string;
  rootOrderId: string | null;
  presidentSivSubmissions: SubmissionLike[];
  events: EventLike[];
};

type DraftRow = {
  orderId: string | null;
  number: number;
  replacesOrderId: string | null;
  files: { fieldKey: string | null; detectedKeys: unknown; ocrStatus: string | null; extraction: unknown }[];
};

type PredecessorRow = { id: string; presidentSivSubmissions: { externalStatus: string | null }[] };

/** Accès base minimal, injectable pour les tests (comptage des requêtes). */
export type ExplanationStore = {
  order: {
    findMany(args: unknown): Promise<unknown[]>;
    findUnique(args: unknown): Promise<unknown>;
  };
  whatsAppDraft: { findMany(args: unknown): Promise<unknown[]> };
};

const submissionSelect = { status: true, externalStatus: true, externalError: true, error: true, submittedAt: true, responseCode: true } as const;
const orderSelect = {
  id: true, number: true, status: true, rootOrderId: true,
  presidentSivSubmissions: { orderBy: { createdAt: 'desc' as const }, take: 1, select: submissionSelect },
  events: { orderBy: { createdAt: 'asc' as const }, select: { status: true, createdAt: true, note: true } },
};
const draftSelect = {
  orderId: true, number: true, replacesOrderId: true,
  files: { select: { fieldKey: true, detectedKeys: true, ocrStatus: true, extraction: true } },
};

type Context = { orders: OrderRow[]; drafts: DraftRow[]; predecessors: Map<string, PredecessorRow> };

function draftFor(order: OrderRow, drafts: DraftRow[]): DraftRow | undefined {
  return drafts.find(draft => draft.orderId === order.id) ?? drafts.find(draft => draft.number === order.number);
}

function buildInput(order: OrderRow, context: Context, snapshot?: Siv24SnapshotOverride): (Siv24ExplanationInput & { relevant: boolean }) | null {
  const stored = order.presidentSivSubmissions[0];
  const submission = stored && snapshot ? { ...stored, externalStatus: snapshot.externalStatus, externalError: snapshot.externalError } : stored;
  if (!submission) return null;
  const failure = isProviderFailure(submission.externalStatus);
  const waiting = submission.externalStatus === 'QUEUED' && /CT_DETECTE/i.test(submission.externalError || '');
  const blockedIdentical = submission.status === 'NEEDS_REVIEW' && /Resoumission identique/i.test(submission.error || '');
  const technicalInternal = (submission.status === 'UNKNOWN' && !submission.externalStatus) || /ACCOUNTING_CUSTOMER_REQUIRED/.test((submission.error || '') + (submission.responseCode || ''));
  const relevant = (failure && (order.status === 'ACTION_REQUIRED' || (!!snapshot && ['PROCESSING', 'ACTION_REQUIRED'].includes(order.status)))) || waiting || blockedIdentical || (technicalInternal && order.status === 'ACTION_REQUIRED');
  if (!relevant) return null;

  const draft = draftFor(order, context.drafts);
  let consecutive = failure ? 1 : 0;
  if (failure) {
    const previousIds = new Set<string>();
    if (draft?.replacesOrderId) previousIds.add(draft.replacesOrderId);
    if (order.rootOrderId && order.rootOrderId !== order.id) previousIds.add(order.rootOrderId);
    for (const id of previousIds) {
      const previous = context.predecessors.get(id);
      if (previous && isProviderFailure(previous.presidentSivSubmissions[0]?.externalStatus ?? null)) { consecutive = 2; break; }
    }
  }
  let ocrConflictFields: string[] = [];
  let registrationUnread = false;
  if (draft?.files.length) {
    try { ocrConflictFields = criticalReadingIssues(draft.files.map(file => ({ fieldKey: file.fieldKey, extraction: file.extraction }))).map(issue => issue.key); } catch { ocrConflictFields = []; }
    const registrationFiles = draft.files.filter(file => file.fieldKey === 'registration_certificate' || (Array.isArray(file.detectedKeys) && (file.detectedKeys as unknown[]).includes('registration_certificate')));
    registrationUnread = registrationFiles.length > 0 && registrationFiles.every(file => file.ocrStatus === 'MANUAL_REQUIRED' && !hasExtractedOcrFields(file.extraction));
  }
  return {
    relevant: true,
    orderNumber: order.number,
    externalError: submission.externalError,
    externalStatus: submission.externalStatus,
    submissionStatus: submission.status,
    submissionError: submission.error,
    submittedAt: submission.submittedAt,
    responseCode: submission.responseCode,
    consecutiveRefusals: consecutive,
    ocrConflictFields,
    registrationUnread,
    supplementAfterRefusal: failure && detectSupplementAfterRefusal(order.events),
  };
}

/**
 * Charge en lot (nombre constant de requêtes : dossiers, brouillons, prédécesseurs) le contexte
 * des dossiers fournis, puis calcule leur entrée d'explication.
 */
async function loadContexts(store: ExplanationStore, orders: OrderRow[], snapshots?: Map<string, Siv24SnapshotOverride>) {
  const results = new Map<string, Siv24ExplanationInput>();
  if (!orders.length) return results;
  const ids = orders.map(order => order.id);
  const numbers = orders.map(order => order.number);
  const drafts = (await store.whatsAppDraft.findMany({
    where: { OR: [{ orderId: { in: ids } }, { number: { in: numbers } }] },
    select: draftSelect,
  })) as DraftRow[];
  const predecessorIds = new Set<string>();
  for (const order of orders) {
    const draft = draftFor(order, drafts);
    if (draft?.replacesOrderId) predecessorIds.add(draft.replacesOrderId);
    if (order.rootOrderId && order.rootOrderId !== order.id) predecessorIds.add(order.rootOrderId);
  }
  const predecessors = new Map<string, PredecessorRow>();
  if (predecessorIds.size) {
    const rows = (await store.order.findMany({
      where: { id: { in: [...predecessorIds] } },
      select: { id: true, presidentSivSubmissions: { orderBy: { createdAt: 'desc' }, take: 1, select: { externalStatus: true } } },
    })) as PredecessorRow[];
    for (const row of rows) predecessors.set(row.id, row);
  }
  const context: Context = { orders, drafts, predecessors };
  for (const order of orders) {
    const input = buildInput(order, context, snapshots?.get(order.id));
    if (input) results.set(order.id, input);
  }
  return results;
}

/** Construit l'entrée non personnelle de l'explication pour un dossier. */
export async function loadSiv24ExplanationInput(orderId: string, snapshot?: Siv24SnapshotOverride, store: ExplanationStore = db as unknown as ExplanationStore): Promise<(Siv24ExplanationInput & { relevant: boolean }) | null> {
  const order = (await store.order.findUnique({ where: { id: orderId }, select: orderSelect })) as OrderRow | null;
  if (!order) return null;
  // Sans instantané de synchronisation, un dossier terminé, annulé ou en devis ne peut pas porter d'explication.
  if (!snapshot && !isExplanationEligibleStatus(order.status)) return null;
  if (snapshot && !isExplanationEligibleStatus(order.status)) return null;
  const inputs = await loadContexts(store, [order], snapshot ? new Map([[order.id, snapshot]]) : undefined);
  const input = inputs.get(order.id);
  return input ? { ...input, relevant: true } : null;
}

export type CustomerErrorExplanation = Pick<ExplanationResult, 'family' | 'kind' | 'title' | 'text' | 'escalate' | 'source'>;

function present(result: ExplanationResult): CustomerErrorExplanation {
  return { family: result.family, kind: result.kind, title: result.title, text: result.text, escalate: result.escalate, source: result.source };
}

export async function customerSiv24Explanation(
  orderId: string,
  channel: Siv24Channel,
  options: ExplanationOptions & { snapshot?: Siv24SnapshotOverride; orderStatus?: string | null; store?: ExplanationStore } = {},
): Promise<CustomerErrorExplanation | null> {
  try {
    if (options.orderStatus !== undefined && !isExplanationEligibleStatus(options.orderStatus)) return null;
    const input = await loadSiv24ExplanationInput(orderId, options.snapshot, options.store ?? (db as unknown as ExplanationStore));
    if (!input) return null;
    return present(await explainSiv24Return(input, channel, options));
  } catch {
    return null;
  }
}

/**
 * Ajoute l'explication déterministe (sans appel Gemini) à une liste de dossiers.
 * Les statuts non éligibles sont écartés avant toute requête ; les dossiers éligibles sont
 * résolus par un nombre constant de requêtes groupées (pas de N+1).
 */
export async function attachDeterministicExplanations<T extends { id: string; status?: string }>(
  orders: T[],
  store: ExplanationStore = db as unknown as ExplanationStore,
): Promise<(T & { customerErrorExplanation?: CustomerErrorExplanation })[]> {
  const eligible = orders.filter(order => order.status === undefined || isExplanationEligibleStatus(order.status));
  if (!eligible.length) return orders;
  try {
    const rows = (await store.order.findMany({
      where: { id: { in: eligible.map(order => order.id) }, status: { in: [...EXPLANATION_ELIGIBLE_STATUSES] }, presidentSivSubmissions: { some: {} } },
      select: orderSelect,
    })) as OrderRow[];
    if (!rows.length) return orders;
    const inputs = await loadContexts(store, rows);
    const explanations = new Map<string, CustomerErrorExplanation>();
    for (const [id, input] of inputs) {
      explanations.set(id, present(await explainSiv24Return(input, 'web', { deterministicOnly: true })));
    }
    return orders.map(order => {
      const explanation = explanations.get(order.id);
      return explanation ? { ...order, customerErrorExplanation: explanation } : order;
    });
  } catch {
    return orders;
  }
}

export { deterministicSiv24Explanation };
