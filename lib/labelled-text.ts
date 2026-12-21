/** Separate labelled values pasted on one line, keeping the original characters. */
const labels = [
 'nom(?:s)?(?: de (?:famille|naissance))?(?: de l[’\x27 ]?acqu[ée]reur)?',
 'pr[ée]nom(?:s|\\(s\\))?(?: de l[’\x27 ]?acqu[ée]reur)?',
 '(?:date|lieu) de naissance(?: (?:(?:de l[’\x27 ]?|du |de )?(?:ancien|nouveau) (?:propri[ée]taire|titulaire)|de l[’\x27 ]?acqu[ée]reur))?',
 'n[ée](?:e|\\(e\\))? (?:le|[àa])', 'date(?: de naissance)?', 'naissance', 'lieu',
 'adresse(?: (?:compl[èe]te|postale|de livraison|du titulaire|de l[’\x27 ]?acqu[ée]reur))?',
 'domicile', 'livraison', 'code postal', 'commune', 'ville',
 'identit[ée] (?:(?:(?:de l[’\x27 ]?|du )?(?:ancien|nouveau) (?:titulaire|propri[ée]taire))|(?:de l[’\x27 ]?)?acqu[ée]reur|du titulaire)',
 'titulaire', 'acqu[ée]reur', 'acheteur', 'vendeur',
 'plaque(?: d[’\x27 ]?immatriculation)?', 'immatriculation',
 'num[ée]ro (?:de )?(?:vin|s[ée]rie|formule)', 'vin', 'formule',
 'kilom[ée]trage', 'km', 'soci[ée]t[ée]', 'entreprise', 'raison sociale',
];
const source = labels.join('|');
export function splitLabelledText(input:string,looseLabels=true):string {
 const separated=input.normalize('NFC').replace(/\p{Cf}/gu,'').replace(/\r\n?/g,'\n')
  .replace(new RegExp('(^|(?<=[\\s,;|·]))('+source+')[ \\t]*[:=][ \\t]*','gimu'),(_all,_before,label)=>'\n'+label+': ')
;
 if(!looseLabels)return separated.trim();
 return separated.replace(/(^|(?<=[\s,;|·]))(naissance|date de naissance|n[ée](?:e)? le)\s+(?=\d)/gimu,(_all,_before,label)=>'\n'+label+': ')
  .split('\n').map(line=>/^[^:]{0,80}:/.test(line)||/\/\s*\p{L}/u.test(line)?line:line.replace(new RegExp('^([ \\t]*)('+source+')[ \\t]+(?=\\S)','iu'),(_all,_space,label)=>label+': ')).join('\n')
  .replace(/^(nom\s*:\s*[^\n]+?)\s+(pr[ée]noms?)\s+(?=\p{L})/gimu,'$1\n$2: ')
  .trim();
}
export function comparableText(value:string){return value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[’‘]/g,"'").toLowerCase().replace(/\s+/g,' ').trim();}
export function textDate(value:string):string|null {
 const normalized=comparableText(value);
 let match=normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/),year:string,month:string,day:string;
 if(match){[,year,month,day]=match;}
 else {
  match=normalized.match(/^(\d{1,2})[ /.\-](\d{1,2})[ /.\-]((?:19|20)\d{2})(?!\d)/);
  if(match){[,day,month,year]=match;}
  else {
   const named=normalized.match(/^(\d{1,2})(?:er)?\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\s+((?:19|20)\d{2})(?!\d)/);
   if(!named)return null;day=named[1];month=String(['janvier','fevrier','mars','avril','mai','juin','juillet','aout','septembre','octobre','novembre','decembre'].indexOf(named[2])+1);year=named[3];
  }
 }
 const iso=year+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0'),date=new Date(iso+'T00:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===iso&&iso>='1900-01-01'&&iso<=new Date().toISOString().slice(0,10)?iso:null;
}
export function datesInText(text:string){
 const found=[...text.matchAll(/\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[ /.\-]\d{1,2}[ /.\-](?:19|20)\d{2}|\d{1,2}(?:er)?\s+(?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)\s+(?:19|20)\d{2})\b/giu)].map(match=>({value:textDate(match[0]),start:match.index!,end:match.index!+match[0].length})).filter((item):item is {value:string;start:number;end:number}=>!!item.value);
 const values=new Set(found.map(item=>item.value));return values.size===1?found:[];
}
