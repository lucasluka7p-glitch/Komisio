export const PRESIDENTSIV_ACTIVE_INTERVAL_MS: number;
export const PRESIDENTSIV_IDLE_STEPS_MS: readonly number[];
export const PRESIDENTSIV_ERROR_INTERVAL_MS: number;
export interface PresidentSivCronResult {
  hasActiveWork?: boolean;
  wakeVersion?: number;
  presidentsiv?: { submitted?: number; hasPending?: boolean; waitingForConnection?: boolean; configured?: boolean; needsReview?: boolean };
  cancellation?: { processed?: number; recovered?: number; hasPending?: boolean; status?: string };
  sync?: { synced?: number; hasPending?: boolean; waiting?: boolean };
}
export function hasActivePresidentSivWork(result: PresidentSivCronResult | null | undefined): boolean;
export function nextPresidentSivWait(
  result: PresidentSivCronResult | null | undefined,
  idleStreak: number,
): { waitMs: number; idleStreak: number; idle: boolean };
