/**
 * Planificateur de rafraîchissement côté client sensible à la visibilité de l'onglet.
 * - Suspend complètement les appels tant que l'onglet est masqué (visibilityState !== 'visible').
 * - Rafraîchit une fois immédiatement lorsque l'onglet redevient visible.
 * - Permet un intervalle dynamique (ex. 15 s si un dossier attend SIV24, 45 s sinon).
 */
export interface VisibilityTarget {
  readonly visibilityState: string;
  readonly hidden?: boolean;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface PollingScheduler {
  start(): void;
  stop(): void;
  reschedule(): void;
}

export function isDocumentVisible(doc: VisibilityTarget | undefined): boolean {
  if (!doc) return true;
  if (typeof doc.visibilityState === 'string') return doc.visibilityState === 'visible';
  return !doc.hidden;
}

export function createVisibilityPoller(options: {
  run: () => unknown;
  getIntervalMs: () => number;
  doc?: VisibilityTarget;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}): PollingScheduler {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? (id => clearTimeout(id));

  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let wasHidden = !isDocumentVisible(doc);

  const clear = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const scheduleNext = () => {
    clear();
    if (stopped || !isDocumentVisible(doc)) return;
    const delay = Math.max(1000, options.getIntervalMs());
    timer = setTimer(() => {
      timer = null;
      if (stopped || !isDocumentVisible(doc)) return;
      Promise.resolve(options.run()).finally(() => {
        if (!stopped && isDocumentVisible(doc)) scheduleNext();
      });
    }, delay);
  };

  const onVisibilityChange = () => {
    if (stopped) return;
    if (isDocumentVisible(doc)) {
      const shouldRefreshNow = wasHidden;
      wasHidden = false;
      if (shouldRefreshNow) {
        clear();
        Promise.resolve(options.run()).finally(() => {
          if (!stopped && isDocumentVisible(doc)) scheduleNext();
        });
      } else {
        scheduleNext();
      }
    } else {
      wasHidden = true;
      clear();
    }
  };

  return {
    start() {
      stopped = false;
      wasHidden = !isDocumentVisible(doc);
      doc?.addEventListener('visibilitychange', onVisibilityChange);
      if (isDocumentVisible(doc)) scheduleNext();
    },
    stop() {
      stopped = true;
      clear();
      doc?.removeEventListener('visibilitychange', onVisibilityChange);
    },
    reschedule() {
      if (!stopped && isDocumentVisible(doc)) scheduleNext();
    },
  };
}

/** Vrai si au moins un dossier est actif / en attente d'une réponse SIV24. */
export function hasPendingSiv24Orders(orders: readonly { status: string }[]): boolean {
  return orders.some(o => o.status === 'PROCESSING' || o.status === 'ACTION_REQUIRED');
}
