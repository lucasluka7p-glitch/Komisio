import {includedDocument} from './document-matching';
import {registrationNumber} from './vehicle-identifiers';
import {differentBuyer,buyerKeys} from './buyer-evidence';
import {providerOcrFieldKeys} from './document-extraction';
export function mergeProviderSources(fields:unknown,files:{fieldKey?:string|null;extraction:unknown}[]){
 const values={...(fields as Record<string,string>)},candidates=new Map<string,Set<string>>(),conflicts=new Set<string>();
 for(const file of files.filter(includedDocument)){
  const e=(file.extraction||{}) as {providerFields?:unknown;providerConflicts?:unknown};
  const ignored=e.providerFields&&typeof e.providerFields==='object'&&differentBuyer(values,e.providerFields as Record<string,string>);
  if(Array.isArray(e.providerConflicts))for(const k of e.providerConflicts)if(typeof k==='string'&&!(ignored&&buyerKeys.includes(k)))conflicts.add(k);
  if(e.providerFields&&typeof e.providerFields==='object'&&!Array.isArray(e.providerFields))for(const [k,v]of Object.entries(e.providerFields)){
   if(k==='saleBuyerFullName'||k.startsWith('purchase')||ignored&&buyerKeys.includes(k))continue;
   if(!(providerOcrFieldKeys as readonly string[]).includes(k)||typeof v!=='string'||!v.trim())continue;
   const set=candidates.get(k)||new Set<string>();set.add(v.trim());candidates.set(k,set);
  }
 }
 for(const[k,set]of candidates)if(!values[k]?.trim()&&!conflicts.has(k)&&set.size===1)values[k]=[...set][0];
 return values;
}
export function providerVehicleIssues(files:{fieldKey?:string|null;extraction:unknown}[],selected?:string){
 const plates=new Set<string>(),pieces=new Map<string,Set<number>>();
 const chosen=selected&&registrationNumber(selected);if(chosen)plates.add(chosen);
 for(const [index,file] of files.entries()){
  if(!includedDocument(file))continue;
  const extraction=(file.extraction||{}) as {fields?:Record<string,string>;providerFields?:Record<string,string>};
  for(const value of [extraction.fields?.registration,extraction.providerFields?.registration,extraction.providerFields?.recordedRegistration]){
   const plate=value&&registrationNumber(value);if(plate){plates.add(plate);const ids=pieces.get(plate)||new Set<number>();ids.add(index+1);pieces.set(plate,ids);}
  }
 }
 return plates.size>1?['Pièces de plusieurs véhicules : '+[...plates].map(plate=>plate+(pieces.has(plate)?' (pièce '+[...pieces.get(plate)!].join(', ')+')':' (information saisie)')).join(' · ')+'.']:[];
}
export function providerCanonicalKey(key:string){
 const aliases:Record<string,string>={immatriculation:'registration',vin:'vin',numeroSerie:'vin',confirmerNumeroSerie:'vin',titulaireNom:'holderIdentity',identiteTitulaire:'holderIdentity',nomOuRaisonSociale:'holderIdentity',numeroFormule:'formulaNumber',numeroFormuleCI:'formulaNumber',ancienNom:'holderIdentity',champIdentite:'holderIdentity',identiteProfessionnel:'holderIdentity',nomPrenom:'holderIdentity',nomNaissance:'buyerLastName',acqNom:'buyerLastName',prenoms:'buyerFirstName',prenom:'buyerFirstName',acqPrenom:'buyerFirstName',dateNaissance:'buyerBirthDate',lieuNaissanceCommune:'buyerBirthPlace'};
 return aliases[key]||null;
}
