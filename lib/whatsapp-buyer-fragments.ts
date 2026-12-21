import { comparableText } from './labelled-text';
import { parseWhatsAppIntake } from './whatsapp-intake';

const labels:Record<string,string>={
 'nom':'buyerLastName','prenom':'buyerFirstName','date de naissance':'buyerBirthDate',
 'lieu de naissance':'buyerBirthPlace','adresse':'deliveryAddress','adresse de livraison':'deliveryAddress',
};
const namedKeys=['buyerLastName','buyerFirstName','buyerBirthDate','deliveryAddress','buyerBirthPlace'];
const allowedKeys=new Set(namedKeys);
export function buyerFragment(input:string) {
  if (!input||input.length>640) return null;
  const lines=input.normalize('NFC').replace(/\p{Cf}/gu,'').trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(!lines.length||lines.length>6) return null;
  const hints=lines.map(line=>line.match(/^([\p{L} ]{1,40}):\s*([^<>\r\n]{1,250})$/u));
  if(!hints.every(match=>match&&Object.hasOwn(labels,comparableText(match[1]))))return null;
  const expected=hints.map(match=>labels[comparableText(match![1])]);
  if(new Set(expected).size!==expected.length)return null;
  const fields=parseWhatsAppIntake(lines.join('\n'),namedKeys.map(key=>({key,label:key,type:key==='buyerBirthDate'?'date':'text'})),{},{allowPromptedValue:false}).fields;
  if(expected.some(key=>!fields[key])||(fields.deliveryAddress&&!/\b\d{5}\b/.test(fields.deliveryAddress)))return null;
  return fields;
}
export function consolidateBuyerFragments(fragments:unknown[]){
 const combined:Record<string,string>={};
 for(const value of fragments){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  for(const [key,field] of Object.entries(value)){
   if(!allowedKeys.has(key)||typeof field!=='string'||!field.trim())return null;
   if(combined[key]&&comparableText(combined[key])!==comparableText(field))return null;
   combined[key]=field;
  }
 }
 return combined.buyerFirstName&&combined.buyerLastName&&combined.buyerBirthDate&&combined.deliveryAddress?combined:null;
}
export const buyerNameMatch=(a:Record<string,string>,b:Record<string,string>)=>
  ['buyerLastName','buyerFirstName'].every(k=>a[k]&&b[k]&&comparableText(a[k])===comparableText(b[k]));
