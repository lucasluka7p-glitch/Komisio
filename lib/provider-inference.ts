import { frenchBirthDistrict } from './paris-arrondissement';
/** Suggestions from explicit dossier facts. Never derive civilité from a name,
 * birthplace from delivery, or a future co-owner choice from an old certificate. */
const plainName = (value: string) => /^[\p{L}][\p{L}\s'’-]{0,100}$/u.test(value.trim());
const normal = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g,"'").toUpperCase().trim();
const countryCodes = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
let countries: Map<string,string> | undefined;
export function explicitCountry(value: string): string | null {
  if (!countries) {
    countries = new Map();
    const fr = new Intl.DisplayNames(['fr'], {type:'region'}), en = new Intl.DisplayNames(['en'], {type:'region'});
    // French overseas regions must not be turned into foreign birth countries.
    const frenchTerritories=new Set(['BL','GF','GP','MF','MQ','NC','PF','PM','RE','TF','WF','YT']);
    for (const code of countryCodes.filter(code=>!frenchTerritories.has(code))) {
      const label = fr.of(code)!;
      for (const alias of [code,label,...(code==='GE'?[]:[en.of(code)!])]) countries.set(normal(alias),label);
    }
    for (const alias of ['FRA','FRANCE METROPOLITAINE']) countries.set(alias,'France');
    countries.set('MAR','Maroc');
  }
  return countries.get(normal(value)) || null;
}
export function splitBirthCountry(value: string) {
  const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(value.trim());
  const country = match && explicitCountry(match[2]);
  return match && country && plainName(match[1]) ? {commune:match[1].trim(),country} : null;
}
export function splitPostalTown(value: string) {
  const match = /^(\d{5})\s+([\p{L}\p{M}][\p{L}\p{M}\s'’.-]+)$|^([\p{L}\p{M}][\p{L}\p{M}\s'’.-]+?)\s+(\d{5})$/u.exec(value.trim());
  if (!match) return null;
  const ville = (match[2] || match[3]).trim();
  if (/\b(?:CEDEX|BP|CS)\b/i.test(ville)) return null;
  return {ville:ville.toUpperCase(),codePostal:match[1] || match[4]};
}
function inferHolderPersonType(identity: string, siret?: string): 'PHYSIQUE' | 'MORALE' | null {
  if (siret?.trim()) return 'MORALE';
  const clean = identity.trim();
  if (!clean) return null;
  const upper = normal(clean);
  if (/\b(?:SASU|SAS|SARL|EURL|SCI|SNC|SELARL|SOCIETE|ASSOCIATION|ETS|ETABLISSEMENTS)\b/.test(upper)) return 'MORALE';
  if (/^(?:M\.?|MR\.?|MME\.?|MLLE\.?|MONSIEUR|MADAME)\s+/i.test(clean)) return 'PHYSIQUE';
  if (/\d|[&/]/.test(clean) || /\b(?:SASU|SAS|SARL|EURL|SA|SCI|SNC|SELARL|SOCIETE|ASSOCIATION|ETS|ETABLISSEMENTS|GARAGE|AUTO|AUTOMOBILES|AUTOS|MOTORS|CAR|CARS|LOCATION|LEASING|CREDIPAR|DIAC|RCI|ARVAL|ALD|LEASEPLAN|FINANCE|GROUPE|HOLDING|TRANSPORT|TRANSPORTS|SERVICES|MOBILITY|RENT|FLEET|COMMERCE|NEGOCE|DISTRIBUTION|AGENCE|CABINET|COMPAGNIE|ENTREPRISE|IMPORT|EXPORT)\b/.test(upper)) return null;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words.length <= 5 && words.every(w => /^[\p{L}][\p{L}'’-]*$/u.test(w))) return 'PHYSIQUE';
  return null;
}
export function suggestProviderValues(values: Record<string,string>, contract: string): string[] {
  const issues: string[] = [];
  const typeKey = ['CTVO_SIV_PRO','ECRA'].includes(contract)?'nouveauType':['WW','IMMAT_NEUF'].includes(contract)?'typePersonne':contract==='CESSION'?'acquereurType':null;
  if (typeKey && !values[typeKey]) {
    const company = values[contract==='CESSION'?'acqRaisonSociale':'raisonSociale'] || values[contract==='CESSION'?'acqSiret':'siret'];
    const last=values[contract==='CESSION'?'acqNom':'nomNaissance'] || '', first=values[contract==='CESSION'?'acqPrenom':contract==='WW'?'prenom':'prenoms'] || '';
    if (company?.trim()) values[typeKey]='MORALE';
    else if (plainName(last) && plainName(first)) values[typeKey]='PHYSIQUE';
  }
  if (['CTVO_SIV_PRO','ECRA'].includes(contract) && !values.ancienType && values.ancienNom?.trim()) {
    const inferred = inferHolderPersonType(values.ancienNom, values.ancienSiret);
    if (inferred) values.ancienType = inferred;
  }
  if (['ADR','MODIF'].includes(contract) && !values.titulaireType && values.titulaireNom?.trim()) {
    const inferred = inferHolderPersonType(values.titulaireNom, values.titulaireSiret);
    if (inferred) values.titulaireType = inferred;
  }
  if (!['CTVO_SIV_PRO','ECRA','WW','IMMAT_NEUF','ADR'].includes(contract)) return issues;
  for (const prefix of ['', 'coti', ...(contract==='ECRA'?['ecra']:[])]) {
    const key=(s:string)=>prefix?prefix+s[0].toUpperCase()+s.slice(1):s;
    const district=frenchBirthDistrict(values[key('lieuNaissanceCommune')]||'');
    if (district) {
      const existingDept=values[key('lieuNaissanceDepartement')],existingCountry=values[key('lieuNaissancePays')];
      const contradicted=(existingDept&&normal(existingDept)!==normal(district.codeDepartement))||values[key('neEtranger')]==='true'||(existingCountry&&explicitCountry(existingCountry)!=='France');
      if (!contradicted) {
        values[key('lieuNaissanceCommune')]=district.nom;
        values[key('lieuNaissanceDepartement')]=district.codeDepartement;
        values[key('neEtranger')]='false';
        values[key('lieuNaissancePays')]='France';
      }
    }
    const department=/^(.*?)\s*\((0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])\)$/i.exec(values[key('lieuNaissanceCommune')]||'');
    if(department&&plainName(department[1])){
      const existing=values[key('lieuNaissanceDepartement')],country=values[key('lieuNaissancePays')];
      if(existing&&normal(existing)!==normal(department[2])||values[key('neEtranger')]==='true'||country&&explicitCountry(country)!=='France')issues.push((prefix==='ecra'?'Cession à écraser · ':prefix?'Cotitulaire · ':'')+'Lieu de naissance : les informations fournies se contredisent.');
      else{values[key('lieuNaissanceCommune')]=department[1].trim();values[key('lieuNaissanceDepartement')]=department[2].toUpperCase();values[key('neEtranger')]='false';}
    }
    const birth=splitBirthCountry(values[key('lieuNaissanceCommune')] || '');
    if (!birth) continue;
    const existing=values[key('lieuNaissancePays')],foreign=birth.country==='France'?'false':'true';
    if (existing && normal(explicitCountry(existing)||existing)!==normal(birth.country) || values[key('neEtranger')] && values[key('neEtranger')]!==foreign) {
      issues.push((prefix?'Cotitulaire · ':'')+'Pays de naissance : les informations fournies se contredisent.');
      continue;
    }
    values[key('lieuNaissanceCommune')]=birth.commune;
    values[key('lieuNaissancePays')]=birth.country;
    values[key('neEtranger')]=foreign;
  }
  const postal=splitPostalTown(values.adresseVille || '');
  if (postal) {
    if (values.adresseCodePostal && values.adresseCodePostal!==postal.codePostal) issues.push('Code postal : les informations fournies se contredisent.');
    else { values.adresseVille=postal.ville; values.adresseCodePostal=postal.codePostal; }
  }
  return issues;
}
