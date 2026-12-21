import { mrzCheckDigit } from './document-mrz';

const asDigits = (value: string) => value.replace(/[OQD]/g, '0').replace(/[IL]/g, '1').replace(/Z/g, '2').replace(/S/g, '5').replace(/G/g, '6').replace(/B/g, '8');
const asLetters = (value: string) => value.replace(/0/g, 'O').replace(/1/g, 'I').replace(/2/g, 'Z').replace(/5/g, 'S').replace(/6/g, 'G').replace(/8/g, 'B');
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
    const plate = asLetters(match[1].slice(0, 2)) + asDigits(match[1].slice(2, 5)) + asLetters(match[1].slice(5));
    const vin = match[3].replace(/[OQ]/g, '0').replace(/I/g, '1');
    const value: VehicleZone = {};
    if (/^[A-HJ-NP-TV-Z]{2}\d{3}[A-HJ-NP-TV-Z]{2}$/.test(plate) && mrzCheckDigit(plate) === asDigits(match[2])) value.registration = plate.slice(0, 2) + '-' + plate.slice(2, 5) + '-' + plate.slice(5);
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
