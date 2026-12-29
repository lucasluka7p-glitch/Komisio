import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db as realDb, serializable as realSerializable } from './db';

/** Accès base injectable pour les tests (réponses simulées, base simulée). */
export type PlateDb = { db: typeof realDb; serializable: typeof realSerializable };
const defaultPlateDb: PlateDb = { db: realDb, serializable: realSerializable };
import { fieldDefinition } from './validation';
import { mergeProviderSources } from '../provider-sources';
import { presidentSivOverrideKeys } from '../presidentsiv';
import { lookupPlate, normalizeSivPlate, plateHash, rapidApiPlateEnabled, vinKey, type FetchLike, type PlateFacts, type PlateLookupStatus } from './rapidapi-plate';

/**
 * Enrichissement RapidAPI « plaque → VIN » des brouillons (WhatsApp, portail web du dossier, corrections web).
 * Au plus un appel par plaque et par brouillon : la recherche est mémorisée dans ocrState.rapidApiPlateLookups
 * (clé = empreinte de la plaque), y compris en cas d'échec, de délai dépassé ou de résultat vide, et avant l'appel
 * (statut « pending ») pour bloquer les appels concurrents et survivre à un redémarrage.
 * Aucune valeur existante n'est écrasée. Un VIN différent de celui déjà lu ou saisi n'est pas appliqué :
 * l'écart est mémorisé et doit être confirmé au récapitulatif.
 */
export type StoredPlateLookup = {
  status: PlateLookupStatus | 'pending';
  checkedAt: number;
  facts?: PlateFacts;
  vinInvalid?: boolean;
  filled?: string[];
  vinMismatch?: { existing: string; api: string };
};
type LookupMap = Record<string, StoredPlateLookup>;
export const PLATE_LOOKUP_STATE_KEY = 'rapidApiPlateLookups';

export function storedPlateLookups(ocrState: unknown): LookupMap {
  const value = (ocrState as Record<string, unknown> | null)?.[PLATE_LOOKUP_STATE_KEY];
  return value && typeof value === 'object' && !Array.isArray(value) ? value as LookupMap : {};
}
const answersOf = (ocrState: unknown): Record<string, string> => {
  const value = (ocrState as { providerAnswers?: unknown } | null)?.providerAnswers;
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
};
const filledText = (v: unknown) => typeof v === 'string' && !!v.trim();

type DraftLike = { id: string; serviceId: string; status: string; fields: unknown; ocrState: unknown; service?: { fields: unknown } | null };

/** Plaque et valeurs véhicule effectives (champs du brouillon + lectures OCR + réponses fournisseur). */
export async function draftVehicleContext(draft: DraftLike, tx: Prisma.TransactionClient | typeof realDb = realDb) {
  const files = await tx.whatsAppFile.findMany({ where: { draftId: draft.id }, orderBy: { createdAt: 'asc' }, select: { extraction: true, fieldKey: true, detectedKeys: true } });
  const fields = { ...((draft.fields || {}) as Record<string, string>) };
  const automatic = (draft.ocrState as { automatic?: Record<string, string> } | null)?.automatic;
  const merged = mergeProviderSources(fields, files, { automatic });
  const answers = answersOf(draft.ocrState);
  const plates = new Set<string>();
  for (const value of [answers.immatriculation, fields.registration, fields.immatriculation, merged.registration, merged.immatriculation]) {
    const plate = normalizeSivPlate(value);
    if (plate) plates.add(plate);
  }
  const vin = [answers.vin, answers.numeroSerie, fields.vin, merged.vin].find(filledText)?.trim() || '';
  return { plates, plate: plates.size === 1 ? [...plates][0] : null, vin, fields, merged, answers };
}

