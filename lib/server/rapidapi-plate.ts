import { createHash } from 'node:crypto';

/**
 * Client de l'« API de plaque d'immatriculation (France) » (RapidAPI,
 * hôte api-de-plaque-d-immatriculation-france.p.rapidapi.com).
 *
 * Contrat relevé dans la documentation du fournisseur :
 *   GET https://api-de-plaque-d-immatriculation-france.p.rapidapi.com/?plaque={plaque}
 *   en-têtes : x-rapidapi-host, x-rapidapi-key, Content-Type: application/json, plaque: {plaque}
 *   réponse : clés de premier niveau error, code, message, query, country, data ; champs véhicule
 *   (VIN, marque, modele, date_mise_en_circulation, puissance_fiscale, energie, genre…)
 *   codes : 200 succès, 400 plaque invalide, 401 clé invalide, 404 introuvable, 429 quota, 500 erreur.
 * L'imbrication exacte (champs dans `data` ou à la racine) n'est pas documentée : le parsing accepte les deux.
 * Seule la plaque est transmise. Aucune clé n'est écrite dans le code.
 */
export const RAPIDAPI_PLATE_HOST = 'api-de-plaque-d-immatriculation-france.p.rapidapi.com';
export const RAPIDAPI_PLATE_KEY_ENV = 'RAPIDAPI_PLATE_KEY';
export const RAPIDAPI_PLATE_TIMEOUT_MS = 4000;

export type PlateLookupStatus = 'found' | 'not_found' | 'invalid_plate' | 'unauthorized' | 'quota' | 'error' | 'timeout' | 'invalid_response';
/** Champs véhicule retenus (clés canoniques Komisio). */
export type PlateFacts = { vin?: string; marque?: string; nomCommercial?: string; firstRegistration?: string; fiscalPower?: string; energie?: string; genreNational?: string };
export type PlateLookupResult = { status: PlateLookupStatus; facts: PlateFacts; vinInvalid?: boolean };

export function rapidApiPlateKey(env: Record<string, string | undefined> = process.env): string | null {
  const key = env[RAPIDAPI_PLATE_KEY_ENV]?.trim();
  return key ? key : null;
}
export function rapidApiPlateEnabled(env: Record<string, string | undefined> = process.env) { return !!rapidApiPlateKey(env); }

/** Plaque SIV française normalisée AA-123-AA, sinon null (FNI et plaques étrangères exclues). */
export function normalizeSivPlate(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const compact = input.toUpperCase().replace(/[\s.\u2010-\u2015\u2212-]/g, '');
  const match = /^([A-HJ-NP-TV-Z]{2})(\d{3})([A-HJ-NP-TV-Z]{2})$/.exec(compact);
  if (!match || match[2] === '000' || match[1] === 'SS' || match[3] === 'SS') return null;
  return match[1] + '-' + match[2] + '-' + match[3];
}
export const plateHash = (plate: string) => createHash('sha256').update('rapidapi-plate:' + plate).digest('hex').slice(0, 32);

