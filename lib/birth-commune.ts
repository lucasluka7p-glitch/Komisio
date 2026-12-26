/** Normalisation tolérante d'une commune de naissance saisie par le revendeur.
 * Fonctions purement locales : aucune donnée n'est envoyée à l'extérieur. */
import { frenchBirthDistrict } from './paris-arrondissement';

export const BIRTH_DEPARTMENT_CODE = /^(?:0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])$/i;

export const communeKey = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

function departmentFromPostcode(postcode: string): string | null {
  if (/^97[1-6]\d{2}$/.test(postcode)) return postcode.slice(0, 3);
  if (/^20\d{3}$/.test(postcode)) return Number(postcode) < 20200 ? '2A' : '2B';
  const dept = postcode.slice(0, 2);
  return /^(?:0[1-9]|[1-8]\d|9[0-5])$/.test(dept) ? dept : null;
}

/** Développe St/Ste, uniformise apostrophes et espaces, retire les préfixes « né à ». */
export function normalizeBirthCommuneName(input: string): string {
  let v = input.normalize('NFC').replace(/[\u2018\u2019\u02bc`´]/g, "'").replace(/\s+/g, ' ').trim();
  v = v.replace(/^[\s,;:.\-]+|[\s,;:.]+$/g, '');
  v = v.replace(/^(?:(?:lieu|commune|ville)\s+de\s+naissance|naissance|[àa])\s*[:=]?\s+/i, '');
  v = v.replace(/^n[ée]e?\s*(?:\(e\)\s*)?[àa]\s+/i, '');
  // St / St. / Ste / Ste. en début de mot, suivis d'un espace, d'un tiret ou d'une apostrophe.
  v = v.replace(/(^|[\s\-'])ste\.?(?=$|[\s\-'])/gi, (_m, before: string) => before + 'Sainte');
  v = v.replace(/(^|[\s\-'])st\.?(?=$|[\s\-'])/gi, (_m, before: string) => before + 'Saint');
  // « L Isle » -> « L'Isle »
  if (/^l\s+\p{L}/iu.test(v)) v = v.replace(/^l\s+/i, "L'");
  v = v.replace(/\s*'\s*/g, "'");
  return v.replace(/\s+/g, ' ').trim();
}

export type BirthCommuneInput = { commune: string; department: string | null };

/** Sépare une commune et un indice de département ou de code postal final.
 * « Mulhouse (68) », « Saint-Denis 93 », « Mulhouse 68100 », « Lyon, 69 ».
 * « Lyon 3e », « Paris 12 » restent des arrondissements. */
export function splitBirthCommuneInput(input: string): BirthCommuneInput {
  let raw = input.normalize('NFC').replace(/\s+/g, ' ').trim();
  let department: string | null = null;
  const paren = /^(.*?\p{L}.*?)\s*[([]\s*(?:d[ée]p(?:artement|\.)?\s*)?(\d{2,3}|2[AB]|\d{5})\s*[)\]]\s*$/iu.exec(raw);
  if (paren) {
    const code = paren[2].toUpperCase();
    const dept = code.length === 5 ? departmentFromPostcode(code) : BIRTH_DEPARTMENT_CODE.test(code) ? code : null;
    if (dept) { raw = paren[1]; department = dept; }
  } else if (!frenchBirthDistrict(raw)) {
    const tail = /^(.*?\p{L}.*?)\s*[,\-/]?\s+(\d{2,3}|2[AB]|\d{5})$/iu.exec(raw);
    if (tail) {
      const code = tail[2].toUpperCase();
      const dept = code.length === 5 ? departmentFromPostcode(code) : BIRTH_DEPARTMENT_CODE.test(code) ? code : null;
      if (dept) { raw = tail[1]; department = dept; }
    }
  }
  return { commune: normalizeBirthCommuneName(raw), department };
}

/** Forme canonique : « Commune » ou « Commune (DD) » si un département est indiqué. */
export function canonicalBirthCommuneInput(input: string): BirthCommuneInput & { stored: string } {
  const split = splitBirthCommuneInput(input);
  return { ...split, stored: split.department ? `${split.commune} (${split.department})` : split.commune };
}

export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Proximité orthographique suffisante pour proposer une commune (faute de frappe légère). */
export function closeCommuneName(input: string, candidate: string): boolean {
  const a = communeKey(normalizeBirthCommuneName(input)), b = communeKey(candidate);
  if (!a || !b) return false;
  if (a === b) return true;
  const distance = editDistance(a, b);
  const longest = Math.max(a.length, b.length);
  const limit = longest <= 5 ? 1 : longest <= 9 ? 2 : 3;
  return distance <= limit || (a.length >= 4 && b.startsWith(a));
}

export const BIRTH_COMMUNE_EXAMPLE = 'Nom de la commune + département, ex. Mulhouse (68)';