/** Écart de VIN non résolu pour la plaque actuelle (null si aucun ou déjà résolu par une modification). */
export function plateVinMismatch(draft: { ocrState: unknown; fields: unknown }, context: { plate: string | null; vin: string }) {
  if (!context.plate) return null;
  const stored = storedPlateLookups(draft.ocrState)[plateHash(context.plate)];
  const mismatch = stored?.vinMismatch;
  if (!mismatch) return null;
  const current = vinKey(context.vin);
  // Résolu si le client a retenu le VIN de la recherche ou si le VIN actuel n'est plus celui qui divergeait.
  if (!current || current === vinKey(mismatch.api) || current !== vinKey(mismatch.existing)) return null;
  return mismatch;
}
export function plateVinMismatchConfirmed(draft: { ocrState: unknown; version: number }) {
  return (draft.ocrState as { criticalConflictsConfirmedVersion?: number } | null)?.criticalConflictsConfirmedVersion === draft.version;
}
export function plateVinMismatchMessage(mismatch: { existing: string; api: string }) {
  return `⚠️ VIN à confirmer : le VIN lu ou saisi (${mismatch.existing}) diffère de celui associé à la plaque par la recherche d'immatriculation (${mismatch.api}). Vérifiez le VIN sur la carte grise. Répondez « valider » pour conserver le VIN actuel, ou « modifier vin … » pour le corriger.`;
}

const inflight = new Map<string, Promise<boolean>>();

export async function enrichDraftFromPlate(id: string, options: { fetchImpl?: FetchLike; timeoutMs?: number; key?: string | null; store?: PlateDb } = {}): Promise<boolean> {
  const store = options.store ?? defaultPlateDb;
  const enabled = options.key === undefined ? rapidApiPlateEnabled() : !!options.key;
  if (!enabled) return false;
  const existing = inflight.get(id);
  if (existing) { await existing.catch(() => false); }
  const run = enrichOnce(id, options, store).catch(() => false);
  inflight.set(id, run);
  try { return await run; } finally { if (inflight.get(id) === run) inflight.delete(id); }
}

