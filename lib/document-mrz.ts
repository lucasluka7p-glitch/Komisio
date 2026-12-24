/** ICAO optical zones are data, not proof of authenticity. Never return ID numbers. */
export type MrzIdentity = { lastName: string; firstName: string; birthDate: string; sex?: 'M' | 'F' };
const weights = [7, 3, 1];
export function mrzCheckDigit(value: string) {
  return String([...value].reduce((sum, char, index) => sum + (char === '<' ? 0 : /\d/.test(char) ? Number(char) : char.charCodeAt(0) - 55) * weights[index % 3], 0) % 10);
}
const checked = (value: string, digit: string) => /^[A-Z0-9<]+$/.test(value) && /^\d$/.test(digit) && mrzCheckDigit(value) === digit;
const numeric = (value: string) => value.replace(/[OQ]/g, '0').replace(/[IL]/g, '1').replace(/Z/g, '2').replace(/S/g, '5').replace(/B/g, '8');
function birthday(value: string): string | null {
  if (!/^\d{6}$/.test(value)) return null;
  const now = new Date(), short = Number(value.slice(0, 2));
  let year = 2000 + short;
  const candidate = (y: number) => String(y) + '-' + value.slice(2, 4) + '-' + value.slice(4);
  if (candidate(year) > now.toISOString().slice(0, 10)) year -= 100;
  const iso = candidate(year), date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso && year >= now.getUTCFullYear() - 120 ? iso : null;
}
function names(value: string): { lastName: string; firstName: string } | null {
  const parts = value.split('<<');
  const clean = (v: string) => v.replace(/</g, ' ').replace(/0/g, 'O').replace(/\s+/g, ' ').trim();
  const lastName = clean(parts.shift() || ''), firstName = clean(parts.join(' '));
  return /^[A-Z][A-Z '-]{0,69}$/.test(lastName) && /^[A-Z][A-Z '-]{0,69}$/.test(firstName) ? { lastName, firstName } : null;
}
/** Engines miscount repeated fillers. Only the length of a filler run changes; check digits still decide. */
function fitLength(line: string | undefined, length: number): string | undefined {
  if (!line || line.length === length) return line;
  const missing = length - line.length;
  if (Math.abs(missing) > 6) return undefined;
  const runs = [...line.matchAll(/<{2,}/g)].filter(run => run[0].length + missing >= 1);
  const run = runs.sort((x, y) => y[0].length - x[0].length)[0];
  if (!run) return undefined;
  return line.slice(0, run.index) + '<'.repeat(run[0].length + missing) + line.slice(run.index + run[0].length);
}
export function mrzIdentities(text: string): MrzIdentity[] {
  const raw = text.toUpperCase().replace(/[«»]/g, '<<').replace(/[‹›]/g, '<').split(/\r?\n/).map(line => line.replace(/\s/g, '')).filter(line => /^[A-Z0-9<]{26,48}$/.test(line) && (line.includes('<') || line.length >= 30));
  const result: MrzIdentity[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!raw[i + 1] || !/^[IAPC][A-Z<][A-Z]{3}/.test(raw[i])) continue;
    const lengths = raw[i].startsWith('P') ? [44] : [30, 36, 44].filter(length => Math.abs(length - raw[i].length) <= 6 && (raw[i].length !== 30 && raw[i].length !== 36 || raw[i].length === length));
    for (const length of lengths) {
    const a = fitLength(raw[i], length), b = fitLength(raw[i + 1], length), c = length === 30 ? fitLength(raw[i + 2], length) : raw[i + 2];
    if (!a || !b) continue;
    let name: ReturnType<typeof names> = null, rawDate = '', rawSex = '', valid = false;
    if (a.length === 30 && b.length === 30 && c?.length === 30) {
      rawDate = numeric(b.slice(0, 6)); rawSex = b[7] || ''; name = names(c);
      valid = checked(a.slice(5, 14), numeric(a[14])) && checked(rawDate, numeric(b[6])) && checked(numeric(b.slice(8, 14)), numeric(b[14])) && checked(a.slice(5) + b.slice(0, 7) + b.slice(8, 15) + b.slice(18, 29), numeric(b[29]));
    } else if (a.length === 44 && b.length === 44) {
      rawDate = numeric(b.slice(13, 19)); rawSex = b[20] || ''; name = names(a.slice(5));
      valid = checked(b.slice(0, 9), numeric(b[9])) && checked(rawDate, numeric(b[19])) && checked(numeric(b.slice(21, 27)), numeric(b[27])) && checked(b.slice(0, 10) + b.slice(13, 20) + b.slice(21, 43), numeric(b[43]));
    } else if (a.length === 36 && b.length === 36 && a.startsWith('IDFRA') && checked(b.slice(0, 12), numeric(b[12]))) {
      rawDate = numeric(b.slice(27, 33)); rawSex = b[34] || ''; name = names(a.slice(5, 30).replace(/<+$/, '') + '<<' + b.slice(13, 27));
      valid = checked(rawDate, numeric(b[33]));
    } else if (a.length === 36 && b.length === 36) {
      rawDate = numeric(b.slice(13, 19)); rawSex = b[20] || ''; name = names(a.slice(5));
      valid = checked(b.slice(0, 9), numeric(b[9])) && checked(rawDate, numeric(b[19])) && checked(numeric(b.slice(21, 27)), numeric(b[27])) && checked(b.slice(0, 10) + b.slice(13, 20) + b.slice(21, 35), numeric(b[35]));
    }
    const birthDate = valid ? birthday(rawDate) : null;
    const sex = rawSex === 'M' || rawSex === 'F' ? rawSex : undefined;
    if (name && birthDate) result.push({ ...name, birthDate, ...(sex ? { sex } : {}) });
    }
  }
  return [...new Map(result.map(value => [JSON.stringify(value), value])).values()];
}
