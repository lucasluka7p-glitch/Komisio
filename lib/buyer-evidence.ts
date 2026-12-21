import {comparableText} from './labelled-text';
export const buyerKeys=['buyerLastName','buyerFirstName','buyerBirthDate','buyerBirthPlace','buyerBirthDepartment','buyerBirthCountry','buyerSex','buyerPersonType','deliveryAddress'];
export function clearBuyerFields(fields:Record<string,string>){return Object.fromEntries(Object.entries(fields).filter(([k])=>!buyerKeys.includes(k)));}
export function clearBuyerAnswers(fields:Record<string,string>){return Object.fromEntries(Object.entries(fields).filter(([k])=>!['civilite','nomNaissance','prenoms','prenom','nomUsage','dateNaissance','lieuNaissanceCommune','lieuNaissanceDepartement','lieuNaissancePays','neEtranger','nouveauType','typePersonne','raisonSociale','siret'].includes(k)&&!/^adresse|^coti|^acq/.test(k)));}
export function differentBuyer(current:Record<string,string>,incoming:Record<string,string>){
 return ['buyerLastName','buyerFirstName'].every(k=>!!current[k]?.trim()&&!!incoming[k]?.trim())&&['buyerLastName','buyerFirstName'].some(k=>comparableText(current[k])!==comparableText(incoming[k]));
}
