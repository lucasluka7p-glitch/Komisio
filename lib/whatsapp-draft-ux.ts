import { whatsappFieldLabel } from './whatsapp';

export type ProviderRejectionState = {
  fieldKey: string;
  count: number;
};

export const PROVIDER_REJECTION_HELP_THRESHOLD = 2;

export type ProviderHelpField = {
  key: string;
  label: string;
  type: string;
  required?: boolean;
  options?: { value: string; label: string }[];
};

export type EditableDraftField = {
  key: string;
  label: string;
  type: string;
  supplierKey?: string;
  required?: boolean;
  options?: { value: string; label: string }[];
};

export type QuickCorrectionMatch =
  | { kind: 'inline_update'; field: EditableDraftField; value: string }
  | { kind: 'select_field'; field: EditableDraftField };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

export function normalizeProviderPendingKey(pendingFieldKey?: string | null): string | null {
  if (!pendingFieldKey) return null;
  if (pendingFieldKey.startsWith('edit:provider:')) {
    const key = pendingFieldKey.slice('edit:provider:'.length).trim();
    return key ? `provider:${key}` : null;
  }
  if (pendingFieldKey.startsWith('provider:')) {
    const key = pendingFieldKey.slice('provider:'.length).trim();
    return key ? `provider:${key}` : null;
  }
  return null;
}

export function extractProviderFieldKey(pendingFieldKey?: string | null): string | null {
  const normalized = normalizeProviderPendingKey(pendingFieldKey);
  return normalized ? normalized.slice('provider:'.length) : null;
}

export function readProviderRejectionState(ocrState: unknown): ProviderRejectionState | null {
  const raw = asRecord(ocrState).providerRejections;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as { fieldKey?: unknown; count?: unknown };
  if (typeof candidate.fieldKey !== 'string' || !candidate.fieldKey.startsWith('provider:')) return null;
  if (typeof candidate.count !== 'number' || !Number.isFinite(candidate.count) || candidate.count < 0) return null;
  return { fieldKey: candidate.fieldKey, count: Math.floor(candidate.count) };
}

export function recordProviderRejectionState(
  ocrState: unknown,
  pendingFieldKey: string | null | undefined,
): { nextOcrState: Record<string, unknown>; count: number; fieldKey: string | null } {
  const nextOcrState = asRecord(ocrState);
  const normalized = normalizeProviderPendingKey(pendingFieldKey);
  if (!normalized) return { nextOcrState, count: 0, fieldKey: null };
  const previous = readProviderRejectionState(nextOcrState);
  const count = previous && previous.fieldKey === normalized ? previous.count + 1 : 1;
  nextOcrState.providerRejections = { fieldKey: normalized, count };
  return { nextOcrState, count, fieldKey: normalized };
}

export function clearProviderRejectionState(ocrState: unknown): Record<string, unknown> {
  const nextOcrState = asRecord(ocrState);
  delete nextOcrState.providerRejections;
  return nextOcrState;
}

export function shouldResetProviderRejectionState(
  ocrState: unknown,
  nextPendingFieldKey?: string | null,
): boolean {
  const current = readProviderRejectionState(ocrState);
  if (!current) return false;
  return current.fieldKey !== normalizeProviderPendingKey(nextPendingFieldKey);
}

