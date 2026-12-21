import {createHash} from 'node:crypto';
export const providerFailureStatuses=['FAILED','NEEDS_MANUAL','REFUSED'] as const;
export function isProviderFailure(status:string|null):boolean{return !!status&&(providerFailureStatuses as readonly string[]).includes(status);}
const plain=(text:string)=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
/** Supplier text is evidence, never an instruction to the bot. No inferred corrections. */
export function providerFailureNote(order:{number:number;fields:unknown},error:string|null,hasImage:boolean,status='FAILED'){
 const raw=(error||'').replace(/https?:\/\/\S+/g,'[lien]').replace(/\b(?:sb_secret_|sk-proj-|rnd_)[A-Za-z0-9_-]+/g,'[masqué]').replace(/[\p{Cf}\u0000-\u001f\u007f]/gu,' ').replace(/\s+/g,' ').trim(),text=plain(raw);
 let reason='',action='';
 if(/timeout|timed out|delai.*depass|connexion|session.*expir|authentification|indisponible|no_driver|network|navigation|net::|browser|playwright|locator|strict mode|typeerror|referenceerror|module_not_found|internal_server_error|solde.*insuff|credit.*epuis|quota|rate.limit/.test(text)){
  reason='Le fournisseur n’a pas pu terminer le traitement.';action='Aucune correction à fournir pour l’instant. L’équipe vérifie le blocage technique.';
 }else if(/acquereur_refuse|acquereur.*(?:refus|incorrect)/.test(text)){
  reason='L’acquéreur indiqué a été refusé.';action='Vérifiez la cession et les informations du nouvel acquéreur.';
 }else if(/identite_titulaire_invalide|titulaire[_ ]incorrect|identite.*(?:titulaire|proprietaire).*(?:invalide|incorrect|correspond|reconn)|(?:nom|titulaire).*(?:concord|correspond pas)/.test(text)){
  reason='L’identité du titulaire n’a pas été reconnue.';action='Vérifiez la cession, le titulaire actuel (C.1), la plaque (A) et le numéro de formule de la carte grise.';
 }else if(/dossier_introuvable|aucun dossier|vehicule.*introuvable|dossier.*introuvable/.test(text)){
  reason='Aucun dossier trouvé avec les critères transmis.';action='Vérifiez la plaque (A), le VIN (E), le titulaire actuel (C.1) et le numéro de formule.';
 }else if(/controle.technique|ct_requis|ct_detecte/.test(text)){
  reason='Le contrôle technique bloque la démarche.';action='Vérifiez la validité du contrôle technique et joignez le justificatif au dossier.';
 }else if(/numero.*formule|formule.*(?:invalide|incorrect)/.test(text)){
  reason='Le numéro de formule est à vérifier.';action='Recopiez le numéro de formule exact de la carte grise, sans le confondre avec le VIN.';
 }else if(/\bvin\b|numero.*serie/.test(text)){
  reason='Le numéro VIN est à vérifier.';action='Contrôlez le champ E de la carte grise et la correspondance avec la plaque.';
 }else if(/opposition|otci|immobilis|saisie|procedure.ve/.test(text)){
  reason='Une restriction bloque la démarche.';action='L’équipe doit vérifier la situation administrative du véhicule avant la suite.';
 }else if(/cession.*(?:deja|exist|enregistr)/.test(text)){
  reason='Une cession est déjà enregistrée.';action='Vérifiez la cession et l’identité de l’acquéreur. L’équipe contrôle la démarche à poursuivre.';
 }else if(/siren|siret|raison.sociale/.test(text)){
  reason='Les informations de l’entreprise sont à vérifier.';action='Contrôlez la raison sociale et le SIRET sur le justificatif de l’entreprise concernée.';
 }else if(/naissance|commune|departement/.test(text)){
  reason='Une information de naissance est à vérifier.';action='Comparez la date, la commune et le pays ou département avec la pièce d’identité de la personne concernée.';
 }else if(/adresse|code.postal/.test(text)){
  reason='L’adresse transmise est à vérifier.';action='Vérifiez la voie, le code postal et la commune sur le justificatif du nouveau titulaire.';
 }else{
  // Preserve an unrecognised human-readable reason instead of guessing its cause.
  reason=raw?raw.replace(/^[A-Z_]+\s*:\s*/,'').slice(0,300):'Le fournisseur n’a pas précisé le motif.';
  action=hasImage?'Consultez le message sur la capture ; l’équipe vérifie les éléments à corriger.':'L’équipe vérifie le motif avant de vous demander une correction.';
 }
 const fields=order.fields&&typeof order.fields==='object'&&!Array.isArray(order.fields)?order.fields as Record<string,unknown>:{},plate=typeof fields.registration==='string'?fields.registration.replace(/[^A-Za-z0-9 -]/g,'').slice(0,20):'';
 const heading=status==='NEEDS_MANUAL'||action.startsWith('Aucune correction')?'⚠️ Vérification en cours':'❌ Accusé négatif';
 const support=/Aucune correction|L’équipe doit|L’équipe vérifie le motif/.test(action)?'':`\nPour transmettre une correction : support #${order.number} votre message.`;
 return `${heading}\n🚗 Dossier #${order.number}${plate?' · '+plate:''}\nMotif : ${reason}\nÀ revoir : ${action}${support}${hasImage?'\n📎 Capture du fournisseur jointe.':''}`;
}
export function providerFeedbackKey(status:string,error:string|null){
 const stable=plain(error||'').replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/g,'[id]').replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/g,'[date]').replace(/\s+/g,' ').trim();
 return createHash('sha256').update(status+'\n'+stable).digest('hex');
}
export type ProviderFeedbackState={key?:string;documentId?:string;shotId?:string;textQueued?:boolean;imageQueued?:boolean;telegramQueued?:boolean};
export function feedbackState(value:unknown):ProviderFeedbackState{
 if(!value||typeof value!=='object'||Array.isArray(value))return {};
 const v=value as Record<string,unknown>;return {...(typeof v.key==='string'?{key:v.key}:{}),...(typeof v.documentId==='string'?{documentId:v.documentId}:{}),...(typeof v.shotId==='string'?{shotId:v.shotId}:{}),...(v.textQueued===true?{textQueued:true}:{}),...(v.imageQueued===true?{imageQueued:true}:{}),...(v.telegramQueued===true?{telegramQueued:true}:{})};
}
