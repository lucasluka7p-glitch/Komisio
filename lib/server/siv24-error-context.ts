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

const submissionSelect = { status: true, externalStatus: true, externalError: true, error: true, submittedAt: true, responseCode: true } as const;

async function previousRefused(orderId: string, depth = 0): Promise<boolean> {
  if (depth > 5) return false;
  const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, number: true, rootOrderId: true, presidentSivSubmissions: { orderBy: { createdAt: 'desc' }, take: 1, select: { externalStatus: true } } } });
  if (!order) return false;
  return isProviderFailure(order.presidentSivSubmissions[0]?.externalStatus ?? null);
}

/** Construit l'entrée non personnelle de l'explication pour un dossier. */
export type Siv24SnapshotOverride = { externalStatus: string | null; externalError: string | null };

export async function loadSiv24ExplanationInput(orderId: string, snapshot?: Siv24SnapshotOverride): Promise<(Siv24ExplanationInput & { relevant: boolean }) | null> {
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, number: true, status: true, rootOrderId: true,
      presidentSivSubmissions: { orderBy: { createdAt: 'desc' }, take: 1, select: submissionSelect },
      events: { where: { status: 'ACTION_REQUIRED' }, orderBy: { createdAt: 'desc' }, take: 5, select: { createdAt: true, note: true } },
    },
  });
  if (!order) return null;
  const stored: SubmissionLike | undefined = order.presidentSivSubmissions[0];
  const submission: SubmissionLike | undefined = stored && snapshot ? { ...stored, externalStatus: snapshot.externalStatus, externalError: snapshot.externalError } : stored;
  if (!submission) return null;
  const failure = isProviderFailure(submission.externalStatus);
  const waiting = submission.externalStatus === 'QUEUED' && /CT_DETECTE/i.test(submission.externalError || '');
  const blockedIdentical = submission.status === 'NEEDS_REVIEW' && /Resoumission identique/i.test(submission.error || '');
  const technicalInternal = (submission.status === 'UNKNOWN' && !submission.externalStatus) || /ACCOUNTING_CUSTOMER_REQUIRED/.test((submission.error || '') + (submission.responseCode || ''));
  const relevant = (failure && (order.status === 'ACTION_REQUIRED' || (!!snapshot && ['PROCESSING','ACTION_REQUIRED'].includes(order.status)))) || waiting || blockedIdentical || (technicalInternal && order.status === 'ACTION_REQUIRED');
  if (!relevant) return null;

  const draft = await db.whatsAppDraft.findFirst({
    where: { OR: [{ orderId: order.id }, { number: order.number }] },
    select: { replacesOrderId: true, files: { select: { fieldKey: true, detectedKeys: true, ocrStatus: true, extraction: true } } },
  });
  let consecutive = failure ? 1 : 0;
  if (failure) {
    const previousIds = new Set<string>();
    if (draft?.replacesOrderId) previousIds.add(draft.replacesOrderId);
    if (order.rootOrderId && order.rootOrderId !== order.id) previousIds.add(order.rootOrderId);
    for (const id of previousIds) {
      if (await previousRefused(id)) { consecutive = 2; break; }
    }
  }
  let ocrConflictFields: string[] = [];
  let registrationUnread = false;
  if (draft?.files.length) {
    try { ocrConflictFields = criticalReadingIssues(draft.files.map(file => ({ fieldKey: file.fieldKey, extraction: file.extraction }))).map(issue => issue.key); } catch { ocrConflictFields = []; }
    const registrationFiles = draft.files.filter(file => file.fieldKey === 'registration_certificate' || (Array.isArray(file.detectedKeys) && file.detectedKeys.includes('registration_certificate')));
    registrationUnread = registrationFiles.length > 0 && registrationFiles.every(file => file.ocrStatus === 'MANUAL_REQUIRED' && !hasExtractedOcrFields(file.extraction));
  }
  const lastRefusalAt = order.events[0]?.createdAt;
  const supplementAfterRefusal = !!lastRefusalAt && !!(await db.orderEvent.findFirst({ where: { orderId: order.id, createdAt: { gt: lastRefusalAt }, note: { contains: 'complémentaire' } }, select: { id: true } }));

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
    supplementAfterRefusal,
  };
}

export type CustomerErrorExplanation = Pick<ExplanationResult, 'family' | 'kind' | 'title' | 'text' | 'escalate' | 'source'>;

export async function customerSiv24Explanation(orderId: string, channel: Siv24Channel, options: ExplanationOptions & { snapshot?: Siv24SnapshotOverride } = {}): Promise<CustomerErrorExplanation | null> {
  try {
    const input = await loadSiv24ExplanationInput(orderId, options.snapshot);
    if (!input) return null;
    const result = await explainSiv24Return(input, channel, options);
    return { family: result.family, kind: result.kind, title: result.title, text: result.text, escalate: result.escalate, source: result.source };
  } catch {
    return null;
  }
}

/** Ajoute l'explication déterministe (sans appel Gemini, sans bloquer) à une liste de dossiers. */
export async function attachDeterministicExplanations<T extends { id: string }>(orders: T[]): Promise<(T & { customerErrorExplanation?: CustomerErrorExplanation })[]> {
  if (!orders.length) return orders;
  const ids = orders.map(order => order.id);
  const candidates = await db.order.findMany({
    where: { id: { in: ids }, presidentSivSubmissions: { some: {} } },
    select: { id: true },
  });
  const set = new Set(candidates.map(row => row.id));
  const out: (T & { customerErrorExplanation?: CustomerErrorExplanation })[] = [];
  for (const order of orders) {
    if (!set.has(order.id)) { out.push(order); continue; }
    const explanation = await customerSiv24Explanation(order.id, 'web', { deterministicOnly: true });
    out.push(explanation ? { ...order, customerErrorExplanation: explanation } : order);
  }
  return out;
}

export { deterministicSiv24Explanation };
