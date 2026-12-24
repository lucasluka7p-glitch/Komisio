import type {PresidentSivField} from './presidentsiv';
import {comparableText,textDate} from './labelled-text';
/** Expand our compact recap into explicit role labels before ordinary intake. */
export function expandCompactProviderReview(text:string){
 return text.split(/\r?\n/).map(line=>{
  const match=/^[^\p{L}\d]*([^:]{1,60}):\s*(.*)$/u.exec(line);if(!match)return line;
  const label=comparableText(match[1]),parts=match[2].split('·').map(v=>v.trim()).filter(Boolean);
  if(['titulaire','nouveau titulaire'].includes(label)&&parts.length>=3&&/^(?:monsieur|madame)$/i.test(parts[0])){
   const name=parts[1].replace(/^(?:particulier|personne physique)\s*[-–:]\s*/i,'');
   return ['Nouveau propriétaire :','Civilité : '+parts[0],'Nom : '+name,'Prénom : '+parts[2],...(parts[3]&&!/^personne physique$/i.test(parts[3])?['Nom d’usage : '+parts[3]]:[])].join('\n');
  }
  if(['titulaire','nouveau titulaire'].includes(label)&&parts.length===3&&/^(?:personne morale|soci[ée]t[ée])$/i.test(parts[2]))return ['Nouveau titulaire : Société','Raison sociale : '+parts[0],'SIRET : '+parts[1]].join('\n');
  if(label==='ancien titulaire'&&parts.length===2&&/^personne (?:physique|morale)$/i.test(parts[1]))return 'Type de l’ancien titulaire : '+parts[1]+'\nIdentité ancien titulaire : '+parts[0];
  if(label==='naissance'&&parts.length>=2&&textDate(parts[0])){
   const tail=parts.slice(2).filter(v=>!/^n[ée]\(e\)/i.test(v));
   return ['Nouveau propriétaire :','Date de naissance : '+parts[0],'Lieu de naissance : '+parts[1],...(parts.some(v=>/^n[ée]\(e\) en france$/i.test(v))?['Pays de naissance : France']:[]),...tail.map(v=>/^(?:\d{2,3}|2[AB])$/i.test(v)?'Département de naissance : '+v:'Pays de naissance : '+v)].join('\n');
  }
  if(label==='adresse'&&parts.length>=3&&/^\d{5}$/.test(parts[1]))return 'Adresse de livraison : '+parts[0]+', '+parts[1]+' '+parts[2]+(parts.length>3?' '+parts.slice(3).join(' '):'');
  return line;
 }).join('\n');
}
/** Group every supplied value; detailed view keeps the original field labels. */
export function compactProviderReview(fields:PresidentSivField[]){
 const used=new Set<string>(),lines:string[]=[];
 const display=(f:PresidentSivField)=>f.key==='cotitulaireKind'&&f.value==='absent'?'Sans cotitulaire':f.type==='date'&&/^\d{4}-\d{2}-\d{2}$/.test(f.value)?f.value.slice(8)+'/'+f.value.slice(5,7)+'/'+f.value.slice(0,4):f.options?.find(o=>o.value===f.value)?.label||f.value;
 const group=(label:string,keys:string[])=>{
  const present=keys.flatMap(key=>fields.filter(f=>f.key===key&&f.value));if(!present.length)return;
  present.forEach(f=>used.add(f.key));lines.push(label+' : '+present.map(display).join(' · '));
 };
 group('🚗 Plaque',['immatriculation']);group('VIN',['vin','numeroSerie','confirmerNumeroSerie','vinConf']);group('CI',['numeroFormule','numeroFormuleCI','dateEmissionCertificat','dateCi','dateCI']);
 group('Ancien titulaire',['ancienNom','ancienType','ancienSiret']);
 group('👤 Nouveau titulaire',['civilite','nomNaissance','prenoms','prenom','nomUsage','raisonSociale','siret','nouveauType','typePersonne']);
 group('Naissance',['dateNaissance','lieuNaissanceCommune','neEtranger','lieuNaissanceDepartement','lieuNaissancePays']);
 group('📍 Adresse',['adresseLigne1','adresseCodePostal','adresseVille','adresseEtage','adresseImmeuble','adressePays']);
 group('Cotitulaire',fields.filter(f=>/^coti/.test(f.key)).map(f=>f.key));
 for(const f of fields)if(f.value&&!used.has(f.key))lines.push(f.label+' : '+display(f));
 return lines;
}
