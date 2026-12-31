import type { Prisma } from '@prisma/client';
import { db } from './db';
import { getCachedWorkflowSettings } from './platform-cache';

export { invalidateWorkflowSettingsCache } from './platform-cache';

export async function workflowSettings(tx: Prisma.TransactionClient = db) {
  return getCachedWorkflowSettings(tx);
}

export async function directProcessingEnabled(tx: Prisma.TransactionClient = db) {
  return (await workflowSettings(tx))?.directProcessing === true;
}

export async function automaticWhatsAppEnabled(tx: Prisma.TransactionClient = db) {
  const settings = await workflowSettings(tx);
  return settings?.directProcessing === true && settings.whatsappAutoSubmit === true;
}
