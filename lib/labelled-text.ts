/** Separate labelled values pasted on one line, keeping the original characters. */
const labels = [
 'nom(?:s)?(?: de (?:famille|naissance))?(?: de l[’\x27 ]?acqu[ée]reur)?',
 'pr[ée]nom(?:s|\\(s\\))?(?: de l[’\x27 ]?acqu[ée]reur)?',
 '(?:date|lieu) de naissance(?: (?:(?:de l[’\x27 ]?|du |de )?(?:ancien|nouveau) (?:propri[ée]taire|titulaire)|de l[’\x27 ]?acqu[ée]reur))?',
 'n[ée](?:e|\\(e\\))? (?:le|[àa])', 'date(?: de naissance)?', 'naissance', 'lieu',
 'adresse(?: (?:compl[èe]te|postale|de livraison|du titulaire|de l[’\x27 ]?acqu[ée]reur))?',
 'domicile', 'livraison', 'code postal', 'commune', 'ville',
 'identit[ée] (?:(?:(?:de l[’\x27 ]?|du )?(?:ancien|nouveau) (?:titulaire|propri[ée]taire))|(?:de l[’\x27 ]?)?acqu[ée]reur|du titulaire)',
 'titulaire', 'acqu[ée]reur', 'acheteur', 'vendeur',
 'plaque(?: d[’\x27 ]?immatriculation)?', 'immatriculation',
 'num[ée]ro (?:de )?(?:vin|s[ée]rie|formule)', 'vin', 'formule',
 'kilom[ée]trage', 'km', 'soci[ée]t[ée]', 'entreprise', 'raison sociale',
];
const source = labels.join('|');
export function splitLabelledText(input:string,looseLabels=true):string {
 const separated=input.normalize('NFC').replace(/\p{Cf}/gu,'').replace(/\r\n?/g,'\n')
  .replace(new RegExp('(^|(?<=[\\s,;|·]))('+source+')[ \\t]*[:=][ \\t]*','gimu'),(_all,_before,label)=>'\n'+label+': ')
;
 if(!looseLabels)return separated.trim();
 return separated.replace(/(^|(?<=[\s,;|·]))(naissance|date de naissance|n[ée](?:e)? le)\s+(?=\d)/gimu,(_all,_before,label)=>'\n'+label+': ')
  .split('\n').map(line=>/^[^:]{0,80}:/.test(line)||/\/\s*\p{L}/u.test(line)?line:line.replace(new RegExp('^([ \\t]*)('+source+')[ \\t]+(?=\\S)','iu'),(_all,_space,label)=>label+': ')).join('\n')
  .replace(/^(nom\s*:\s*[^\n]+?)\s+(pr[ée]noms?)\s+(?=\p{L})/gimu,'$1\n$2: ')
  .trim();
}
export function comparableText(value:string){return value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[’‘]/g,"'").toLowerCase().replace(/\s+/g,' ').trim();}
const MONTH_NAMES = ['janvier','fevrier','mars','avril','mai','juin','juillet','aout','septembre','octobre','novembre','decembre'];
const MONTH_ALIASES: Record<string, number> = (() => {
 const map: Record<string, number> = {};
 MONTH_NAMES.forEach((name, i) => { map[name] = i + 1; });
 Object.assign(map, { janv: 1, jan: 1, fevr: 2, fev: 2, avr: 4, juil: 7, jul: 7, sept: 9, sep: 9, oct: 10, nov: 11, dec: 12 });
 return map;
})();
const MONTH_PATTERN = Object.keys(MONTH_ALIASES).sort((a, b) => b.length - a.length).join('|');
const DATE_PREFIX = /^(?:(?:la\s+)?date\s+de\s+naissance(?:\s+de\s+l'?acquereur)?|naissance|nee?\s*\(e\)\s*le|nee?\s+le|ne\s+le|le)\s*[:=]?\s*/;

/** Retire les préfixes usuels (« né le », « naissance : ») et la ponctuation autour d'une date saisie. */
export function stripDateAffixes(value: string): string {
 let v = comparableText(value).replace(/^[\s,;:.·-]+/, '').replace(/[\s,;.·!?]+$/, '').trim();
 for (let i = 0; i < 2; i++) v = v.replace(DATE_PREFIX, '').trim();
 return v;
}

function isoFromParts(year: string, month: string | number, day: string | number): string | null {
 const iso = year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0'), date = new Date(iso + 'T00:00:00Z');
 return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso && iso >= '1900-01-01' && iso <= new Date().toISOString().slice(0, 10) ? iso : null;
}

/** Lecture tolérante d'une date saisie : JJ/MM/AAAA, JJ-MM-AAAA, JJ.MM.AAAA, JJ MM AAAA,
 * JJMMAAAA, J/M/AAAA, AAAA-MM-JJ, mois en toutes lettres ou abrégé (« 14 juil. 1990 », « 1er mai 1988 »),
 * préfixes « né le » / « naissance : ». Les dates impossibles ou futures restent refusées. */
export function textDate(value: string): string | null {
 const normalized = stripDateAffixes(value);
 let year: string, month: string | number, day: string | number;
 let match = normalized.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/);
 if (match) { [, year, month, day] = match; }
 else {
  match = normalized.match(/^(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*((?:19|20)\d{2})(?!\d)/)
   || normalized.match(/^(\d{1,2})\s+(\d{1,2})\s+((?:19|20)\d{2})(?!\d)/)
   || normalized.match(/^(\d{2})(\d{2})((?:19|20)\d{2})(?!\d)/);
  if (match) { [, day, month, year] = match; }
  else {
   const named = normalized.match(new RegExp('^(\\d{1,2})\\s*(?:er)?\\s+(' + MONTH_PATTERN + ')\\.?\\s+((?:19|20)\\d{2})(?!\\d)'));
   if (!named) return null;
   day = named[1]; month = MONTH_ALIASES[named[2]]; year = named[3];
  }
 }
 return isoFromParts(year, month, day);
}

export type BirthDateProblem = 'format' | 'impossible' | 'future';
/** Pourquoi une date de naissance saisie n'est pas acceptée (null si elle est valide). */
export function birthDateProblem(value: string): BirthDateProblem | null {
 if (textDate(value)) return null;
 const v = stripDateAffixes(value);
 const parts: [string, string, string][] = [];
 let m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
 if (m) parts.push([m[1], m[2], m[3]]);
 m = v.match(/^(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{4})$/) || v.match(/^(\d{1,2})\s+(\d{1,2})\s+(\d{4})$/) || v.match(/^(\d{2})(\d{2})(\d{4})$/);
 if (m) parts.push([m[3], m[2], m[1]]);
 const named = v.match(new RegExp('^(\\d{1,2})\\s*(?:er)?\\s+(' + MONTH_PATTERN + ')\\.?\\s+(\\d{4})$'));
 if (named) parts.push([named[3], String(MONTH_ALIASES[named[2]]), named[1]]);
 if (!parts.length) return 'format';
 for (const [y, mo, d] of parts) {
  const iso = y + '-' + mo.padStart(2, '0') + '-' + d.padStart(2, '0'), date = new Date(iso + 'T00:00:00Z');
  const real = Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso;
  if (real && iso > new Date().toISOString().slice(0, 10)) return 'future';
 }
 return 'impossible';
}

export const BIRTH_DATE_FORMAT_HINT = 'Format attendu : JJ/MM/AAAA, par exemple 14/07/1990 (14.07.1990, 14 07 1990 ou 14 juillet 1990 sont aussi acceptés).';
/** Message de rejet clair dès le 1er rejet d'une date de naissance. */
export function birthDateRejectionHint(value?: string | null): string {
 const problem = value ? birthDateProblem(value) : 'format';
 const why = problem === 'future' ? 'cette date est dans le futur'
  : problem === 'impossible' ? 'cette date n’existe pas dans le calendrier'
  : 'cette date n’a pas été reconnue';
 return `❌ Date de naissance : ${why}. ${BIRTH_DATE_FORMAT_HINT}`;
}

export function datesInText(text: string) {
 const found = [...text.matchAll(/\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[ /.\-]\d{1,2}[ /.\-](?:19|20)\d{2}|\d{1,2}(?:er)?\s+(?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)\s+(?:19|20)\d{2})\b/giu)].map(match => ({ value: textDate(match[0]), start: match.index!, end: match.index! + match[0].length })).filter((item): item is { value: string; start: number; end: number } => !!item.value);
 const values = new Set(found.map(item => item.value)); return values.size === 1 ? found : [];
}
