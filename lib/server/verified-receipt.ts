import {extractText} from 'unpdf';
import {providerFileId} from '../presidentsiv-status';

const vin=/^[A-HJ-NPR-Z0-9]{17}$/;
const plate=/^[A-Z]{2}\d{3}[A-Z]{2}$/;
function identifiers(payload:unknown) {
 const vins=new Set<string>(),plates=new Set<string>();
 function collect(x:unknown) {
  if(!x||typeof x!=='object')return;
  for(const [key,value] of Object.entries(x)){
   if(typeof value==='object')collect(value);
   if(typeof value!=='string')continue;
   const token=value.toUpperCase().replace(/[\s-]/g,'');
   if(key==='vin')vins.add(token);
   if(key==='immatriculation')plates.add(token);
  }
 }
 collect(payload);
 return {vins,plates};
}

// Some AECT receipts identify the new holder instead of printing the VIN.
// Use complete names from the new holder, including multi-part given names.
function holderEvidence(content:string,payload:unknown){
 const data=payload as {typeDocumentSortie?:string;ancienTitulaire?:{nomOuRaisonSociale?:string};
  cotitulaire?:{typePersonne?:string};nouveauTitulaire?:{
  typePersonne?:string;identite?:{nomNaissance?:string;nomUsage?:string;prenoms?:string;dateNaissance?:string};
 }};
 const holder=data?.nouveauTitulaire;
 if(data?.typeDocumentSortie!=='AECT'||holder?.typePersonne!=='PHYSIQUE')return null;
 const words=(s:unknown)=>typeof s==='string'?s.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim():'';
 const page=' '+words(content)+' ';
 const has=(s:string)=>!!s&&page.includes(' '+s+' ');
 const birth=words(holder.identite?.nomNaissance),usage=words(holder.identite?.nomUsage);
 const first=words(holder.identite?.prenoms);
 const aect=has('CHANGEMENT DE TITULAIRE');
 const seller=' '+words(data.ancienTitulaire?.nomOuRaisonSociale)+' ';
 const unique=(s:string)=>has(s)&&page.indexOf(' '+s+' ')===page.lastIndexOf(' '+s+' ')&&!seller.includes(' '+s+' ');
 // Compare each declared surname in full. Never infer a surname by splitting
 // the usage name, or combine a partial match with the seller's identity.
 const matches=(last:string)=>{
  if(last.length<2||first.length<2)return false;
  if(has(last+' '+first)||has(first+' '+last))return true;
  if(!aect)return false;
  if(has(last+' PRENOM '+first)||has(last+' PRENOMS '+first)||has(first+' NOM '+last))return true;
  return data.cotitulaire?.typePersonne==='absent'&&last!==first&&
   last.length>=3&&first.length>=3&&unique(last)&&unique(first);
 };
 const fullName=matches(birth)||(aect&&matches(usage));
 const date=holder.identite?.dateNaissance||'';
 const dob=/^\d{4}-\d{2}-\d{2}$/.test(date)&&has(date.split('-').reverse().join(' '));
 return {fullName,aect,birth:has(birth),usage:has(usage),first:has(first),dob,
  birthParts:birth.split(' ').every(has),usageParts:usage.split(' ').every(has),
  splitBirth:!!birth&&page.includes(' '+birth.split('').join(' ')+' '),
  replacement:content.includes('�'),firstUnique:unique(first),birthUnique:unique(birth)};

}

// Require a single legible document, an exact supplier identity and independent
// corroboration from the submitted vehicle. Scans without text stay pending.
export async function assertReceipt(bytes:Buffer,reference:string,payload:unknown,exactPortal=false){
 const fail=()=>new Error('Justificatif non confirmé.');
 if(!providerFileId(reference)||bytes.length>10*1024*1024||bytes.subarray(0,5).toString()!=='%PDF-'||
    !/%%EOF\s*$/.test(bytes.subarray(-128).toString('latin1')))throw fail();
 const {text,totalPages}=await extractText(new Uint8Array(bytes),{mergePages:false});
 if(totalPages!==1){
  console.warn(JSON.stringify({event:'komisio_siv24_pages',pages:totalPages}));
  throw fail();
 }
 verifyReceiptText(text[0],reference,payload,exactPortal);
}

export function verifyReceiptText(page:string,reference:string,payload:unknown,exactPortal=false){
 const fail=()=>new Error('Justificatif non confirmé.');
 const content=page.toUpperCase().replace(/[‐‑–]/g,'-').replace(/\s+/g,' ');
 const refs=new Set(content.match(/\bSIV24-[A-Z0-9_-]+/g)||[]);
 const {vins,plates}=identifiers(payload);
 const foundVin=new Set(content.match(/\b[A-HJ-NPR-Z0-9]{17}\b/g)||[]);
 const foundPlate=new Set(Array.from(content.matchAll(/\b[A-Z]{2}[- ]?\d{3}[- ]?[A-Z]{2}\b/g),m=>m[0].replace(/[ -]/g,'')));
 const same=(expected:Set<string>,actual:Set<string>,format:RegExp)=>expected.size===1&&actual.size===1&&format.test([...expected][0])&&actual.has([...expected][0]);
 const matchVin=same(vins,foundVin,vin),matchPlate=same(plates,foundPlate,plate);
 const conflict=!!(refs.size&&(refs.size!==1||!refs.has(reference.toUpperCase()))||
   foundVin.size&&!matchVin||foundPlate.size&&!matchPlate);
 if(!conflict&&refs.size===1&&(matchVin||matchPlate))return;
 // Official certificates can omit the supplier's internal reference. Only
 // accept an exact job URL plus a plate and independent corroboration.
 if(!conflict&&exactPortal&&!refs.size&&matchPlate&&matchVin)return;
 const holder=holderEvidence(content,payload);
 if(exactPortal&&!conflict&&!refs.size&&matchPlate&&!foundVin.size&&holder?.fullName)return;
 console.warn(JSON.stringify({event:'komisio_siv24_check',exactPortal,holder,readable:!!content.trim(),refs:refs.size,
  conflict,matchVin,matchPlate,vinCount:foundVin.size,plateCount:foundPlate.size}));
 throw fail();
}