/** VIN ISO 3779 : 17 caractères, sans I, O ni Q. */
export function validVin(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const vin = input.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(vin) ? vin : null;
}
export const vinKey = (input: unknown) => typeof input === 'string' ? input.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : '';
function pick(source: Record<string, unknown>, keys: string[]) {
  for (const key of keys) { const value = str(source[key]); if (value) return value; }
  return '';
}
function cleanText(value: string, max = 60) {
  const text = value.replace(/[\p{C}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return text && text.length <= max && /\p{L}|\d/u.test(text) ? text.toUpperCase() : '';
}
export function normalizeApiDate(value: string): string {
  let y: number, m: number, d: number;
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(value);
  if (match) { y = +match[1]; m = +match[2]; d = +match[3]; }
  else {
    match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
    if (!match) return '';
    d = +match[1]; m = +match[2]; y = +match[3];
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 1900 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || date.getTime() > Date.now()) return '';
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Extrait uniquement les champs utiles ; un VIN au format invalide est écarté et signalé. */
export function parsePlateResponse(body: unknown): PlateLookupResult {
  if (!plain(body)) return { status: 'invalid_response', facts: {} };
  const flag = body.error;
  const code = typeof body.code === 'number' ? body.code : typeof body.code === 'string' && /^\d+$/.test(body.code) ? Number(body.code) : null;
  if (flag === true || (typeof flag === 'string' && /^(true|1)$/i.test(flag)) || (code !== null && code >= 400)) {
    if (code === 404) return { status: 'not_found', facts: {} };
    if (code === 400) return { status: 'invalid_plate', facts: {} };
    if (code === 401 || code === 403) return { status: 'unauthorized', facts: {} };
    if (code === 429) return { status: 'quota', facts: {} };
    return { status: 'error', facts: {} };
  }
  let data: Record<string, unknown> | null = null;
  if (plain(body.data)) data = plain(body.data.data) ? body.data.data : body.data;
  else if (Array.isArray(body.data) && plain(body.data[0])) data = body.data[0];
  else if ('VIN' in body || 'vin' in body || 'marque' in body) data = body;
  if (!data) return { status: 'not_found', facts: {} };
  const facts: PlateFacts = {};
  let vinInvalid = false;
  const rawVin = pick(data, ['VIN', 'vin']);
  if (rawVin) { const vin = validVin(rawVin); if (vin) facts.vin = vin; else vinInvalid = true; }
  const marque = cleanText(pick(data, ['marque'])); if (marque) facts.marque = marque;
  const nom = cleanText(pick(data, ['nom_commercial'])); if (nom) facts.nomCommercial = nom;
  const date = normalizeApiDate(pick(data, ['date_mise_en_circulation'])); if (date) facts.firstRegistration = date;
  const fiscal = pick(data, ['puissance_fiscale']); if (/^\d{1,3}$/.test(fiscal) && Number(fiscal) > 0) facts.fiscalPower = String(Number(fiscal));
  const energie = cleanText(pick(data, ['energie']), 40); if (energie) facts.energie = energie;
  const genre = cleanText(pick(data, ['genre']), 40); if (genre) facts.genreNational = genre;
  if (!Object.keys(facts).length && !vinInvalid) return { status: 'not_found', facts: {} };
  return { status: 'found', facts, ...(vinInvalid ? { vinInvalid: true } : {}) };
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; json: () => Promise<unknown> }>;

/** Un seul appel, timeout court, aucun retry. Ne journalise ni plaque ni VIN. */
export async function lookupPlate(plate: string, options: { key?: string | null; fetchImpl?: FetchLike; timeoutMs?: number } = {}): Promise<PlateLookupResult> {
  const key = options.key === undefined ? rapidApiPlateKey() : options.key;
  if (!key) return { status: 'error', facts: {} };
  const fetchImpl = options.fetchImpl ?? (fetch as unknown as FetchLike);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => { controller.abort(); resolve('timeout'); }, options.timeoutMs ?? RAPIDAPI_PLATE_TIMEOUT_MS); });
  try {
    const request = (async () => {
      const response = await fetchImpl(`https://${RAPIDAPI_PLATE_HOST}/?plaque=${encodeURIComponent(plate)}`, {
        method: 'GET',
        headers: { 'x-rapidapi-host': RAPIDAPI_PLATE_HOST, 'x-rapidapi-key': key, 'Content-Type': 'application/json', plaque: plate },
        signal: controller.signal,
      });
      if (response.status === 404) return { status: 'not_found', facts: {} } as PlateLookupResult;
      if (response.status === 400) return { status: 'invalid_plate', facts: {} } as PlateLookupResult;
      if (response.status === 401 || response.status === 403) return { status: 'unauthorized', facts: {} } as PlateLookupResult;
      if (response.status === 429) return { status: 'quota', facts: {} } as PlateLookupResult;
      if (response.status !== 200) return { status: 'error', facts: {} } as PlateLookupResult;
      try { return parsePlateResponse(await response.json()); } catch { return { status: 'invalid_response', facts: {} } as PlateLookupResult; }
    })();
    request.catch(() => undefined);
    const outcome = await Promise.race([request, timeout]);
    return outcome === 'timeout' ? { status: 'timeout', facts: {} } : outcome;
  } catch (error) {
    return { status: controller.signal.aborted || (error as Error)?.name === 'AbortError' ? 'timeout' : 'error', facts: {} };
  } finally { if (timer) clearTimeout(timer); }
}
