import { mrzCheckDigit } from './document-mrz';

const asDigits = (value: string) => value.replace(/[OQD]/g, '0').replace(/[IL]/g, '1').replace(/Z/g, '2').replace(/S/g, '5').replace(/G/g, '6').replace(/B/g, '8');
const asLetters = (value: string) => value.replace(/0/g, 'O').replace(/1/g, 'I').replace(/2/g, 'Z').replace(/5/g, 'S').replace(/6/g, 'G').replace(/8/g, 'B');

// SIV letters forbid I, O, and U. When OCR confuses a digit or forbidden letter
// in a letter slot, enumerate plausible SIV letters and require a unique match
// corroborated by the MRZ check digit.
const sivLetterOptions = (ch: string): string[] => {
  switch (ch) {
    case '0':
    case 'O': return ['D', 'Q'];
    case '1':
    case 'I': return ['L', 'T', 'J'];
    case 'U': return ['V'];
    case '2': return ['Z'];
    case '4': return ['A'];
    case '5': return ['S'];
    case '6': return ['G'];
    case '8': return ['B'];
    default: return /^[A-HJ-NP-TV-Z]$/.test(ch) ? [ch] : [];
  }
};

function resolveCheckedSivPlate(rawPlate: string, rawCheckDigit: string): string | null {
  const expectedCheck = asDigits(rawCheckDigit);
  if (!/^\d$/.test(expectedCheck)) return null;
  const digits = asDigits(rawPlate.slice(2, 5));
  if (!/^\d{3}$/.test(digits)) return null;
  const direct = asLetters(rawPlate.slice(0, 2)) + digits + asLetters(rawPlate.slice(5));
  if (/^[A-HJ-NP-TV-Z]{2}\d{3}[A-HJ-NP-TV-Z]{2}$/.test(direct) && mrzCheckDigit(direct) === expectedCheck) {
    return direct.slice(0, 2) + '-' + direct.slice(2, 5) + '-' + direct.slice(5);
  }
  const slots = [rawPlate[0], rawPlate[1], rawPlate[5], rawPlate[6]].map(sivLetterOptions);
  if (slots.some(opts => opts.length === 0)) return null;
  const totalCombos = slots.reduce((acc, opts) => acc * opts.length, 1);
  if (totalCombos > 32) return null;
  const matches = new Set<string>();
  for (const l0 of slots[0]) {
    for (const l1 of slots[1]) {
      for (const l2 of slots[2]) {
        for (const l3 of slots[3]) {
          const candidate = l0 + l1 + digits + l2 + l3;
          if (mrzCheckDigit(candidate) === expectedCheck) {
            matches.add(l0 + l1 + '-' + digits + '-' + l2 + l3);
          }
        }
      }
    }
  }
  return matches.size === 1 ? [...matches][0] : null;
}

type VehicleZone = { registration?: string; vin?: string; formulaNumber?: string };
/** French registration optical zones. Check digits corroborate the reading;
 * they do not certify document authenticity or the applicant's identity. */
export function registrationOpticalZones(text: string): VehicleZone[] {
  const lines = text.toUpperCase().replace(/[«»]/g, '<<').replace(/[‹›]/g, '<')
    .split(/\r?\n/).map(value => value.replace(/\s/g, ''));
  const vehicles: VehicleZone[] = [];
  for (const [index, line] of lines.entries()) {
    // A word-box boundary can split a line at the plate or VIN. Only join
    // an adjacent fragment when it restores the complete checked structure.
    const fragment = line.match(/CRFRA[A-Z0-9]{0,25}$/)?.[0];
    const next = lines[index + 1] || '';
    const joined = fragment && /^[A-Z0-9]+<{2,}$/.test(next) ? fragment + next : line;
    const match = /CRFRA([A-Z0-9]{7})([A-Z0-9])([A-Z0-9]{17})([A-Z0-9])(?:([A-Z0-9]{6})([A-Z0-9])([A-Z][A-Z0-9]{0,4}<{2,})?|[0-9]{0,6}$)/.exec(joined);
    if (!match) continue;
    // Every position has one alphabet: letters, digits, or a VIN character (never I, O or Q).
    const resolvedPlate = resolveCheckedSivPlate(match[1], match[2]);
    const vin = match[3].replace(/[OQ]/g, '0').replace(/I/g, '1');
    const value: VehicleZone = {};
    if (resolvedPlate) value.registration = resolvedPlate;
    if (mrzCheckDigit(vin) === asDigits(match[4])) value.vin = vin;
    // A damaged end of line is accepted only when every checked block agrees.
    // A cropped date provides no check of its own. Both other blocks must
    // independently pass and no incomplete fragment may borrow a second VIN.
    const both = !!value.registration && !!value.vin && /[A-Z]/.test(vin) && /\d/.test(vin);
    const dateChecked = !!match[5] && mrzCheckDigit(asDigits(match[5])) === asDigits(match[6]);
    const complete = fragment ? both && dateChecked && !!match[7] :
      !!match[7] || (both && (!match[5] || dateChecked));
    if (complete && (value.registration || value.vin)) vehicles.push(value);
  }
  if (!vehicles.length) return [];
  const formulas = new Set<string>();
  for (const line of lines) {
    const match = /(?:^|<)([A-Z0-9]{11})([A-Z0-9])[A-Z0-9]<*$/.exec(line);
    if (!match) continue;
    const formula = asDigits(match[1].slice(0, 4)) + asLetters(match[1].slice(4, 6)) + asDigits(match[1].slice(6));
    if (/^[12]\d{3}[A-Z]{2}\d{5}$/.test(formula) && mrzCheckDigit(formula) === asDigits(match[2])) formulas.add(formula);
  }
  // Never associate a formula with one of several different vehicles in a photo.
  if (formulas.size === 1 && new Set(vehicles.map(value => value.vin || value.registration)).size === 1) {
    for (const value of vehicles) value.formulaNumber = [...formulas][0];
  }
  return vehicles;
}
