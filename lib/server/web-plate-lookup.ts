import { Prisma } from '@prisma/client';
import { db as realDb, serializable as realSerializable } from './db';

/** Accès base injectable pour les tests (réponses simulées, base simulée). */
export type PlateDb = { db: typeof realDb; serializable: typeof realSerializable };
const defaultPlateDb: PlateDb = { db: realDb, serializable: realSerializable };
import { lookupPlate, normalizeSivPlate, plateHash, rapidApiPlateEnabled, vinKey, type FetchLike, type PlateFacts, type PlateLookupStatus } from './rapidapi-plate';

/**
 * Formulaire web « nouveau dossier » : aucun brouillon n'existe avant l'envoi.
 * La recherche est donc mémorisée dans AuditLog (action RAPIDAPI_PLATE_LOOKUP, cible = compte + clé d'idempotence
 * du formulaire), sans migration. Au plus un appel par plaque et par formulaire, y compris après échec,
 * résultat vide, redémarrage ou appels concurrents (ligne « pending » écrite avant l'appel).
 */
export const WEB_PLATE_LOOKUP_ACTION = 'RAPIDAPI_PLATE_LOOKUP';
type WebStored = { plate: string; status: PlateLookupStatus | 'pending'; checkedAt: number; facts?: PlateFacts; vinInvalid?: boolean };
export type WebPlateLookupResponse = {
  enabled: boolean;
  status: PlateLookupStatus | 'pending' | 'disabled' | 'ignored';
  suggestions: PlateFacts;
  vinMismatch: { existing: string; api: string } | null;
  /** VIN renvoyé par la recherche, même s'il correspond au VIN actuel (contrôle des modifications ultérieures). */
  apiVin: string | null;
};
const target = (userId: string, formKey: string) => `rapidapi-plate:${userId}:${formKey}`;
const inflight = new Map<string, Promise<void>>();

async function readStored(store: PlateDb, userId: string, formKey: string, hash?: string): Promise<(WebStored & { id: string }) | null> {
  const rows = await store.db.auditLog.findMany({ where: { actorId: userId, action: WEB_PLATE_LOOKUP_ACTION, targetId: target(userId, formKey) }, orderBy: { createdAt: 'asc' } });
  const row = hash ? rows.find(r => (r.details as { plate?: string }).plate === hash) : rows.at(-1);
  return row ? { id: row.id, ...(row.details as unknown as WebStored) } : null;
}

export async function lookupPlateForWebForm(userId: string, input: { formKey: string; plate: string; vin?: string; values?: Record<string, string> }, options: { fetchImpl?: FetchLike; timeoutMs?: number; key?: string | null; store?: PlateDb } = {}): Promise<WebPlateLookupResponse> {
  const enabled = options.key === undefined ? rapidApiPlateEnabled() : !!options.key;
  const store = options.store ?? defaultPlateDb;
  if (!enabled) return { enabled: false, status: 'disabled', suggestions: {}, vinMismatch: null, apiVin: null };
  const plate = normalizeSivPlate(input.plate);
  if (!plate) return { enabled: true, status: 'ignored', suggestions: {}, vinMismatch: null, apiVin: null };
  const hash = plateHash(plate);
  const lockKey = target(userId, input.formKey);
  // Verrou en mémoire posé avant tout await : deux requêtes simultanées du même formulaire sont sérialisées.
  const previous = inflight.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const slot = new Promise<void>(resolve => { release = resolve; });
  const chained = previous.then(() => slot);
  inflight.set(lockKey, chained);
  await previous.catch(() => undefined);
  let stored: (WebStored & { id: string }) | null = null;
  try {
  stored = await readStored(store, userId, input.formKey, hash);
  // Une autre plaque pour le même formulaire : nouvelle recherche autorisée (une par plaque).
  if (!stored) {
    const task = (async () => {
      const claimed = await store.serializable(async tx => {
        const rows = await tx.auditLog.findMany({ where: { actorId: userId, action: WEB_PLATE_LOOKUP_ACTION, targetId: lockKey }, orderBy: { createdAt: 'asc' } });
        if (rows.some(row => (row.details as { plate?: string }).plate === hash)) return null;
        return tx.auditLog.create({ data: { actorId: userId, action: WEB_PLATE_LOOKUP_ACTION, targetId: lockKey, details: { plate: hash, status: 'pending', checkedAt: Date.now() } } });
      });
      if (!claimed) return;
      const result = await lookupPlate(plate, options);
      const details: WebStored = { plate: hash, status: result.status, checkedAt: Date.now(), ...(Object.keys(result.facts).length ? { facts: result.facts } : {}), ...(result.vinInvalid ? { vinInvalid: true } : {}) };
      await store.db.auditLog.update({ where: { id: claimed.id }, data: { details: details as unknown as Prisma.InputJsonValue } });
    })();
    await task;
    stored = await readStored(store, userId, input.formKey, hash);
  }
  } finally { release(); if (inflight.get(lockKey) === chained) inflight.delete(lockKey); }
  if (!stored) return { enabled: true, status: 'error', suggestions: {}, vinMismatch: null, apiVin: null };
  const facts = stored.facts || {};
  const currentVin = (input.vin || '').trim();
  const vinMismatch = facts.vin && currentVin && vinKey(currentVin) !== facts.vin ? { existing: currentVin.toUpperCase(), api: facts.vin } : null;
  const suggestions: PlateFacts = { ...facts };
  if (currentVin) delete suggestions.vin;
  const values = input.values || {};
  for (const key of Object.keys(suggestions) as (keyof PlateFacts)[]) if (key !== 'vin' && typeof values[key] === 'string' && values[key].trim()) delete suggestions[key];
  return { enabled: true, status: stored.status, suggestions, vinMismatch, apiVin: facts.vin ?? null };
}

