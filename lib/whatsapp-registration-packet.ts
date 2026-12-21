import { parisBirthDistrict } from './paris-arrondissement';
import { comparableText, datesInText } from './labelled-text';
import { splitName } from './whatsapp-intake';

const roles=/^(?:(?<co>deuxi[eè]me\s+titulaire|second(?:e)?\s+titulaire|2(?:e|ème)?\s+titulaire|co[- ]?titulaire)|(?<primary>premi(?:er|ère)\s+titulaire|1(?:er|ère)?\s+titulaire|nouveau\s+titulaire|nouvelle\s+titulaire|(?:(?:le|la)\s+)?titulaire|acqu[ée]reur|acheteur))\b[\s:=–-]*(?<value>.*)$/iu;
const address=/^(?:l[’' ]\s*)?adresse(?: de livraison| complète)?\b[ \t:=–-]*(.*)$/iu;
const stop=/^(?:attention|contr[oô]le technique|avec contr[oô]le|ancien titulaire|vendeur|plaque|immatriculation|vin|kilom[ée]trage|siret|raison sociale|merci|t[ée]l[ée]phone|e-?mail)\b/i;
export function registrationPacket(input:string) {
  const values:{primary:string[];co:string[];address:string[]}={primary:[],co:[],address:[]};
  const source=input.slice(0,5000).normalize('NFC').replace(/\p{Cf}/gu,'');
  let role:keyof typeof values|null=null,explicitPrimary=false,sections=0;
  const rest:string[]=[];
  for(const raw of source.split(/\r?\n/)){
    const line=raw.trim(); if(!line)continue;
    const match=roles.exec(line)?.groups;
    const location=address.exec(line);
    if(match){role=match.co?'co':'primary';sections++;explicitPrimary=explicitPrimary||!!(match.primary&&/^(?:prem|1|nouv|acqu|achet)/i.test(match.primary));if(match.value)values[role].push(match.value);continue;}
    if(location){role='address';if(location[1])values.address.push(location[1]);continue;}
    if(stop.test(line)){role=null;rest.push(line);continue;}
    if(role)values[role].push(line);else rest.push(line);
  }
  if(!sections)return null;
  const fields:Record<string,string>={}, provider:Record<string,string>={};
  let ambiguousNames=false, recognisedPeople=0;
  for(const k of ['primary','co'] as const){
    const block=values[k].join(' ').trim();
    if(!block)continue;
    const date=datesInText(block)[0];
    const split=/(?:^|\s)n[ée](?:e|\(e\))?\s*(?:le\s*)?(?=\d)|\s+date de naissance\s*[:=]?\s*(?=\d)/iu;
    const marker=split.exec(block);
    // Without a birth date or an explicit civilité, a plain « titulaire »
    // might be the former holder; let the existing parser handle it.
    if(!date&&!(k==='primary'&&explicitPrimary))continue;
    const name=block.slice(0,marker?.index??date?.start??block.length).replace(/[,;:\s]+$/,'').trim();
    const prefix=/^(madame|mme\.?|monsieur|m\.)\s+/i.exec(name);
    const stripped=prefix?name.slice(prefix[0].length):name;
    const company=/\b(?:SASU|SAS|SARL|EURL|SCI|SNC|SELARL|ASSOCIATION)\b/i.test(stripped);
    if(company&&!date&&k==='primary'&&explicitPrimary&&/^[\p{L}\d .&'’()\-]{2,130}$/u.test(stripped)){
      provider.nouveauType='MORALE';provider.raisonSociale=stripped;recognisedPeople++;continue;
    }
    if(company)continue;

    const validName=/^[\p{L}][\p{L} '’\-]{2,139}$/u.test(stripped);
    if(!validName)continue;
    const names=splitName(stripped);
    // A name that cannot safely be split is shown as missing, not guessed.
    if(!names)ambiguousNames=true;
    if(!date&&!prefix&&!names)continue;
    const civil=prefix?(/^m(?:adame|me)/i.test(prefix[1])?'MME':'M'):marker&&/^n[ée]e\b/i.test(marker[0].trim())?'MME':marker&&/^n[ée]\b/i.test(marker[0].trim())?'M':null;
    const tail=date?block.slice(date.end).trim().replace(/^[,;\s]+/,'').replace(/^(?:à|a)\s+/i,'').trim():'';
    const placeMatch=/^(.+?)(?:\s*\((0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])\)|[,\s]+(0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6]))$/i.exec(tail);
    const rawPlace=(placeMatch?.[1]||tail).trim(),paris=parisBirthDistrict(rawPlace);
    const place=paris?.nom||rawPlace;
    const validPlace=!!place&&/^[\p{L}][\p{L}\d .,'’()\-]{0,99}$/u.test(place);
    const depart=placeMatch?.[2]||placeMatch?.[3]||paris?.codeDepartement||'';
    if(k==='primary'){
      provider.nouveauType='PHYSIQUE';if(civil)provider.civilite=civil;
      if(names){fields.buyerLastName=names.last;fields.buyerFirstName=names.first;}
      if(date)fields.buyerBirthDate=date.value;
      if(validPlace)fields.buyerBirthPlace=depart?`${place} (${depart})`:place;
    }else{
      provider.cotitulaireKind='PHYSIQUE';if(civil)provider.cotiCivilite=civil;
      if(names){provider.cotiNomNaissance=names.last;provider.cotiPrenoms=names.first;}
      if(date)provider.cotiDateNaissance=date.value;
      if(validPlace)provider.cotiLieuNaissanceCommune=place;
      if(depart){provider.cotiLieuNaissanceDepartement=depart.toUpperCase();provider.cotiLieuNaissancePays='France';provider.cotiNeEtranger='false';}
    }
    recognisedPeople++;
  }
  if(!recognisedPeople)return null;
  const delivery=values.address.join(' ').trim();
  if(/^\d[\p{L}\d\s,.'’()\-]+\b\d{5}\b\s+\p{L}/u.test(delivery)&&delivery.length<=300)fields.deliveryAddress=delivery;
  if(!values.co.length&&/\b(?:sans|aucun|pas de)\s+co[- ]?titulaire\b/i.test(source))provider.cotitulaireKind='absent';
  return {fields,provider,rest:rest.join('\n'),ambiguousNames,
    strong:!!fields.buyerBirthDate&&(explicitPrimary||!!fields.deliveryAddress||!!values.co.length)};
}
