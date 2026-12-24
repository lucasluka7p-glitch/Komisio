import { frenchBirthDistrict } from '../paris-arrondissement';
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
 const raw=input.replace(/\s*\((?:\d{2,3}|2[AB])\)\s*$/i,'').trim();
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
