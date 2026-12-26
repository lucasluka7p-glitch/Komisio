import { frenchBirthDistrict } from '../paris-arrondissement';
import { splitBirthCommuneInput, closeCommuneName, communeKey, editDistance, normalizeBirthCommuneName } from '../birth-commune';
/** Public official geography only: never send names, birth dates or documents. */
export type FrenchCommune={nom:string;code:string;codeDepartement:string;codesPostaux:string[]};
type Department={nom:string;code:string};
export const geographicName=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
export const frenchDepartmentCode=(value:string)=>/^(?:0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])$/.test(value);
function base(){
 const test=process.env.TEST_GEOGRAPHY_API_ROOT;
 if(test&&process.env.NODE_ENV!=='production'&&process.env.KOMISIO_INTEGRATION_TEST_MODE==='true'){
  const u=new URL(test);if(u.protocol==='http:'&&u.hostname==='127.0.0.1'&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash)return u.origin;
 }
 return 'https://geo.api.gouv.fr';
}
const cache=new Map<string,{until:number;value:unknown[]|null}>(),pending=new Map<string,Promise<unknown[]|null>>();
async function get(path:string){
 const key=base()+path,stored=cache.get(key);if(stored&&stored.until>Date.now())return stored.value;
 if(pending.has(key))return pending.get(key)!;
 const task=(async()=>{
  let value:unknown[]|null=null;
  try{
   const response=await fetch(key,{headers:{accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(1600),cache:'no-store'});
   if(response.ok){const reader=response.body?.getReader(),parts:Uint8Array[]=[];let size=0;
    if(reader)for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>256000){await reader.cancel();throw Error('Large reference');}parts.push(part.value);}
    const parsed=JSON.parse(Buffer.concat(parts,size).toString());if(Array.isArray(parsed)&&parsed.length<=150)value=parsed;
   }
  }catch{/* An unavailable reference leaves the dossier to complete; no guess. */}
  if(cache.size>=500)cache.delete(cache.keys().next().value!);
  cache.set(key,{until:Date.now()+(value?86400000:30000),value});return value;
 })();pending.set(key,task);
 try{return await task;}finally{pending.delete(key);}
}
function commune(value:unknown):value is FrenchCommune{
 const v=value as FrenchCommune|null;
 return !!v&&typeof v.nom==='string'&&v.nom.length<=150&&typeof v.code==='string'&&/^[0-9AB]{5}$/.test(v.code)&&typeof v.codeDepartement==='string'&&frenchDepartmentCode(v.codeDepartement)&&Array.isArray(v.codesPostaux)&&v.codesPostaux.every(p=>typeof p==='string'&&/^\d{5}$/.test(p));
}
export async function departmentFromInput(input:string):Promise<string|null>{
 const raw=input.trim().toUpperCase();if(frenchDepartmentCode(raw))return raw;
 if(/^\d{5}$/.test(raw)){
  const rows=await communesByPostcode(raw),codes=new Set(rows.map(v=>v.codeDepartement));return codes.size===1?[...codes][0]:null;
 }
 if(!/^[\p{L}\p{M}\s'’()-]{2,80}$/u.test(input))return null;
 const rows=await get('/departements?fields=nom,code'),key=geographicName(input);
 const matches=(rows||[]).filter((v):v is Department=>!!v&&typeof(v as Department).nom==='string'&&typeof(v as Department).code==='string'&&frenchDepartmentCode((v as Department).code)&&geographicName((v as Department).nom)===key);
 return matches.length===1?matches[0].code:null;
}
export async function communesByPostcode(postcode:string){
 if(!/^\d{5}$/.test(postcode))return [];
 const rows=await get('/communes?'+new URLSearchParams({codePostal:postcode,fields:'nom,code,codeDepartement,codesPostaux'}));
 return (rows||[]).filter(commune).filter(v=>v.codesPostaux.includes(postcode));
}
export async function birthReference(input:string){
 const raw=splitBirthCommuneInput(input).commune;
 const district=frenchBirthDistrict(raw);if(district)return {available:true,candidates:[district]};
 if(!/^[\p{L}\p{M}\s'’().-]{2,100}$/u.test(raw))return {available:true,candidates:[] as FrenchCommune[]};
 const rows=await get('/communes?'+new URLSearchParams({nom:raw,fields:'nom,code,codeDepartement,codesPostaux',limit:'100'}));
 if(!rows||rows.length>=100)return {available:false,candidates:[] as FrenchCommune[]};
 const key=geographicName(raw);return {available:true,candidates:rows.filter(commune).filter(v=>geographicName(v.nom)===key)};
}
export async function birthCommune(input:string,department?:string):Promise<FrenchCommune|null>{
 const result=await birthReference(input),matches=result.candidates.filter(v=>!department||v.codeDepartement===department);
 return matches.length===1?matches[0]:null;
}
export async function addressCommune(city:string,postcode:string){
 const key=geographicName(city);if(key.length<3)return null;
 const rows=await communesByPostcode(postcode),exact=rows.filter(v=>geographicName(v.nom)===key);
 if(exact.length===1)return exact[0];
 // Expand an abbreviated city only within its explicit postcode, on a word boundary.
 const prefix=rows.filter(v=>geographicName(v.nom.split(/[-\s]/).slice(0,city.trim().split(/[-\s]/).length).join(' '))===key);
 return !exact.length&&prefix.length===1?prefix[0]:null;
}

/** Grandes communes françaises dont le nom correspond à un seul département
 * (vérifié sur geo.api.gouv.fr). Les homonymes multi-départements (La Rochelle,
 * Montreuil, Saint-Denis, Valence, Saint-Paul, Beaumont…) sont volontairement exclus. */
const MAJOR_BIRTH_DEPARTMENTS:Record<string,string>={
 mulhouse:'68',strasbourg:'67',bordeaux:'33',toulouse:'31',nice:'06',nantes:'44',montpellier:'34',lille:'59',rennes:'35',reims:'51',
 lehavre:'76',toulon:'83',grenoble:'38',dijon:'21',angers:'49',nimes:'30',clermontferrand:'63',lemans:'72',aixenprovence:'13',brest:'29',
 tours:'37',amiens:'80',limoges:'87',annecy:'74',perpignan:'66',besancon:'25',metz:'57',orleans:'45',rouen:'76',caen:'14',nancy:'54',
 avignon:'84',poitiers:'86',pau:'64',colmar:'68',bayonne:'64',chambery:'73',troyes:'10',saintetienne:'42',villeurbanne:'69',
 boulognebillancourt:'92',nanterre:'92',creteil:'94',versailles:'78',argenteuil:'95',paris:'75',lyon:'69',marseille:'13',
};
export function localBirthDepartment(input:string):string|null{
 const raw=splitBirthCommuneInput(input).commune;
 return MAJOR_BIRTH_DEPARTMENTS[geographicName(raw)]||null;
}
/** Département de naissance déduit d'une commune française, uniquement sans ambiguïté.
 * Correspondances exactes normalisées ; un seul département distinct exigé.
 * Repli sur la table locale si la référence officielle est indisponible. Ne lève jamais. */
export async function birthDepartmentFromCommune(input:string):Promise<string|null>{
 try{
  const district=frenchBirthDistrict(input);if(district)return district.codeDepartement;
  const local=localBirthDepartment(input);
  const reference=await birthReference(input);
  if(!reference.available)return local;
  const departments=new Set(reference.candidates.map(c=>c.codeDepartement));
  if(departments.size===1)return [...departments][0];
  if(departments.size===0)return local;
  return null;
 }catch{return null;}
}

const MAJOR_BIRTH_DISPLAY: Record<string,string> = {
 mulhouse:'Mulhouse',strasbourg:'Strasbourg',bordeaux:'Bordeaux',toulouse:'Toulouse',nice:'Nice',nantes:'Nantes',montpellier:'Montpellier',lille:'Lille',rennes:'Rennes',reims:'Reims',
 lehavre:'Le Havre',toulon:'Toulon',grenoble:'Grenoble',dijon:'Dijon',angers:'Angers',nimes:'Nîmes',clermontferrand:'Clermont-Ferrand',lemans:'Le Mans',aixenprovence:'Aix-en-Provence',brest:'Brest',
 tours:'Tours',amiens:'Amiens',limoges:'Limoges',annecy:'Annecy',perpignan:'Perpignan',besancon:'Besançon',metz:'Metz',orleans:'Orléans',rouen:'Rouen',caen:'Caen',nancy:'Nancy',
 avignon:'Avignon',poitiers:'Poitiers',pau:'Pau',colmar:'Colmar',bayonne:'Bayonne',chambery:'Chambéry',troyes:'Troyes',saintetienne:'Saint-Étienne',villeurbanne:'Villeurbanne',
 boulognebillancourt:'Boulogne-Billancourt',nanterre:'Nanterre',creteil:'Créteil',versailles:'Versailles',argenteuil:'Argenteuil',paris:'Paris',lyon:'Lyon',marseille:'Marseille',
};

export type BirthCommuneSuggestion = { nom: string; codeDepartement: string };

function rankClose(input: string, rows: BirthCommuneSuggestion[], limit: number) {
 const key = communeKey(normalizeBirthCommuneName(input));
 const seen = new Set<string>();
 return rows
  .filter(r => closeCommuneName(input, r.nom))
  .map(r => ({ ...r, distance: editDistance(key, communeKey(r.nom)) }))
  .sort((a, b) => a.distance - b.distance || a.nom.localeCompare(b.nom, 'fr'))
  .filter(r => { const id = communeKey(r.nom) + '|' + r.codeDepartement; if (seen.has(id)) return false; seen.add(id); return true; })
  .slice(0, limit)
  .map(({ nom, codeDepartement }) => ({ nom, codeDepartement }));
}

/** Communes proches d'une saisie non reconnue (3 à 5 maximum).
 * Référence officielle geo.api.gouv.fr (cache, délai court, échec silencieux), complétée par la table locale. Ne lève jamais. */
export async function suggestBirthCommunes(input: string, limit = 5): Promise<BirthCommuneSuggestion[]> {
 try {
  const name = splitBirthCommuneInput(input).commune;
  if (communeKey(name).length < 3) return [];
  const local = Object.entries(MAJOR_BIRTH_DEPARTMENTS).map(([key, codeDepartement]) => ({ nom: MAJOR_BIRTH_DISPLAY[key] || key, codeDepartement }));
  let remote: BirthCommuneSuggestion[] = [];
  const rows = await get('/communes?' + new URLSearchParams({ nom: name, fields: 'nom,code,codeDepartement,codesPostaux', limit: '20' }));
  if (rows) remote = rows.filter(commune).map(v => ({ nom: v.nom, codeDepartement: v.codeDepartement }));
  // Si la recherche par nom ne renvoie rien d'exploitable, réessayer avec le début du nom.
  if (!rankClose(name, remote, limit).length && communeKey(name).length >= 5) {
   const prefix = name.slice(0, Math.max(4, Math.ceil(name.length * 0.6)));
   const more = await get('/communes?' + new URLSearchParams({ nom: prefix, fields: 'nom,code,codeDepartement,codesPostaux', limit: '30' }));
   if (more) remote = remote.concat(more.filter(commune).map(v => ({ nom: v.nom, codeDepartement: v.codeDepartement })));
  }
  return rankClose(name, [...remote, ...local], Math.min(Math.max(limit, 1), 5));
 } catch { return []; }
}
