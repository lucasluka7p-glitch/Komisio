/** COG municipal arrondissement codes for Paris (75101-75120), Lyon (69381-69389), and Marseille (13201-13216). */
export type BirthDistrict = { nom: string; code: string; codeDepartement: string; codesPostaux: string[] };

const DISTRICT_SPECS = [
  { city: 'Paris', max: 20, dept: '75', prefix: '751', regex: /^paris[\s,-]*(0?[1-9]|1\d|20)(?:\s*(?:er|ere|e|eme|ieme))?(?:\s*arr(?:ondissement|t)?)?\.?$/i },
  { city: 'Lyon', max: 9, dept: '69', prefix: '6938', regex: /^lyon[\s,-]*(0?[1-9])(?:\s*(?:er|ere|e|eme|ieme))?(?:\s*arr(?:ondissement|t)?)?\.?$/i },
  { city: 'Marseille', max: 16, dept: '13', prefix: '132', regex: /^marseille[\s,-]*(0?[1-9]|1[0-6])(?:\s*(?:er|ere|e|eme|ieme))?(?:\s*arr(?:ondissement|t)?)?\.?$/i },
] as const;

export function frenchBirthDistrict(input: string): BirthDistrict | null {
  const clean = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*\((?:75|69|13)\)\s*$/i, '')
    .trim();
  for (const spec of DISTRICT_SPECS) {
    const match = spec.regex.exec(clean);
    if (!match) continue;
    const n = Number(match[1]);
    if (!Number.isInteger(n) || n < 1 || n > spec.max) continue;
    const code = spec.prefix.length === 4 ? spec.prefix + String(n) : spec.prefix + String(n).padStart(2, '0');
    return {
      nom: `${spec.city} ${n}${n === 1 ? 'er' : 'e'} Arrondissement`,
      code,
      codeDepartement: spec.dept,
      codesPostaux: [],
    };
  }
  return null;
}

/** COG Paris municipal arrondissement code (75101 through 75120). */
export function parisBirthDistrict(input: string): BirthDistrict | null {
  const district = frenchBirthDistrict(input);
  return district && district.codeDepartement === '75' ? district : null;
}
