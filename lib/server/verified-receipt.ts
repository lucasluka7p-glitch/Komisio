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
 // accept an exact job URL plus two independent matching vehicle identifiers.
 if(!conflict&&exactPortal&&!refs.size&&matchPlate&&matchVin)return;
 console.warn(JSON.stringify({event:'komisio_siv24_check',readable:!!content.trim(),refs:refs.size,
  conflict,matchVin,matchPlate,vinCount:foundVin.size,plateCount:foundPlate.size}));
 throw fail();
}
