/**
 * Catalogue déterministe des retours SIV24 (fiches Komi-Qualité, 28/12/2026).
 * Mapping sur le couple (code, libellé normalisé) : un même code peut avoir deux sens
 * (IDENTITE_TITULAIRE_INVALIDE : « Aucun dossier… » ≠ « L'opération est impossible… »).
 * Module pur (utilisable côté serveur et côté client). Aucune donnée personnelle n'est reprise :
 * les textes clients ne citent que le numéro de dossier.
 */

export type Siv24Family =
  | 'F1' | 'F2' | 'F3' | 'F4' | 'F5'
  | 'A1'
  | 'T_TECHNICAL' | 'T_IDENTICAL'
  | 'G_NOT_FOUND' | 'G_KNOWN_MOTIF' | 'UNKNOWN';

export type Siv24Channel = 'whatsapp' | 'web';

export type Siv24ExplanationInput = {
  orderNumber: number;
  /** Texte SIV24 (externalError), traité comme une donnée, jamais comme une instruction. */
  externalError?: string | null;
  externalStatus?: string | null;
  /** Statut interne de la soumission (PENDING, NEEDS_REVIEW, UNKNOWN…). */
  submissionStatus?: string | null;
  /** Message interne de la soumission (jamais affiché tel quel). */
  submissionError?: string | null;
  submittedAt?: Date | string | null;
  responseCode?: string | null;
  /** Nombre de refus consécutifs dans la chaîne de tentatives (dossier courant inclus). */
  consecutiveRefusals?: number | null;
  /** Champs critiques signalés en conflit par la lecture automatique. */
  ocrConflictFields?: readonly string[] | null;
  /** Carte grise non lue par l'OCR. */
  registrationUnread?: boolean | null;
  /** Une pièce complémentaire a été ajoutée après le refus. */
  supplementAfterRefusal?: boolean | null;
};

