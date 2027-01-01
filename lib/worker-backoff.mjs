/**
 * Calcul pur du délai d'attente de la boucle PresidentSIV.
 * Contrainte métier ferme : tant qu'au moins une soumission, annulation ou renvoi auto
 * est actif ou en attente de réponse SIV24, conserver le rythme rapide (2 s ou moins).
 * Ne ralentir (15 s -> 20 s -> 30 s) que lorsqu'il n'y a vraiment rien en attente.
 */
export const PRESIDENTSIV_ACTIVE_INTERVAL_MS = 2000;
export const PRESIDENTSIV_IDLE_STEPS_MS = [15000, 20000, 30000];
export const PRESIDENTSIV_ERROR_INTERVAL_MS = 5000;

export function hasActivePresidentSivWork(result) {
  if (!result || typeof result !== 'object') return false;
  if (result.hasActiveWork === true) return true;
  if (result.presidentsiv?.submitted || result.presidentsiv?.hasPending || (result.presidentsiv?.waitingForConnection && result.presidentsiv?.hasPending !== false)) return true;
  if (result.cancellation?.processed || result.cancellation?.recovered || result.cancellation?.hasPending) return true;
  if (result.sync?.synced || result.sync?.hasPending || result.sync?.waiting) return true;
  return false;
}

export function nextPresidentSivWait(result, idleStreak) {
  if (result?.presidentsiv?.submitted || result?.cancellation?.processed || result?.cancellation?.recovered) {
    return { waitMs: 25, idleStreak: 0, idle: false };
  }
  if (result?.sync?.synced) {
    return { waitMs: 250, idleStreak: 0, idle: false };
  }
  if (hasActivePresidentSivWork(result)) {
    return { waitMs: PRESIDENTSIV_ACTIVE_INTERVAL_MS, idleStreak: 0, idle: false };
  }
  const index = Math.min(Math.max(0, idleStreak), PRESIDENTSIV_IDLE_STEPS_MS.length - 1);
  return {
    waitMs: PRESIDENTSIV_IDLE_STEPS_MS[index],
    idleStreak: Math.min(idleStreak + 1, PRESIDENTSIV_IDLE_STEPS_MS.length),
    idle: true,
  };
}
