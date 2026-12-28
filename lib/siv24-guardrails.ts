import { includedDocument } from './document-matching';
import { comparableText } from './labelled-text';
import { registrationNumber } from './vehicle-identifiers';

export const MIN_LEGAL_ENTITY_NAME_LENGTH = 3;

export function legalEntityNameIssue(label: string, value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length < MIN_LEGAL_ENTITY_NAME_LENGTH) {
    return `${label} : raison sociale trop courte (${MIN_LEGAL_ENTITY_NAME_LENGTH} caractères minimum pour une personne morale).`;
  }
  return null;
}

export type OcrFileEvidence = {
  fieldKey?: string | null;
  detectedKeys?: string[] | null;
  ocrStatus?: string | null;
  extraction?: unknown;
};

function nonEmptyRecordValues(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).some(
    entry => typeof entry === 'string' && entry.trim().length > 0,
  );
}

export function hasExtractedOcrFields(extraction: unknown): boolean {
  if (!extraction || typeof extraction !== 'object' || Array.isArray(extraction)) return false;
  const data = extraction as { fields?: unknown; providerFields?: unknown };
  return nonEmptyRecordValues(data.fields) || nonEmptyRecordValues(data.providerFields);
}

function isRegistrationCertificateFile(file: OcrFileEvidence): boolean {
  if (!includedDocument(file)) return false;
  if (file.fieldKey === 'registration_certificate') return true;
  return Array.isArray(file.detectedKeys) && file.detectedKeys.includes('registration_certificate');
}

export const MANUAL_OCR_REGISTRATION_MESSAGE =
  'Carte grise non lue par l’OCR (MANUAL_REQUIRED sans champs extraits) : envoyez une photo plus nette ou vérifiez et confirmez manuellement chaque donnée avant transmission SIV24.';

export function registrationOcrGuard(
  files: OcrFileEvidence[],
  confirmed = false,
): { blocked: boolean; requiresConfirmation: boolean; message: string | null } {
  const registrationFiles = files.filter(isRegistrationCertificateFile);
  if (!registrationFiles.length) {
    return { blocked: false, requiresConfirmation: false, message: null };
  }
  const hasReadableCertificate = registrationFiles.some(
    file => file.ocrStatus !== 'MANUAL_REQUIRED' && hasExtractedOcrFields(file.extraction),
  );
  if (hasReadableCertificate) {
    return { blocked: false, requiresConfirmation: false, message: null };
  }
  const hasUnreadableEmptyCertificate = registrationFiles.some(
    file => file.ocrStatus === 'MANUAL_REQUIRED' && !hasExtractedOcrFields(file.extraction),
  );
  if (!hasUnreadableEmptyCertificate) {
    return { blocked: false, requiresConfirmation: false, message: null };
  }
  if (confirmed) {
    return { blocked: false, requiresConfirmation: false, message: null };
  }
  return {
    blocked: true,
    requiresConfirmation: true,
    message: MANUAL_OCR_REGISTRATION_MESSAGE,
  };
}

