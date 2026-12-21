/** Offline estimate for an ordinary used passenger car already registered in France.
 * Sources checked 2026-11-11. No plate lookup, paid API or AI is involved.
 * Imports, malus, exemptions, conversions and other vehicle classes require the official simulator.
 */
export const officialVehicleSimulator = "https://www.service-public.gouv.fr/simulateur/calcul/cout-certificat-immatriculation";
export const vehicleRateSource = "https://www.service-public.gouv.fr/particuliers/actualites/A18021";
export const vehicleRates = [
  { id: "ara", name: "Auvergne-Rhône-Alpes", cents: 4300 },
  { id: "bfc", name: "Bourgogne-Franche-Comté", cents: 6000 },
  { id: "bre", name: "Bretagne", cents: 6000 },
  { id: "cvl", name: "Centre-Val de Loire", cents: 6000 },
  { id: "cor", name: "Corse", cents: 5300 },
  { id: "ges", name: "Grand Est", cents: 6000 },
  { id: "hdf", name: "Hauts-de-France", cents: 4300 },
  { id: "idf", name: "Île-de-France", cents: 6895 },
  { id: "nor", name: "Normandie", cents: 6000 },
  { id: "naq", name: "Nouvelle-Aquitaine", cents: 5800 },
  { id: "occ", name: "Occitanie", cents: 5950 },
  { id: "pdl", name: "Pays de la Loire", cents: 5100 },
  { id: "pac", name: "Provence-Alpes-Côte d’Azur", cents: 6000 },
  { id: "gua", name: "Guadeloupe", cents: 4100 },
  { id: "guy", name: "Guyane", cents: 4250 },
  { id: "mar", name: "Martinique", cents: 5300 },
  { id: "reu", name: "La Réunion", cents: 6000 },
  { id: "may", name: "Mayotte", cents: 3000 },
] as const;
const departments:Record<string,string>={ara:'01 03 07 15 26 38 42 43 63 69 73 74',bfc:'21 25 39 58 70 71 89 90',bre:'22 29 35 56',cvl:'18 28 36 37 41 45',cor:'2A 2B 20',ges:'08 10 51 52 54 55 57 67 68 88',hdf:'02 59 60 62 80',idf:'75 77 78 91 92 93 94 95',nor:'14 27 50 61 76',naq:'16 17 19 23 24 33 40 47 64 79 86 87',occ:'09 11 12 30 31 32 34 46 48 65 66 81 82',pdl:'44 49 53 72 85',pac:'04 05 06 13 83 84',gua:'971',guy:'973',mar:'972',reu:'974',may:'976'};
export function vehicleLocation(value:string){
 const clean=value.normalize('NFKC').replace(/\p{Cf}|\s/gu,'').toUpperCase();
 if(!/^(?:\d{2,3}|\d{5}|2[AB])$/.test(clean)||['97133','97150'].includes(clean))throw new Error('Indiquez le département ou le code postal français du nouveau titulaire. Ce territoire peut nécessiter le simulateur officiel.');
 const department=clean.length===5?clean.startsWith('97')?clean.slice(0,3):clean.slice(0,2):clean;
 const regionId=Object.entries(departments).find(([,codes])=>codes.split(' ').includes(department))?.[0],region=vehicleRates.find(rate=>rate.id===regionId);
 if(!region)throw new Error('Département non pris en charge : utilisez le simulateur officiel.');
 return {region:region.id,regionName:region.name,department,postalCode:clean.length===5?clean:null};
}
export function vehiclePostalCode(address:string){const codes=[...new Set(address.match(/\b\d{5}\b/g)||[])];if(codes.length!==1)return '';try{vehicleLocation(codes[0]);return codes[0];}catch{return '';}}
export type VehicleEstimateInput = { region: string; department?:string; fiscalPower: number; firstRegistration: string; ordinaryFrenchUsedCar: boolean };
export function estimateVehicleTax(input: VehicleEstimateInput, now = new Date()) {
  const date = now.toISOString().slice(0, 10);
  if (date < "2026-01-01" || date > "2026-12-31") throw new Error("Barème à actualiser. Utilisez le simulateur officiel pour cette date.");
  if (!input.ordinaryFrenchUsedCar) throw new Error("Ce calcul couvre uniquement une voiture particulière essence ou diesel d’occasion, déjà immatriculée en France, sans exonération, malus résiduel ni transformation. Utilisez le simulateur officiel pour les autres cas.");
  const location=input.department?vehicleLocation(input.department):null;
  if(location&&input.region&&input.region!==location.region)throw new Error('La région choisie ne correspond pas au département du nouveau titulaire.');
  let region = vehicleRates.find(rate => rate.id === (location?.region||input.region));
  if (!region || !Number.isInteger(input.fiscalPower) || input.fiscalPower < 1 || input.fiscalPower > 1000) throw new Error("Région ou puissance fiscale invalide.");
  const rateCents=region.id==='idf'&&date<'2026-03-01'?5495:region.id==='naq'&&date<'2026-03-01'?5300:region.id==='hdf'&&date<'2026-04-01'?4200:region.cents;
  const first = new Date(input.firstRegistration + "T00:00:00.000Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.firstRegistration) || !Number.isFinite(first.getTime()) || first.toISOString().slice(0, 10) !== input.firstRegistration || input.firstRegistration > date || input.firstRegistration < "1900-01-01") throw new Error("Date de première immatriculation invalide.");
  const anniversary = new Date(first); anniversary.setUTCFullYear(first.getUTCFullYear() + 10);
  const oldVehicle = now.getTime() >= anniversary.getTime();
  // Round the total regional tax once, to the nearest euro (half up), never each CV.
  const regionalCents = Math.floor((rateCents*input.fiscalPower+(oldVehicle?100:50))/(oldVehicle?200:100))*100;
  return { referenceCents: regionalCents + 1100 + 276, regionalCents, fixedCents: 1100, deliveryCents: 276, oldVehicle, rateCents, fiscalPower:input.fiscalPower,firstRegistration:input.firstRegistration,department:location?.department||null,region: region.name, calculatedAt: date, validUntil: "2026-12-31", source: vehicleRateSource, simulator: officialVehicleSimulator, estimateOnly: true as const };
}