export function providerFieldContextualHelp(field: ProviderHelpField): string {
  const key = field.key;
  const lowerKey = key.toLowerCase();
  const label = field.label || key;
  let example: string;

  if (field.type === 'select' && field.options?.length) {
    const optionValues = new Set(field.options.map((o) => o.value));
    if (optionValues.has('M') && optionValues.has('MME')) {
      example = 'Format attendu : répondez « Monsieur » ou « Madame » (ou « 1 » / « 2 »).';
    } else if (optionValues.has('H') && optionValues.has('F')) {
      example = 'Format attendu : répondez « Monsieur » ou « Madame » (ou « 1 » / « 2 »).';
    } else if (optionValues.has('PHYSIQUE') && optionValues.has('MORALE')) {
      example = 'Format attendu : répondez « Particulier » (personne physique) ou « Société » (personne morale).';
    } else if (optionValues.has('false') && optionValues.has('true') && /etranger/i.test(lowerKey)) {
      example = 'Format attendu : répondez « France » ou « Étranger » (ou le nom du pays, ex. « Maroc »).';
    } else if (optionValues.has('absent') && /cotitulaire/i.test(lowerKey)) {
      example = 'Format attendu : répondez « sans cotitulaire », « particulier » ou « société ».';
    } else {
      const sample = field.options[0];
      const list = field.options.map((o, idx) => `${idx + 1}. ${o.label}`).join(' · ');
      example = `Format attendu : choisissez un numéro ou un libellé (${list}). Exemple : « 1 » ou « ${sample.label} ».`;
    }
  } else if (/immatriculation|registration/i.test(lowerKey)) {
    example = 'Format attendu : plaque française, ex. « AA-123-AA » (ou ancien format « 1234 AB 75 »).';
  } else if (/^vin$|vinconf|numeroserie|confirmernumeroserie/i.test(lowerKey)) {
    example = 'Format attendu : 17 caractères alphanumériques (sans I, O ni Q), ex. « VF1RFB00156789012 ».';
  } else if (/numeroformule|formulanumber/i.test(lowerKey)) {
    example = 'Format attendu : 11 caractères sur la carte grise (ex. « 2021AB12345 »).';
  } else if (/cpiordernumber/i.test(lowerKey)) {
    example = 'Format attendu : 10 ou 11 chiffres figurant sur le certificat provisoire (ex. « 20261234567 »).';
  } else if (field.type === 'date' || /date/i.test(lowerKey)) {
    const sampleDate = /naissance/i.test(lowerKey) ? '15/06/1988' : '04/11/2024';
    example = `Format attendu : JJ/MM/AAAA, ex. « ${sampleDate} ».`;
  } else if (/heure/i.test(lowerKey)) {
    example = 'Format attendu : HH:MM, ex. « 14:30 ».';
  } else if (/codepostal|acqcp$|^cp$/i.test(lowerKey)) {
    example = 'Format attendu : code postal français à 5 chiffres, ex. « 75011 ».';
  } else if (/adresseligne1|libellevoie|acqlibelle|address/i.test(lowerKey)) {
    example = 'Format attendu : numéro et rue, ex. « 12 rue de la République » (ou adresse complète : « 12 rue de la République, 75011 Paris »).';
  } else if (/adresseville|acqville|commune$/i.test(lowerKey)) {
    example = 'Format attendu : nom de la commune sans code postal, ex. « Lyon » ou « Clermont-Ferrand ».';
  } else if (/departement$/i.test(lowerKey)) {
    example = 'Format attendu : code ou nom du département, ex. « 63 » ou « Puy-de-Dôme » (2A/2B en Corse, 971-976 pour les DOM).';
  } else if (/pays$/i.test(lowerKey)) {
    example = 'Format attendu : nom du pays en toutes lettres, ex. « France », « Belgique » ou « Maroc ».';
  } else if (/siret/i.test(lowerKey)) {
    example = 'Format attendu : SIREN (9 chiffres) ou SIRET (14 chiffres) sans lettres, ex. « 123456789 » ou « 12345678900012 ».';
  } else if (/siren/i.test(lowerKey)) {
    example = 'Format attendu : 9 chiffres sans lettres, ex. « 123456789 ».';
  } else if (/email|mail/i.test(lowerKey)) {
    example = 'Format attendu : adresse e-mail valide, ex. « contact@exemple.fr ».';
  } else if (/phone|tel/i.test(lowerKey)) {
    example = 'Format attendu : numéro de téléphone, ex. « 06 12 34 56 78 » ou « +33612345678 ».';
  } else if (/raisonsociale/i.test(lowerKey)) {
    example = 'Format attendu : nom complet de la société (au moins 3 caractères), ex. « GARAGE DUPONT SAS ».';
  } else if (/anciennom|titulairenom|identitetitulaire|nomouraisonsociale|identiteprofessionnel|champidentite|nomprenom/i.test(lowerKey)) {
    example = 'Format attendu : nom complet du titulaire ou de la société (au moins 3 caractères), ex. « DUPONT JEAN » ou « GARAGE DUPONT SAS ».';
  } else if (/nomnaissance|acqnom|nomusage/i.test(lowerKey)) {
    example = 'Format attendu : nom de famille uniquement, ex. « DUPONT ».';
  } else if (/prenom/i.test(lowerKey)) {
    example = 'Format attendu : prénom(s) tels que sur la pièce d’identité, ex. « Jean Pierre ».';
  } else {
    example = `Format attendu pour « ${label} » : envoyez uniquement la valeur (ex. « ${label} : valeur »).`;
  }

  const actions = field.required === false
    ? 'Vous pouvez aussi taper « effacer » pour laisser vide, « modifier » pour choisir un autre champ, « voir » ou « support ».'
    : 'Vous pouvez aussi taper « modifier » pour corriger un autre champ, « voir » pour le récapitulatif ou « support » pour demander de l’aide.';

  return `💡 Aide (${label})\n${example}\n${actions}`;
}