export type SubmissionIdentity = {
  plate: string;
  vin: string;
  holder: string;
  formula: string;
  /** SIREN (9 chiffres) ou SIRET (14 chiffres) de l'ancien titulaire, chiffres uniquement, jamais tronqué. */
  holderIdentifier: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringAt(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === 'string' ? v.trim() : '';
}

function normalizePlate(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const canonical = registrationNumber(trimmed);
  return (canonical || trimmed).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizeCode(value: string): string {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizeHolder(value: string): string {
  return comparableText(value).replace(/s+/g, ' ').trim();
}

/**
 * Identifiant entreprise de l'ancien titulaire. On compare la valeur complète :
 * passer de 14 chiffres (SIRET) à 9 chiffres (SIREN), ou l'inverse, est une vraie modification
 * même si les 9 premiers chiffres coïncident.
 */
function formerHolderIdentifier(payload: Record<string, unknown>, source: Record<string, unknown>, overrides: Record<string, unknown>): string {
  const candidates: unknown[] = [
    asRecord(payload.ancienTitulaire).siret,
    asRecord(payload.titulaire).siret,
    payload.siret,
    asRecord(payload.declarationAchat).siretProfessionnel,
    asRecord(payload.declarationCession).siren,
    overrides.ancienSiret,
    overrides.titulaireSiret,
    overrides.holderSiret,
    source.holderSiret,
  ];
  for (const value of candidates) {
    const digits = typeof value === 'string' ? value.replace(/\D/g, '') : typeof value === 'number' ? String(value) : '';
    if (digits) return digits;
  }
  return '';
}

function identityFromPerson(node: unknown): string {
  const p = asRecord(node);
  const direct =
    stringAt(p, 'nomOuRaisonSociale') ||
    stringAt(p, 'raisonSociale') ||
    stringAt(p, 'nomPrenom');
  if (direct) return direct;
  const identite = asRecord(p.identite);
  const nestedName = [
    stringAt(identite, 'nomNaissance'),
    stringAt(identite, 'prenoms') || stringAt(identite, 'prenom'),
  ]
    .filter(Boolean)
    .join(' ');
  if (nestedName) return nestedName;
  const flatName = [
    stringAt(p, 'nom') || stringAt(p, 'nomNaissance'),
    stringAt(p, 'prenom') || stringAt(p, 'prenoms'),
  ]
    .filter(Boolean)
    .join(' ');
  return flatName;
}

export function extractSubmissionIdentity(input: {
  payload?: unknown;
  sourceFields?: unknown;
  overrides?: unknown;
}): SubmissionIdentity {
  const payload = asRecord(input.payload);
  const source = asRecord(input.sourceFields);
  const overrides = asRecord(input.overrides);

  const vehicule = asRecord(payload.vehicule);
  const da = asRecord(payload.declarationAchat);
  const dc = asRecord(payload.declarationCession);
  const ancien = asRecord(payload.ancienTitulaire);
  const titulaire = asRecord(payload.titulaire);
  const nouveau = asRecord(payload.nouveauTitulaire);

  const rawPlate =
    stringAt(vehicule, 'immatriculation') ||
    stringAt(da, 'immatriculation') ||
    stringAt(dc, 'immatriculation') ||
    stringAt(payload, 'immatriculation') ||
    stringAt(overrides, 'immatriculation') ||
    stringAt(source, 'registration');

  const rawVin =
    stringAt(vehicule, 'vin') ||
    stringAt(da, 'vin') ||
    stringAt(dc, 'vin') ||
    stringAt(payload, 'vin') ||
    stringAt(payload, 'numeroSerie') ||
    stringAt(overrides, 'vin') ||
    stringAt(overrides, 'numeroSerie') ||
    stringAt(source, 'vin');

  const rawHolder =
    identityFromPerson(ancien) ||
    identityFromPerson(titulaire) ||
    stringAt(da, 'identiteProfessionnel') ||
    stringAt(dc, 'champIdentite') ||
    stringAt(payload, 'identiteTitulaire') ||
    stringAt(payload, 'nomOuRaisonSociale') ||
    stringAt(payload, 'nomPrenom') ||
    stringAt(payload, 'raisonSociale') ||
    identityFromPerson(nouveau) ||
    stringAt(overrides, 'ancienNom') ||
    stringAt(overrides, 'titulaireNom') ||
    stringAt(overrides, 'identiteTitulaire') ||
    stringAt(overrides, 'nomOuRaisonSociale') ||
    stringAt(overrides, 'champIdentite') ||
    stringAt(overrides, 'identiteProfessionnel') ||
    stringAt(overrides, 'raisonSociale') ||
    stringAt(source, 'holderIdentity');

  const rawFormula =
    stringAt(ancien, 'numeroFormule') ||
    stringAt(titulaire, 'numeroFormule') ||
    stringAt(da, 'numeroFormule') ||
    stringAt(dc, 'numeroFormuleCI') ||
    stringAt(payload, 'numeroFormule') ||
    stringAt(payload, 'numeroFormuleCI') ||
    stringAt(overrides, 'numeroFormule') ||
    stringAt(overrides, 'numeroFormuleCI') ||
    stringAt(source, 'formulaNumber') ||
    stringAt(ancien, 'dateEmissionCertificat') ||
    stringAt(titulaire, 'dateEmissionCertificat') ||
    stringAt(da, 'dateCi') ||
    stringAt(dc, 'dateCI') ||
    stringAt(payload, 'dateEmissionCertificat') ||
    stringAt(payload, 'dateCi') ||
    stringAt(overrides, 'dateEmissionCertificat') ||
    stringAt(overrides, 'dateCi') ||
    stringAt(overrides, 'dateCI');

  return {
    plate: normalizePlate(rawPlate),
    vin: normalizeCode(rawVin),
    holder: normalizeHolder(rawHolder),
    formula: normalizeCode(rawFormula),
    holderIdentifier: formerHolderIdentifier(payload, source, overrides),
  };
}

export function compareResubmissionIdentity(
  candidate: SubmissionIdentity,
  previous: SubmissionIdentity,
): { identical: boolean; matched: SubmissionIdentity } {
  const hasVehicleAnchor = Boolean(candidate.plate || candidate.vin);
  if (!hasVehicleAnchor) {
    return { identical: false, matched: candidate };
  }
  const identical =
    candidate.plate === previous.plate &&
    candidate.vin === previous.vin &&
    candidate.holder === previous.holder &&
    candidate.formula === previous.formula &&
    (candidate.holderIdentifier || '') === (previous.holderIdentifier || '');
  return { identical, matched: candidate };
}

export function identicalResubmissionMessage(
  previousOrderNumber: number,
  matched: SubmissionIdentity,
): string {
  const summary = [
    matched.plate ? `plaque ${matched.plate}` : null,
    matched.vin ? `VIN ${matched.vin}` : null,
    matched.holder ? `titulaire ${matched.holder}` : null,
    matched.formula ? `formule ${matched.formula}` : null,
    matched.holderIdentifier ? 'identifiant entreprise du titulaire' : null,
  ]
    .filter(Boolean)
    .join(', ');
  return `Resoumission identique détectée : les données clés (${summary || 'plaque, VIN, titulaire, formule'}) sont inchangées par rapport au dossier refusé #${previousOrderNumber}. Corrigez les informations erronées avant de redéposer.`;
}