async function enrichOnce(id: string, options: { fetchImpl?: FetchLike; timeoutMs?: number; key?: string | null }, store: PlateDb) {
  const draft = await store.db.whatsAppDraft.findUnique({ where: { id }, include: { service: { select: { fields: true } } } });
  if (!draft || draft.status !== 'OPEN') return false;
  const context = await draftVehicleContext(draft, store.db);
  if (!context.plate) return false;
  const hash = plateHash(context.plate);
  if (storedPlateLookups(draft.ocrState)[hash]) return false;
  // Réservation avant l'appel : un appel concurrent ou un redémarrage ne relance pas la recherche.
  const claimed = await store.serializable(async tx => {
    const current = await tx.whatsAppDraft.findUnique({ where: { id } });
    if (!current || current.status !== 'OPEN') return false;
    const state = (current.ocrState || {}) as Prisma.JsonObject;
    if (storedPlateLookups(state)[hash]) return false;
    await tx.whatsAppDraft.update({ where: { id }, data: { ocrState: { ...state, [PLATE_LOOKUP_STATE_KEY]: { ...storedPlateLookups(state), [hash]: { status: 'pending', checkedAt: Date.now() } } } } });
    return true;
  });
  if (!claimed) return false;
  const result = await lookupPlate(context.plate, options);
  return store.serializable(async tx => {
    const current = await tx.whatsAppDraft.findUnique({ where: { id }, include: { service: { select: { fields: true } } } });
    if (!current) return false;
    const state = (current.ocrState || {}) as Prisma.JsonObject;
    const lookups = storedPlateLookups(state);
    const stored: StoredPlateLookup = { status: result.status, checkedAt: Date.now(), ...(Object.keys(result.facts).length ? { facts: result.facts } : {}), ...(result.vinInvalid ? { vinInvalid: true } : {}) };
    let changed = false;
    if (current.status === 'OPEN' && result.status === 'found') {
      const latest = await draftVehicleContext(current, tx);
      if (latest.plate === context.plate) {
        const serviceKeys = new Set(z.array(fieldDefinition).parse(current.service.fields).map(f => f.key));
        const providerKeys = new Set(presidentSivOverrideKeys(current.serviceId));
        const fields = { ...((current.fields || {}) as Record<string, string>) };
        const answers = answersOf(state);
        const nextAnswers = { ...answers };
        const filled: string[] = [];
        const apiVin = result.facts.vin;
        if (apiVin) {
          if (!latest.vin) {
            if (serviceKeys.has('vin')) { fields.vin = apiVin; filled.push('vin'); }
            else if (providerKeys.has('vin')) { nextAnswers.vin = apiVin; filled.push('vin'); }
            else if (providerKeys.has('numeroSerie')) { nextAnswers.numeroSerie = apiVin; filled.push('numeroSerie'); }
          } else if (vinKey(latest.vin) !== apiVin) {
            stored.vinMismatch = { existing: latest.vin.toUpperCase(), api: apiVin };
          }
        }
        const others: [keyof PlateFacts, string[], string[]][] = [
          ['marque', ['marque'], ['marque']],
          ['nomCommercial', ['nomCommercial'], ['nomCommercial']],
          ['firstRegistration', ['firstRegistration'], ['datePremiereImmatriculation']],
          ['fiscalPower', ['fiscalPower'], ['puissanceFiscale', 'puissanceCv']],
          ['energie', ['energie'], ['energie']],
          ['genreNational', ['genreNational'], ['genreNational', 'genre']],
        ];
        for (const [factKey, fieldKeys, answerKeys] of others) {
          const value = result.facts[factKey];
          if (!value) continue;
          const present = [...fieldKeys, ...answerKeys].some(k => filledText(fields[k]) || filledText(latest.merged[k]) || filledText(answers[k]));
          if (present) continue;
          const fieldKey = fieldKeys.find(k => serviceKeys.has(k));
          const answerKey = answerKeys.find(k => providerKeys.has(k));
          if (fieldKey) { fields[fieldKey] = value; filled.push(fieldKey); }
          else if (answerKey) { nextAnswers[answerKey] = value; filled.push(answerKey); }
        }
        if (filled.length) stored.filled = filled;
        changed = filled.length > 0;
        await tx.whatsAppDraft.update({ where: { id }, data: {
          fields, ocrState: { ...state, ...(Object.keys(nextAnswers).length ? { providerAnswers: nextAnswers } : {}), [PLATE_LOOKUP_STATE_KEY]: { ...lookups, [hash]: stored } } as Prisma.InputJsonValue,
          ...(changed || stored.vinMismatch ? { version: { increment: 1 }, reviewedVersion: null, reviewSnapshot: Prisma.DbNull } : {}),
        } });
        if (changed) await tx.auditLog.create({ data: { actorId: current.userId, action: 'RAPIDAPI_PLATE_ENRICHED', targetId: id, details: { keys: filled, source: 'RapidAPI plaque' } } });
        return changed;
      }
    }
    await tx.whatsAppDraft.update({ where: { id }, data: { ocrState: { ...state, [PLATE_LOOKUP_STATE_KEY]: { ...lookups, [hash]: stored } } as Prisma.InputJsonValue } });
    return false;
  });
}

/** Écart de VIN à afficher au récapitulatif d'un brouillon (WhatsApp et web). */
export async function draftPlateVinNotice(draft: DraftLike & { version: number }, store: PlateDb = defaultPlateDb) {
  try {
    if (!Object.keys(storedPlateLookups(draft.ocrState)).length) return null;
    const context = await draftVehicleContext(draft, store.db);
    const mismatch = plateVinMismatch(draft, context);
    return mismatch ? { ...mismatch, confirmed: plateVinMismatchConfirmed(draft), message: plateVinMismatchMessage(mismatch) } : null;
  } catch { return null; }
}
