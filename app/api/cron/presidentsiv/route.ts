import { processProviderCancellation } from '@/lib/server/provider-cancellation';
import { safeEqual } from '@/lib/server/auth';
import { handle, HttpError, json } from '@/lib/server/http';
import { processPresidentSivOutbox } from '@/lib/server/presidentsiv';
import { syncPresidentSivResults } from '@/lib/server/presidentsiv-sync';
import { getPresidentSivWakeVersion, waitForPresidentSivWake } from '@/lib/server/presidentsiv-wake';
import { hasActivePresidentSivWork } from '@/lib/worker-backoff.mjs';

export const runtime = 'nodejs';
export const maxDuration = 60;

function requireCron(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) throw new HttpError(503, 'Planificateur indisponible.');
  if (!safeEqual(request.headers.get('authorization') || '', `Bearer ${secret}`)) throw new HttpError(401, 'Accès refusé.');
}

/** Attente locale en mémoire (zéro requête Supabase) : réveille le worker dès qu'un dépôt ou retrait est créé. */
export const GET = handle(async (request: Request) => {
  requireCron(request);
  const url = new URL(request.url);
  const since = Number(url.searchParams.get('since') || '0');
  const timeout = Number(url.searchParams.get('timeout') || '15000');
  const result = await waitForPresidentSivWake(
    Number.isFinite(since) ? since : 0,
    Number.isFinite(timeout) ? timeout : 15000,
    request.signal,
  );
  return json(result);
});

export const POST = handle(async (request: Request) => {
  requireCron(request);
  const wakeVersion = getPresidentSivWakeVersion();
  const cancellation = await processProviderCancellation();
  const presidentsiv = await processPresidentSivOutbox();
  const sync = presidentsiv.submitted || 'needsReview' in presidentsiv || 'waitingForConnection' in presidentsiv
    ? undefined
    : await syncPresidentSivResults();
  const payload = { cancellation, presidentsiv, ...(sync ? { sync } : {}) };
  return json({
    ...payload,
    hasActiveWork: hasActivePresidentSivWork(payload),
    wakeVersion: getPresidentSivWakeVersion() || wakeVersion,
  });
});
