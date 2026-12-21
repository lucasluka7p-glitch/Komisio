/** Separate form choices from personal data without assigning bare menu numbers. */
export function conversationalPacket(input:string){
 const choices:Record<string,string>={};let scope='buyer';
 const text=input.normalize('NFC').replace(/\p{Cf}/gu,'').split(/\r?\n/).map(raw=>{
  let line=raw.trim();
  if(/^(?:ancien titulaire|ancien propri[ée]taire|vendeur)\b/i.test(line))scope='holder';
  if(/^co[- ]?titulaire\s*[:=]?/i.test(line)){scope='co';line=line.replace(/^co[- ]?titulaire\s*[:=]?\s*/i,'Cotitulaire : ');}
  if(/^(?:nouveau titulaire|nouveau propri[ée]taire|acqu[ée]reur|acheteur)\s*[:=]?/i.test(line)){
   scope='buyer';line=line.replace(/^(?:nouveau titulaire|nouveau propri[ée]taire|acqu[ée]reur|acheteur)\s*[:=]?\s*/i,'Acquéreur :\n');
  }
  if(scope!=='buyer')return line;
  line=line.replace(/\b(?:sans|aucun(?:e)?|pas de)\s+co[- ]?titulaire\b/gi,()=>{choices.cotitulaireKind='absent';return '\n';});
  if(!/\b(?:co[- ]?titulaire|ancien titulaire)\b/i.test(line))line=line.replace(/\bpersonne\s+(physique|morale)\b/gi,(_m,value)=>{choices.personType=value.toLowerCase()==='physique'?'PHYSIQUE':'MORALE';return '\n';});
  line=line.replace(/(^|\n|[;,]\s*)(madame|mme\.?|monsieur|mr\.?)\b\s*/gi,(_m,before,value)=>{choices.civilite=/^(madame|mme)/i.test(value)?'MME':'M';return before;});
  return line;
 }).join('\n').replace(/^[\s,;]+|[\s,;]+$/g,'').replace(/[ \t]+\n/g,'\n');
 return {text,choices};
}