export function enrichProviderRejectionReply(
  baseMessage: string,
  field: ProviderHelpField | null | undefined,
  count: number,
): string {
  if (!field || count < PROVIDER_REJECTION_HELP_THRESHOLD) return baseMessage;
  return `${baseMessage}\n\n${providerFieldContextualHelp(field)}`;
}

const comparableToken = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const FIELD_ALIASES: Record<string, string[]> = {
  plaque: ['registration', 'immatriculation'],
  immat: ['registration', 'immatriculation'],
  immatriculation: ['registration', 'immatriculation'],
  vin: ['vin', 'numeroSerie', 'confirmerNumeroSerie', 'vinConf'],
  chassis: ['vin', 'numeroSerie'],
  serie: ['vin', 'numeroSerie'],
  numerodeserie: ['vin', 'numeroSerie'],
  formule: ['formulaNumber', 'numeroFormule', 'numeroFormuleCI'],
  numerodeformule: ['formulaNumber', 'numeroFormule', 'numeroFormuleCI'],
  numformule: ['formulaNumber', 'numeroFormule', 'numeroFormuleCI'],
  titulaire: ['holderIdentity', 'ancienNom', 'titulaireNom', 'identiteTitulaire', 'nomOuRaisonSociale', 'nomPrenom'],
  ancientitulaire: ['holderIdentity', 'ancienNom'],
  vendeur: ['holderIdentity', 'ancienNom'],
  nom: ['buyerLastName', 'nomNaissance', 'acqNom', 'lastName'],
  nomdenaissance: ['buyerLastName', 'nomNaissance'],
  nomacquereur: ['buyerLastName', 'nomNaissance', 'acqNom'],
  prenom: ['buyerFirstName', 'prenoms', 'prenom', 'acqPrenom', 'firstName'],
  prenoms: ['buyerFirstName', 'prenoms', 'prenom', 'acqPrenom', 'firstName'],
  prenomacquereur: ['buyerFirstName', 'prenoms', 'prenom', 'acqPrenom'],
  naissance: ['buyerBirthDate', 'dateNaissance', 'birthDate'],
  datedenaissance: ['buyerBirthDate', 'dateNaissance', 'birthDate'],
  ddn: ['buyerBirthDate', 'dateNaissance', 'birthDate'],
  lieudenaissance: ['buyerBirthPlace', 'lieuNaissanceCommune'],
  villedenaissance: ['buyerBirthPlace', 'lieuNaissanceCommune'],
  communedenaissance: ['buyerBirthPlace', 'lieuNaissanceCommune'],
  departementdenaissance: ['lieuNaissanceDepartement'],
  depnaissance: ['lieuNaissanceDepartement'],
  paysdenaissance: ['lieuNaissancePays'],
  adresse: ['deliveryAddress', 'adresseLigne1', 'holderAddress', 'address'],
  adresselivraison: ['deliveryAddress', 'adresseLigne1'],
  adressedelivraison: ['deliveryAddress', 'adresseLigne1'],
  rue: ['adresseLigne1', 'deliveryAddress'],
  codepostal: ['adresseCodePostal', 'acqCp'],
  cp: ['adresseCodePostal', 'acqCp'],
  ville: ['adresseVille', 'acqVille'],
  raisonsociale: ['raisonSociale', 'acqRaisonSociale'],
  societe: ['raisonSociale', 'acqRaisonSociale'],
  entreprise: ['raisonSociale', 'acqRaisonSociale'],
  siret: ['siret', 'acqSiret', 'ancienSiret', 'titulaireSiret'],
  siren: ['siren'],
  civilite: ['civilite', 'acqSexe'],
  sexe: ['civilite', 'acqSexe'],
  cotitulaire: ['cotitulaireKind'],
  nouveautitulaire: ['nouveauType', 'typePersonne', 'acquereurType'],
  typeacquereur: ['nouveauType', 'typePersonne', 'acquereurType'],
};

