/**
 * Signal de réveil en mémoire (zéro requête Supabase) pour la boucle PresidentSIV.
 * Lorsqu'une nouvelle soumission, une annulation ou un renvoi auto est créé dans Next.js,
 * le worker local en attente sur GET /api/cron/presidentsiv est réveillé immédiatement.
 */
let wakeVersion = 0;
const listeners = new Set<() => void>();

export function getPresidentSivWakeVersion(): number {
  return wakeVersion;
}

export function notifyPresidentSivWork(): number {
  wakeVersion += 1;
  for (const listener of [...listeners]) {
    try { listener(); } catch { /* ignore listener errors */ }
  }
  return wakeVersion;
}

export function waitForPresidentSivWake(
  sinceVersion: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ woke: boolean; wakeVersion: number }> {
  if (wakeVersion > sinceVersion) {
    return Promise.resolve({ woke: true, wakeVersion });
  }
  const boundedTimeout = Math.max(0, Math.min(30_000, Math.floor(timeoutMs)));
  if (boundedTimeout === 0 || signal?.aborted) {
    return Promise.resolve({ woke: false, wakeVersion });
  }
  return new Promise(resolve => {
    let settled = false;
    const finish = (woke: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      listeners.delete(onWake);
      signal?.removeEventListener('abort', onAbort);
      resolve({ woke, wakeVersion });
    };
    const onWake = () => finish(true);
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), boundedTimeout);
    listeners.add(onWake);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function resetPresidentSivWakeForTests(): void {
  wakeVersion = 0;
  listeners.clear();
}
