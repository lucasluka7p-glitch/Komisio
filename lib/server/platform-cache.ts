import type { Prisma } from '@prisma/client';
import { db } from './db';

export const WORKFLOW_CACHE_TTL_MS = 15_000;
export const CONNECTION_META_CACHE_TTL_MS = 10_000;

export const workflowSettingsSelect = {
  id: true,
  processingDestination: true,
  directProcessing: true,
  whatsappAutoSubmit: true,
  supplierEnabled: true,
  supplierBotId: true,
  supplierGroupId: true,
  supplierGroupName: true,
  supplierVersion: true,
  sendingAt: true,
  version: true,
  updatedAt: true,
} satisfies Prisma.WorkflowSettingsSelect;

export type WorkflowSettingsRow = Prisma.WorkflowSettingsGetPayload<{ select: typeof workflowSettingsSelect }>;

/**
 * Colonnes légères de PresidentSivConnection pour les contrôles d'inactivité et de routage.
 * Ne charge ni ne met en cache tokenEncrypted, cookiesEncrypted ou billingCustomers.
 */
export const presidentSivConnectionMetaSelect = {
  id: true,
  enabled: true,
  status: true,
  configVersion: true,
  version: true,
  checkedAt: true,
  sendingAt: true,
  billingEnabled: true,
  accountingCustomerId: true,
} satisfies Prisma.PresidentSivConnectionSelect;

export type PresidentSivConnectionMeta = Prisma.PresidentSivConnectionGetPayload<{
  select: typeof presidentSivConnectionMetaSelect;
}>;

type CacheEntry<T> = { value: T | null; expiresAt: number };

let workflowCache: CacheEntry<WorkflowSettingsRow> | null = null;
let connectionMetaCache: CacheEntry<PresidentSivConnectionMeta> | null = null;

export function invalidateWorkflowSettingsCache(): void {
  workflowCache = null;
}

export function invalidatePresidentSivConnectionCache(): void {
  connectionMetaCache = null;
}

export function invalidateAllPlatformCaches(): void {
  workflowCache = null;
  connectionMetaCache = null;
}

export async function getCachedWorkflowSettings(
  tx: Prisma.TransactionClient = db,
  options?: { bypassCache?: boolean; forceCache?: boolean; now?: number; ttlMs?: number },
): Promise<WorkflowSettingsRow | null> {
  if (!process.env.DATABASE_URL && tx === db) return null;
  const useCache = (tx === db || options?.forceCache === true) && !options?.bypassCache;
  const now = options?.now ?? Date.now();
  if (useCache && workflowCache && now < workflowCache.expiresAt) {
    return workflowCache.value;
  }
  const value = await tx.workflowSettings.findUnique({
    where: { id: 'platform' },
    select: workflowSettingsSelect,
  });
  if (useCache) {
    workflowCache = { value, expiresAt: now + (options?.ttlMs ?? WORKFLOW_CACHE_TTL_MS) };
  }
  return value;
}

export async function getCachedPresidentSivConnectionMeta(
  tx: Prisma.TransactionClient = db,
  options?: { bypassCache?: boolean; forceCache?: boolean; now?: number; ttlMs?: number },
): Promise<PresidentSivConnectionMeta | null> {
  if (!process.env.DATABASE_URL && tx === db) return null;
  const useCache = (tx === db || options?.forceCache === true) && !options?.bypassCache;
  const now = options?.now ?? Date.now();
  if (useCache && connectionMetaCache && now < connectionMetaCache.expiresAt) {
    return connectionMetaCache.value;
  }
  const value = await tx.presidentSivConnection.findUnique({
    where: { id: 'platform' },
    select: presidentSivConnectionMetaSelect,
  });
  if (useCache) {
    connectionMetaCache = { value, expiresAt: now + (options?.ttlMs ?? CONNECTION_META_CACHE_TTL_MS) };
  }
  return value;
}