export function resolveEditableDraftField(
  input: string,
  fields: EditableDraftField[],
): EditableDraftField | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (/^\d{1,2}$/.test(trimmed)) {
    const index = Number(trimmed) - 1;
    return index >= 0 ? fields[index] : undefined;
  }
  const token = comparableToken(trimmed);
  if (!token) return undefined;

  const exact = fields.filter(
    (f) =>
      comparableToken(f.key) === token ||
      (f.supplierKey ? comparableToken(f.supplierKey) === token : false) ||
      comparableToken(f.label) === token ||
      comparableToken(whatsappFieldLabel(f.key, f.label)) === token,
  );
  if (exact.length === 1) return exact[0];

  const aliasTargets = FIELD_ALIASES[token];
  if (aliasTargets) {
    const aliasMatches = fields.filter(
      (f) => aliasTargets.includes(f.key) || (f.supplierKey ? aliasTargets.includes(f.supplierKey) : false),
    );
    if (aliasMatches.length === 1) return aliasMatches[0];
    // Prefer the first alias target in priority order when multiple fields share a family
    for (const target of aliasTargets) {
      const preferred = aliasMatches.find((f) => f.key === target || f.supplierKey === target);
      if (preferred) return preferred;
    }
  }
  return undefined;
}

const QUICK_EDIT_VERBS = /^\/?(?:modifier|corriger|changer|remplacer)\b(?:\s+([\s\S]+))?$/i;

export function parseQuickSummaryCorrection(
  input: string,
  fields: EditableDraftField[],
  options?: { allowBareFieldJump?: boolean },
): QuickCorrectionMatch | null {
  const trimmed = input.trim();
  if (!trimmed || !fields.length) return null;

  const verbMatch = QUICK_EDIT_VERBS.exec(trimmed);
  if (verbMatch) {
    const body = (verbMatch[1] || '').trim();
    if (!body || /^#\d+/.test(body)) return null;

    // 1. Explicit separator: "modifier plaque : AB-123-CD" or "corriger nom = DUPONT"
    const sepMatch = /^([^:=]{1,80})\s*[:=]\s*([\s\S]+)$/.exec(body);
    if (sepMatch) {
      const field = resolveEditableDraftField(sepMatch[1], fields);
      const value = sepMatch[2].trim();
      if (field && value) return { kind: 'inline_update', field, value };
    }

    // 2. Whole body is a field selector: "modifier plaque" / "corriger date de naissance" / "modifier 1"
    const directField = resolveEditableDraftField(body, fields);
    if (directField) return { kind: 'select_field', field: directField };

    // 3. Space-separated inline update: "corriger plaque AB-123-CD" or "modifier date de naissance 15/06/1988"
    // Clean optional leading articles like "la plaque AB-123-CD" -> "plaque AB-123-CD"
    const cleanedBody = body.replace(/^(?:le|la|l['’]|les)\s+/i, '');
    const cleanedDirect = cleanedBody !== body ? resolveEditableDraftField(cleanedBody, fields) : undefined;
    if (cleanedDirect) return { kind: 'select_field', field: cleanedDirect };

    const words = cleanedBody.split(/\s+/);
    const maxPrefixWords = Math.min(4, words.length - 1);
    for (let len = maxPrefixWords; len >= 1; len--) {
      const candidateToken = words.slice(0, len).join(' ');
      const field = resolveEditableDraftField(candidateToken, fields);
      if (!field) continue;
      const remainder = words
        .slice(len)
        .join(' ')
        .replace(/^(?:en|par|->|=>|:|=)\s+/i, '')
        .trim();
      if (remainder) return { kind: 'inline_update', field, value: remainder };
    }
    return null;
  }

  // 4. At the summary step, replying with just the field name jumps straight to editing it
  if (options?.allowBareFieldJump && !/[\n:=]/.test(trimmed) && trimmed.length <= 40) {
    const cleaned = trimmed.replace(/^(?:le|la|l['’])\s+/i, '');
    const field = resolveEditableDraftField(cleaned, fields);
    if (field) return { kind: 'select_field', field };
  }

  return null;
}
