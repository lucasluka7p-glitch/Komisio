import { includedDocument } from './document-matching';
import { comparableText } from './labelled-text';

type Values = Record<string,string>;
type FileSource = {fieldKey?:string|null; extraction:unknown};
const identifier = (s:string) => s.toUpperCase().replace(/[\s-]/g,'');

// The Cerfa has no separator between surname and given names. Only extend
// a verified prefix, keeping the spelling and accents already supplied.
export function saleGivenNames(buyer:Values, files:FileSource[]) {
  const {buyerLastName:last,buyerFirstName:first,nomUsage:usage,buyerBirthDate:birth,registration,vin}=buyer;
  if(!last?.trim() || !first?.trim()) return;
  const prefixes=[last+' '+first,...(usage?.trim()?[usage+' '+first,last+' '+usage+' '+first,usage+' '+last+' '+first]:[])].map(comparableText);
  const choices=new Map<string,string>();
  for(const file of files.filter(includedDocument)){
    const e=file.extraction as {providerFields?:Values;providerConflicts?:string[];saleIdentityEvidence?:Values[]}|null;
    if(e?.providerConflicts?.some(k=>['saleBuyerFullName','buyerBirthDate','buyerLastName','buyerFirstName','registration','vin'].includes(k))) return;
    const rows=e?.saleIdentityEvidence?.length?e.saleIdentityEvidence:e?.providerFields?[e.providerFields]:[];
    for(const row of rows){
      const full=row.fullName||row.saleBuyerFullName;
      if(!full) continue;
      if(birth && row.buyerBirthDate && birth!==row.buyerBirthDate) continue;
      if(registration && row.registration && identifier(registration)!==identifier(row.registration)) continue;
      if(vin && row.vin && identifier(vin)!==identifier(row.vin)) continue;
      if(!(birth && row.buyerBirthDate) && !(registration && row.registration && vin && row.vin)) continue;
      const matchedPrefix=prefixes.find(p=>comparableText(full).startsWith(p+' '));
      if(!matchedPrefix) return;
      const extra=full.trim().split(/\s+/).slice(matchedPrefix.split(' ').length);
      if(!extra.every(word=>/^\p{L}+(?:['’-]\p{L}+)*$/u.test(word))) return;
      const result=[first.trim(),...extra].join(' ');
      if(result.length>70) return;
      choices.set(comparableText(result),result);
    }
  }
  if(choices.size===1) return [...choices.values()][0];
}
