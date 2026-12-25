/**
 * Distinction personne physique / personne morale pour l'ancien titulaire (C.1) et le titulaire.
 *
 * Règles :
 * - MORALE si le nom contient un terme d'entreprise / d'établissement (même sans SAS/SARL),
 *   ou si la carte grise porte un signal d'entreprise (SIRET, SIREN, RCS, CEDEX, BP) sans civilité.
 * - PHYSIQUE si une civilité (M., MME, MLLE...) précède le nom, ou si le nom a la forme
 *   d'un nom de personne court (2 mots, ou 3+ mots dont un prénom usuel).
 * - Sinon null : on ne force JAMAIS PHYSIQUE sur un nom de 3 mots ou plus sans civilité ni prénom reconnu
 *   (un nom commercial de 4 mots sans suffixe juridique ne doit pas devenir « Personne physique »).
 */
export type PersonType = 'PHYSIQUE' | 'MORALE';

const normal = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'").toUpperCase().replace(/\s+/g, ' ').trim();

export const CIVILITY_PREFIX = /^(?:M\.?|MR\.?|MME\.?|MLLE\.?|MONSIEUR|MADAME|MADEMOISELLE)\s+/i;

/** Formes juridiques et termes d'entreprise / établissement (mots entiers, sans accents). */
const MORALE_TERMS = [
  'SASU', 'SAS', 'SARL', 'EURL', 'SCI', 'SNC', 'SELARL', 'SELAS', 'SEL', 'SCP', 'SCM', 'SCEA', 'GAEC', 'EARL', 'SA', 'SEM', 'SPL',
  'SOCIETE', 'STE', 'ASSOCIATION', 'ASSO', 'ETS', 'ETABLISSEMENT', 'ETABLISSEMENTS',
  'CAMPING', 'CAMPINGS', 'CLUB', 'CLUBS', 'HOTEL', 'HOTELS', 'RESIDENCE', 'RESIDENCES', 'MAIRIE', 'COMMUNE', 'COMMUNE DE', 'VILLE DE',
  'CABINET', 'AGENCE', 'CENTRE', 'INSTITUT', 'FONDATION', 'SYNDICAT', 'SYNDIC', 'DOMAINE', 'COMPAGNIE', 'CIE', 'ENTREPRISE', 'ENTREPRISES',
  'OFFICE', 'COOPERATIVE', 'COOP', 'MUTUELLE', 'GARAGE', 'CONCESSION', 'CONCESSIONNAIRE', 'LOCATION', 'LOCATIONS', 'LOUEUR',
  'TRANSPORT', 'TRANSPORTS', 'SERVICES', 'SERVICE', 'CONSEIL', 'HOLDING', 'IMMO', 'IMMOBILIER', 'IMMOBILIERE', 'BTP',
  'RESTAURANT', 'BRASSERIE', 'BOULANGERIE', 'PHARMACIE', 'CLINIQUE', 'HOPITAL', 'ECOLE', 'LYCEE', 'COLLEGE', 'UNIVERSITE',
  'GROUPE', 'ATELIER', 'STUDIO', 'MAISON DE', 'AUTO', 'AUTOMOBILE', 'AUTOMOBILES', 'AUTOS', 'MOTORS', 'CAR', 'CARS',
  'LEASING', 'CREDIPAR', 'DIAC', 'RCI', 'ARVAL', 'ALD', 'LEASEPLAN', 'FINANCE', 'MOBILITY', 'RENT', 'FLEET', 'COMMERCE', 'NEGOCE',
  'DISTRIBUTION', 'IMPORT', 'EXPORT', 'AMBULANCE', 'AMBULANCES', 'TAXI', 'TAXIS', 'BANQUE', 'ASSURANCE', 'ASSURANCES',
  'GENDARMERIE', 'PREFECTURE', 'DEPARTEMENT', 'COMMUNAUTE', 'COLLECTIVITE', 'MINISTERE', 'GIE', 'SCOP', 'SCIC',
];

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
const MORALE_NAME_RE = new RegExp('(?:^|[\\s\'’.,&/-])(?:' + MORALE_TERMS.map(escape).join('|') + ')(?=$|[\\s\'’.,&/-])');

/** Signaux d'entreprise imprimés sur la carte grise (tampon commercial, adresse CEDEX...). */
const DOCUMENT_MORALE_SIGNAL_RE = /\b(?:SIRET|SIREN|RCS)\b|\b\d{3}\s?\d{3}\s?\d{3}\s?\d{5}\b|\bCEDEX\b|\bB\.?\s?P\.?\s?\d{1,6}\b|\bBOITE POSTALE\b/;

