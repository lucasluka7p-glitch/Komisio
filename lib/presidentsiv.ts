import { legalEntityNameIssue } from './siv24-guardrails';
import {suggestProviderValues} from './provider-inference';
/** Pure adapter for the supplier forms inspected on 22 November 2026.
 * Original Komisio fields are never mutated. This module performs no request.
 * Person types are reviewable suggestions from explicit identity/company facts.
 * Missing identities, dates, civilité and co-owner choices are not invented.
 */
export type PresidentSivField = {key:string;label:string;type:'text'|'date'|'select';value:string;required:boolean;options?:{value:string;label:string}[]};
export type PresidentSivPrepared = {demarcheType:string|null;clientName:string;payload:Record<string,unknown>;fields:PresidentSivField[];missing:string[];issues:string[];manualReview?:string;unsupportedReason?:string};
type Order = {number:number;serviceId:string;customerName:string;serviceName?:string;fields:unknown};
type Contract = 'CTVO_SIV_PRO'|'DA'|'CESSION'|'NONGAGE'|'WW'|'ECRA'|'MODIF'|'VE'|'ADR'|'FIV'|'IMMAT_NEUF';
export const PRESIDENTSIV_SERVICE_MAP:Readonly<Record<string,{demarcheType:Contract;label:string}>> = {
 'carte-grise':{demarcheType:'CTVO_SIV_PRO',label:'Changement de titulaire'},
 'carte-grise-sans-ct':{demarcheType:'CTVO_SIV_PRO',label:'Changement de titulaire · sans justificatif de CT joint'},
 achat:{demarcheType:'DA',label:'Déclaration d’achat'},
 cession:{demarcheType:'CESSION',label:'Déclaration de cession'},
 'situation-vehicule':{demarcheType:'NONGAGE',label:'Certificat de situation administrative'},
 ww:{demarcheType:'WW',label:'WW simple — immatriculation provisoire'},
 'ecrasement-carte-grise':{demarcheType:'ECRA',label:'Écrasement de carte grise'},
 'modification-technique':{demarcheType:'MODIF',label:'Modification technique'},
 'procedure-ve':{demarcheType:'VE',label:'Procédure VE'},
 'changement-adresse':{demarcheType:'ADR',label:'Changement d’adresse'},
 'fiche-identification':{demarcheType:'FIV',label:'Fiche d’identification du véhicule'},
 'certificat-non-gage':{demarcheType:'NONGAGE',label:'Certificat de non-gage'},
 'immatriculation-neuf':{demarcheType:'IMMAT_NEUF',label:'Immatriculation d’un véhicule neuf'},
};
const personOptions=[{value:'PHYSIQUE',label:'Personne physique'},{value:'MORALE',label:'Personne morale'}];
const identityKeys=['civilite','nomNaissance','prenoms','nomUsage','dateNaissance','lieuNaissanceCommune','neEtranger','lieuNaissanceDepartement','lieuNaissancePays'];
const coIdentityKeys=['cotiCivilite','cotiNomNaissance','cotiPrenoms','cotiNomUsage','cotiDateNaissance','cotiLieuNaissanceCommune','cotiNeEtranger','cotiLieuNaissanceDepartement','cotiLieuNaissancePays'];
const wwTechnical=[['tvv','TVV'],['cylindree','Cylindrée (cm³)'],['puissanceNette','Puissance nette (kW)'],['puissanceFiscale','Puissance fiscale (P.6)'],['ptTechnique','PT technique admissible'],['ptac','PTAC'],['ptra','PTRA'],['puissanceMasse','Puissance / masse'],['ptEnService','PT en service'],['ptav','PTAV'],['placesAssises','Places assises'],['placesDebout','Places debout'],['numeroReception','Numéro de réception'],['vitesseMax','Vitesse maximale'],['niveauSonore','Niveau sonore'],['vitesseMoteur','Vitesse moteur'],['co2','CO₂'],['classeEnvironnement','Classe environnement']] as const;
const modificationKeys=['marque','tvv','nomCommercial','ptTechnique','ptac','ptra','ptEnService','ptav','categorie','genre','carrosserieCe','carrosserieNational','numeroReception','classeEnvironnement','cylindree','puissanceNette','energie','puissanceCv','puissanceMasse','placesAssises','placesDebout','niveauSonore','vitesseMoteur','co2'];
const technicalLabels:Record<string,string>={"nomCommercial": "Dénomination commerciale (D.3)", "masseF1": "Masse maximale technique (F.1)", "masseF2": "Masse maximale en service (F.2)", "masseG1": "Masse en ordre de marche (G.1)", "categorieCe": "Catégorie CE (J)", "genreNational": "Genre national (J.1)", "carrosserieNationale": "Carrosserie nationale (J.3)", "cylindree": "Cylindrée (P.1)", "puissanceNette": "Puissance nette (P.2)", "energie": "Énergie (P.3)", "puissanceFiscale": "Puissance fiscale (P.6)", "placesAssises": "Places assises (S.1)", "co2": "CO₂ (V.7)", "marque": "Marque (D.1)", "tvv": "Type variante version (D.2)", "ptTechnique": "Masse maximale technique (F.1)", "ptac": "PTAC (F.2)", "ptra": "PTRA (F.3)", "ptEnService": "Masse en service (G)", "ptav": "Poids à vide (G.1)", "categorie": "Catégorie CE (J)", "genre": "Genre national (J.1)", "carrosserieCe": "Carrosserie CE (J.2)", "carrosserieNational": "Carrosserie nationale (J.3)", "numeroReception": "Numéro de réception (K)", "classeEnvironnement": "Classe environnementale (V.9)", "puissanceCv": "Puissance fiscale (P.6)", "puissanceMasse": "Rapport puissance / masse (Q)", "placesDebout": "Places debout (S.2)", "niveauSonore": "Niveau sonore (U.1)", "vitesseMoteur": "Régime moteur (U.2)"};
const newColors=[{"value": "07", "label": "Beige clair"}, {"value": "17", "label": "Beige fonce"}, {"value": "09", "label": "Blanc"}, {"value": "06", "label": "Bleu clair"}, {"value": "16", "label": "Bleu fonce"}, {"value": "08", "label": "Gris clair"}, {"value": "18", "label": "Gris fonce"}, {"value": "99", "label": "Inconnu"}, {"value": "04", "label": "Jaune clair"}, {"value": "14", "label": "Jaune fonce"}, {"value": "01", "label": "Marron clair"}, {"value": "11", "label": "Marron fonce"}, {"value": "10", "label": "Noir"}, {"value": "03", "label": "Orange clair"}, {"value": "13", "label": "Orange fonce"}, {"value": "02", "label": "Rouge clair"}, {"value": "12", "label": "Rouge fonce"}, {"value": "05", "label": "Vert clair"}, {"value": "15", "label": "Vert fonce"}];
const newTechnical=['nomCommercial','masseF1','masseF2','masseG1','categorieCe','genreNational','carrosserieNationale','cylindree','puissanceNette','energie','puissanceFiscale','placesAssises','co2'];
const holderKeys=['immatriculation','vin','numeroFormule','dateEmissionCertificat','titulaireType','titulaireNom','titulaireSiret'];
const addressKeys=['adresseEtage','adresseImmeuble','adresseLigne1','adresseCodePostal','adresseVille','adressePays'];
const KEYS:Record<Contract,readonly string[]>={
 CTVO_SIV_PRO:['immatriculation','vin','ancienType','ancienNom','ancienSiret','numeroFormule','dateEmissionCertificat','nouveauType',...identityKeys,'raisonSociale','siret','adresseEtage','adresseImmeuble','adresseLigne1','adresseCodePostal','adresseVille','cotitulaireKind',...coIdentityKeys,'cotiRaisonSociale','cotiSiret'],
 DA:['dateDeclaration','dateAchat','heureAchat','immatriculation','vin','numeroFormule','dateCi','identiteProfessionnel','siretProfessionnel','siretEtablissement','raisonSocialeEtablissement','etage','immeuble','numeroVoie','typeVoie','libelleVoie','lieuDit','adresseCodePostal','adresseVille'],
 CESSION:['dateDeclaration','dateCession','heureCession','immatriculation','vin','numeroFormuleCI','dateCI','champIdentite','siren','acquereurType','acqNom','acqPrenom','acqSexe','acqRaisonSociale','acqSiret','acqEtage','acqImmeuble','acqNumero','acqTypeVoie','acqLibelle','acqLieuDit','acqCp','acqVille'],
 NONGAGE:['immatriculation','datePremiereImmatriculation','dateCertificatImmatriculation','nomPrenom','raisonSociale'],
 WW:['exportVehicule','vin','vinConf','marque','nomCommercial','categorieCe','genreNational',...wwTechnical.map(([key])=>key),'energie','carrosserieCe','carrosserieNational','typePersonne','raisonSociale','siret',...identityKeys.map(key=>key==='prenoms'?'prenom':key),'adresseEtage','adresseImmeuble','adresseLigne1','adresseCodePostal','adresseVille','adressePays','cotitulaireKind',...coIdentityKeys.map(key=>key==='cotiPrenoms'?'cotiPrenom':key),'cotiRaisonSociale','cotiSiret'],
 ECRA:[],
 MODIF:[...holderKeys,...modificationKeys.map(k=>'modif'+k[0].toUpperCase()+k.slice(1))],
 VE:['immatriculation','vin','numeroFormule','dateCi','identiteTitulaire','siret'],
 ADR:[...holderKeys,...addressKeys],
 FIV:['immatriculation','vin','numeroFormule','dateEmissionCertificat','nomOuRaisonSociale','siret'],
 IMMAT_NEUF:['reception','numeroSerie','confirmerNumeroSerie','marque','typeVarianteVersion','couleurNuance','vehiculeAgricole','plusieursEtapes','numeroCnit','numeroReception',...newTechnical,'typePersonne',...identityKeys,'raisonSociale','siret',...addressKeys],
};
KEYS.ECRA=[...KEYS.CTVO_SIV_PRO,'ecraType','ecraRaisonSociale','ecraSiret',...identityKeys.map(k=>'ecra'+k[0].toUpperCase()+k.slice(1))];
// The provisional certificate's serial is local evidence only, never a SIV formula.
KEYS.CTVO_SIV_PRO=[...KEYS.CTVO_SIV_PRO,'cpiOrderNumber'];
export const wwReview='Plaque WW provisoire. Aucun numéro de formule à fournir. Après confirmation, l’équipe vérifiera le dossier dans Komisio avant toute démarche auprès du fournisseur.';
export function provisionalPlate(plate:string){
 return /^WW\d{3}[A-Z]{2}$/.test(upper(plate).replace(/[ -]/g,''));
}
export function presidentSivOverrideKeys(serviceId:string):readonly string[]{return KEYS[PRESIDENTSIV_SERVICE_MAP[serviceId]?.demarcheType]||[];}
const text=(value:string)=>value.normalize('NFC').replace(/[\p{Cf}\u0000-\u001f\u007f]/gu,' ').replace(/\s+/g,' ').trim();
const upper=(value:string)=>text(value).toUpperCase();
const nullable=(value:string)=>value||null;
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function isoDate(value:string):string|null{
 const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value)||/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)?.map((v,i,a)=>i===1?a[3]:i===3?a[1]:v);
 if(!match)return null;const [year,month,day]=match.slice(1).map(Number),date=new Date(0);date.setUTCFullYear(year,month-1,day);date.setUTCHours(0,0,0,0);
 return year>0&&date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day?`${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`:null;
}
function plateKind(value:string):'SIV'|'FNI'|'CYCLO'|null{
 const valueCompact=upper(value).replace(/[\s-]/g,''),siv=/^([A-HJ-NP-TV-Z]{2})(\d{3})([A-HJ-NP-TV-Z]{2})$/.exec(valueCompact);
 if(siv)return siv[2]!=='000'&&siv[1]!=='SS'&&siv[3]!=='SS'?'SIV':null;
 const fni=/^([1-9]\d{0,3})([A-HJ-NP-Z]{1,3})(\d{2,3}|2[AB])$/.exec(valueCompact);
 if(fni){const dep=Number(fni[3]),validDep=/^2[AB]$/.test(fni[3])||(fni[3].length===2?dep>=1&&dep<=95:dep>=971&&dep<=976);return fni[1].length+fni[2].length<=6&&validDep?'FNI':null;}
 const cyclo=/^[A-HJ-NP-TV-Z]{1,2}(\d{2,3})[A-HJ-NP-TV-Z]$/.exec(valueCompact);return cyclo&&Number(cyclo[1])>0?'CYCLO':null;
}
/** Split only an explicit single French postcode and an unambiguous trailing city. */
export function splitPresidentSivFrenchAddress(input:string):{ligne1:string;codePostal:string;ville:string}|null{
 const raw=text(input),matches=[...raw.matchAll(/(?<!\d)\d{5}(?!\d)/g)];if(matches.length!==1)return null;
 const cleanCity=(value:string)=>value.replace(/^[\s,;]+/g,'').replace(/(?:[\s,;(]+)?FRANCE\s*\)?$/i,'').replace(/[\s,;]+$/g,'').trim();
 const validCity=(value:string)=>!!value&&(/^[\p{L}\p{M}\s'’.-]+$/u.test(value)||/^(?:PARIS|LYON|MARSEILLE)\s+(?:0?[1-9]|1\d|20)(?:ER|ERE|E|EME)?$/i.test(value))&&!/\b(?:CEDEX|BP|CS)\b/i.test(value);
 const reverse=/^(.+?)[,;]\s*([\p{L}\p{M}\s'’.-]+)[,;]\s*(\d{5})(?:(?:[\s,;(]+)?FRANCE\s*\)?)?\s*$/iu.exec(raw);
 if(reverse&&reverse[1].trim().length>=3&&/\p{L}{2}/u.test(reverse[1])&&validCity(cleanCity(reverse[2])))return {ligne1:reverse[1].trim(),ville:upper(cleanCity(reverse[2])),codePostal:reverse[3]};
 const match=matches[0],ligne1=raw.slice(0,match.index).replace(/[\s,;\-]+$/g,'').trim(),ville=cleanCity(raw.slice(match.index!+5));
 if(!ligne1||ligne1.length<3||!/\p{L}{2}/u.test(ligne1)||!validCity(ville))return null;
 return {ligne1,codePostal:match[0],ville:upper(ville)};
}
class Builder{
 fields:PresidentSivField[]=[];missing:string[]=[];issues:string[]=[];values:Record<string,string>;
 constructor(values:Record<string,string>){this.values={...values};}
 field(key:string,label:string,required=false,type:PresidentSivField['type']='text',options?:PresidentSivField['options']):string{
  let value=text(this.values[key]||'');if(type==='date'&&value)value=isoDate(value)||value;
  if(value&&/siret|siren/i.test(key)&&/^[\d\s.\-]+$/.test(value))value=value.replace(/[\s.\-]/g,'');
  if(type==='select'&&options){const normalized=options.find(option=>option.value.toUpperCase()===value.toUpperCase());if(normalized)value=normalized.value;}
  this.values[key]=value;this.fields.push({key,label,type,value,required,...(options?{options}:{})});
  if(!value&&required)this.missing.push(key);
  if(value&&type==='date'&&!isoDate(value))this.issues.push(`${label} : date invalide (JJ/MM/AAAA ou AAAA-MM-JJ).`);
  if(value&&options&&!options.some(option=>option.value===value))this.issues.push(`${label} : choix invalide.`);
  if(value&&/^(?:nomNaissance|prenoms|prenom|acqNom|acqPrenom)$/.test(key)&&/\b(?:nouveau|ancien)\s+(?:titulaire|propri[ée]taire)\b|\bpersonne (?:physique|morale)\b/i.test(value))this.issues.push(`${label} : retirez le libellé du rôle et indiquez uniquement l’identité.`);
  if(value&&/^(?:nomNaissance|prenoms|prenom|acqNom|acqPrenom)$/.test(key)&&/^(?:particulier|soci[ée]t[ée])\s*[-–:·]/i.test(value))this.issues.push(`${label} : séparez le choix particulier/société de l’identité.`);
  if(value&&key==='adresseVille'&&/^(?:particulier|soci[ée]t[ée]|personne physique|personne morale)$/i.test(value.replace(/^[-–\s]+/,'')))this.issues.push('Ville : indiquez une commune, sans le choix particulier/société.');
  if(value&&key==='adresseLigne1'&&/\b(?:aucun|sans|pas de)\s+cotitulaire\b/i.test(value))this.issues.push(`${label} : indiquez uniquement l’adresse, sans le choix du cotitulaire.`);
  if(value&&key==='marque'&&(/\d{5}/.test(value)||this.values.vin&&value.replace(/\s/g,'').length>=8&&this.values.vin.toUpperCase().includes(value.replace(/\s/g,'').toUpperCase())))this.issues.push('Marque : vérifiez le champ D.1 de la carte grise ; un fragment du VIN ne constitue pas une marque.');
  if(value.length>5000)this.issues.push(`${label} : valeur trop longue.`);
  return value;
 }
 pattern(key:string,label:string,required:boolean,regex:RegExp,message:string){const value=this.field(key,label,required);if(value&&!regex.test(value))this.issues.push(`${label} : ${message}.`);return value;}
 date(key:string,label:string,required:boolean){return this.field(key,label,required,'date');}
 select(key:string,label:string,required:boolean,options:NonNullable<PresidentSivField['options']>){return this.field(key,label,required,'select',options);}
}
function initialValues(order:Order,contract:Contract):Record<string,string>{
 const source=plain(order.fields)?order.fields:{},values:Record<string,string>={};
 for(const key of KEYS[contract])if(typeof source[key]==='string')values[key]=source[key] as string;
 const copy=(key:string,...aliases:string[])=>{if(values[key])return;for(const alias of aliases){if(typeof source[alias]==='string'&&text(source[alias] as string)){values[key]=source[alias] as string;return;}}};
 copy('immatriculation','registration');copy('vin','vin');
 copy('numeroSerie','vin');copy('confirmerNumeroSerie','vin');copy('numeroFormule','formulaNumber');copy('dateEmissionCertificat','certificateIssueDate');copy('dateCi','certificateIssueDate');
 copy('identiteTitulaire','holderIdentity');copy('nomOuRaisonSociale','holderIdentity');copy('titulaireNom','holderIdentity');copy('titulaireType','holderPersonType');copy('titulaireSiret','holderSiret');
 if(['ADR'].includes(contract)&&typeof source.deliveryAddress==='string'){const a=splitPresidentSivFrenchAddress(source.deliveryAddress);if(a){values.adresseLigne1 ||= a.ligne1;values.adresseCodePostal ||= a.codePostal;values.adresseVille ||= a.ville;values.adressePays ||= 'France';}}
 if(contract==='CTVO_SIV_PRO'||contract==='ECRA'||contract==='WW'||contract==='IMMAT_NEUF'){
  if(contract==='CTVO_SIV_PRO'||contract==='ECRA'){copy('ancienNom','holderIdentity');copy('ancienType','holderPersonType');copy('ancienSiret','holderSiret');copy('numeroFormule','formulaNumber');copy('dateEmissionCertificat','certificateIssueDate');}
  else{copy('vinConf','vin');copy('puissanceFiscale','fiscalPower');}
  if(contract==='WW'){copy('nomNaissance','lastName');copy('prenom','firstName');copy('dateNaissance','birthDate');copy('lieuNaissanceCommune','holderBirthPlace');copy('lieuNaissanceDepartement','holderBirthDepartment');}
  if(contract!=='WW'){copy('nouveauType','buyerPersonType');copy('typePersonne','buyerPersonType');}
  copy('nomNaissance','buyerLastName');copy(contract==='WW'?'prenom':'prenoms','buyerFirstName');copy('dateNaissance','buyerBirthDate');copy('lieuNaissanceCommune','buyerBirthPlace');copy('lieuNaissanceDepartement','buyerBirthDepartment');
  if(contract==='ECRA')copy('immatriculation','recordedRegistration');
  if(contract==='ECRA'&&(!source.recordedRegistration||upper(String(source.recordedRegistration)).replace(/[\s-]/g,'')===upper(values.immatriculation||'').replace(/[\s-]/g,''))){
    copy('ecraNomNaissance','recordedBuyerLastName');copy('ecraPrenoms','recordedBuyerFirstName');copy('ecraType','recordedBuyerPersonType');
  }
  const sex=contract==='WW'&&typeof source.holderSex==='string'?upper(source.holderSex):typeof source.buyerSex==='string'?upper(source.buyerSex):'';if(!values.civilite&&(sex==='M'||sex==='F'))values.civilite=sex==='M'?'M':'MME';
  const personKey=contract==='WW'||contract==='IMMAT_NEUF'?'typePersonne':'nouveauType';
  if(!values[personKey]&&values.dateNaissance&&(values.prenoms||values.prenom)&&(sex==='M'||sex==='F'))values[personKey]='PHYSIQUE';
  const birth=values.lieuNaissanceCommune||'',explicitDepartment=/^(.*?)\s*\((0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])\)$/.exec(birth);
  if(explicitDepartment){values.lieuNaissanceCommune=explicitDepartment[1].trim();if(!values.lieuNaissanceDepartement)values.lieuNaissanceDepartement=explicitDepartment[2];}
  copy('lieuNaissancePays',contract==='WW'?'holderBirthCountry':'buyerBirthCountry');
  // An explicitly printed French birth department establishes the form's
  // France/abroad branch. Nationality, names and delivery never establish it.
  if(!values.neEtranger){
    if(values.lieuNaissancePays)values.neEtranger=/^(?:FRANCE|FRA|FR)$/i.test(values.lieuNaissancePays)?'false':'true';
    else if(/^(?:0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])$/.test(values.lieuNaissanceDepartement||''))values.neEtranger='false';
  }
  const addressSource=contract==='WW'?source.holderAddress:source.deliveryAddress;
  if(typeof addressSource==='string'){if(!/\b\d{5}\b/.test(addressSource)&&/\b\d{1,5}\s+(?:rue|avenue|boulevard|bd|chemin|route|impasse|allée|allee|place|quai|cours)\b/i.test(addressSource))values.adresseLigne1 ||= text(addressSource);const address=splitPresidentSivFrenchAddress(addressSource);if(address){values.adresseLigne1 ||= address.ligne1;values.adresseCodePostal ||= address.codePostal;values.adresseVille ||= address.ville;}else{const pcMatches=[...text(addressSource).matchAll(/(?<!\d)\d{5}(?!\d)/g)];if(pcMatches.length===1){const before=text(addressSource).slice(0,pcMatches[0].index).replace(/[\s,;\-]+$/g,'').trim(),after=text(addressSource).slice(pcMatches[0].index!+5).replace(/(?:[\s,;(]+)?FRANCE\s*\)?$/i,'').trim();if(before.length>=3&&/\p{L}{2}/u.test(before)&&!after){values.adresseLigne1 ||= before;values.adresseCodePostal ||= pcMatches[0][0];}}}if(contract==='WW'&&/(?:^|[\s,;])FRANCE$/i.test(addressSource))values.adressePays ||= 'France';}
 }else if(contract==='DA'){
  copy('numeroFormule','formulaNumber');copy('dateCi','certificateIssueDate');copy('identiteProfessionnel','holderIdentity');
 }else if(contract==='CESSION'){
  copy('dateCession','saleDate');copy('numeroFormuleCI','formulaNumber');copy('dateCI','certificateIssueDate');copy('champIdentite','holderIdentity');copy('acqNom','buyerLastName');copy('acqPrenom','buyerFirstName');
  const sex=typeof source.buyerSex==='string'?upper(source.buyerSex):'';if(!values.acqSexe&&(sex==='M'||sex==='F'))values.acqSexe=sex==='M'?'H':'F';
 }else{
  copy('datePremiereImmatriculation','firstRegistration');copy('dateCertificatImmatriculation','certificateIssueDate');
  if(source.holderPersonType==='PHYSIQUE')copy('nomPrenom','holderIdentity');if(source.holderPersonType==='MORALE')copy('raisonSociale','holderIdentity');
 }
 return values;
}
function vehicle(b:Builder){const registration=upper(b.field('immatriculation','Immatriculation',true)),kind=plateKind(registration),vin=upper(b.pattern('vin','Numéro VIN',true,/^[A-Za-z0-9]{1,17}$/,'1 à 17 lettres ou chiffres attendus'));if(registration&&!kind)b.issues.push('Immatriculation : format SIV, FNI ou cyclomoteur invalide.');if(vin.length===17&&/[IOQ]/.test(vin))b.issues.push('Numéro VIN : les caractères I, O et Q doivent être vérifiés sur le document.');return {registration,kind,vin};}
function certificate(b:Builder,kind:ReturnType<typeof plateKind>,formulaKey:string,dateKey:string,mode:'CTVO'|'DA'|'CESSION'){
 const formula=upper(b.values[formulaKey]||''),date=text(b.values[dateKey]||''),sivFormula=kind==='SIV'&&mode==='CTVO',oneOf=mode==='DA'||mode==='CESSION'||kind==='FNI'||kind==='CYCLO'&&mode==='CTVO';
 // Plaque FNI (avant 2009) : pas de numéro de formule sur la carte grise. Seule la date d'émission (I) est demandée ;
 // un numéro de formule fourni manuellement reste accepté.
 const fni=kind==='FNI';
 const formulaValue=upper(b.pattern(formulaKey,'Numéro de formule du CI',sivFormula||!fni&&oneOf&&!formula&&!date,/^\d{4}[A-Za-z]{2}\d{5}$/,'format 2024AB12345 attendu'));
 if(!sivFormula){const dateValue=b.date(dateKey,'Date d’émission du CI',fni?!formula&&!date:oneOf&&!formula&&!date);if(mode==='CTVO'&&formulaValue&&dateValue)b.issues.push('Numéro de formule et date du CI : renseignez une seule des deux informations.');return {numeroFormule:nullable(formulaValue),dateCi:mode!=='CTVO'?nullable(isoDate(dateValue)||''):formulaValue?null:nullable(isoDate(dateValue)||'')};}
 // SIV uses the formula. A genuine CI issue date extracted from the same document is retained in the source, not submitted.
 return {numeroFormule:nullable(formulaValue),dateCi:null};
}
function identity(b:Builder,co=false,ww=false):Record<string,unknown>{
 const k=(key:string)=>{const name=ww&&key==='prenoms'?'prenom':key;return co?'coti'+name[0].toUpperCase()+name.slice(1):name;},prefix=co?'Cotitulaire · ':'';
 const civilite=b.select(k('civilite'),prefix+'Civilité',true,[{value:'M',label:'Monsieur'},{value:'MME',label:'Madame'}]),nomNaissance=upper(b.field(k('nomNaissance'),prefix+'Nom de naissance',true)),prenoms=upper(b.field(k('prenoms'),prefix+'Prénom(s)',true)),nomUsage=upper(b.field(k('nomUsage'),prefix+'Nom d’usage')),dateNaissance=ww?b.field(k('dateNaissance'),prefix+'Date de naissance (AAAA-MM-JJ ou année seule)',true):b.date(k('dateNaissance'),prefix+'Date de naissance',true),commune=upper(b.field(k('lieuNaissanceCommune'),prefix+'Commune de naissance',true));
 const foreign=b.select(k('neEtranger'),prefix+'Lieu de naissance',true,[{value:'false',label:'Né(e) en France'},{value:'true',label:'Né(e) à l’étranger'}]);
 const department=foreign!=='true'?upper(b.field(k('lieuNaissanceDepartement'),prefix+'Département de naissance',foreign==='false')):'',country=foreign==='true'?upper(b.field(k('lieuNaissancePays'),prefix+'Pays de naissance',true)):'';
 if(department&&!/^(?:\d{2,3}|2[AB])$/.test(department))b.issues.push(prefix+'Département de naissance : code invalide.');
 if(country==='FRANCE'&&foreign==='true')b.issues.push(prefix+'Pays de naissance : contredit le choix « à l’étranger ».');
 if(ww&&dateNaissance&&!/^\d{4}$/.test(dateNaissance)&&!isoDate(dateNaissance))b.issues.push(prefix+'Date de naissance : date ou année invalide.');
 const date=isoDate(dateNaissance);if(date&&date>new Date().toISOString().slice(0,10))b.issues.push(prefix+'Date de naissance : la date ne peut pas être future.');const wireDate=ww?(date?`${date.slice(8)}/${date.slice(5,7)}/${date.slice(0,4)}`:dateNaissance):date;
 return {civilite,nomNaissance,...(ww?{prenom:prenoms}:{prenoms}),nomUsage:nullable(nomUsage),dateNaissance:wireDate,lieuNaissanceCommune:commune,lieuNaissanceDepartement:foreign==='false'?nullable(department):null,lieuNaissancePays:foreign==='false'?'France':nullable(country)};
}
function cg(b:Builder,provisional=false):Record<string,unknown>{
 const {registration,kind,vin}=vehicle(b),oldType=b.select('ancienType','Type de l’ancien titulaire',!provisional,personOptions),oldName=upper(b.field('ancienNom','Identité de l’ancien titulaire',!provisional)),oldSiret=oldType==='MORALE'?b.pattern('ancienSiret','SIREN ou SIRET de l’ancien titulaire',false,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'):'',ci=provisional?{numeroFormule:null,dateCi:null}:certificate(b,kind,'numeroFormule','dateEmissionCertificat','CTVO');
 if(oldType==='MORALE'){const issue=legalEntityNameIssue('Identité de l’ancien titulaire',oldName);if(issue)b.issues.push(issue);}
 if(provisional){
  b.pattern('cpiOrderNumber','Numéro d’ordre du CPI WW',false,/^\d{10,11}$/,'10 ou 11 chiffres attendus');
  b.date('dateEmissionCertificat','Date du CPI',false);
 }
 const newType=b.select('nouveauType','Type du nouveau titulaire',true,personOptions),identite=newType==='PHYSIQUE'?identity(b):null,raisonSociale=newType==='MORALE'?upper(b.field('raisonSociale','Raison sociale du nouveau titulaire',true)):'',siret=newType==='MORALE'?b.pattern('siret','SIREN ou SIRET du nouveau titulaire',true,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'):'';
 if(newType==='MORALE'){const issue=legalEntityNameIssue('Raison sociale du nouveau titulaire',raisonSociale);if(issue)b.issues.push(issue);}
 const adresse={etage:nullable(b.field('adresseEtage','Étage, escalier, appartement')),immeuble:nullable(b.field('adresseImmeuble','Immeuble, résidence')),ligne1:b.field('adresseLigne1','Adresse du nouveau titulaire',true),codePostal:b.pattern('adresseCodePostal','Code postal',true,/^\d{5}$/,'5 chiffres attendus'),ville:upper(b.field('adresseVille','Ville',true)),pays:'France'};
 const co=b.select('cotitulaireKind','Cotitulaire du nouveau dossier',true,[{value:'absent',label:'Aucun cotitulaire'},...personOptions]);let cotitulaire:Record<string,unknown>={typePersonne:co};
 if(co==='PHYSIQUE')cotitulaire={typePersonne:co,identite:identity(b,true)};else if(co==='MORALE'){const cotiRaisonSociale=upper(b.field('cotiRaisonSociale','Raison sociale du cotitulaire',true));const issue=legalEntityNameIssue('Raison sociale du cotitulaire',cotiRaisonSociale);if(issue)b.issues.push(issue);cotitulaire={typePersonne:co,raisonSociale:cotiRaisonSociale,siret:b.pattern('cotiSiret','SIREN ou SIRET du cotitulaire',true,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus')};}
 return {typeDocumentSortie:kind==='FNI'?'CPI':'AECT',vehicule:{immatriculation:registration,vin,marque:null,modele:null,datePremiereImmatriculation:null,puissanceFiscale:null},ancienTitulaire:{typePersonne:oldType,nomOuRaisonSociale:oldName,numeroFormule:ci.numeroFormule,dateEmissionCertificat:ci.dateCi,siret:nullable(oldSiret)},nouveauTitulaire:{typePersonne:newType,identite,adresse,adresseExpedition:null,siret:nullable(siret),raisonSociale:nullable(raisonSociale)},cotitulaire};
}
function declarationDates(b:Builder,sale:boolean){
 const dateDeclaration=b.date('dateDeclaration','Date de déclaration',true),key=sale?'dateCession':'dateAchat',date=b.date(key,sale?'Date de cession':'Date d’achat',true),timeKey=sale?'heureCession':'heureAchat',time=b.field(timeKey,sale?'Heure de cession':'Heure d’achat',true).replace(/[hH]/,':');
 if(time&&!/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(time))b.issues.push((sale?'Heure de cession':'Heure d’achat')+' : heure HH:MM invalide.');
 if(isoDate(dateDeclaration)&&isoDate(date)&&date>dateDeclaration)b.issues.push('La date d’achat ou de cession ne peut pas suivre la date de déclaration.');
 return {dateDeclaration:isoDate(dateDeclaration),date:isoDate(date),time};
}
function da(b:Builder):Record<string,unknown>{
 const dates=declarationDates(b,false),{registration,kind,vin}=vehicle(b),ci=certificate(b,kind,'numeroFormule','dateCi','DA');
 const identiteProfessionnel=upper(b.field('identiteProfessionnel','Identité du titulaire ou du professionnel',true)),siretProfessionnel=b.pattern('siretProfessionnel','SIREN/SIRET du professionnel',false,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'),raisonSocialeEtablissement=upper(b.field('raisonSocialeEtablissement','Raison sociale de l’établissement',true)),etablissementAcquereur={siret:b.pattern('siretEtablissement','SIREN ou SIRET de l’établissement acquéreur',true,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'),raisonSociale:raisonSocialeEtablissement};
 {const issue=legalEntityNameIssue('Raison sociale de l’établissement',raisonSocialeEtablissement);if(issue)b.issues.push(issue);}
 const adresseProfessionnel={etage:nullable(upper(b.field('etage','Étage / escalier / appartement'))),immeuble:nullable(upper(b.field('immeuble','Immeuble / résidence'))),numeroVoie:nullable(b.field('numeroVoie','Numéro de voie')),typeVoie:nullable(upper(b.field('typeVoie','Type de voie'))),libelleVoie:upper(b.field('libelleVoie','Libellé de la voie',true)),lieuDit:nullable(upper(b.field('lieuDit','Lieu-dit / BP'))),codePostal:b.pattern('adresseCodePostal','Code postal',true,/^\d{5}$/,'5 chiffres attendus'),ville:upper(b.field('adresseVille','Bureau distributeur',true))};
 return {typeDocumentSortieAttendu:'AEDA',declarationAchat:{dateDeclaration:dates.dateDeclaration,dateAchat:dates.date,heureAchat:dates.time,immatriculation:registration,vin,numeroFormule:ci.numeroFormule,dateCi:ci.dateCi,identiteProfessionnel,siretProfessionnel:nullable(siretProfessionnel),etablissementAcquereur,adresseProfessionnel}};
}
function cession(b:Builder):Record<string,unknown>{
 const dates=declarationDates(b,true),{registration,kind,vin}=vehicle(b),ci=certificate(b,kind,'numeroFormuleCI','dateCI','CESSION'),champIdentite=upper(b.field('champIdentite','Identité du titulaire ou du professionnel',true)),siren=b.pattern('siren','SIREN/SIRET du professionnel',false,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'),typePersonne=b.select('acquereurType','Type d’acquéreur',true,personOptions);
 const nom=typePersonne==='PHYSIQUE'?upper(b.field('acqNom','Nom de l’acquéreur',true)):'',prenom=typePersonne==='PHYSIQUE'?upper(b.field('acqPrenom','Prénom de l’acquéreur',true)):'',sexe=typePersonne==='PHYSIQUE'?b.select('acqSexe','Sexe de l’acquéreur',true,[{value:'H',label:'Masculin'},{value:'F',label:'Féminin'}]):'',raisonSociale=typePersonne==='MORALE'?upper(b.field('acqRaisonSociale','Raison sociale de l’acquéreur',true)):'',siret=typePersonne==='MORALE'?b.pattern('acqSiret','SIREN ou SIRET de l’acquéreur',true,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'):'';
 if(typePersonne==='MORALE'){const issue=legalEntityNameIssue('Raison sociale de l’acquéreur',raisonSociale);if(issue)b.issues.push(issue);}
 const adresse={etage:nullable(b.field('acqEtage','Étage / escalier / appartement')),immeuble:nullable(b.field('acqImmeuble','Immeuble / résidence')),numeroVoie:nullable(b.field('acqNumero','Numéro de voie')),typeVoie:nullable(b.field('acqTypeVoie','Type de voie')),libelleVoie:upper(b.field('acqLibelle','Libellé de la voie',true)),lieuDit:nullable(b.field('acqLieuDit','Lieu-dit / BP')),codePostal:b.pattern('acqCp','Code postal de l’acquéreur',true,/^\d{5}$/,'5 chiffres attendus'),ville:upper(b.field('acqVille','Bureau distributeur',true))};
 return {typeDocumentSortieAttendu:'AEDC',declarationCession:{dateDeclaration:dates.dateDeclaration,dateCession:dates.date,heureCession:dates.time,immatriculation:registration,vin,numeroFormuleCI:ci.numeroFormule,dateCI:ci.dateCi,champIdentite,siren:nullable(siren),acquereur:{typePersonne,nom:nullable(nom),prenom:nullable(prenom),sexe:nullable(sexe),raisonSociale:nullable(raisonSociale),siret:nullable(siret),adresse}}};
}
function nongage(b:Builder):Record<string,unknown>{
 const immatriculation=upper(b.field('immatriculation','Immatriculation',true));if(immatriculation&&!plateKind(immatriculation))b.issues.push('Immatriculation : format SIV, FNI ou cyclomoteur invalide.');
 const datePremiereImmatriculation=b.date('datePremiereImmatriculation','Première immatriculation (B)',true),dateCertificatImmatriculation=b.date('dateCertificatImmatriculation','Date du certificat d’immatriculation (I)',true),nom=upper(b.field('nomPrenom','Nom et prénom du titulaire',!text(b.values.nomPrenom||'')&&!text(b.values.raisonSociale||''))),raison=upper(b.field('raisonSociale','Raison sociale du titulaire'));
 if(nom&&raison)b.issues.push('Titulaire : renseignez le nom et prénom ou la raison sociale, pas les deux.');if(nom.length>161||raison.length>80)b.issues.push('Identité du titulaire : valeur trop longue.');
 {const issue=legalEntityNameIssue('Raison sociale du titulaire',raison);if(issue)b.issues.push(issue);}
 return {immatriculation,datePremiereImmatriculation:isoDate(datePremiereImmatriculation),dateCertificatImmatriculation:isoDate(dateCertificatImmatriculation),nomPrenom:nullable(nom),raisonSociale:nullable(raison)};
}
function ww(b:Builder):Record<string,unknown>{
 const options=(values:readonly string[])=>values.map(value=>({value,label:value}));
 const exportChoice=b.select('exportVehicule','Véhicule destiné à l’exportation',true,[{value:'false',label:'Non'},{value:'true',label:'Oui'}]),vin=upper(b.pattern('vin','Numéro VIN',true,/^[A-Za-z0-9]{1,17}$/,'1 à 17 lettres ou chiffres attendus')),confirmation=upper(b.field('vinConf','Confirmation du VIN',true));
 if(vin&&confirmation&&vin!==confirmation)b.issues.push('Confirmation du VIN : les numéros diffèrent.');
 const vehicule:Record<string,unknown>={natureImmatProvisoire:exportChoice==='true'?'VODE':'VODI',
  // These three constants are emitted verbatim by the inspected supplier form (module e2).
  typeReception:'NA',couleur:'99',vehiculeAgricole:false,vin,marque:b.field('marque','Marque',true),nomCommercial:b.field('nomCommercial','Nom commercial',true)};
 for(const [key,label]of wwTechnical)vehicule[key]=nullable(b.field(key,label));
 vehicule.categorieCe=b.select('categorieCe','Catégorie CE (J)',true,options(['M1','M2','M3','N1','N2','N3','L1e','L2e','L3e','L4e','L5e','L6e','L7e','O1','O2','O3','O4','T1','T2','T3','T4','T5','C1','C2','C3','C4','C5','R1','R2','R3','R4']));
 vehicule.genreNational=b.select('genreNational','Genre national (J.1)',true,options(['VP','CTTE','CAM','TCP','TRA','TRR','REM','SREM','SRAT','CL','MTL','MTT1','MTT2','TM','QUAD','CYCL','MAGA','VASP']));
 vehicule.energie=nullable(b.select('energie','Énergie (P.3)',false,options(['ES','GO','EL','EE','EH','GH','EG','GN','GP','FE','H2','AC','NE'])));
 vehicule.carrosserieCe=nullable(b.select('carrosserieCe','Carrosserie CE (J.2)',false,options(['AA','AB','AC','AD','AE','AF','AG','BA','BB','BC','BD','BE','SA','SB'])));
 vehicule.carrosserieNational=nullable(b.select('carrosserieNational','Carrosserie nationale (J.3)',false,options(['CI','CTTE','FOURGON','BENNE','PLATEAU','BREAK','BERLINE'])));
 const typePersonne=b.select('typePersonne','Type du titulaire WW',true,personOptions),pays=b.field('adressePays','Pays de résidence du titulaire',true),france=/^(?:FRANCE|FR|FRA)$/i.test(pays),company=typePersonne==='MORALE';
 let titulaire:Record<string,unknown>;
 if(company){const raisonSociale=b.field('raisonSociale','Raison sociale du titulaire',true),siret=france?b.pattern('siret','SIREN ou SIRET du titulaire',true,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'):'';const issue=legalEntityNameIssue('Raison sociale du titulaire',raisonSociale);if(issue)b.issues.push(issue);if(!france&&raisonSociale.length>200)b.issues.push('Raison sociale du titulaire : 200 caractères maximum.');titulaire={typePersonne,raisonSociale,siret:nullable(siret)};}
 else titulaire={typePersonne,identite:typePersonne==='PHYSIQUE'?identity(b,false,true):null};
 if(!company||!france){
  const etage=b.field('adresseEtage','Étage / escalier / appartement'),immeuble=b.field('adresseImmeuble','Immeuble / résidence'),ligne1=b.field('adresseLigne1','Adresse du titulaire',true),codePostal=france?b.pattern('adresseCodePostal','Code postal',true,/^\d{5}$/,'5 chiffres attendus'):b.pattern('adresseCodePostal','Code postal étranger',false,/^[A-Za-z0-9][A-Za-z0-9 -]{0,11}$/,'1 à 12 caractères alphanumériques attendus'),ville=b.field('adresseVille','Ville',true);
  if(pays&&!france&&exportChoice!=='true')b.issues.push('Pays de résidence : une adresse étrangère nécessite le choix Export.');
  if(etage.length>38||immeuble.length>38)b.issues.push('Complément d’adresse : 38 caractères maximum.');if(!france&&(ligne1.length>80||`${codePostal} ${ville}`.trim().length>80))b.issues.push('Adresse étrangère : voie et code postal / ville limités à 80 caractères.');
  titulaire.adresse={etage:nullable(etage),immeuble:nullable(immeuble),ligne1,codePostal,ville,pays:france?'France':pays};
 }
 const co=b.select('cotitulaireKind','Cotitulaire du nouveau dossier',true,[{value:'absent',label:'Aucun cotitulaire'},...personOptions]);let cotitulaire:Record<string,unknown>={typePersonne:co};
 if(co==='PHYSIQUE')cotitulaire={typePersonne:co,identite:identity(b,true,true)};else if(co==='MORALE'){const cotiRaisonSociale=b.field('cotiRaisonSociale','Raison sociale du cotitulaire',true);const issue=legalEntityNameIssue('Raison sociale du cotitulaire',cotiRaisonSociale);if(issue)b.issues.push(issue);cotitulaire={typePersonne:co,raisonSociale:cotiRaisonSociale,siret:b.pattern('cotiSiret','SIREN ou SIRET du cotitulaire',true,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus')};}
 return {vehicule,titulaire,cotitulaire};
}
export function preparePresidentSiv(order:Order,overrides:Record<string,string>={}):PresidentSivPrepared{
 const clientName=text(`KOMISIO-${order.number} · ${order.customerName}`).slice(0,80),mapping=Object.hasOwn(PRESIDENTSIV_SERVICE_MAP,order.serviceId)?PRESIDENTSIV_SERVICE_MAP[order.serviceId]:null;
 if(order.serviceId==='situation-vehicule'&&order.serviceName&&/fiche|police|\bpo\b/i.test(order.serviceName))return {demarcheType:null,clientName,payload:{},fields:[],missing:[],issues:[],unsupportedReason:'Cet intitulé historique est ambigu. Choisissez explicitement la FIV ou le certificat de non-gage avant transmission.'};
 if(!mapping)return {demarcheType:null,clientName,payload:{},fields:[],missing:[],issues:Object.keys(overrides).length?['Aucun champ fournisseur n’est modifiable pour cette démarche non prise en charge.']:[],unsupportedReason:'Cette démarche ne dispose pas encore d’une correspondance fournisseur vérifiée. Traitement manuel requis.'};
 const allowed=new Set(KEYS[mapping.demarcheType]),values=initialValues(order,mapping.demarcheType),b=new Builder(values);
 if(!Number.isSafeInteger(order.number)||order.number<1)b.issues.push('Numéro de dossier invalide.');
 for(const [key,value]of Object.entries(overrides)){if(!allowed.has(key)){if(['CTVO_SIV_PRO','ECRA'].includes(mapping.demarcheType)&&['marque','modele'].includes(key))continue;b.issues.push(`Champ fournisseur inconnu : ${text(key)}.`);continue;}if(typeof value!=='string'){b.issues.push(`Le champ ${key} doit être un texte.`);continue;}b.values[key]=value;}
 b.issues.push(...suggestProviderValues(b.values,mapping.demarcheType));
 const builders:Record<Contract,(b:Builder)=>Record<string,unknown>>={CTVO_SIV_PRO:cg,DA:da,CESSION:cession,WW:ww,NONGAGE:nongage,ECRA:ecra,ADR:adr,VE:ve,FIV:fiv,MODIF:modif,IMMAT_NEUF:newVehicle};
 if(mapping.demarcheType==='CTVO_SIV_PRO'&&provisionalPlate(b.values.immatriculation||'')){
  cg(b,true);
  return {demarcheType:null,manualReview:wwReview,clientName,payload:{},fields:b.fields,missing:[...new Set(b.missing)],issues:b.issues};
 }
 const payload=builders[mapping.demarcheType](b);
 return {demarcheType:mapping.demarcheType,clientName,payload:b.missing.length||b.issues.length?{}:payload,fields:b.fields,missing:[...new Set(b.missing)],issues:[...new Set(b.issues)]};
}

function address(b:Builder){
 const pays=b.field('adressePays','Pays de résidence',true),france=/^(?:France|FR|FRA)$/i.test(pays);
 return {etage:nullable(b.field('adresseEtage','Étage / appartement')),immeuble:nullable(b.field('adresseImmeuble','Immeuble')),ligne1:b.field('adresseLigne1','Adresse',true),codePostal:b.pattern('adresseCodePostal','Code postal',true,france?/^\d{5}$/:/^[A-Za-z0-9 -]{1,12}$/,'code postal invalide'),ville:upper(b.field('adresseVille','Ville',true)),pays:france?'France':pays};
}
function holderVehicle(b:Builder,requireSiret=false){
 const {registration,kind,vin}=vehicle(b),ci=certificate(b,kind,'numeroFormule','dateEmissionCertificat','CTVO'),type=b.select('titulaireType','Type du titulaire',true,personOptions);
 const nomOuRaisonSociale=upper(b.field('titulaireNom','Identité du titulaire',true));
 if(type==='MORALE'){const issue=legalEntityNameIssue('Identité du titulaire',nomOuRaisonSociale);if(issue)b.issues.push(issue);}
 return {vehicule:{immatriculation:registration,vin},titulaire:{typePersonne:type,nomOuRaisonSociale,numeroFormule:ci.numeroFormule,dateEmissionCertificat:ci.dateCi,siret:type==='MORALE'?nullable(b.pattern('titulaireSiret','SIREN ou SIRET du titulaire',requireSiret,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus')):null}};
}
function adr(b:Builder){return {...holderVehicle(b),adresse:address(b)};}
function ve(b:Builder){
 const {registration,kind,vin}=vehicle(b),ci=certificate(b,kind,'numeroFormule','dateCi','CTVO');
 return {immatriculation:registration,vin,numeroFormule:ci.numeroFormule,dateCi:ci.dateCi,identiteTitulaire:b.field('identiteTitulaire','Identité du titulaire',true),siret:nullable(b.pattern('siret','SIREN ou SIRET du titulaire',false,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'))};
}
function fiv(b:Builder){
 const {registration,kind,vin}=vehicle(b),ci=certificate(b,kind,'numeroFormule','dateEmissionCertificat','CTVO'),siret=b.pattern('siret','SIREN ou SIRET du titulaire',false,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus');
 const nomOuRaisonSociale=upper(b.field('nomOuRaisonSociale','Identité du titulaire',true));
 if(siret){const issue=legalEntityNameIssue('Identité du titulaire',nomOuRaisonSociale);if(issue)b.issues.push(issue);}
 return {titulaire:siret?'MORALE':'PHYSIQUE',nomOuRaisonSociale,siret:nullable(siret),immatriculation:registration,vin,numeroFormule:ci.numeroFormule,dateEmissionCertificat:ci.dateCi};
}
function ecra(b:Builder){
 const payload=cg(b),type=b.select('ecraType','Ancien acquéreur à écraser : particulier ou société',true,personOptions);let old:Record<string,unknown>={};
 if(type==='PHYSIQUE'){
  const scoped=new Builder(Object.fromEntries(identityKeys.map(k=>[k,b.values['ecra'+k[0].toUpperCase()+k.slice(1)]||''])));old=identity(scoped);
  const key=(k:string)=>'ecra'+k[0].toUpperCase()+k.slice(1);
  b.fields.push(...scoped.fields.map(f=>({...f,key:key(f.key),label:'Cession à écraser · '+f.label})));b.missing.push(...scoped.missing.map(key));b.issues.push(...scoped.issues.map(i=>'Cession à écraser · '+i));
  const next=(payload.nouveauTitulaire as {identite?:Record<string,string>}).identite;
  if(next&&next.nomNaissance===old.nomNaissance&&next.prenoms===old.prenoms)b.issues.push('Cession à écraser : le nouveau titulaire doit avoir une identité différente.');
 }else if(type==='MORALE'){
  const ecraRaisonSociale=upper(b.field('ecraRaisonSociale','Raison sociale de la cession à écraser',true));
 {const issue=legalEntityNameIssue('Raison sociale de la cession à écraser',ecraRaisonSociale);if(issue)b.issues.push(issue);}
 old={typePersonne:type,siret:b.pattern('ecraSiret','SIREN ou SIRET de la cession à écraser',true,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus'),raisonSociale:ecraRaisonSociale};
  if(old.siret===(payload.nouveauTitulaire as Record<string,unknown>).siret)b.issues.push('Cession à écraser : le nouveau titulaire doit avoir un SIRET différent.');
 }
 return {...payload,identiteEcra:old};
}
function modif(b:Builder){
 const payload=holderVehicle(b,true),caracteristiques=Object.fromEntries(modificationKeys.map(key=>[key,b.field('modif'+key[0].toUpperCase()+key.slice(1),'Nouvelle valeur · '+technicalLabels[key])]));
 if(!Object.values(caracteristiques).some(Boolean))b.issues.push('Modification : indiquez au moins une nouvelle caractéristique du véhicule.');
 return {...payload,modifications:[],caracteristiques};
}
function newVehicle(b:Builder){
 const opts=(values:string[])=>values.map(value=>({value,label:value})),reception=b.select('reception','Réception du véhicule',true,opts(['CE','NATIONALE']));
 const numeroSerie=upper(b.pattern('numeroSerie','Numéro VIN',true,/^[A-Za-z0-9]{1,17}$/,'17 caractères maximum')),confirmation=upper(b.field('confirmerNumeroSerie','Confirmation du VIN',true));if(numeroSerie!==confirmation)b.issues.push('Confirmation du VIN : les numéros diffèrent.');
 const bool=(key:string,label:string)=>b.select(key,label,true,[{value:'true',label:'Oui'},{value:'false',label:'Non'}])==='true';
 const payload:Record<string,unknown>={reception,numeroSerie,confirmerNumeroSerie:confirmation,marque:upper(b.field('marque','Marque',true)),typeVarianteVersion:b.field('typeVarianteVersion','Type variante version (D.2)',true),couleurNuance:b.select('couleurNuance','Couleur et nuance',true,newColors),vehiculeAgricole:bool('vehiculeAgricole','Véhicule agricole')};
 if(reception==='CE'){payload.plusieursEtapes=bool('plusieursEtapes','Réception en plusieurs étapes');payload.numeroCnit=b.field('numeroCnit','Numéro CNIT',true);payload.numeroReception=b.field('numeroReception','Numéro de réception',true);}
 for(const key of newTechnical){const numeric=['masseF1','masseF2','masseG1','cylindree','puissanceNette','puissanceFiscale','placesAssises','co2'].includes(key);payload[key]=numeric?b.pattern(key,technicalLabels[key]||key,true,/^\d{1,6}$/,'1 à 6 chiffres attendus'):b.field(key,technicalLabels[key]||key,key!=='energie');}
 const type=b.select('typePersonne','Type du titulaire',true,personOptions),titulaire:Record<string,unknown>={typePersonne:type};
 if(type==='PHYSIQUE'){
  titulaire.nom=upper(b.field('nomNaissance','Nom de naissance',true));titulaire.prenom=b.field('prenoms','Prénom(s)',true);titulaire.dateNaissance=isoDate(b.date('dateNaissance','Date de naissance',true));titulaire.lieuNaissanceCommune=b.field('lieuNaissanceCommune','Commune de naissance',true);
  const foreign=b.select('neEtranger','Lieu de naissance',true,[{value:'false',label:'Né(e) en France'},{value:'true',label:'Né(e) à l’étranger'}]);
  if(foreign==='true')titulaire.lieuNaissancePays=b.field('lieuNaissancePays','Pays de naissance',true);else titulaire.lieuNaissanceDepartement=b.pattern('lieuNaissanceDepartement','Département de naissance',true,/^(?:0[1-9]|[1-8]\d|9[0-5]|2[AB]|97[1-6])$/,'code département invalide');
 }else if(type==='MORALE'){const raisonSociale=b.field('raisonSociale','Raison sociale',true);const issue=legalEntityNameIssue('Raison sociale',raisonSociale);if(issue)b.issues.push(issue);titulaire.raisonSociale=raisonSociale;titulaire.siret=b.pattern('siret','SIREN ou SIRET',true,/^(?:\d{9}|\d{14})$/,'9 ou 14 chiffres attendus');}
 titulaire.voie=b.field('adresseLigne1','Adresse du titulaire',true);titulaire.codePostal=b.pattern('adresseCodePostal','Code postal',true,/^\d{5}$/,'5 chiffres attendus');titulaire.ville=b.field('adresseVille','Ville',true);payload.titulaire=titulaire;return payload;
}
