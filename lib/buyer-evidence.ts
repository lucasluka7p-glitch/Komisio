import {comparableText} from './labelled-text';
export const buyerKeys=['buyerLastName','buyerFirstName','buyerBirthDate','buyerBirthPlace','buyerBirthDepartment','buyerBirthCountry','buyerSex','buyerPersonType','deliveryAddress'];
export function clearBuyerFields(fields:Record<string,string>){return Object.fromEntries(Object.entries(fields).filter(([k])=>!buyerKeys.includes(k)));}
export function clearBuyerAnswers(fields:Record<string,string>){return Object.fromEntries(Object.entries(fields).filter(([k])=>!['civilite','nomNaissance','prenoms','prenom','nomUsage','dateNaissance','lieuNaissanceCommune','lieuNaissanceDepartement','lieuNaissancePays','neEtranger','nouveauType','typePersonne','raisonSociale','siret'].includes(k)&&!/^adresse|^coti|^acq/.test(k)));}
const nameTokens=(value:string)=>comparableText(value).split(/[^a-z0-9]+/).filter(Boolean);
export function matchesSaleBuyerFullName(buyer:{buyerLastName?:string;buyerFirstName?:string;nomUsage?:string},fullName:string):boolean{
 const tokens=new Set(nameTokens(fullName));
 const firstTokens=nameTokens(buyer.buyerFirstName||'');
 const lastTokens=nameTokens(buyer.buyerLastName||'');
 const usageTokens=nameTokens(buyer.nomUsage||'');
 if(!firstTokens.length||(!lastTokens.length&&!usageTokens.length))return false;
 const hasFirst=firstTokens.every(t=>tokens.has(t));
 const hasLast=lastTokens.length>0&&lastTokens.every(t=>tokens.has(t));
 const hasUsage=usageTokens.length>0&&usageTokens.every(t=>tokens.has(t));
 return hasFirst&&(hasLast||hasUsage);
}
export function differentBuyer(current:Record<string,string>,incoming:Record<string,string>){
 if(incoming.saleBuyerFullName&&matchesSaleBuyerFullName(current,incoming.saleBuyerFullName))return false;
 if(current.saleBuyerFullName&&matchesSaleBuyerFullName(incoming,current.saleBuyerFullName))return false;
 if(!['buyerLastName','buyerFirstName'].every(k=>!!current[k]?.trim()&&!!incoming[k]?.trim()))return false;
 const sameFirst=comparableText(current.buyerFirstName)===comparableText(incoming.buyerFirstName);
 if(!sameFirst)return true;
 const currentLasts=[current.buyerLastName,current.nomUsage].filter((v):v is string=>!!v?.trim()).map(comparableText);
 const incomingLasts=[incoming.buyerLastName,incoming.nomUsage].filter((v):v is string=>!!v?.trim()).map(comparableText);
 return !currentLasts.some(a=>incomingLasts.includes(a));
}