/** Prénoms usuels (France) utilisés uniquement pour reconnaître un nom de personne de 3 mots ou plus. */
const FIRST_NAMES = new Set((
  'JEAN PIERRE MICHEL ANDRE PHILIPPE RENE LOUIS ALAIN JACQUES BERNARD MARCEL DANIEL ROGER ROBERT PAUL CLAUDE YVES PATRICK GERARD '
  + 'CHRISTIAN DANIEL JOSEPH HENRI GEORGES FRANCOIS MARC ERIC NICOLAS LAURENT STEPHANE THIERRY PASCAL OLIVIER DAVID FREDERIC CHRISTOPHE '
  + 'SEBASTIEN JULIEN ALEXANDRE ANTOINE MAXIME THOMAS ROMAIN KEVIN VINCENT GUILLAUME MATHIEU JEREMY JEROME CEDRIC FABRICE BRUNO DIDIER '
  + 'SERGE JOEL GILLES DOMINIQUE HERVE LUC LUCAS HUGO LEO GABRIEL RAPHAEL ARTHUR LOUIS ADAM JULES LOUIS MAEL ETHAN NOLAN TOM TIM '
  + 'MARIE NATHALIE ISABELLE SYLVIE CATHERINE FRANCOISE MONIQUE MARTINE CHRISTINE VALERIE SANDRINE VERONIQUE STEPHANIE CELINE '
  + 'SOPHIE JULIE LAURA CAMILLE EMMA LEA CHLOE MANON SARAH SARAH OCEANE PAULINE MARION AURELIE AUDREY ELISA ELISA LUCIE LOUISE '
  + 'JEANNE ANNE ANNA LAETITIA CAROLINE VIRGINIE DELPHINE SEVERINE CORINNE PASCALE BRIGITTE CHANTAL DANIELE JACQUELINE SIMONE '
  + 'MADELEINE HELENE NICOLE ANNIE JOSIANE ODILE COLETTE CLAIRE EVA INES JADE LINA ROSE ALICE AMBRE JULIETTE MATHILDE '
  + 'MOHAMED MOHAMMED MEHMED AHMED ALI KARIM YASSINE YANIS RAYAN AMINE BILAL MEHDI SAMIR RACHID SAID HAMID NABIL SOFIANE '
  + 'FATIMA FATMA AICHA KHADIJA SAMIRA NADIA SORAYA LEILA YASMINE SARAH MYRIAM NORA INES AMEL AMIRA '
  + 'MAMADOU IBRAHIMA MOUSSA OUSMANE ABDOU SEKOU FATOUMATA AWA AMINATA MARIAMA '
  + 'JOAO MANUEL JOSE ANTONIO PEDRO MIGUEL CARLOS JUAN LUIS MARIA ANA '
  + 'VICTOR HUGO LEO NOAH ETHAN GABIN SACHA AARON ADAM TIAGO ENZO MATHIS NATHAN THEO TOM LENNY MAEL '
  + 'EMMA JADE LOUISE ALICE CHLOE LINA MIA ROSE ANNA AGATHE ROMANE'
).split(/\s+/));

export function hasMoraleNameSignal(name: string): boolean {
  return MORALE_NAME_RE.test(normal(name));
}

export function hasCivility(name: string): boolean {
  return CIVILITY_PREFIX.test(name.trim());
}

export function hasDocumentMoraleSignal(documentText: string | undefined | null): boolean {
  if (!documentText) return false;
  return DOCUMENT_MORALE_SIGNAL_RE.test(normal(documentText));
}

function looksLikePersonName(name: string): boolean {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 5) return false;
  if (!words.every(w => /^[\p{L}][\p{L}'’-]*$/u.test(w))) return false;
  if (words.length === 2) return true;
  // 3 mots ou plus : seulement si un prénom usuel est présent et qu'aucun mot n'est une initiale isolée.
  const upper = words.map(normal);
  if (upper.some(w => w.replace(/[.'’-]/g, '').length <= 1)) return false;
  return upper.some(w => FIRST_NAMES.has(w));
}

/**
 * Classe un nom de titulaire. `documentText` (texte brut de la carte grise) permet d'utiliser
 * les signaux tampon SIRET / SIREN / RCS / CEDEX / BP.
 */
export function classifyPersonType(
  name: string | undefined | null,
  options: { siret?: string | null; documentText?: string | null; civilityFound?: boolean } = {},
): PersonType | null {
  if (options.siret?.trim()) return 'MORALE';
  const clean = (name || '').trim();
  if (!clean) return null;
  const civility = !!options.civilityFound || hasCivility(clean);
  const bare = clean.replace(CIVILITY_PREFIX, '').trim();
  if (hasMoraleNameSignal(bare)) return 'MORALE';
  if (civility) return 'PHYSIQUE';
  if (hasDocumentMoraleSignal(options.documentText)) return 'MORALE';
  if (/\d|[&/]/.test(bare)) return null;
  if (looksLikePersonName(bare)) return 'PHYSIQUE';
  return null;
}