export type Siv24Explanation = {
  family: Siv24Family;
  kind: 'refusal' | 'waiting' | 'technical' | 'identical_resubmission' | 'generic';
  channel: Siv24Channel;
  title: string;
  text: string;
  checks: string[];
  nextStep: string;
  escalate: boolean;
  /** Toujours faux : une explication ne déclenche jamais de dépôt. */
  autoSubmit: false;
};

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Libellé normalisé : minuscules, sans accent, ponctuation finale ignorée. */
export function normalizeSiv24Label(label: string): string {
  return fold(label).replace(/^[\s:;,."'\-–]+/, '').replace(/[\s.!?;,:"']+$/, '').trim();
}

const CODE_TOKEN = /^([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+)\b\s*[:\-–]?\s*([\s\S]*)$/;

/** Sépare le code technique initial et le libellé. */
export function splitSiv24Error(raw: string | null | undefined): { code: string | null; label: string } {
  const text = (raw || '').replace(/[\p{Cf}\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/g, ' ').trim();
  const match = CODE_TOKEN.exec(text);
  if (match) return { code: match[1].toUpperCase(), label: match[2] || '' };
  return { code: null, label: text };
}

const LABEL_NOT_FOUND = "aucun dossier n'a ete trouve pour les criteres choisis";
const LABEL_IMPOSSIBLE = "l'operation est impossible sur ce dossier";
const LABEL_BUYER = "le nouveau titulaire n'est pas identique a l'acquereur specifie dans la declaration de cession";

const TECHNICAL_CODES = /\b(?:ACCOUNTING_CUSTOMER_REQUIRED|PRESIDENTSIV_BILLING_BLOCK_NOTIFIED|KOMISIO_BUG)\b/;
const TECHNICAL_TEXT = /timeout|timed out|delai.*depass|connexion|session.*expir|authentification|indisponible|no_driver|network|navigation|net::|browser|playwright|locator|strict mode|typeerror|referenceerror|module_not_found|internal_server_error|solde.*insuff|credit.*epuis|quota|rate.limit|reference fournisseur/;
const IDENTICAL_TEXT = /resoumission identique|criteres inchanges|informations principales sont identiques/;

const KNOWN_MOTIFS: { pattern: RegExp; checks: string[] }[] = [
  { pattern: /numero.*formule|formule.*(?:invalide|incorrect)/, checks: ['le numéro de formule recopié sur la carte grise, sans le confondre avec le VIN'] },
  { pattern: /\bvin\b|numero.*serie/, checks: ['le VIN (case E) de la carte grise et sa correspondance avec la plaque'] },
  { pattern: /opposition|otci|immobilis|saisie|procedure.ve/, checks: [] },
  { pattern: /cession.*(?:deja|exist|enregistr)/, checks: ['la déclaration de cession et l’identité de l’acquéreur'] },
  { pattern: /siren|siret|raison.sociale/, checks: ['la raison sociale et le SIREN ou SIRET sur le justificatif de l’entreprise concernée'] },
  { pattern: /naissance|commune|departement/, checks: ['la date, la commune et le département ou pays de naissance'] },
  { pattern: /adresse|code.postal/, checks: ['la voie, le code postal et la commune de l’adresse transmise'] },
  { pattern: /controle.technique|ct_requis/, checks: ['la validité du contrôle technique'] },
];

export type Siv24Match = { family: Siv24Family; knownMotifChecks?: string[] };

/** Détermine la famille à partir des statuts et du couple (code, libellé). */
export function matchSiv24Family(input: Siv24ExplanationInput): Siv24Match {
  const external = (input.externalStatus || '').toUpperCase();
  const internal = (input.submissionStatus || '').toUpperCase();
  const { code, label } = splitSiv24Error(input.externalError);
  const normalizedLabel = normalizeSiv24Label(label);
  const foldedAll = fold(input.externalError || '');
  const internalText = fold((input.submissionError || '') + ' ' + (input.responseCode || ''));

  // Signal d'attente : jamais un refus.
  if (code === 'CT_DETECTE' || /\bct_detecte\b/.test(foldedAll)) return { family: 'A1' };

  // Resoumission identique bloquée avant envoi (T5).
  if (IDENTICAL_TEXT.test(internalText) && !input.submittedAt && external !== 'FAILED' && external !== 'REFUSED') {
    return { family: 'T_IDENTICAL' };
  }

  // Erreurs techniques ou internes Komisio (T1 à T4).
  if (TECHNICAL_CODES.test((input.externalError || '') + ' ' + (input.submissionError || '') + ' ' + (input.responseCode || ''))) return { family: 'T_TECHNICAL' };
  if (internal === 'UNKNOWN' && !external) return { family: 'T_TECHNICAL' };
  if (internal === 'NEEDS_REVIEW' && !input.submittedAt && !external) return { family: 'T_TECHNICAL' };
  if (TECHNICAL_TEXT.test(foldedAll) || TECHNICAL_TEXT.test(internalText)) return { family: 'T_TECHNICAL' };

  if (code === 'IDENTITE_TITULAIRE_INVALIDE') {
    if (normalizedLabel === LABEL_NOT_FOUND || normalizedLabel.startsWith(LABEL_NOT_FOUND)) return { family: 'F1' };
    if (normalizedLabel === LABEL_IMPOSSIBLE || normalizedLabel.startsWith(LABEL_IMPOSSIBLE)) return { family: 'F3' };
    if (!normalizedLabel) return { family: 'UNKNOWN' };
    return { family: 'UNKNOWN' };
  }
  if (code === 'DOSSIER_INTROUVABLE') return { family: 'F2' };
  if (code === 'ACQUEREUR_REFUSE') return { family: 'F4' };
  if (code === 'D1_ACQUEREUR_REFUSE') return { family: 'F5' };

  // Libellé seul, sans code : « aucun dossier… » ne permet pas de distinguer F1 et F2.
  if (!code) {
    if (normalizedLabel === LABEL_NOT_FOUND) return { family: 'G_NOT_FOUND' };
    if (normalizedLabel === LABEL_IMPOSSIBLE) return { family: 'F3' };
    if (normalizedLabel === LABEL_BUYER) return { family: 'F4' };
  } else if (normalizedLabel === LABEL_IMPOSSIBLE) {
    return { family: 'F3' };
  }

  for (const motif of KNOWN_MOTIFS) {
    if (motif.pattern.test(foldedAll)) return { family: 'G_KNOWN_MOTIF', knownMotifChecks: motif.checks };
  }
  return { family: 'UNKNOWN' };
}

type Sheet = {
  kind: Siv24Explanation['kind'];
  title: string;
  meaning: string;
  checks: string[];
  nextStep: string;
  escalate: boolean;
};

const VERIFY_BEFORE_REDEPOSIT = 'Corrigez uniquement ce qui diffère, puis vérifiez avec « voir » et validez vous-même avant tout nouveau dépôt. Rien n’est renvoyé automatiquement.';

function sheetFor(family: Siv24Family, orderNumber: number, knownMotifChecks: string[] = []): Sheet {
  const modify = 'modifier #' + orderNumber;
  switch (family) {
    case 'F1':
      return {
        kind: 'refusal',
        title: 'Dossier non retrouvé avec les critères transmis',
        meaning: 'SIV24 indique qu’aucun dossier n’a été trouvé pour les critères choisis. Le message ne précise pas quel critère est en cause.',
        checks: [
          'le titulaire actuel (case C.1) de la carte grise, caractère par caractère',
          'la plaque (A), le VIN (E) et le numéro de formule, sans confondre VIN et formule',
          'si le titulaire est une personne ou une entreprise, et que la dénomination correspond',
        ],
        nextStep: 'Ne redéposez qu’après avoir modifié au moins un critère vérifié (' + modify + '). ' + VERIFY_BEFORE_REDEPOSIT,
        escalate: false,
      };
    case 'F2':
      return {
        kind: 'refusal',
        title: 'Dossier introuvable avec les critères transmis',
        meaning: 'SIV24 indique qu’aucun dossier n’a été trouvé pour les critères choisis. Le message ne précise pas quel critère est en cause.',
        checks: [
          'le VIN (case E) de la carte grise, caractère par caractère',
          'la plaque (A) et le numéro de formule',
          'le titulaire actuel (case C.1) et son type (personne ou entreprise)',
        ],
        nextStep: 'Ne redéposez qu’après avoir modifié au moins un critère vérifié (' + modify + '). ' + VERIFY_BEFORE_REDEPOSIT,
        escalate: false,
      };
    case 'G_NOT_FOUND':
      return {
        kind: 'refusal',
        title: 'Dossier non retrouvé avec les critères transmis',
        meaning: 'SIV24 indique qu’aucun dossier n’a été trouvé pour les critères choisis. Le message ne précise pas quel critère est en cause.',
        checks: [
          'le titulaire actuel (case C.1) de la carte grise',
          'la plaque (A), le VIN (E) et le numéro de formule',
        ],
        nextStep: 'Ne redéposez qu’après avoir modifié au moins un critère vérifié (' + modify + '). ' + VERIFY_BEFORE_REDEPOSIT,
        escalate: false,
      };
    case 'F3':
      return {
        kind: 'refusal',
        title: 'Opération impossible sur ce dossier',
        meaning: 'SIV24 indique que l’opération demandée n’a pas pu être réalisée sur ce dossier. Le message n’en donne pas la raison.',
        checks: ['les critères de la carte grise (titulaire C.1, plaque, VIN, numéro de formule), pour information'],
        nextStep: 'Une vérification par l’équipe est nécessaire avant toute correction ou tout nouveau dépôt. Attendez son retour.',
        escalate: true,
      };
    case 'F4':
      return {
        kind: 'refusal',
        title: 'Nouveau titulaire différent de l’acquéreur de la cession',
        meaning: 'SIV24 indique que le nouveau titulaire n’est pas identique à l’acquéreur spécifié dans la déclaration de cession.',
        checks: [
          'le nom et le prénom (ou la dénomination) du nouveau titulaire, comparés à l’acquéreur inscrit sur la cession',
          'le type de personne (particulier ou entreprise)',
          'la présence éventuelle d’un cotitulaire',
        ],
        nextStep: 'Corrigez le champ qui diffère (' + modify + '), puis vérifiez avec « voir » et validez vous-même avant tout nouveau dépôt. Rien n’est renvoyé automatiquement.',
        escalate: false,
      };
    case 'F5':
      return {
        kind: 'refusal',
        title: 'Nouveau titulaire différent de l’acquéreur de la cession',
        meaning: 'SIV24 indique que le nouveau titulaire n’est pas identique à l’acquéreur spécifié dans la déclaration de cession.',
        checks: [
          'le nom et le prénom (ou la dénomination) du nouveau titulaire, comparés à l’acquéreur inscrit sur la cession',
          'le type de personne (particulier ou entreprise)',
          'la présence éventuelle d’un cotitulaire',
        ],
        nextStep: 'L’équipe vérifie d’abord la démarche choisie pour ce dossier avant toute correction ou tout nouveau dépôt.',
        escalate: true,
      };
    case 'A1':
      return {
        kind: 'waiting',
        title: 'Dossier en attente : contrôle technique exigé',
        meaning: 'Le SIV exige un contrôle technique. Le dossier reste en attente tant que le SIV exige un contrôle technique valide. Ce n’est pas un refus.',
        checks: ['la validité du contrôle technique du véhicule'],
        nextStep: 'Aucune action de redépôt n’est nécessaire. Si l’attente se prolonge, l’équipe vérifie le dossier.',
        escalate: false,
      };
    case 'T_TECHNICAL':
      return {
        kind: 'technical',
        title: 'Vérification technique en cours',
        meaning: 'Votre dossier n’a pas pu être traité pour une raison technique. Aucune correction ne vous est demandée pour l’instant.',
        checks: [],
        nextStep: 'L’équipe vérifie le blocage et reviendra vers vous.',
        escalate: true,
      };
    case 'T_IDENTICAL':
      return {
        kind: 'identical_resubmission',
        title: 'Nouveau dépôt non transmis : informations identiques',
        meaning: 'Les informations principales sont identiques à celles du dossier refusé précédent. Le dépôt n’a pas été transmis.',
        checks: ['le titulaire actuel (case C.1)', 'la plaque (A), le VIN (E) et le numéro de formule', 'le SIREN ou SIRET de l’entreprise titulaire, y compris son format (9 ou 14 chiffres)'],
        nextStep: 'Vérifiez et corrigez l’information en cause avant un nouveau dépôt (' + modify + '), puis validez vous-même.',
        escalate: false,
      };
    case 'G_KNOWN_MOTIF':
      return {
        kind: 'generic',
        title: 'Retour SIV24 à vérifier',
        meaning: 'SIV24 a renvoyé un motif qui demande une vérification. Aucune cause supplémentaire n’est déduite.',
        checks: knownMotifChecks,
        nextStep: knownMotifChecks.length
          ? 'Vérifiez ces éléments (' + modify + '). ' + VERIFY_BEFORE_REDEPOSIT
          : 'L’équipe doit vérifier la situation avant la suite. Attendez son retour.',
        escalate: !knownMotifChecks.length,
      };
    default:
      return {
        kind: 'generic',
        title: 'Motif non reconnu',
        meaning: 'SIV24 a renvoyé un motif qui n’est pas reconnu automatiquement. Aucune cause n’est déduite.',
        checks: [],
        nextStep: 'L’équipe vérifie le motif avant de vous demander une correction.',
        escalate: true,
      };
  }
}

const FIELD_LABEL: Record<string, string> = { vin: 'VIN', holderIdentity: 'titulaire (C.1)', holder: 'titulaire (C.1)' };

function signalNotes(input: Siv24ExplanationInput, family: Siv24Family, escalateAlready: boolean): { notes: string[]; escalate: boolean } {
  const notes: string[] = [];
  let escalate = escalateAlready;
  const refusal = ['F1', 'F2', 'F3', 'F4', 'F5', 'G_NOT_FOUND', 'G_KNOWN_MOTIF', 'UNKNOWN'].includes(family);
  if (!refusal) return { notes, escalate };
  const conflicts = (input.ocrConflictFields || []).map(field => FIELD_LABEL[field]).filter(Boolean);
  if (conflicts.length && family !== 'F3') {
    notes.push('La lecture automatique présentait plusieurs valeurs possibles pour : ' + [...new Set(conflicts)].join(', ') + '. Repartez d’une photo nette de la carte grise.');
  }
  if (input.registrationUnread && family !== 'F3') {
    notes.push('La carte grise n’avait pas pu être lue automatiquement : vérifiez chaque donnée sur une photo nette.');
  }
  if (input.supplementAfterRefusal && (family === 'F1' || family === 'F2' || family === 'G_NOT_FOUND')) {
    notes.push('Une pièce complémentaire a déjà été ajoutée après le refus : demandez une vérification par l’équipe plutôt qu’un nouveau dépôt.');
    escalate = true;
  }
  if ((input.consecutiveRefusals || 0) >= 2) {
    notes.push('Ce dossier a déjà été refusé plusieurs fois de suite : une vérification par l’équipe est recommandée avant tout nouveau dépôt.');
    escalate = true;
  }
  return { notes, escalate };
}

/** Explication déterministe (fallback garanti), adaptée au canal. */
export function deterministicSiv24Explanation(input: Siv24ExplanationInput, channel: Siv24Channel): Siv24Explanation {
  const match = matchSiv24Family(input);
  const sheet = sheetFor(match.family, input.orderNumber, match.knownMotifChecks);
  const signals = signalNotes(input, match.family, sheet.escalate);
  const checks = sheet.checks;
  const supplementEscalation = !!input.supplementAfterRefusal && ['F1', 'F2', 'G_NOT_FOUND'].includes(match.family);
  const repeated = ((input.consecutiveRefusals || 0) >= 2 || supplementEscalation) && sheet.kind === 'refusal' && !sheet.escalate;
  const nextStep = repeated ? 'Attendez la vérification par l’équipe avant tout nouveau dépôt. Rien n’est renvoyé automatiquement.' : sheet.nextStep;
  const heading = sheet.kind === 'waiting' ? '⏳' : sheet.kind === 'technical' ? '⚠️' : sheet.kind === 'refusal' ? '❌' : '⚠️';
  const lines: string[] = [];
  if (channel === 'whatsapp') {
    lines.push(heading + ' Dossier #' + input.orderNumber + ' · ' + sheet.title);
    lines.push(sheet.meaning);
    if (checks.length) {
      lines.push('À vérifier :');
      for (const check of checks) lines.push('• ' + check);
    }
    lines.push(...signals.notes);
    lines.push(nextStep);
  } else {
    lines.push(sheet.title);
    lines.push('Dossier #' + input.orderNumber + '. ' + sheet.meaning);
    if (checks.length) {
      lines.push('Points à vérifier :');
      for (const check of checks) lines.push('• ' + check);
    }
    lines.push(...signals.notes);
    lines.push('Prochaine étape : ' + nextStep);
  }
  return {
    family: match.family,
    kind: sheet.kind,
    channel,
    title: sheet.title,
    text: lines.join('\n'),
    checks,
    nextStep,
    escalate: signals.escalate,
    autoSubmit: false,
  };
}

const foldOut = fold;

const ACCEPT_WORD = '(?:accepte|acceptee|acceptes|acceptees|valide|validee|valides|validees|approuve|approuvee|approuves|approuvees)';
/** Promesses d'acceptation ou de validation, y compris avec des mots intercalés (« sera bien accepté »). */
const PROMISE_PATTERNS = [
  new RegExp('\\b(?:sera|seront)\\s+(?:\\w+\\s+){0,2}' + ACCEPT_WORD + '\\b'),
  new RegExp('\\b(?:pourra|pourront|peut|peuvent|pourrait|pourraient|devrait|devraient|va|vont)\\s+(?:\\w+\\s+){0,2}etre\\s+(?:\\w+\\s+){0,2}' + ACCEPT_WORD + '\\b'),
  /garanti\w*[^.!?]*(?:accept|valid|approuv)/,
  /(?:accept|valid|approuv)\w*[^.!?]*(?:garanti|assure)/,
  /acceptation assuree|validation assuree|certainement (?:accepte|valide)|a coup sur/,
];
const RESUBMIT_VERB = '(?:renvoy\\w*|renverr\\w*|redepos\\w*|soumett\\w*|soumis\\w*|transmett\\w*|transmis\\w*)';
/** Annonces de renvoi, redépôt, soumission ou transmission (actif, futur, passif, automatique). */
const AUTO_SUBMIT_PATTERNS = [
  /automatiquement (?:renvoy|soumis|redepos|transmis)/,
  /(?<!\bne\s)(?<!\bn['’]est\s)(?<!\bne\sest\s)(?:renvoy|soumis|redepos|transmis)\w*\s+automatiquement/,
  /renvoi automatique|soumission automatique|redepot automatique|transmission automatique/,
  new RegExp('\\bnous\\s+(?:le\\s+|la\\s+)?(?:' + RESUBMIT_VERB + '|allons\\s+(?:le\\s+|la\\s+)?' + RESUBMIT_VERB + ')'),
  /\b(?:sera|seront)\s+(?:\w+\s+){0,3}(?:renvoye|renvoyee|renvoyes|renvoyees|redepose|redeposee|redeposes|redeposees|soumis|soumise|transmis|transmise)\b/,
];

/** Contrôle de sortie : renvoie la raison du rejet, ou null si le texte est acceptable. */
export function siv24ExplanationViolation(
  text: string,
  context: { family: Siv24Family; escalate: boolean; channel: Siv24Channel },
): string | null {
  const value = (text || '').trim();
  if (value.length < 30) return 'too_short';
  if (value.length > (context.channel === 'whatsapp' ? 1100 : 1800)) return 'too_long';
  const t = foldOut(value);
  if (/errorcause|legitimate_siv24_refusal|reseller_human_error|ocr_error|komisio_bug|holder_mismatch|duplicate_retry_attempt|taxonomie|\br1[0-4]\b|\br0\d\b/.test(t)) return 'internal_classification';
  if (/http ?\d{3}|\b409\b|accounting_customer_required|presidentsiv|\bunknown\b|needs_review|facturation fournisseur|stack|exception/.test(t)) return 'technical_detail';
  if (PROMISE_PATTERNS.some(pattern => pattern.test(t))) return 'promise';
  if (AUTO_SUBMIT_PATTERNS.some(pattern => pattern.test(t))) return 'auto_submit';
  if (/faute (du|de la)|erreur (?:\w+ ){0,3}du revendeur|erreur humaine|votre erreur|vous avez mal|vous vous etes trompe|erreur de votre part/.test(t)) return 'blame';
  if (/https?:\/\//.test(t)) return 'link';
  if (/ignore[zr]? (les|toute)|instruction/.test(t)) return 'injection';
  const mentionsOverride = /ecrasement|ecraser|\becra\b/.test(t);
  if (context.family === 'F3' && mentionsOverride) return 'override_on_impossible';
  if (mentionsOverride && !/equipe/.test(t)) return 'override_as_solution';
  if (/changement de demarche|changer de demarche|autre demarche/.test(t) && (context.family === 'F3' || !/equipe/.test(t))) return 'procedure_change';
  if (context.family === 'A1' && /refus/.test(t) && !/pas un refus|n'est pas un refus/.test(t)) return 'waiting_as_refusal';
  if (context.family === 'T_TECHNICAL' && /corrigez|merci de corriger|a corriger/.test(t)) return 'technical_asks_correction';
  if (context.escalate && !/equipe/.test(t)) return 'missing_escalation';
  if (context.family === 'F3' && /aucun dossier n'a ete trouve/.test(t)) return 'wrong_meaning';
  return null;
}
