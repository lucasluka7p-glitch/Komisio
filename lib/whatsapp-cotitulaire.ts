import { comparableText } from './labelled-text';
import { includedDocument } from './document-matching';

/**
 * Cotitulaire du nouveau dossier : « absent » par défaut quand aucun indice de
 * cotitulaire n'existe, question « avec ou sans cotitulaire » uniquement en cas
 * de doute réel. Module pur (aucune E/S), sans donnée personnelle journalisée.
 */
export const CO_HOLDER_ABSENT = 'absent';
export const CO_HOLDER_DOUBT_STATE_KEY = 'coHolderDoubt';

export type CoHolderTextSignal = 'none' | 'absent' | 'present' | 'doubt';

export type CoHolderFile = {
  fieldKey?: string | null;
  detectedKeys?: string[] | null;
  extraction?: unknown;
};

const fold = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();

const NEGATION = /\b(?:sans|aucun|aucune|pas de|pas d'|ni)\s+(?:de\s+)?co[- ]?titulaires?\b|\bco[- ]?titulaire\s*:?\s*(?:non|aucun|sans)\b|\bseul(?:e)? (?:titulaire|acquereur|proprietaire)\b/g;
const QUESTION = /\bavec ou sans co[- ]?titulaire\b/;
const POSITIVE = /\bavec (?:un |une |le |la |son |sa )?(?:co[- ]?titulaire|2e titulaire|deuxieme titulaire)\b|\bco[- ]?titulaire\s*:?\s*(?:oui|avec|particulier|societe|personne)\b|\b(?:deux|2) (?:titulaires|acquereurs|proprietaires|noms)\b|\ba deux noms\b|\ben (?:co[- ]?)?propriete\b/;
const MENTION = /\bco[- ]?titulaires?\b/;
const SECOND_PERSON = /(?:^|[\s,;(])(?:et|&|ainsi que|avec)\s+(?:m\.|mr\.?|mme\.?|mlle\.?|monsieur|madame|mademoiselle)\s+\p{L}/u;
const EXPLICIT_PRESENT = /^(?:avec(?: (?:un |une )?(?:co[- ]?titulaire)(?: (?:particulier|societe))?)?|oui,? avec(?: (?:un |une )?co[- ]?titulaire)?|co[- ]?titulaire :? ?(?:oui|avec))\s*[.!]?$|\bavec (?:un |une )?co[- ]?titulaire\b/;

/** Classify an incoming WhatsApp text or media caption for co-holder intent. */
export function coHolderTextSignal(input: string): CoHolderTextSignal {
  const text = fold(input || '')
    .replace(/\b(?:nom|identite|signature)\s+(?:du|de la|des|du ou des)\s+co[- ]?titulaires?\s+eventuel(?:le)?s?\b/g, ' ')
    .replace(/\bco[- ]?titulaires?\s+eventuel(?:le)?s?\b/g, ' ')
    .replace(/\b(?:le cas echeant|si applicable)\s*[:,-]?\s*co[- ]?titulaires?\b/g, ' ');
  if (!text) return 'none';
  if (QUESTION.test(text)) return 'doubt';
  const negated = NEGATION.test(text);
  NEGATION.lastIndex = 0;
  const rest = text.replace(NEGATION, ' ');
  const positive = POSITIVE.test(rest) || MENTION.test(rest) || SECOND_PERSON.test(rest);
  if (positive) return negated ? 'doubt' : 'present';
  return negated ? 'absent' : 'none';
}

/** Explicit short answer « avec cotitulaire » / « avec » to the co-holder question. */
export function explicitCoHolderPresentAnswer(input: string): boolean {
  return EXPLICIT_PRESENT.test(fold(input || ''));
}

const plain = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function identityOf(file: CoHolderFile): string | null {
  const extraction = plain(file.extraction);
  const fields = { ...plain(extraction.providerFields), ...plain(extraction.fields) };
  const last = str(fields.buyerLastName) || str(fields.lastName);
  const first = str(fields.buyerFirstName) || str(fields.firstName);
  const birth = str(fields.buyerBirthDate) || str(fields.birthDate);
  if (!last && !first) return null;
  return comparableText([last, first, birth].join('|'));
}

function isBuyerIdentity(file: CoHolderFile): boolean {
  return file.fieldKey === 'buyer_identity' || (!file.fieldKey && !!file.detectedKeys?.includes('buyer_identity'));
}

function isSale(file: CoHolderFile): boolean {
  const docs = plain(file.extraction).documents;
  return file.fieldKey === 'sale_certificate' || !!file.detectedKeys?.includes('sale_certificate') ||
    (Array.isArray(docs) && docs.some(doc => plain(doc).type === 'sale'));
}

const TWO_NAMES = /\s(?:et|&)\s|\s\/\s|\s\+\s/i;

function saleNameTokens(name: string): string[] {
  const cleaned = fold(name)
    .replace(/^(?:m\.?|mr\.?|mme\.?|mlle\.?|monsieur|madame|mademoiselle)\s+/u, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return [...new Set(cleaned.split(' ').filter(Boolean))];
}

function isPrintedSaleLabel(name: string): boolean {
  const value = fold(name);
  return /^(?:m\.?|mr\.?|monsieur)\s*(?:\/|ou)\s*(?:mme\.?|madame)$/.test(value) ||
    /^(?:nom,?\s*)?nom d'usage le cas echeant et prenom ou raison sociale$/.test(value) ||
    /^(?:je soussigne\(e\),?|raison sociale|nom ou raison sociale|nouveau proprietaire|ancien proprietaire)$/.test(value);
}

function sameSaleBuyer(a: string[], b: string[]): boolean {
  const [small, large] = a.length <= b.length ? [a, b] : [b, a];
  // Order may differ between documents; a partial reading or additional given
  // names still describe the same buyer when every token is shared.
  return small.every(token => large.includes(token));
}

export type CoHolderEvidence = {
  files: CoHolderFile[];
  values: Record<string, string>;
  answers: Record<string, string>;
  ocrState: unknown;
};

/** True when documents, stored answers or earlier messages show a real co-holder doubt. */
export function coHolderDoubtFromEvidence(evidence: CoHolderEvidence): boolean {
  const files = evidence.files.filter(includedDocument);
  // Two distinct buyer identities read on buyer ID documents (front/back of one ID share one identity).
  const identities = new Set(files.filter(isBuyerIdentity).map(identityOf).filter((v): v is string => !!v));
  if (identities.size >= 2) return true;
  const buyerIds = files.filter(isBuyerIdentity);
  if (buyerIds.length >= 2 && identities.size === 0) {
    // Unreadable IDs cannot prove a second person; fall through to other signals.
  }
  // Two distinct buyer names on the cession. A split surname/given name and
  // the full name of the same buyer are two representations of one person.
  const saleNames: string[][] = [];
  const addSaleName = (name: string): boolean => {
    if (!name.trim()) return true;
    if (isPrintedSaleLabel(name)) return true;
    if (TWO_NAMES.test(name)) return false;
    const tokens = saleNameTokens(name);
    if (tokens.length) saleNames.push(tokens);
    return true;
  };
  for (const file of files.filter(isSale)) {
    const extraction = plain(file.extraction);
    const provider = plain(extraction.providerFields);
    const fields = plain(extraction.fields);
    const conflicts = Array.isArray(extraction.providerConflicts) ? extraction.providerConflicts : [];
    if (conflicts.includes('saleBuyerFullName')) return true;
    const last = str(fields.buyerLastName) || str(provider.buyerLastName);
    const first = str(fields.buyerFirstName) || str(provider.buyerFirstName);
    const names = [[last, first].filter(Boolean).join(' '), str(provider.saleBuyerFullName)];
    for (const item of Array.isArray(extraction.saleIdentityEvidence) ? extraction.saleIdentityEvidence : []) {
      const e = plain(item);
      names.push([str(e.buyerLastName), str(e.buyerFirstName)].filter(Boolean).join(' '), str(e.fullName));
    }
    for (const name of names) if (!addSaleName(name)) return true;
  }
  for (let i = 0; i < saleNames.length; i++) {
    for (let j = i + 1; j < saleNames.length; j++) {
      if (!sameSaleBuyer(saleNames[i], saleNames[j])) return true;
    }
  }
  // Co-holder identity already read somewhere.
  const merged = { ...evidence.values, ...evidence.answers };
  if (Object.entries(merged).some(([key, value]) => /^coti[A-Z]/.test(key) && !!str(value))) return true;
  for (const file of files) {
    const extraction = plain(file.extraction);
    for (const bag of [plain(extraction.fields), plain(extraction.providerFields)]) {
      if (Object.entries(bag).some(([key, value]) => /^coti[A-Z]/.test(key) && !!str(value))) return true;
    }
  }
  return plain(evidence.ocrState)[CO_HOLDER_DOUBT_STATE_KEY] === true;
}

/**
 * Decide the cotitulaire default. Returns 'absent' only when the field exists,
 * is still empty, and no co-holder signal or doubt exists.
 */
export function defaultCoHolderValue(preparedFields: { key: string; value: string }[], evidence: CoHolderEvidence): string | null {
  const field = preparedFields.find(f => f.key === 'cotitulaireKind');
  if (!field || field.value) return null;
  if (coHolderDoubtFromEvidence(evidence)) return null;
  return CO_HOLDER_ABSENT;
}

/** Next persisted doubt flag after a message, or null when unchanged. */
export function nextCoHolderDoubtFlag(current: unknown, signal: CoHolderTextSignal): boolean | null {
  const state = plain(current);
  const existing = state[CO_HOLDER_DOUBT_STATE_KEY] === true;
  if ((signal === 'present' || signal === 'doubt') && !existing) return true;
  if (signal === 'absent' && existing) return false;
  return null;
}
