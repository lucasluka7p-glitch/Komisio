import { splitLabelledText, textDate } from './labelled-text';
import { mrzIdentities } from './document-mrz';
import { registrationOpticalZones } from './registration-mrz';
import { registrationNumber } from './vehicle-identifiers';
import { classifyPersonType } from './person-type';
/** Only document labels and checked optical zones become reviewable suggestions. */
export type DocumentRole = 'registration' | 'buyer_identity' | 'holder_identity' | 'requester_identity' | 'unknown';
export type DocumentType = 'provisional_registration' | 'registration' | 'registration_request' | 'purchase_declaration' | 'vehicle_record' | 'identity' | 'sale' | 'address' | 'unknown';
export type DocumentExtraction = {
  fields: Record<string, string>; confidence: number; fieldConfidence: Record<string, number>;
  warnings: string[]; reviewRequired: true; documentType: DocumentType;
  conflicts?: string[];
  providerFields?: Record<string, string>;
  providerConflicts?: string[];
  providerConfidence?: Record<string, number>;
};
const providerExistingFieldKeys = ['registration', 'vin', 'formulaNumber', 'holderIdentity', 'holderAddress', 'fiscalPower', 'firstRegistration', 'buyerLastName', 'buyerFirstName', 'buyerBirthDate', 'buyerBirthPlace', 'deliveryAddress', 'lastName', 'firstName', 'birthDate'] as const;
export const providerOcrFieldKeys = ['cpiOrderNumber','saleBuyerFullName','purchaseProfessionalName','purchaseProfessionalSiret','purchaseRegistration','purchaseVin','recordedBuyerLastName','recordedBuyerFirstName','recordedBuyerPersonType','recordedRegistration',...providerExistingFieldKeys, 'buyerPersonType', 'buyerSex', 'buyerBirthDepartment', 'buyerBirthCountry', 'holderSex', 'holderBirthPlace', 'holderBirthDepartment', 'holderBirthCountry', 'certificateIssueDate', 'holderPersonType', 'holderSiret', 'oldCoHolderCount', 'marque', 'nomCommercial', 'tvv', 'categorieCe', 'genreNational', 'energie', 'carrosserieCe', 'carrosserieNational', 'cylindree', 'puissanceNette', 'ptTechnique', 'ptac', 'ptra', 'ptEnService', 'ptav', 'placesAssises', 'placesDebout', 'numeroReception', 'niveauSonore', 'vitesseMoteur', 'co2'] as const;
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'").toUpperCase();
const tidy = (value: string) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const labelLike = /^(?:(?:[A-Z]\.?\d[A-Z]?|[A-LN-Z])[\s.:|)]|NOM\b|PRENOMS?\b|DATE\b|LIEU\b|ADRESSE\b|SEXE\b|TAILLE\b|NATIONALITE\b|SIGNATURE\b|NUMERO\b|N[°O]\b|CODE POSTAL\b|COMMUNE\b|CARTE\b|AUTORITE\b|VALIDIT|NE[ (]|DELIVR)/;
function linesOf(text: string) {
  return splitLabelledText(text.slice(0, 500000),false).split(/\r?\n/).flatMap(line => line.split(/\t+|\s{3,}/)).map(tidy).filter(Boolean);
}
function labelled(lines: string[], labels: RegExp[], maxLines = 1, continueLine?: (value: string) => boolean, complete?: (value: string) => boolean): string[] {
  const values: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (const label of labels) {
      const found = label.exec(normalize(lines[i]));
      if (!found || found.index !== 0) continue;
      let value = tidy(lines[i].slice(found[0].length)), cursor = i + 1;
      if (!value && cursor < lines.length && !labelLike.test(normalize(lines[cursor]))) value = tidy(lines[cursor++]);
      for (let extra = 1; extra < maxLines && cursor < lines.length && !(value && complete?.(value)); extra++, cursor++) {
        const next = tidy(lines[cursor]);
        if (!next || labelLike.test(normalize(next)) || /<<|IDFRA|I<FRA/.test(normalize(next)) || (continueLine && !continueLine(next))) break;
        value += ' ' + next;
      }
      if (value) values.push(value);
      break;
    }
  }
  return [...new Set(values)];
}
// A cropped photo may omit the title. Require independent, labelled references
// with valid shapes, never a plate, an isolated name or an unlabelled number.
function croppedCertificate(text: string) {
  const rows = text.split(/[\n\r\t]+/).map(line => line.trim().replace(/[‐‑‒–—−]/g, '-'));
  const plate = rows.some(row => /^A[ .:|)=-]+[A-Z]{2}[- ]?\d{3}[- ]?[A-Z]{2}$/.test(row));
  const vin = rows.some(row => {
    const value = row.match(/^(?:E|VIN)[ .:|)=-]+([A-HJ-NPR-Z0-9 ]+)$/)?.[1]?.replace(/ /g, '');
    return value?.length === 17 && /\d/.test(value) && /[A-Z]/.test(value);
  });
  const formula = rows.some(row => /^(?:(?:NUMERO|N[°O])\s*(?:DE )?)?FORMULE[ :|=-]+[12]\d{3} *[A-Z]{2} *\d{5}$/.test(row));
  return Number(plate) + Number(vin) + Number(formula) >= 2;
}
export function documentType(text: string): DocumentType {
  const n = normalize(text);
  const compact = n.replace(/[^A-Z0-9]/g, '');
  // A registration workflow screen lists several documents as menu options.
  // Their titles alone do not turn a screenshot into a required certificate.
  const workflow = compact.includes('DOSSIER') && compact.includes('IMMATRICULATION') &&
    (compact.includes('CERTIFICATPROVISOIRE') || (compact.includes('SIV') && compact.includes('FORMULE'))) &&
    /IDENTIFICATIONDUVEHICULE|IDENTIFICATIONVEHICULE|NUMERODESERIE/.test(compact) &&
    /CHANGEMENTDETITULAIRE|DECLARATIONDECESSION|IDENTITEDUTITULAIRE/.test(compact) &&
    !/CERTIFICATDECESSION|CRFRA[A-Z0-9]{26}/.test(compact);
  const purchase = compact.includes('ACHATDUVEHICULE') && compact.includes('NUMEROVIN') &&
    /DECLARATIONDACHAT|SYSTEMEDIMMATRICULATION/.test(compact);
  if(purchase||/DECLARATIONDACHAT(?:DUN)?VEHICULE|RECEPISSEDEDECLARATIONDACHAT|CERFAN?13751/.test(compact))return 'purchase_declaration';
  // A technical-inspection report may mention or quote the registration certificate.
  if(compact.includes('CONTROLETECHNIQUE')&&/KILOMETRAGERELEVE|MESURESRELEVEES|PROCESVERBALDECONTROLE|DEFAILLANCES(?:MAJEURES|MINEURES)/.test(compact))return 'vehicle_record';
  if (workflow || compact.includes('FICHEDIDENTIFICATIONDUVEHICULE') ||
      (compact.includes('ACCUSEDENREGISTREMENT') && compact.includes('CHANGEMENTDETITULAIRE')))
    return 'vehicle_record';
  if (/CERTIFICATPROVISOIREDIMMATRICULATIONWW/.test(compact) &&
      /DATEDUCPI|PERIODEDEVALIDITE|NUMERODIDENTIFICATION/.test(compact)) return 'provisional_registration';
  if (/DEMANDEDECERTIFICATD(?:IMMATRICULATION|IMATRICULATION)|13750/.test(compact)) return 'registration_request';
  if (/ATTESTATIONDHEBERGEMENT|JUSTIFICATIFDEDOMICILE/.test(compact)) return 'address';
  if (registrationOpticalZones(text).length) return 'registration';
  if (/CERTIFICAT (?:DE CESSION|DE VENTE)|CESSION D.UN VEHICULE|15776/.test(n)||/CERTIFICATDECESSION|DECLARATIONDECESSION/.test(compact)) return 'sale';
  if (/CARTE NATIONALE D[' ]IDENTITE|PASSEPORT|IDENTITY CARD|PASSPORT/.test(n) || /CARTENATIONALEDIDENTITE|IDENTITYCARD/.test(compact) || (compact.includes('REPUBLIQUEFRANCAISE') && /^(?:NOM|PRENOM)/m.test(n)) || (/^NOM\s*[:/]/m.test(n) && /^PRENOMS?\s*[:/]/m.test(n) && /DATE DE NAISSANCE|NATIONALITE|SEXE/.test(n)) || mrzIdentities(text).length) return 'identity';
  if (/CERTIFICAT D[' ]IMMATRICULATION|CARTE GRISE/.test(n) || /CERTIFICATD(?:IMMATRICULATION|IMATRICULATION)|CARTEGRISE/.test(compact) || (/\bC[. ]1\b/.test(n) && /\bC[. ]3\b/.test(n)) || (/^P[. ]?6\b/m.test(n) && /^E[\s.:|)]/m.test(n))) return 'registration';
  if (/JUSTIFICATIF DE DOMICILE|ATTESTATION D.HEBERGEMENT/.test(n)) return 'address';
  if (/^NOM\s*\/\s*(?:SURNAME|LAST NAME)\b/m.test(n) &&
      /^PRENOMS?\s*\/\s*(?:GIVEN NAMES?|FIRST NAMES?)\b/m.test(n) &&
      /(?:BIRTH|NATIONALITY|DATE DE NAISS|SEXE)/.test(n)) return 'identity';
  return 'unknown';
}
const isoDate=(value:string)=>textDate(value);
const personalName = (value: string) => {
  const v = tidy(value.replace(/[,;]/g, ' '));
  return /^[\p{L}][\p{L}\s'’-]{0,100}$/u.test(v) && !labelLike.test(normalize(v)) && !/^(?:SURNAME|LAST NAME|GIVEN NAMES?|FIRST NAMES?|USAGE NAME|D'USAGE)$/i.test(normalize(v)) ? v : null;
};
const place = (value: string) => {
  const v = tidy(value);
  return /^[\p{L}][\p{L}\d\s'’()./-]{0,150}$/u.test(v) && !/\bOF BI?R?TH\b/.test(normalize(v)) ? v : null;
};
const address = (value: string) => {
  let v = tidy(value).replace(/[’‘]/g, "'").replace(/^(?:(?:I\s*)?ADDRES?S?|ADRESSE|DOMICILE)(?:\s*\/\s*ADDRESS)?\s*[:=-]?\s*/i, '').replace(/\b\d{5}[A-Z]\d{6,}\b/gi,' ').replace(/\b(\d{5})(?=\p{L}{2})/gu,'$1 ').replace(/^(\d{1,5})(?=\p{L})/u,'$1 ');
  // Identity-card serials printed after the postal town are not an address.
  const postal=v.match(/^(.+\b\d{5}\s+[\p{L}][\p{L}\s'().-]*?)(?=\s+\d{4,}[A-Z0-9]*\b|$)/u);
  if(postal)v=postal[1].trim();
  return /\b\d{5}\b/.test(v) && /\p{L}{2}/u.test(v) && !/https?:|[<>{}]/i.test(v) && v.length <= 500 ? tidy(v) : null;
};
const lettersOnly = (value: string) => normalize(value).replace(/[^A-Z0-9]/g, '');
const printedDetail = (value: string) => value.replace(/[\p{L}\p{N}]/gu, '').length * 2 + (value.normalize('NFD').match(/[̀-ͯ]/g)?.length || 0);
const textKeys = new Set(['holderIdentity', 'holderAddress', 'buyerLastName', 'buyerFirstName', 'buyerBirthPlace', 'deliveryAddress', 'lastName', 'firstName', 'recordedBuyerLastName', 'recordedBuyerFirstName', 'holderBirthPlace', 'nomCommercial', 'marque']);
/** Keep the most detailed spelling of identical letters. Any different letter or digit remains a distinct value. */
function sameLetters(key: string, values: string[]): string[] {
  if (!textKeys.has(key)) return values;
  const groups = new Map<string, string>();
  for (const value of values) { const id = lettersOnly(value) || value, known = groups.get(id); if (known === undefined || printedDetail(value) > printedDetail(known)) groups.set(id, value); }
  const kept = [...groups.entries()];
  // An address read without its street is the end of the complete one.
  return kept.filter(([id]) => !(/Address$/.test(key) && kept.some(([other]) => other !== id && other.length > id.length && other.endsWith(id)))).map(([, value]) => value);
}
const townReached = (value: string) => /\b\d{5}\s+\p{L}{2}/u.test(value);
const holderStop = /\bEST LE PROPRIETAIRE|PROPRIETAIRE DU VEHICULE/;
const nameLabels = [/^NOM\b(?!\s+(?:D[' ]USAGE|ET\b|PRENOMS?\b))(?: DE (?:FAMILLE|NAISSANCE))?(?:\s*\/\s*(?:SURNAME|LAST NAME))?\s*[:|=-]?\s*/];
const firstLabels = [/^PRENOM(?:S|\(S\))?(?![A-Z])(?:\s*\/\s*(?:GIVEN NAMES?|FIRST NAMES?))?\s*[:|=-]?\s*/];
const birthLabels = [/^(?:DATE DE NAISSANCE|NE(?:E|\(E\))? LE)(?:\s*\/\s*DATE OF BIRTH)?\s*[:|=-]?\s*/];
const placeLabels = [/^(?:LIEU DE NAISSANCE|NE(?:E|\(E\))? A)(?:\s*\/\s*PLACE OF BIRTH)?\s*[:|=-]?\s*/];
const departmentCode = (value: string) => {
  const code = normalize(tidy(value));
  return /^(?:0[1-9]|[1-9]\d|2[AB]|9\d{2})$/.test(code) ? code : null;
};
/** SIRET (14 chiffres) ou SIREN (9 chiffres) imprimé après son libellé sur un tampon de carte grise. */
function holderStampIdentifier(text: string): string | null {
  const upper = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const siret = /\bSIRET\s*(?:N[°O]?\s*)?[:.=]?\s*(\d{3}\s?\d{3}\s?\d{3}\s?\d{5})\b/.exec(upper);
  if (siret) return siret[1].replace(/\s/g, '');
  const siren = /\bSIREN\s*(?:N[°O]?\s*)?[:.=]?\s*(\d{3}\s?\d{3}\s?\d{3})\b(?!\s?\d{5}\b)/.exec(upper);
  if (siren) return siren[1].replace(/\s/g, '');
  return null;
}
/** Former owner on a Cerfa 15776. Only the « Ancien propriétaire » section is read. */
function saleFormerOwner(text: string): { identity?: string; type?: 'PHYSIQUE' | 'MORALE'; siret?: string; conflicts: string[] } {
  const rows = text.slice(0, 500000).normalize('NFC').split(/\r?\n/).map(tidy).filter(Boolean);
  const sections: string[][] = [];
  for (let i = 0; i < rows.length; i++) {
    const n = normalize(rows[i]);
    if (!/^(?:[0-9]+[.)-]?\s*)?(?:L[' ]?|LE\s+)?(?:ANCIEN PROPRIETAIRE|ANCIEN TITULAIRE|CEDANT|VENDEUR)(?:\s*\((?:VENDEUR|CEDANT)\))?\s*:?\s*$/.test(n)) continue;
    const section: string[] = [];
    for (let j = i + 1; j < rows.length; j++) {
      const next = normalize(rows[j]);
      if (/^(?:[0-9]+[.)-]?\s*)?(?:LE\s+)?(?:NOUVEAU PROPRIETAIRE|NOUVEAU TITULAIRE|ACQUEREUR|ACHETEUR)\b/.test(next)) break;
      section.push(rows[j]);
    }
    sections.push(section);
  }
  const identities: string[] = [], types: string[] = [], ids: string[] = [];
  for (const section of sections) {
    let identity: string | undefined;
    let civility = false;
    const cleanName = (raw: string): string | null => {
      let value = tidy(raw.replace(/^[,:=–-]+\s*/, ''));
      // The SIRET is printed to the right of the name on the same Cerfa row.
      value = tidy(value.replace(/\s+(?:N[°O]\s*)?(?:SIRET|SIREN)\b.*$/i, '').replace(/\s+\d(?:[ .]?\d){8}(?:[ .]?\d){0,5}\s*$/, ''));
      if (/^(?:M\.?|MR\.?|MME\.?|MLLE\.?|MONSIEUR|MADAME|MADEMOISELLE)\s+/i.test(value)) {
        civility = true;
        value = tidy(value.replace(/^(?:M\.?|MR\.?|MME\.?|MLLE\.?|MONSIEUR|MADAME|MADEMOISELLE)\s+/i, ''));
      }
      value = tidy(value.replace(/[,;]+/g, ' '));
      const n = normalize(value);
      if (value.length < 2 || value.length > 150 || !/[\p{L}]{2}/u.test(value)) return null;
      if (!/^[\p{L}\p{N}][\p{L}\p{N}\s'’&.-]*$/u.test(value)) return null;
      if (/\b(?:NOM D[' ]USAGE|LE CAS ECHEANT|RAISON SOCIALE|PERSONNE PHYSIQUE|PERSONNE MORALE|SIRET|SIREN|ADRESSE|SIGNATURE|SOUSSIGNE|PROPRIETAIRE|CODE POSTAL|DATE DE NAISSANCE)\b/.test(n)) return null;
      if (/^(?:NOM|PRENOMS?|ADRESSE|NE|NEE|CERTIFIE|FAIT A|NULL|INCONNU|ILLISIBLE)(?:\b.*)?$/.test(n) && /^(?:NOM|PRENOMS?|ADRESSE|CERTIFIE|FAIT A|NULL|INCONNU|ILLISIBLE)$/.test(n)) return null;
      return value;
    };
    // The identity block ends at the address or the transfer declaration.
    const end = section.findIndex(row => /^(?:ADRESSE|CERTIFIE|JE CERTIFIE|FAIT A|SIGNATURE)\b/.test(normalize(row)));
    const block = end >= 0 ? section.slice(0, end) : section;
    let last: string | null = null, first: string | null = null;
    for (let i = 0; i < block.length; i++) {
      const row = block[i], n = normalize(row);
      const combined = /^(?:NOM,?\s*NOM D[' ]USAGE(?:\s+LE CAS ECHEANT)?\s+ET\s+PRENOMS?\s+OU\s+RAISON SOCIALE|NOM\s+OU\s+RAISON SOCIALE|RAISON SOCIALE|DENOMINATION(?:\s+SOCIALE)?|NOM\s+ET\s+PRENOMS?|JE\s+SOUSSIGNE(?:E|\(E\))?)(?:\s*[,:=–-]\s*|\s+|$)/.exec(n);
      if (combined) {
        let rest = tidy(row.slice(combined[0].length));
        rest = tidy(rest.replace(/^N[°O]\s*SIRET,?\s*\(LE CAS ECHEANT\)\s*/i, ''));
        if (!rest) {
          for (let j = i + 1; j < block.length && j <= i + 2; j++) {
            const candidate = block[j];
            if (/^(?:NOM,?\s*NOM D[' ]USAGE|N[°O]\s*SIRET)/.test(normalize(candidate))) {
              // The printed label may precede or follow the handwritten value.
              continue;
            }
            rest = candidate;
            break;
          }
        }
        const value = cleanName(rest);
        if (value && !identity) identity = value;
        continue;
      }
      const lastMatch = /^NOM(?:\s+DE\s+(?:FAMILLE|NAISSANCE))?\s*[:=]\s*(.+)$/.exec(n);
      const firstMatch = /^PRENOMS?(?:\(S\))?\s*[:=]\s*(.+)$/.exec(n);
      if (lastMatch) last = personalName(row.slice(row.length - lastMatch[1].length));
      if (firstMatch) first = personalName(row.slice(row.length - firstMatch[1].length));
    }
    if (!identity && last && first) identity = last + ' ' + first;

    const all = normalize(section.join('\n'));
    const moraleChecked = /(?:^|[\s])(?:[☒☑✓✔✗✘■●]|X|\[X\]|\(X\))\s*PERSONNE MORALE\b|\bPERSONNE MORALE\s*(?:[☒☑✓✔✗✘■●]|\[X\]|\(X\)|:\s*X\b)/u.test(all);
    const physiqueChecked = /(?:^|[\s])(?:[☒☑✓✔✗✘■●]|X|\[X\]|\(X\))\s*PERSONNE PHYSIQUE\b|\bPERSONNE PHYSIQUE(?:\s+OU\s+ENTREPRISE INDIVIDUELLE)?\s*(?:[☒☑✓✔✗✘■●]|\[X\]|\(X\)|:\s*X\b)/u.test(all);

    const foundIds: string[] = [];
    for (const match of all.matchAll(/\b(?:SIRET|SIREN)\b(?:\s*,?\s*\(LE CAS ECHEANT\))?\s*(?:N[°O]\s*)?[:.=,-]?\s*(\d(?:[ .]?\d)*)/g)) {
      const digits = match[1].replace(/\D/g, '');
      if (/^(?:\d{9}|\d{14})$/.test(digits)) foundIds.push(digits);
    }
    // On the Cerfa, the identifier is often written under its printed label,
    // on the same line as the former owner's name, without repeating "SIRET".
    if (!foundIds.length) {
      for (const row of block) {
        const match = /(?:^|\s)(\d{14}|\d{3}[ .]\d{3}[ .]\d{3}[ .]\d{5}|\d{9})\s*$/.exec(row);
        if (match && /\p{L}{2}/u.test(row.slice(0, match.index))) foundIds.push(match[1].replace(/\D/g, ''));
      }
    }
    const uniqueIds = [...new Set(foundIds)];
    // A SIREN and a SIRET of the same company are compatible; keep the SIRET.
    const selected = uniqueIds.length === 2
      ? uniqueIds.find(id => id.length === 14 && uniqueIds.some(other => other.length === 9 && id.startsWith(other)))
      : undefined;
    const companyIds = selected ? [selected] : uniqueIds;
    ids.push(...companyIds);

    let type: string | null = null;
    if (moraleChecked !== physiqueChecked) type = moraleChecked ? 'MORALE' : 'PHYSIQUE';
    else if (!moraleChecked && !physiqueChecked) {
      type = companyIds.length ? 'MORALE' : classifyPersonType(identity, { civilityFound: civility });
    }
    if (identity) identities.push(identity);
    if (type) types.push(type);
  }
  const conflicts: string[] = [];
  const unique = (key: string, values: string[]) => {
    const distinct = [...new Set(values.map(value => normalize(tidy(value))))];
    if (distinct.length > 1) { conflicts.push(key); return undefined; }
    return values[0];
  };
  return {
    identity: unique('holderIdentity', identities),
    type: unique('holderPersonType', types) as 'PHYSIQUE' | 'MORALE' | undefined,
    siret: unique('holderSiret', ids),
    conflicts,
  };
}

export function extractDocumentFields(text: string, role: DocumentRole = 'unknown', engineConfidence = 75): DocumentExtraction {
  let lines = linesOf(text);
  // Preserve complete explicit supplier labels before the ordinary loose-label
  // separator splits words such as "titulaire" or "naissance" out of them.
  let providerLines = text.slice(0, 500000).split(/\r?\n/).flatMap(line => line.split(/\t+|\s{3,}/)).map(tidy).filter(Boolean);
  let type = documentType(text);
  // This heuristic is for OCR only. Typed WhatsApp messages can mix vehicle
  // references and a buyer's details and must remain ordinary intake text.
  if (type === 'unknown' && croppedCertificate(normalize(text))) type = 'registration';
  if (type === 'unknown' && role !== 'unknown') type = role === 'registration' ? 'registration' : 'identity';
  const fields: Record<string, string> = {}, fieldConfidence: Record<string, number> = {};
  const providerFields: Record<string, string> = {}, providerConfidence: Record<string, number> = {}, providerConflicts: string[] = [];
  const warnings = ['Lecture automatique à vérifier avant toute validation du dossier.'], conflicts: string[] = [];
  const confidence = Math.max(0, Math.min(99, Number.isFinite(engineConfidence) ? engineConfidence : 0));
  const opticalVehicle = type === 'registration' ? registrationOpticalZones(text) : [];
  const result = () => ({ fields, confidence, fieldConfidence, warnings, conflicts, reviewRequired: true as const, documentType: type, ...(Object.keys(providerFields).length || providerConflicts.length ? { providerFields, providerConflicts: [...new Set(providerConflicts)], providerConfidence } : {}) });
  if (confidence < 35) {
    for (const key of ['registration', 'vin', 'formulaNumber'] as const) {
      const candidates = [...new Set(opticalVehicle.map(value => value[key]).filter((value): value is string => !!value))];
      if (candidates.length === 1) {
        fields[key] = providerFields[key] = candidates[0];
        fieldConfidence[key] = providerConfidence[key] = 99;
      }
    }
    warnings.push('Qualité de lecture insuffisante : seules les zones contrôlées sont conservées.');return result();
  }
  function put(key: string, candidates: string[], transform: (value: string) => string | null = tidy) {
    const values = sameLetters(key, [...new Set(candidates.map(transform).filter((v): v is string => !!v))]);
    if (values.length > 1) { fieldConfidence[key]=confidence;conflicts.push(key); warnings.push('Plusieurs valeurs possibles pour ' + key + ' : confirmation nécessaire.'); return; }
    if (values.length === 1 && values[0].length <= 500) { fields[key] = values[0]; fieldConfidence[key] = confidence; }
  }
  // Supplier-only facts remain separate from the service's reviewed fields.
  // No raw OCR text or unlabelled identity guesses enter this metadata.
  function putProvider(key: typeof providerOcrFieldKeys[number], candidates: string[], transform: (value: string) => string | null = tidy) {
    if (confidence < 65) return;
    const values = sameLetters(key, [...new Set(candidates.map(transform).filter((value): value is string => !!value))]);
    if (values.length > 1) {
      providerConflicts.push(key); providerConfidence[key] = confidence;
      warnings.push('Informations fournisseur contradictoires pour ' + key + ' : confirmation nécessaire.');
    } else if (values.length === 1 && values[0].length <= 500) {
      providerFields[key] = values[0]; providerConfidence[key] = confidence;
    }
  }
  // The official receipt has separate buyer/dealer and seller sections.
  // Read only the professional acquirer block, and bind it to its own vehicle.
  if (type === 'purchase_declaration' && confidence >= 65) {
    const rowText = normalize(text).replace(/[‐‑‒–—−]/g, '-').slice(0, 16000);
    const professional = rowText.match(/IDENTITE\s+DU\s+PROFESSIONNEL\s+ACQUEREUR\b([\s\S]*?)(?=IDENTITE\s+DU\s+VENDEUR\b)/)?.[1];
    const vehicle = rowText.match(/(?:INFORMATIONS\s+CONCERNANT\s+L[' ]ACHAT\s+DU\s+VEHICULE|IDENTIFICATION\s+DU\s+VEHICULE)\b([\s\S]*)/)?.[1];
    if (vehicle) {
      const plates = Array.from(vehicle.matchAll(/^(?:[ \t]*)(?:NUMERO\s+D[' ]?)?IMMATRICULATION[ \t:|=-]+([A-Z]{2}[- ]?\d{3}[- ]?[A-Z]{2})\b/gm), m => registrationNumber(m[1]) || '');
      const vins = Array.from(vehicle.matchAll(/^[ \t]*(?:NUMERO[ \t]+)?VIN[ \t:|=-]+([A-HJ-NPR-Z0-9]{17})\b/gm), m => m[1]).filter(v => /[A-Z]/.test(v) && /\d/.test(v));
      put('registration', plates.filter(Boolean));
      put('vin', vins);
      putProvider('purchaseRegistration', plates.filter(Boolean));
      putProvider('purchaseVin', vins);
    }
    if (professional && fields.registration && fields.vin) {
      const names = Array.from(professional.matchAll(/RAISON[ \t]+SOCIALE[ \t:|=-]+([^\r\n]+)/g), m => m[1].split(/\s+(?=(?:NUMERO|SIREN|SIRET|ADRESSE|CODE POSTAL)\b)/)[0]);
      const ids = Array.from(professional.matchAll(/(?:NUMERO[ \t]+)?(?:SIREN[ \t]*\/[ \t]*)?SIRET[ \t:|=-]+(\d(?:[ \t]*\d){13})(?![ \t]*\d)/g), m => m[1].replace(/\D/g, ''));
      putProvider('purchaseProfessionalName', names, name => {
        const value = tidy(name);
        return /^(?=.*[A-Z])[A-Z0-9][A-Z0-9 .&'()+\-/]{1,149}$/.test(value) ? value : null;
      });
      putProvider('purchaseProfessionalSiret', ids);
    }
  }
  if(type==='provisional_registration'&&confidence>=65){
    // WW documents use column headers, with their values on a separate line.
    // C.1 identifies the temporary holder. It does not establish a sale.
    const page=normalize(text).replace(/[‐‑‒–—−]/g,'-');
    const plates=[...new Set(Array.from(page.matchAll(/\b([A-Z]{2})[ -]?(\d{3})[ -]?([A-Z]{2})\b/g),m=>m[1]+'-'+m[2]+'-'+m[3]))];
    const vins=[...new Set(Array.from(page.matchAll(/\b[A-HJ-NPR-Z0-9]{17}\b/g),m=>m[0]).filter(v=>/[A-Z]/.test(v)&&/\d/.test(v)))];
    if(plates.length>1||vins.length>1||plates.some(v=>!v.startsWith('WW-'))){
      warnings.push('Références incompatibles sur le CPI WW. Vérifiez le véhicule.');
      return result();
    }
    put('registration',plates);
    put('vin',vins);
    const header=tidy(page).split(/PERIODE DE VALIDITE|ATTRIBUE A|\(H\)/)[0];
    if(/NUMERO D[' ]ORDRE DU CERTIFICAT/.test(header)){
      putProvider('cpiOrderNumber',header.match(/\b\d{10,11}\b/g)||[]);
    }
    const dates=header.replace(/ ?\/ ?/g,'/').match(/\b\d{2}\/\d{2}\/\d{4}\b/g)||[];
    if(dates.length===2&&/DATE DU CPI[\s\S]*DATE DE (?:1|PREMIERE)/.test(header)){
      putProvider('certificateIssueDate',[dates[0]],isoDate);
      put('firstRegistration',[dates[1]],isoDate);
    }
    const block=text.split(/(?:\(\s*C\s*[.,]\s*1\s*\)|\bC[.,]1\b)\s*:?[ \t]*/i);
    if(block.length===2){
      const rows=block[1].split(/\(\s*D\.1\s*\)/)[0].split(/\r?\n|\t+/).map(tidy).filter(Boolean);
      const town=rows.findIndex(townReached);
      if(town===3&&personalName(rows[0])&&personalName(rows[1])&&/^\d+\s/.test(rows[2])){
        putProvider('lastName',[rows[0]],personalName);
        putProvider('firstName',[rows[1]],personalName);
        putProvider('holderAddress',[rows.slice(2,4).join(' ')],address);
      }
    }
    warnings.push('CPI WW provisoire. Vérifiez le titulaire et la démarche. Le numéro d’ordre du CPI ne vaut pas numéro de formule.');
  }
  // Supporting records can contain several people's names. Only read their
  // vehicle section. They must never count as a registration or buyer ID.
  if (confidence >= 65 && (type === 'vehicle_record' || type === 'purchase_declaration' || type === 'sale')) {
    const header = normalize(text).replace(/[‐‑‒–—−]/g, '-').slice(0, 16000);
    const compactHeader = header.replace(/[^A-Z0-9]/g, '');
    const receipt = compactHeader.includes('ACCUSEDENREGISTREMENT');
    const section = type==='sale'
      ? (header.split(/^[ \t]*(?:ANCIEN PROPRIETAIRE|NOUVEAU PROPRIETAIRE|LE CEDANT|IDENTITE (?:DU|DE L))\b/m)[0])
      : header.split(/IDENTITE (?:DU|DE L)|ANCIEN PROPRIETAIRE|NOUVEAU PROPRIETAIRE|LE CEDANT/)[0];
    const vehicle = section.replace(/[^A-Z0-9]/g, '');
    const labelled = vehicle.includes('IMMATRICULATION') &&
      /NUMERODESERIE|NUMEROVIN|IDENTIFICATIONDUVEHICULE|NUMERODIDENTIFICATION/.test(vehicle);
    if (labelled && (type !== 'sale' || !receipt)) {
      const plates = [...new Set([...section.matchAll(/\b([A-HJ-NP-TV-Z]{2})[ -]?(\d{3})[ -]?([A-HJ-NP-TV-Z]{2})\b/g)]
        .map(m => m[1] + '-' + m[2] + '-' + m[3]))];
      const vins = [...new Set([...section.matchAll(/\b[A-HJ-NPR-Z0-9]{17}\b/g)]
        .map(m => m[0]).filter(v => /[A-Z]/.test(v) && /\d/.test(v)))];
      if (plates.length === 1 && vins.length === 1) {
        put('registration', plates);
        put('vin', vins);
        if (compactHeader.includes('FICHEDIDENTIFICATIONDUVEHICULE') && !receipt && /NUMERO(?:DE)?FORMULE/.test(vehicle)) {
          put('formulaNumber', [...section.matchAll(/\b[12]\d{3}[A-Z]{2}\d{5}\b/g)].map(m => m[0]));
        }
      } else if (plates.length > 1 || vins.length > 1) {
        warnings.push('Plusieurs références de véhicule sur cette pièce. Vérifiez la plaque et le numéro de série.');
      }
    }
  }
  if (type === 'registration') {
    // Form columns and EU tags may share one OCR line. Keep their values separate.
    lines = lines.flatMap(line => line.split(/\s+(?=(?:[ABEIJGK]\s*[.:)]|(?:\(\s*)?C\s*[., ]?\s*[134](?:[aA]|\.\d)?\b|[PDFJSUV]\s*[. ]\s*\d\b))/)).map(tidy).filter(Boolean);
    const plate = (value: string) => {
      const token = normalize(value).replace(/[‐‑‒–—−]/g, '-').match(/^[A-Z]{2}[\s-]?\d{3}[\s-]?[A-Z]{2}(?![A-Z0-9])|^\d{1,4}\s?[A-Z]{1,3}\s?\d{2,3}(?![A-Z0-9])/ )?.[0];
      const compact = token?.replace(/[\s-]/g, '');
      return compact ? /^[A-Z]{2}\d{3}[A-Z]{2}$/.test(compact) ? compact.slice(0, 2) + '-' + compact.slice(2, 5) + '-' + compact.slice(5) : compact : null;
    };
    const explicitPlate = labelled(lines, [/^A\s*[.:|)]?\s+/, /^A\s*[.:|)]\s*/, /^(?:IMMATRICULATION|PLAQUE(?: D[' ]IMMATRICULATION)?)\s*[:|=-]\s*/]);
    const validPlates=explicitPlate.map(plate).filter((v):v is string=>!!v);
    const fallbackPlates = [...normalize(text).replace(/[‐‑‒–—−]/g,'-').matchAll(/\b([A-HJ-NP-TV-Z]{2})([- ])(\d{3})\2([A-HJ-NP-TV-Z]{2})\b/g)]
      .filter(m => m[2] === '-' || !/^(?:DE|LA|LE|EN|ET|NE|SE|CE|SA|MA|TA|PAR)$/.test(m[1]) && !/^(?:DE|LA|LE|EN|ET|KM|KG|GR|CV|CH|KW|CC|CM|MM|DB|MN|ER|ME)$/.test(m[4]))
      .map(m => m[1] + '-' + m[3] + '-' + m[4]);
    put('registration', validPlates.length ? validPlates : fallbackPlates, plate);
    const vin = (v: string) => {
      const token = normalize(v).match(/^[A-HJ-NPR-Z0-9]{17}(?![A-Z0-9])/ )?.[0]; return token || null;
    };
    const explicitVin = labelled(lines, [/^E\s*[.:|)]?\s+/, /^E\s*[.:|)]\s*/, /^(?:VIN|NUMERO (?:DE SERIE|VIN)|N[°O]\s*(?:DE SERIE|VIN))\s*[:|=-]\s*/]);
    const validVins=explicitVin.map(value => {
      const compact = normalize(value).replace(/\s/g, '');
      // Remove layout spaces only when the complete labelled value fits.
      if (compact.length === 17 && /\d/.test(compact) && /[A-Z]/.test(compact)) return vin(compact);
      return vin(value);
    }).filter((v):v is string=>!!v);
    put('vin', validVins.length ? validVins : [...normalize(text).matchAll(/\b[A-HJ-NPR-Z0-9]{17}\b/g)].map(m => m[0]).filter(v => /\d/.test(v) && /[A-Z]/.test(v)), vin);
    const formulas = labelled(lines, [/^(?:NUMERO|N[°O])\s*(?:DE )?FORMULE\s*[:|=-]?\s*/, /^FORMULE\s*[:|=-]?\s*/]);
    put('formulaNumber', formulas.length ? formulas : [...normalize(text).matchAll(/\b[12]\d{3}[A-Z]{2}\d{5}\b/g)].map(m => m[0]), v => normalize(v).replace(/\s/g, '').match(/^\d{4}[A-Z]{2}\d{5}(?![A-Z0-9])/ )?.[0] || null);
    for (const key of ['registration', 'vin', 'formulaNumber'] as const) {
      const candidates = [...new Set(opticalVehicle.map(value => value[key]).filter((value): value is string => !!value))];
      if (candidates.length === 1 && (!fields[key] || fields[key] === candidates[0] || (key === 'formulaNumber' && !formulas.length) || (key === 'registration' && (!validPlates.length || /[IOU]/.test(fields[key]))))) {
        fields[key] = candidates[0]; fieldConfidence[key] = 99;
        const index = conflicts.indexOf(key); if (index >= 0) conflicts.splice(index, 1);
      } else if (candidates.length > 1 || (candidates.length === 1 && fields[key] !== candidates[0])) {
        delete fields[key]; if (!conflicts.includes(key)) conflicts.push(key);
      }
    }
    const holderLabelPatterns = [/^(?:\(\s*)?C\s*[., ]?\s*1(?:\s*\))?\s*[.:|=-]?\s*/, /^(?:TITULAIRE|IDENTITE DU TITULAIRE)\s*[:|=-]\s*/];
    const holderCivilityRe = /^(?:M\.?|MR\.?|MME\.?|MLLE\.?|MONSIEUR|MADAME)\s+/i;
    const rawHolders = labelled(lines, holderLabelPatterns, 3, next => /^[\p{L}][\p{L}\s'’&.-]*$/u.test(next) && !/^(?:CERTIFICAT|COUPON|DATE|ADRESSE|IMMATRICULATION)\b/i.test(normalize(next)) && !holderStop.test(normalize(next)));
    let holderCivilityFound = false;
    const cleanedHolders: string[] = [];
    for (const rawValue of rawHolders) {
      let clean = tidy(rawValue);
      // C.4a / C.3 / D.1 may share the row of C.1: their printed labels/sentences never belong to a name.
      clean = tidy(clean.replace(/\s*(?:\bC\s*[., ]?\s*[34](?:[aA]|\.\d)?\b|\bD\s*[., ]\s*1\b|EST\s+(?:LE|LA)\s+PROPRI[ÉE]TAIRE[\s\S]*|PROPRI[ÉE]TAIRE\s+DU\s+V[ÉE]HICULE[\s\S]*)[\s\S]*$/i, ''));
      if (holderCivilityRe.test(clean)) {
        holderCivilityFound = true;
        clean = tidy(clean.replace(holderCivilityRe, ''));
      }
      if (clean.length >= 2 && /\p{L}{2}/u.test(clean) && !/\d{2}[ /.-]\d{2}[ /.-]\d{4}|\b\d{5}\b/.test(clean) && !/^https?:|^\/|[<>{}]/i.test(clean)) {
        cleanedHolders.push(clean);
      }
    }
    // Top C.1 and detachable coupon C.1 can repeat the same holder (sometimes with
    // surname only on the coupon). Keep the fullest compatible value instead of conflicting.
    const collapsedHolders = cleanedHolders.filter((candidate, _idx, all) => {
      const normCand = normalize(candidate);
      return !all.some(other => other !== candidate && normalize(other).length > normCand.length && normalize(other).startsWith(normCand + ' '));
    });
    put('holderIdentity', collapsedHolders);
    if (!providerFields.holderPersonType && !providerConflicts.includes('holderPersonType') && fields.holderIdentity && confidence >= 65) {
      const printed = lines.findIndex(line => /^(?:\(\s*)?C\s*[., ]?\s*1(?:\s*\))?\s*[.:|=-]?/.test(normalize(line)));
      const firstRow=printed>=0?lines[printed].replace(/^(?:\(\s*)?C\s*[., ]?\s*1(?:\s*\))?\s*[.:|=-]?\s*/i,''):'';
      const rows=firstRow?[firstRow,lines[printed+1]||'']:[lines[printed+1]||'',lines[printed+2]||''];
      const twoNameRows = printed >= 0 && rows.every(row=>!!personalName(row)) && rows.join(' ')===fields.holderIdentity;
      // Tampon commercial / SIRET / SIREN / RCS / CEDEX / BP sur la carte grise = signal personne morale.
      const stampSiret = holderStampIdentifier(text);
      let personType = classifyPersonType(fields.holderIdentity, { documentText: text, civilityFound: holderCivilityFound, siret: stampSiret });
      // Nom et prénom imprimés sur deux lignes sous C.1 : personne physique, sauf signal d'entreprise.
      if (!personType && twoNameRows && !holderCivilityFound) personType = 'PHYSIQUE';
      if (personType) {
        providerFields.holderPersonType = personType;
        // Heuristique : confiance plafonnée à 85 (< 90) pour qu'un MORALE explicite de Gemini puisse la corriger.
        providerConfidence.holderPersonType = personType === 'MORALE' ? confidence : Math.max(75, Math.min(confidence, 85));
        warnings.push('Type de l’ancien titulaire proposé depuis C.1 : à vérifier dans le récapitulatif.');
      }
      if (stampSiret && personType !== 'PHYSIQUE' && !providerFields.holderSiret) {
        providerFields.holderSiret = stampSiret;
        providerConfidence.holderSiret = confidence;
      }
    }
    // A town alone is not the holder's address: its street was missed.
    put('holderAddress', labelled(lines, [/^C\s*[. ]\s*3\s*[:|=-]?\s*/, /^ADRESSE(?: DU TITULAIRE)?\s*[:|=-]\s*/], 4, next => !holderStop.test(normalize(next)), townReached), value => {
      const found = address(value);
      return found && /\p{L}{2}.*\b\d{5}\b/u.test(found) ? found : null;
    });
    put('fiscalPower', labelled(lines, [/^P6\s*[:|=]\s*/, /^P\s*[. ]\s*6\s*[:|=-]?\s*/, /^PUISSANCE FISCALE\s*[:|=-]\s*/]), v => /^\d{1,2}$/.test(v) && Number(v) > 0 ? String(Number(v)) : null);
    put('firstRegistration', labelled(lines, [/^B\s*[.:|)]?\s+/, /^B\s*[.:|)]\s*/, /^DATE (?:DE )?(?:1(?:ERE|RE)?|PREMIERE) (?:IMMATRICULATION|MISE EN CIRCULATION)\s*[:|=-]\s*/]), isoDate);
    putProvider('firstRegistration', labelled(lines, [/^B\s*[.:|)]?\s+/, /^B\s*[.:|)]\s*/, /^DATE (?:DE )?(?:1(?:ERE|RE)?|PREMIERE) (?:IMMATRICULATION|MISE EN CIRCULATION)\s*[:|=-]\s*/]), isoDate);
    putProvider('certificateIssueDate', labelled(lines, [/^I\s*[.:|)]?\s+/, /^I\s*[.:|)]\s*/, /^DATE (?:DE DELIVRANCE )?(?:DU CERTIFICAT D[' ]IMMATRICULATION|DE LA CARTE GRISE)\s*[:|=-]\s*/]), isoDate);
    putProvider('holderPersonType', labelled(providerLines, [/^(?:TYPE|NATURE)(?: DE PERSONNE)? DU TITULAIRE\s*[:|=-]\s*/]), value => {
      const found = normalize(tidy(value)).match(/^(?:PERSONNE )?(PHYSIQUE|MORALE)$/);
      return found?.[1] || null;
    });
    // C.4.1 describes the existing registration, never the buyer's new request.
    putProvider('oldCoHolderCount', labelled(lines, [/^C\s*[. ]\s*4\s*[. ]\s*1\s*[:|=-]?\s*/]), value => /^\d{1,2}$/.test(value) && Number(value) >= 1 ? String(Number(value)) : null);
    const technical = [
      ['marque','D.1'],['nomCommercial','D.3'],['tvv','D.2'],['categorieCe','J'],['genreNational','J.1'],['energie','P.3'],['carrosserieCe','J.2'],['carrosserieNational','J.3'],['cylindree','P.1'],['puissanceNette','P.2'],['ptTechnique','F.1'],['ptac','F.2'],['ptra','F.3'],['ptEnService','G'],['ptav','G.1'],['placesAssises','S.1'],['placesDebout','S.2'],['numeroReception','K'],['niveauSonore','U.1'],['vitesseMoteur','U.2'],['co2','V.7'],
    ] as const;
    const numeric=new Set(['cylindree','puissanceNette','ptTechnique','ptac','ptra','ptEnService','ptav','placesAssises','placesDebout','niveauSonore','vitesseMoteur','co2']);
    for(const[key,tag]of technical){
      const pattern=tag.replace('.','\\s*[. ]\\s*');
      putProvider(key,labelled(lines,[new RegExp('^'+pattern+'(?!\\s*\\.\\s*\\d)(?:\\s*[:|)]\\s*|\\s+)')]),value=>{
        const v=tidy(value);if(key==='marque'&&(/\d{5}/.test(v)||fields.vin&&v.replace(/\s/g,'').length>=8&&fields.vin.includes(v.replace(/\s/g,'').toUpperCase())))return null;
        if(/FORMULE|CERTIFICAT|PROPRIETAIRE|:/.test(normalize(v)))return null;
        // The type code mixes letters and digits: a printed zero is often read as the letter O.
        if(key==='tvv'&&/O/i.test(v))return null;
        // Energy codes are two letters on the certificate (hydrogen: H2).
        if(key==='energie'&&/^[A-Z0-9]{1,3}$/i.test(v)&&!/^(?:[A-Z]{2}|H2)$/i.test(v))return null;
        if(numeric.has(key))return /^\d+(?:[.,]\d+)?$/.test(v)?v.replace(',','.'):null;
        return v.length<=100&&!/[<>{}]|https?:/i.test(v)?v.toUpperCase():null;
      });
    }
  } else if (type === 'identity' || type === 'sale') {
    // An acknowledgement describes the buyer of the already registered sale.
    // For ECRA this is the identity to overwrite, never the new applicant.
    if(type==='sale'&&/ACCUSEDENREGISTREMENT/.test(normalize(text).replace(/[^A-Z]/g,''))){
      const start=lines.findIndex(line=>/^I?DENTITE(?:DE|DU)L?(?:ACHETEUR|ACHETOUR|ACQUEREUR)/.test(normalize(line).replace(/[^A-Z]/g,'')));
      if(start>=0){
        const buyer=lines.slice(start+1),end=buyer.findIndex(line=>/^(?:RAPPEL|SIGNATURE|FAIT A|IDENTITE DU VENDEUR)\b/.test(normalize(line)));
        const section=end>=0?buyer.slice(0,end):buyer;
        putProvider('recordedBuyerLastName',labelled(section,nameLabels),personalName);
        putProvider('recordedBuyerFirstName',labelled(section,firstLabels),personalName);
        if(providerFields.recordedBuyerLastName&&providerFields.recordedBuyerFirstName)putProvider('recordedBuyerPersonType',['PHYSIQUE'],v=>v);
      }
      const plate=registrationNumber(text);if(plate)putProvider('recordedRegistration',[plate],v=>v);
      if(!providerFields.recordedBuyerLastName||!providerFields.recordedBuyerFirstName)warnings.push('Identité de la cession enregistrée à vérifier.');
      return result();
    }
    if (type === 'sale') {
      const start = lines.findIndex(line => /^(?:LE\s+)?(?:NOUVEAU PROPRIETAIRE|ACQUEREUR|ACHETEUR|NOUVEAU TITULAIRE)\b/.test(normalize(line)));
      if (start < 0) {
        warnings.push('Section acquéreur non identifiée sur la cession.');
        // A missing buyer section does not invalidate a checked vehicle pair.
        // Discard all identity lines but still run the common provenance step.
        lines = [];
        providerLines = [];
      }
      lines = lines.slice(start + 1);
      const end = lines.findIndex(line => /^(?:CERTIFIE|SIGNATURE|FAIT A|ANCIEN PROPRIETAIRE|CEDANT)\b/.test(normalize(line)));
      if (end >= 0) lines = lines.slice(0, end);
      const providerStart = providerLines.findIndex(line => /^(?:LE\s+)?(?:NOUVEAU PROPRIETAIRE|ACQUEREUR|ACHETEUR|NOUVEAU TITULAIRE)\b/.test(normalize(line)));
      providerLines = providerStart >= 0 ? providerLines.slice(providerStart + 1) : [];
      const providerEnd = providerLines.findIndex(line => /^(?:CERTIFIE|SIGNATURE|FAIT A|ANCIEN PROPRIETAIRE|CEDANT)\b/.test(normalize(line)));
      if (providerEnd >= 0) providerLines = providerLines.slice(0, providerEnd);
    }
    const permitted = type === 'sale' ? 'buyer_identity' : role;
    if (permitted === 'unknown' || permitted === 'registration') warnings.push('Précisez le rôle de cette pièce d’identité avant de préremplir les informations personnelles.');
    else {
      const optical = type === 'identity' ? mrzIdentities(text) : [];
      const last = labelled(lines, nameLabels), first = labelled(lines, firstLabels), dates = labelled(lines, birthLabels), places = labelled(lines, placeLabels);
      // The buyer section of a Cerfa may put date and town on a single line.
      // Keep them separate so the postal town does not become a birthplace.
      const saleNames:string[]=[];
      if(type==='sale'&&confidence>=65)for(const [index,line] of lines.entries()){
        // A Cerfa usually prints « Je soussigné(e) » in front of one full
        // name, with no reliable split. Keep it as matching evidence only.
        const undersigned=line.match(/^je\s+soussign[ée](?:e|\(e\))?[ ,:=–-]+(.+)$/iu);
        const standalone=/^je\s+soussign[ée](?:e|\(e\))?[ ,:=–-]*$/iu.test(line);
        const fullname=(undersigned?.[1]||(standalone?lines[index+1]:''))
          ?.replace(/[,;]+/g,' ').replace(/\s+/g,' ').trim();
        if(fullname&&personalName(fullname)&&/^[\p{L}'’–-]+(?: +[\p{L}'’–-]+){1,6}$/u.test(fullname)&&
           !/\b(?:noms?|prenoms?|usage|raison|sociale|siret|adresse|personne|physique|morale|signature|sexe|naissance|commune|titulaire|proprietaire)\b/i.test(normalize(fullname)))saleNames.push(fullname);
        const born=line.match(/^n[ée](?:e|\(e\))?\s*le\s*[:=]?\s*(\d{1,2}[\/. -]\d{1,2}[\/. -]\d{4})\s+(?:[àa]\s*[:=]?\s+)(.+)$/iu);
        if(born&&isoDate(born[1])&&place(born[2])){dates.push(born[1]);places.push(born[2]);}
      }
      if(saleNames.length)putProvider('saleBuyerFullName',saleNames);
      // French ID fronts often print the birthplace with a department code below a tiny label.
      if (!places.length && type === 'identity' && !lines.some(line => /^(?:ADRESSE|DOMICILE)\b/.test(normalize(line)))) places.push(...lines.filter(line => /^[\p{L}][\p{L}\s'’-]{1,100}\s*\((?:\d{2,3}|2[AB]|[A-Z]{2})\)$/u.test(line)));
      const fullNames = labelled(lines, [/^NOM(?:S)?(?: ET|,)? PRENOM(?:S)?\s*[:|=-]?\s*/]);
      const addresses = labelled(lines, [/^(?:ADRESSE(?: COMPLETE)?|DOMICILE)(?:\s*\/\s*ADDRESS)?\s*[:|=-]?\s*/], 4);
      const postcode = labelled(lines, [/^CODE POSTAL\s*[:|=-]?\s*/]).filter(v => /^\d{5}$/.test(v));
      const city = labelled(lines, [/^(?:COMMUNE|VILLE)\s*[:|=-]?\s*/]);
      if (postcode.length === 1 && city.length === 1) {
        const street = labelled(lines, [/^(?:RUE|VOIE|NOM DE LA VOIE)\s*[:|=-]?\s*/]);
        const number = labelled(lines, [/^N[°O](?: DE LA VOIE)?\s*[:|=-]?\s*/]);
        if (street.length === 1) addresses.push([number[0] || '', street[0], postcode[0], city[0]].filter(Boolean).join(' '));
      }
      // Checked MRZ supplies missing values; disagreement remains a conflict to review.
      // A missing surname must not be paired with the following given-name row.
      // A card may print more given names than its optical zone can hold.
      const printedFirst=[...new Set(first.map(personalName).filter((v):v is string=>!!v))];
      const longerFirst=printedFirst.length===1&&optical.length===1&&lettersOnly(printedFirst[0]).startsWith(lettersOnly(optical[0].firstName))&&(lettersOnly(optical[0].firstName).length>=12||normalize(printedFirst[0]).replace(/-/g,' ').startsWith(normalize(optical[0].firstName)+' '));
      const namesFirst = longerFirst ? first : first.concat(optical.map(v => v.firstName));
      const firstComparable=new Set(namesFirst.map(v=>normalize(v).replace(/[^A-Z]/g,'')));
      const namesLast = last.filter(v=>!firstComparable.has(normalize(v).replace(/[^A-Z]/g,''))).concat(optical.map(v => v.lastName));
      const checkedDates=[...new Set(optical.map(v=>v.birthDate))];
      const birthDates=checkedDates.length?checkedDates:dates;
      const lastKey = permitted === 'buyer_identity' ? 'buyerLastName' : 'lastName', firstKey = permitted === 'buyer_identity' ? 'buyerFirstName' : 'firstName';
      if (permitted !== 'holder_identity') {
        put(lastKey, namesLast, personalName); put(firstKey, namesFirst, personalName); put(permitted === 'buyer_identity' ? 'buyerBirthDate' : 'birthDate', birthDates, isoDate);
        if(checkedDates.length===1&&fields[permitted==='buyer_identity'?'buyerBirthDate':'birthDate'])fieldConfidence[permitted==='buyer_identity'?'buyerBirthDate':'birthDate']=99;
        if (permitted === 'buyer_identity') {
          const idConfidence = Math.max(confidence, fieldConfidence.buyerLastName || 0, fieldConfidence.buyerFirstName || 0, fieldConfidence.buyerBirthDate || 0);
          if(type==='identity'&&idConfidence>=65&&fields.buyerLastName&&fields.buyerFirstName){providerFields.buyerPersonType='PHYSIQUE';providerConfidence.buyerPersonType=idConfidence;}
          put('buyerBirthPlace', places, place); put('deliveryAddress', addresses, address); if (fields.deliveryAddress) warnings.push('Adresse de livraison proposée depuis la pièce de l’acquéreur : à confirmer dans le récapitulatif.');
          const opticalSex = [...new Set(optical.map(v => v.sex).filter((v): v is 'M' | 'F' => !!v))];
          const labelledSex = labelled(lines, [/^(?:SEXE|SEX)(?:\s*\/\s*SEX)?\s*[:|=-]?\s*/]);
          if (opticalSex.length === 1) {
            providerFields.buyerSex = opticalSex[0];
            providerConfidence.buyerSex = 99;
          } else {
            putProvider('buyerSex', labelledSex, value => {
              const normalized = normalize(tidy(value));
              return /^(?:M|MASCULIN|H|HOMME)(?:\b|$)/.test(normalized) ? 'M' : /^(?:F|FEMININ|FEMME)(?:\b|$)/.test(normalized) ? 'F' : null;
            });
          }
          const explicitDepartments = labelled(providerLines, [/^DEPARTEMENT DE NAISSANCE\s*[:|=-]\s*/]);
          const placeDepartments = places.map(value => value.match(/\((\d{2,3}|2[AB])\)\s*$/i)?.[1]).filter((value): value is string => !!value);
          putProvider('buyerBirthDepartment', [...explicitDepartments, ...placeDepartments], departmentCode);
          putProvider('buyerBirthCountry',labelled(providerLines,[/^PAYS DE NAISSANCE\s*[:|=-]\s*/]),personalName);
        }
      } else {
        const a = [...new Set(namesLast.map(personalName).filter(Boolean))], b = [...new Set(namesFirst.map(personalName).filter(Boolean))];
        if (a.length === 1 && b.length === 1) put('holderIdentity', [a[0] + ' ' + b[0]]);
        else put('holderIdentity', fullNames, value => tidy(value).length >= 3 ? tidy(value) : null);
        put('holderAddress', addresses, address);
        // These identity facts describe the expressly assigned WW holder only.
        putProvider('lastName',namesLast,personalName);putProvider('firstName',namesFirst,personalName);putProvider('birthDate',birthDates,isoDate);
        putProvider('holderBirthPlace',places,place);
        const opticalHolderSex=[...new Set(optical.map(v=>v.sex).filter((v):v is 'M'|'F'=>!!v))];
        if(opticalHolderSex.length===1){providerFields.holderSex=opticalHolderSex[0];providerConfidence.holderSex=99;}
        else putProvider('holderSex',labelled(lines,[/^(?:SEXE|SEX)(?:\s*\/\s*SEX)?\s*[:|=-]?\s*/]),value=>/^(?:M|MASCULIN|H|HOMME)(?:\b|$)/.test(normalize(value))?'M':/^(?:F|FEMININ|FEMME)(?:\b|$)/.test(normalize(value))?'F':null);
        putProvider('holderBirthDepartment',[...labelled(providerLines,[/^DEPARTEMENT DE NAISSANCE\s*[:|=-]\s*/]),...places.map(value=>value.match(/\((\d{2,3}|2[AB])\)\s*$/i)?.[1]).filter((v):v is string=>!!v)],departmentCode);
        putProvider('holderBirthCountry',labelled(providerLines,[/^PAYS DE NAISSANCE\s*[:|=-]\s*/]),personalName);
      }
    }
  }
  if (type === 'sale' && confidence >= 65) {
    const former = saleFormerOwner(text);
    if (former.identity) {
      put('holderIdentity', [former.identity]);
      putProvider('holderIdentity', [former.identity]);
    }
    if (former.type) putProvider('holderPersonType', [former.type]);
    if (former.siret) putProvider('holderSiret', [former.siret]);
    for (const key of former.conflicts) {
      providerConflicts.push(key);
      providerConfidence[key] = confidence;
      delete providerFields[key];
      if (key === 'holderIdentity') {
        conflicts.push(key);
        fieldConfidence[key] = confidence;
        delete fields[key];
      }
      warnings.push('Informations fournisseur contradictoires pour ' + key + ' : confirmation nécessaire.');
    }
  }
  // Keep already-validated facts that a narrow service schema may omit. These
  // are provenance hints only; they never expand or mutate ordinary form fields.
  for (const key of providerExistingFieldKeys) {
    const keyConfidence = fieldConfidence[key] || confidence;
    if (keyConfidence < 65) continue;
    if (conflicts.includes(key)) {
      delete providerFields[key]; providerConflicts.push(key); providerConfidence[key] = keyConfidence;
    } else if (fields[key] && !providerConflicts.includes(key)) {
      providerFields[key] = fields[key]; providerConfidence[key] = keyConfidence;
    }
  }
  if (!Object.keys(fields).length) warnings.push('Les informations non lisibles restent à compléter ou à confirmer.');
  return result();
}
/** Merge only agreeing candidates from pages/passes; a conflict never silently wins. */
export function mergeDocumentExtractions(parts: DocumentExtraction[]): DocumentExtraction {
  const fields: Record<string, string> = {}, fieldConfidence: Record<string, number> = {};
  const warnings = [...new Set(parts.flatMap(p => p.warnings))];
  const conflicts = new Set(parts.flatMap(p => p.conflicts || []));
  const keys = new Set(parts.flatMap(p => [...Object.keys(p.fields),...(p.conflicts||[])]));
  for (const key of keys) {
    if (conflicts.has(key)) {fieldConfidence[key]=Math.max(0,...parts.map(p=>p.fieldConfidence[key]||0));continue;}
    const candidates = parts.filter(p => !!p.fields[key]);
    const groups = new Map<string, typeof candidates>();
    const spellings = sameLetters(key, [...new Set(candidates.map(p => p.fields[key]))]);
    const spelling = (value: string) => spellings.find(kept => kept === value) ?? spellings.find(kept => lettersOnly(kept) === lettersOnly(value) || (/Address$/.test(key) && lettersOnly(kept).endsWith(lettersOnly(value)))) ?? value;
    for (const p of candidates) { const k = normalize(textKeys.has(key) ? spelling(p.fields[key]) : p.fields[key]).replace(/[,;]/g, ' ').replace(/\s+/g, ' ').trim(); groups.set(k, [...(groups.get(k) || []), p]); }
    if (groups.size !== 1) {fieldConfidence[key]=Math.max(0,...candidates.map(p=>p.fieldConfidence[key]||p.confidence));conflicts.add(key); warnings.push('Informations différentes pour ' + key + ' : confirmation nécessaire.'); continue; }
    const best = candidates.sort((a, b) => (b.fieldConfidence[key] || b.confidence) - (a.fieldConfidence[key] || a.confidence))[0];
    fields[key] = textKeys.has(key) ? spelling(best.fields[key]) : best.fields[key]; fieldConfidence[key] = best.fieldConfidence[key] || best.confidence;
  }
  const providerFields: Record<string, string> = {}, providerConfidence: Record<string, number> = {};
  const providerAllowed = new Set<string>(providerOcrFieldKeys);
  const providerConflicts = new Set(parts.flatMap(part => part.providerConflicts || []).filter(key => providerAllowed.has(key)));
  for (const key of providerOcrFieldKeys) {
    const candidates = parts.filter(part => !!part.providerFields?.[key]);
    if (!candidates.length && !providerConflicts.has(key)) continue;
    providerConfidence[key] = Math.max(0, ...parts.map(part => part.providerConfidence?.[key] || 0));
    if (providerConflicts.has(key)) continue;
    const spellings = sameLetters(key, [...new Set(candidates.map(part => part.providerFields![key]))]);
    const values = new Set(spellings.map(value => normalize(value).trim()));
    if (values.size !== 1) {
      providerConflicts.add(key); warnings.push('Informations fournisseur différentes pour ' + key + ' : confirmation nécessaire.'); continue;
    }
    const best = candidates.sort((a, b) => (b.providerConfidence?.[key] || b.confidence) - (a.providerConfidence?.[key] || a.confidence))[0];
    providerFields[key] = textKeys.has(key) ? spellings[0] : best.providerFields![key]; providerConfidence[key] = best.providerConfidence?.[key] || best.confidence;
  }
  return { fields, fieldConfidence, conflicts: [...conflicts], confidence: parts.length ? Math.round(parts.reduce((sum, p) => sum + p.confidence, 0) / parts.length) : 0, warnings, reviewRequired: true, documentType: parts.find(p => p.documentType !== 'unknown')?.documentType || 'unknown', ...(Object.keys(providerFields).length || providerConflicts.size ? { providerFields, providerConflicts: [...providerConflicts], providerConfidence } : {}) };
}
