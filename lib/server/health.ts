import { configurationIssues } from './configuration';
import { db } from './db';
import { checkStorageReadiness } from './storage';

export const STORAGE_OK_CACHE_TTL_MS = 60_000;
export const STORAGE_FAIL_CACHE_TTL_MS = 30_000;

export type StorageHealthState = 'ok' | 'degraded';

export interface HealthResult {
  httpStatus: 200 | 503;
  body: {
    status: 'ok' | 'degraded' | 'not_ready';
    db: 'ok' | 'error';
    storage: StorageHealthState | 'unknown';
    walletFunding: 'reserve_capture';
  };
}

export interface HealthDeps {
  configOk?: () => boolean;
  checkDb?: () => Promise<void>;
  checkStorage?: () => Promise<void>;
  now?: () => number;
  okTtlMs?: number;
  failTtlMs?: number;
}

type StorageCache = { state: StorageHealthState; expiresAt: number };

export function createHealthEvaluator(deps: HealthDeps = {}) {
  const configOk = deps.configOk ?? (() => configurationIssues().length === 0);
  const checkDb = deps.checkDb ?? (async () => {
    await db.orderWalletReservation.findFirst({ select: { orderId: true } });
  });
  const checkStorage = deps.checkStorage ?? checkStorageReadiness;
  const now = deps.now ?? (() => Date.now());
  const okTtlMs = deps.okTtlMs ?? STORAGE_OK_CACHE_TTL_MS;
  const failTtlMs = deps.failTtlMs ?? STORAGE_FAIL_CACHE_TTL_MS;

  let storageCache: StorageCache | null = null;
  let inflightStorage: Promise<StorageHealthState> | undefined;

  async function probeStorage(): Promise<StorageHealthState> {
    const current = now();
    if (storageCache && current < storageCache.expiresAt) {
      return storageCache.state;
    }
    inflightStorage ??= checkStorage()
      .then(() => {
        storageCache = { state: 'ok', expiresAt: now() + okTtlMs };
        return 'ok' as const;
      })
      .catch(() => {
        storageCache = { state: 'degraded', expiresAt: now() + failTtlMs };
        return 'degraded' as const;
      })
      .finally(() => {
        inflightStorage = undefined;
      });
    return inflightStorage;
  }

  async function evaluate(): Promise<HealthResult> {
    if (!configOk()) {
      return {
        httpStatus: 503,
        body: { status: 'not_ready', db: 'error', storage: 'unknown', walletFunding: 'reserve_capture' },
      };
    }
    try {
      await checkDb();
    } catch {
      return {
        httpStatus: 503,
        body: { status: 'not_ready', db: 'error', storage: 'unknown', walletFunding: 'reserve_capture' },
      };
    }
    const storage = await probeStorage();
    return {
      // Une indisponibilité du stockage (ex. quota 402/503) renvoie 200 dégradé
      // afin que le healthcheck Render ne provoque pas un 502 généralisé sur le site.
      httpStatus: 200,
      body: {
        status: storage === 'ok' ? 'ok' : 'degraded',
        db: 'ok',
        storage,
        walletFunding: 'reserve_capture',
      },
    };
  }

  return {
    evaluate,
    resetCache: () => { storageCache = null; inflightStorage = undefined; },
  };
}

export const defaultHealthEvaluator = createHealthEvaluator();
