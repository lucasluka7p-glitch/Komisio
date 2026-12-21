import { ambiguousWhenTurned, looksLikeRegistration, place, registrationPairs, registrationTag, splitTags, straighten, turn, uprightDegrees, usableLine, type Placed } from './vision-geometry';
export type VisionLine = { text: string; confidence: number; box: number[][] };
const clean = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
function distance(a:string,b:string){let row=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){const next=[i];for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,row[j]+1,row[j-1]+(a[i-1]===b[j-1]?0:1));row=next;}return row[b.length];}
function label(text: string): string | null {
  // Passport labels carry a field number: "Nom/Surname (1)".
  const compact = clean(text).replace(/\(\d{1,2}\)\s*$/, '').replace(/[^A-Z0-9]/g, '');
  // OCR may read the slash as I and the adjacent rn strokes as m.
  // Match only the complete bilingual label, never a nearby personal name.
  const bilingual = compact.replace(/^(NOM|PRENOMS?)I(?=[A-Z])/, '$1').replace(/RN/g,'M');
  if(bilingual==='NOMSURNAME'.replace(/RN/g,'M'))return 'NOM';
  if (['NOM','SURNAME','LASTNAME','NOMSURNAME','NOMDEFAMILLE','NOMDENAISSANCE','SURNAMENAME'].includes(compact)) return 'NOM';
  if(compact.startsWith('NOMDUSAGE')||compact==='USAGENAME')return '__META__';
  if (['PRENOM','PRENOMS','PRENOMSGIVENNAMES','PRENOMGIVENNAME','GIVENNAMES','PRENOMSGIVENNAME'].includes(compact)) return 'PRENOMS';
  if (['DATEDENAISSANCE','DATEDENAISSANCEDATEOFBIRTH','DATEDENAISS','DATEDENAISSDATEOFBIRTH','DATEOFBIRTH','NEELE','NELE'].includes(compact)) return 'DATE DE NAISSANCE';
  if (['LIEUDENAISSANCE','LIEUDENAISSANCEPLACEOFBIRTH','PLACEOFBIRTH','NEEA','NEA'].includes(compact)) return 'LIEU DE NAISSANCE';
  if (['ADRESSE','ADRESSEADDRESS','DOMICILE','ADDRESS','ADRESSECOMPLETE'].includes(compact)) return 'ADRESSE';
  if (/^(?:NUMERODEFORMULE|NDEFORMULE|NFORMULE|FORMULE)$/.test(compact)) return 'NUMERO DE FORMULE';
  const tag = clean(text).replace(/[, ]/g,'.').replace(/:+$/,'');
  if (/^(?:A|B|E|C[.]?[13]|P[.]?6)$/.test(tag)) return tag.replace(/^([CP])(\d)/,'$1.$2');
  if (/^[A-Z][.]?\d(?:[.]?\d|[A-Z])?$/.test(tag)||/^(?:SEXE|NATIONALITE|TAILLE|SIGNATURE|DATEDEXPIRATION|DATEDDELIVRANCE|DATEOFEXPIRY)/.test(compact)) return '__META__';
  const fuzzy:Record<string,string>={NOMSURNAME:'NOM',DATEDENAISSDATEOFBIRTH:'DATE DE NAISSANCE',PRENOMSGIVENNAMES:'PRENOMS',DATEDENAISSANCEDATEOFBIRTH:'DATE DE NAISSANCE',LIEUDENAISSANCEPLACEOFBIRTH:'LIEU DE NAISSANCE',DATEDENAISSANCE:'DATE DE NAISSANCE',LIEUDENAISSANCE:'LIEU DE NAISSANCE'};
  if(/^[A-Z]{8,35}$/.test(compact)){const matches=Object.entries(fuzzy).filter(([key])=>Math.abs(key.length-compact.length)<=2&&distance(key,compact)<=2);if(new Set(matches.map(([,v])=>v)).size===1)return matches[0][1];}
  // A label cut by a reflection: its readable part must still be the start of the printed label.
  if(/^(?:LIEUDEN|DATEDEN|PRENOMSG)/.test(compact)&&!/\d/.test(compact)){
    const matches=Object.entries(fuzzy).filter(([key])=>compact.length<=key.length+1&&distance(key.slice(0,compact.length),compact)<=1);
    if(new Set(matches.map(([,v])=>v)).size===1)return matches[0][1];
  }
  // The other half of a label cut in two is never a value.
  if(/OFBI?R?TH$/.test(compact)&&compact.length<=20)return '__META__';
  return null;
}
const PRINTED_DATE=/^\D{0,2}(\d{2})[ ./-]?(\d{2})[ ./-]?((?:19|20)\d{2})\D{0,2}$/;
const printedName=(value:string)=>/^[\p{L}][\p{L}\s,;.'’()-]{1,100}$/u.test(value.trim())&&!/^(?:FRA|FRANCAISE|SURNAME|GIVEN NAMES?)$/.test(clean(value).trim());
const printedPlace=(value:string)=>/^\p{L}/u.test(value.trim())&&!/^(?:FRA|FRANCAISE|[MF])$/.test(clean(value).trim());
export function visionTextLayout(raw: VisionLine[]) {
  // Bring the page upright first: a turned photo keeps readable lines but exchanges labels and values.
  let input = raw.filter(usableLine).slice(0,1000);
  const degrees = uprightDegrees(input);
  if (degrees) input = turn(input, degrees).filter(line => !ambiguousWhenTurned(line.text));
  input = straighten(input);
  const registration = looksLikeRegistration(input);
  if (registration) input = splitTags(input);
  const placed = input.map(place);
  const rowPairs = registration ? registrationPairs(placed) : [];
  const consumed = new Set<Placed>(rowPairs.flatMap(pair => pair.used));
  const lines = placed.filter(line => !consumed.has(line)).map(line => {
    const found=label(line.text);
    // "M1" or "N2" is a vehicle category, not the code of a box.
    return {...line,label:registration&&found==='__META__'&&/^[LMNO]\d[A-Z]?$/.test(clean(line.text).trim())?null:found};
  }).sort((a,b)=>a.y-b.y||a.x-b.x);
  const paired:string[]=[], usedLabels=new Set<(typeof lines)[number]>(),pairedAt=new Map<(typeof lines)[number],string>();
  for(const current of lines){
    if(!current.label||current.label==='__META__')continue;
    const possible=lines.filter(c=>c!==current&&!c.label&&!/^[A-Z]\s*[.,]\s*\d/.test(clean(c.text))&&c.y>=current.y-current.h*.5&&c.y<=current.y+current.h*5&&c.x>=current.x-current.h*2);
    const valueOk=(v:string)=>current.label==='DATE DE NAISSANCE'?PRINTED_DATE.test(v.trim()):current.label==='B'?/\d{2}[ /.-]\d{2}[ /.-]\d{4}/.test(v):current.label==='NOM'||current.label==='PRENOMS'?printedName(v):current.label==='LIEU DE NAISSANCE'?printedPlace(v):current.label==='A'?/[A-Z]{2}[- ]?\d{3}[- ]?[A-Z]{2}/i.test(v):current.label==='E'?/\b[A-HJ-NPR-Z0-9]{17}\b/i.test(v):true;
    const right=possible.filter(c=>c.x>=current.x+current.w-5&&c.x-current.x-current.w<current.h*5&&Math.abs((c.y+c.h/2)-(current.y+current.h/2))<Math.max(c.h,current.h)*.65&&valueOk(c.text)).sort((a,b)=>a.x-b.x)[0];
    const nextLabel=lines.filter(c=>c!==current&&c.label&&c.y>current.y+current.h*.5&&Math.abs(c.x-current.x)<Math.max(50,current.h*3)).sort((a,b)=>a.y-b.y)[0];
    const below=possible.filter(c=>c.y>=current.y&&c.y+c.h/2>=current.y+current.h&&(!nextLabel||c.y+c.h/2<nextLabel.y)&&Math.abs(c.x-current.x)<Math.max(50,current.h*3)&&valueOk(c.text)).sort((a,b)=>(a.y-current.y)+Math.abs(a.x-current.x)*2-((b.y-current.y)+Math.abs(b.x-current.x)*2))[0];
    const found=right||below;
    if(!found)continue;
    const date=current.label==='DATE DE NAISSANCE'?found.text.trim().match(PRINTED_DATE):null;
    const values=[date?date.slice(1).join('/'):found.text];
    if(['C.1','C.3','ADRESSE'].includes(current.label)){
      const limit=current.label==='C.1'?1:3;
      for(const next of lines.filter(c=>c.y>found.y+found.h*.5&&c.y<found.y+found.h*4&&Math.abs(c.x-found.x)<Math.max(40,found.h*2)).slice(0,limit)){
        if(next.label||/<<|IDENTIT|DELIVR|DATE|^[A-Z]\s*[.,]?\s*\d/i.test(next.text))break;
        values.push(next.text);
      }
    }
    const pair=current.label+' : '+values.join(current.label==='C.1'?'\n':' ');
    paired.push(pair);pairedAt.set(current,pair);usedLabels.add(current);
  }
  const compact=placed.map(l=>clean(l.text).replace(/[^A-Z]/g,'')).join('');
  // Seller and buyer reuse the same name labels. Keep each pair next to its
  // section instead of moving both identities before their role headings.
  if(/CERTIFICATDECESSION|DECLARATIONDECESSION|CESSIONDUNVEHICULE/.test(compact)&&/IDENTITEDELACHETEUR|NOUVEAUPROPRIETAIRE|ACQUEREUR/.test(compact))return lines.map(line=>pairedAt.get(line)||line.text).join('\n');
  // A distant value on a slanted registration can miss spatial pairing. Keep
  // its EU tag in reading order so the ordinary labelled parser can still read it.
  const original=lines.filter(l=>!l.label||l.label==='__META__'||!usedLabels.has(l)&&/^(?:A|B|E|C\.1|C\.3)$/.test(l.label)).map(l=>{
    if(l.label&&l.label!=='__META__')return l.label+' :';
    // Rows already gave their values to their codes. A code left alone is only a
    // boundary: the next line must not become its value.
    if(rowPairs.length>=4&&registrationTag(l.text))return 'SIGNATURE';
    // EU boundaries stop a name consuming a stamp below it. Identity metadata
    // such as SEXE must also survive so it can establish civilité explicitly.
    return /^[A-Z][.]?\d(?:[.]?\d|[A-Z])?$/i.test(l.text.trim())&&l.label?l.text+' :':l.text;
  });
  // French 2021 ID fronts have stable printed zones. When their tiny labels
  // disappear, use the title + sex/date row together, never a name-based guess.
  const identity:string[]=[];
  const header=lines.find(l=>/CARTENATIONALE.*IDENTIT.*IDENTITYCARD/.test(clean(l.text).replace(/[^A-Z]/g,'')));
  const sex=header&&lines.find(l=>/^[MF]$/.test(l.text.trim())&&l.confidence>=85&&l.y>header.y);
  const date=sex&&lines.find(l=>/^\d{2}[ ./-]?\d{2}[ ./-]?\d{4}$/.test(l.text.trim())&&l.confidence>=85&&l.x>sex.x+sex.h*3&&Math.abs(l.y-sex.y)<Math.max(l.h,sex.h));
  if(header&&sex&&date){
    const dateValue=date.text.trim().replace(/[ ./-]/g,'');
    identity.push('SEXE : '+sex.text.trim(),'DATE DE NAISSANCE : '+dateValue.slice(0,2)+'/'+dateValue.slice(2,4)+'/'+dateValue.slice(4));
    if(!lines.some(l=>l.label==='NOM'||l.label==='PRENOMS')){
      const names=lines.filter(l=>!l.label&&l.confidence>=75&&l.y>header.y+header.h&&l.y<sex.y-sex.h&&Math.abs(l.x-sex.x)<sex.h*2&&l.h>=sex.h*.85&&/^[\p{L}][\p{L}, '\u2019-]{1,100}$/u.test(l.text)&&!/NATIONAL|IDENTIT|PRENOM|GIVEN|SURNAME|FRANCAISE/i.test(l.text));
      if(names.length===2&&names[0].confidence>=85){identity.push('NOM : '+names[0].text,'PRENOMS : '+names[1].text.replace(/,/g,' '));}
    }
    if(!lines.some(l=>l.label==='LIEU DE NAISSANCE')){
      const places=lines.filter(l=>!l.label&&l.confidence>=85&&l.y>sex.y+sex.h&&l.y<sex.y+sex.h*3&&Math.abs(l.x-sex.x)<sex.h*2&&/^[\p{L}][\p{L} '\u2019()-]{1,100}$/u.test(l.text)&&!/DATE|DELIVR|EXPIR|NATIONAL|DOCUMENT/i.test(l.text));
      if(places.length===1)identity.push('LIEU DE NAISSANCE : '+places[0].text);
    }
  }
  return [...rowPairs.map(pair=>pair.text),...paired,...identity,...original].join('\n');
}
