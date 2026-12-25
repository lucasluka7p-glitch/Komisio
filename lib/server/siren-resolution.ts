/**
 * Résolution d'un SIREN (9 chiffres) vers le SIRET (14 chiffres) du siège social,
 * via l'API publique Recherche d'entreprises (recherche-entreprises.api.gouv.fr).
 * Utilisé pour les champs SIV24 qui exigent un SIRET à 14 chiffres.
 * Aucune donnée personnelle n'est journalisée.
 */
export const SIREN_LOOKUP_TIMEOUT_MS = 5_000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, { siret: string; at: number }>();

/** Champs SIV24 dont la valeur transmise doit être un SIRET à 14 chiffres. */
export const STRICT_SIRET_KEYS = ['ancienSiret', 'siret', 'cotiSiret', 'ecraSiret', 'acqSiret', 'titulaireSiret', 'siretEtablissement', 'holderSiret'] as const;

export type SirenResolution =
  | { ok: true; siret: string }
  | { ok: false; reason: 'not_found' | 'unavailable' | 'invalid' };

export function normalizeCompanyIdentifier(value: string): string {
  return value.replace(/[\s.\-]/g, '');
}

export function sirenResolutionMessage(label: string, reason: 'not_found' | 'unavailable' | 'invalid'): string {
  if (reason === 'not_found') return `${label} : SIREN introuvable dans l'annuaire des entreprises. Vérifiez le numéro ou indiquez le SIRET à 14 chiffres.`;
  if (reason === 'invalid') return `${label} : 9 chiffres (SIREN) ou 14 chiffres (SIRET) attendus.`;
  return `${label} : la recherche du SIRET du siège est momentanément indisponible. Réessayez ou indiquez le SIRET à 14 chiffres.`;
}

export async function resolveSirenToHeadquartersSiret(
  siren: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = SIREN_LOOKUP_TIMEOUT_MS,
): Promise<SirenResolution> {
  const clean = normalizeCompanyIdentifier(siren);
  if (!/^\d{9}$/.test(clean)) return { ok: false, reason: 'invalid' };
  const cached = cache.get(clean);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return { ok: true, siret: cached.siret };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`https://recherche-entreprises.api.gouv.fr/search?q=${clean}&page=1&per_page=5`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (response.status === 404) return { ok: false, reason: 'not_found' };
    if (!response.ok) return { ok: false, reason: 'unavailable' };
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    const results = (body as { results?: unknown })?.results;
    if (!Array.isArray(results)) return { ok: false, reason: 'unavailable' };
    const match = results.find((row) => row && typeof row === 'object' && (row as { siren?: unknown }).siren === clean) as
      | { siren: string; siege?: { siret?: unknown } }
      | undefined;
    if (!match) return { ok: false, reason: 'not_found' };
    const siret = typeof match.siege?.siret === 'string' ? match.siege.siret.replace(/\s/g, '') : '';
    if (!/^\d{14}$/.test(siret) || !siret.startsWith(clean)) return { ok: false, reason: 'not_found' };
    cache.set(clean, { siret, at: Date.now() });
    return { ok: true, siret };
  } catch {
    return { ok: false, reason: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

export function clearSirenResolutionCache() {
  cache.clear();
}

/**
 * Remplace, dans un jeu de valeurs, chaque SIREN à 9 chiffres d'un champ SIRET strict
 * par le SIRET 14 chiffres du siège. Les champs SIREN/SIRET acceptant 9 ou 14 chiffres ne sont pas modifiés.
 */
export async function resolveStrictSiretFields(
  values: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ values: Record<string, string>; changed: string[]; failures: { key: string; reason: 'not_found' | 'unavailable' | 'invalid' }[] }> {
  const next = { ...values };
  const changed: string[] = [];
  const failures: { key: string; reason: 'not_found' | 'unavailable' | 'invalid' }[] = [];
  for (const key of STRICT_SIRET_KEYS) {
    const raw = next[key];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const digits = normalizeCompanyIdentifier(raw);
    if (/^\d{14}$/.test(digits)) {
      if (digits !== raw) { next[key] = digits; changed.push(key); }
      continue;
    }
    if (!/^\d{9}$/.test(digits)) continue;
    const resolved = await resolveSirenToHeadquartersSiret(digits, fetchImpl);
    if (resolved.ok) {
      next[key] = resolved.siret;
      changed.push(key);
    } else {
      failures.push({ key, reason: resolved.reason });
    }
  }
  return { values: next, changed, failures };
}

/**
 * Échecs de résolution des `sourceFields` qui bloquent réellement l'envoi.
 * Un échec est ignoré si le champ fournisseur correspondant est déjà fourni dans `overrides`
 * (la valeur admin remplace la source), par exemple un SIRET 14 chiffres saisi à la main.
 * `holderSiret` alimente `ancienSiret` (CTVO_SIV_PRO, ECRA) ou `titulaireSiret` (ADR, MODIF).
 */
export function blockingSourceSirenFailures(
  failures: { key: string; reason: 'not_found' | 'unavailable' | 'invalid' }[],
  overrides: Record<string, string>,
  demarcheType?: string | null,
): { key: string; reason: 'not_found' | 'unavailable' | 'invalid' }[] {
  const overridden = (key: string) => typeof overrides[key] === 'string' && overrides[key].trim() !== '';
  return failures.filter((failure) => {
    if (overridden(failure.key)) return false;
    if (failure.key !== 'holderSiret') return true;
    const targets = demarcheType === 'ADR' || demarcheType === 'MODIF'
      ? ['titulaireSiret']
      : demarcheType === 'CTVO_SIV_PRO' || demarcheType === 'ECRA'
        ? ['ancienSiret']
        : ['ancienSiret', 'titulaireSiret'];
    return !targets.some(overridden);
  });
}

export const PRESIDENTSIV_RESOLVABLE_STATUSES = ['PENDING', 'WAITING_AUTH', 'WAITING_BILLING', 'REJECTED'] as const;

/** Condition de verrouillage optimiste pour enregistrer les SIRET résolus avant l'envoi. */
export function resolvedSirenUpdateWhere(id: string, version: number) {
  return { id, version, status: { in: [...PRESIDENTSIV_RESOLVABLE_STATUSES] } };
}

/**
 * Enregistre les SIRET résolus avec verrouillage optimiste (id + version + statut envoyable) et incrémente la version.
 * Retourne false si une modification concurrente a eu lieu (count === 0) : l'envoi doit alors être abandonné.
 */
export async function persistResolvedSirenFields(
  updateMany: (args: { where: ReturnType<typeof resolvedSirenUpdateWhere>; data: Record<string, unknown> }) => Promise<{ count: number }>,
  row: { id: string; version: number },
  data: Record<string, unknown>,
): Promise<boolean> {
  const saved = await updateMany({
    where: resolvedSirenUpdateWhere(row.id, row.version),
    data: { ...data, version: { increment: 1 } },
  });
  return saved.count > 0;
}