/** Contrôle serveur à la création d'un dossier web : un écart de VIN doit avoir été confirmé au récapitulatif. */
export async function webPlateVinMismatchAtSubmission(userId: string, formKey: string, submittedVin: string, plate: string | null, store: PlateDb = defaultPlateDb) {
  if (!rapidApiPlateEnabled()) return null;
  const normalized = plate ? normalizeSivPlate(plate) : null;
  if (!normalized) return null;
  const stored = await readStored(store, userId, formKey, plateHash(normalized));
  if (!stored || !normalized || stored.plate !== plateHash(normalized)) return null;
  const api = stored.facts?.vin;
  const current = submittedVin.trim();
  if (!api || !current || vinKey(current) === api) return null;
  return { existing: current.toUpperCase(), api };
}

/**
 * À la création d'un dossier depuis le site : si le VIN transmis diffère du VIN trouvé pour la plaque,
 * l'envoi est refusé tant que le client n'a pas confirmé au récapitulatif (« keep » : conserver son VIN,
 * « api » : retenir explicitement le VIN de la recherche). Aucun appel API ici.
 */
export async function enforceWebPlateVinConfirmation(userId: string, raw: unknown, store: PlateDb = defaultPlateDb): Promise<unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const data = { ...(raw as Record<string, unknown>) };
  const confirmation = data.plateVinConfirmation;
  delete data.plateVinConfirmation;
  const formKey = typeof data.idempotencyKey === 'string' ? data.idempotencyKey : '';
  if (!formKey) return data;
  const site = data.siteAnswers && typeof data.siteAnswers === 'object' && !Array.isArray(data.siteAnswers) ? { ...(data.siteAnswers as Record<string, string>) } : null;
  const fields = data.fields && typeof data.fields === 'object' && !Array.isArray(data.fields) ? { ...(data.fields as Record<string, string>) } : null;
  const source = site || fields;
  if (!source) return data;
  const vinKeyName = site ? (site.numeroSerie !== undefined && site.vin === undefined ? 'numeroSerie' : 'vin') : 'vin';
  const vin = source[vinKeyName] || source.vin || source.numeroSerie || '';
  const plate = source.immatriculation || source.registration || '';
  const mismatch = await webPlateVinMismatchAtSubmission(userId, formKey, vin, plate, store);
  if (!mismatch) return data;
  if (confirmation === 'keep') return data;
  if (confirmation === 'api') {
    if (site) { site[vinKeyName] = mismatch.api; if (site.confirmerNumeroSerie !== undefined) site.confirmerNumeroSerie = mismatch.api; if (site.vinConf !== undefined) site.vinConf = mismatch.api; data.siteAnswers = site; }
    else if (fields) { fields.vin = mismatch.api; data.fields = fields; }
    return data;
  }
  const { HttpError } = await import('./http');
  throw new HttpError(409, `Le VIN saisi (${mismatch.existing}) diffère du VIN associé à la plaque (${mismatch.api}). Confirmez le VIN au récapitulatif avant d'envoyer le dossier.`);
}
