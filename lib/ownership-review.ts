import {whatsappText} from './whatsapp';

type Roles={former:string;next:string;registeredHolder:string;professional:string;co:string};
export function ownershipPrompt(roles:Roles,number:number,version:number){
 const former=whatsappText(roles.former),next=whatsappText(roles.next);
 const lines=['Déclaration d’achat · dossier #'+number];
 if(roles.registeredHolder)lines.push('Carte grise · '+whatsappText(roles.registeredHolder));
 lines.push(roles.professional?'Professionnel sur la déclaration · '+whatsappText(roles.professional):
 'Professionnel à vérifier sur la déclaration d’achat.');
 lines.push('Ancien titulaire / cédant · '+(former||'à préciser'),'Nouveau titulaire · '+(next||'à préciser'));
 if(roles.co)lines.push('Cotitulaire · '+whatsappText(roles.co));
 if(!former||!next||sameHolder(former,next)){
  lines.push('Précisez les noms ici en commençant par « Ancien titulaire » ou « Nouveau titulaire », puis tapez /voir.');
 }else{
  lines.push('Si ces rôles sont corrects, répondez /ordre confirmer '+number+'-'+version+'. Pour corriger, tapez /modifier.');
 }
 return lines.join('\n');
}
export function sameHolder(a:string,b:string) {
 const key=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');
 return !!key(a)&&key(a)===key(b);
}
