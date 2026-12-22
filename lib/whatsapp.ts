import { registrationNumber } from './vehicle-identifiers';
export const whatsappServices: Record<string, string> = {
  ct: 'controle-convoyage', cg: 'carte-grise', 'cg sans ct': 'carte-grise-sans-ct', ww: 'ww', 'ww mod': 'ww-modification', 'ww modif': 'ww-modification', 'ww modifier': 'ww-modification', 'ww modifie':'ww-modification', 'ww modification':'ww-modification',
  'fiche po': 'situation-vehicule', fiche: 'situation-vehicule', fiv:'fiche-identification', 'non gage':'certificat-non-gage', nongage:'certificat-non-gage', adresse:'changement-adresse', ve:'procedure-ve', neuf:'immatriculation-neuf', 'modif technique':'modification-technique', vehicule: 'situation-vehicule', recherche: 'acces-donnees-personnelles', ecra: 'ecrasement-carte-grise', leasing: 'fin-leasing', ecraleas: 'fin-leasing', 'ecra leas': 'fin-leasing', 'ecra leasing': 'fin-leasing', cession: 'cession', da: 'achat', suisse: 'douane-suisse', creation: 'creation', modification: 'modification',
};
export function whatsappCommand(text: string) {
  const raw=text.trim(),slash=raw.startsWith('/'),body=slash?raw.slice(1):raw;
  const value = body.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ');
  if(['fiche po','fiche','vehicule'].includes(value))return {command:'choose_vehicle_document',argument:''};
  if (whatsappServices[value]) return { command: 'start', serviceId: whatsappServices[value], argument: '' };
  const split = body.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if(!split)return null;
  const roles=/^ordre\s+confirmer(?:\s+(\d+-\d+))?$/i.exec(body.trim());
  if(roles)return {command:'confirm_roles',argument:roles[1]||''};
  const command=split[1].normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  // Ordinary names and addresses remain field answers, never accidental commands.
  if(!slash&&!['accepter','refuser','confirmer','payer','statut','devis','solde','aide','help','guide','services','voir','reprendre','details','pieces','modifier','valider','annuler','relire','support','livrable'].includes(command))return null;
  return { command:command==='valider'&&/^#?\d+$/.test((split[2]||'').trim())?'confirmer':command, argument: (split[2] || '').trim() };
}
export const whatsappHelp = '*Komisio · En 3 étapes*\n\n1. Envoyez cg, ww ou services.\n2. Ajoutez les photos/PDF et les infos en un message.\n3. Vérifiez le récapitulatif, puis valider.\n\nSur devis : accepter 1042 ou refuser 1042.\nLe montant est réservé sur le solde, puis débité à la livraison.\n\nstatut 1042 · solde · support votre message\n\nGuide détaillé : guide.';
export const whatsappServiceHelp = '*Choisir une démarche*\n\n*Carte grise*\n/cg — changement de titulaire\n/cg sans ct — sans justificatif de CT\n/ecra — écrasement de cession\n/ww · /ww mod · /neuf\n/adresse · /modif technique\n\n*Déclarations et documents*\n/da · /cession · /ve\n/fiv — fiche d’identification\n/nongage — certificat de non-gage\n\n*Autres prestations*\n/leasing · /ct · /suisse\n/recherche — accès à ses données\n/creation · /modification — société\n\nEnvoyez ensuite les pièces du même dossier.';
export const whatsappVehicleDocumentChoice='Quel document souhaitez-vous ?\n/fiv — fiche d’identification du véhicule\n/nongage — certificat de situation administrative';
export const whatsappDocumentHelp = '*Documents du dossier*\n\n/pieces — voir les pièces reçues\n/relire — relancer leur lecture\n/piece carte grise — préciser le prochain document\n/classer 2 identité — identifier une pièce\n/classer 2 hors dossier — conserver une pièce sans la transmettre\n\n/voir pour reprendre le dossier.';
export const whatsappDirectHelp='*Komisio · En 3 étapes*\n\n1. Envoyez cg, ww ou services.\n2. Ajoutez les photos/PDF et les infos en un message.\n3. Vérifiez le récapitulatif, puis valider.\n\nTraitement direct, sans devis ni paiement demandé.\nmodifier #1042 · statut 1042 · livrable 1042 · support votre message\n\nGuide détaillé : guide.';
const serviceNames: Record<string,string> = {'carte-grise':'Carte grise','carte-grise-sans-ct':'Carte grise · sans CT',ww:'WW simple','ww-modification':'WW modifié','controle-convoyage':'Contrôle technique','douane-suisse':'Dédouanement Suisse','situation-vehicule':'Fiche véhicule','acces-donnees-personnelles':'Fiche recherche','regularisation-carte-grise':'Régularisation carte grise','fin-leasing':'Fin de leasing',creation:'Création de société',modification:'Modification de société'};
const fieldNames: Record<string,string> = {registration:'Plaque',vin:'VIN',formulaNumber:'Numéro de formule',holderIdentity:'Titulaire',buyerLastName:'Nom de l’acquéreur',buyerFirstName:'Prénom de l’acquéreur',buyerBirthPlace:'Lieu de naissance de l’acquéreur',buyerBirthDate:'Date de naissance de l’acquéreur',deliveryAddress:'Adresse de livraison',holderAddress:'Adresse du titulaire',firstRegistration:'Première immatriculation',fiscalPower:'Puissance fiscale',firstName:'Prénom',lastName:'Nom',birthDate:'Date de naissance'};
export const whatsappServiceName = (id:string,fallback:string) => serviceNames[id] || fallback;
export const whatsappFieldLabel = (key:string,fallback:string) => fieldNames[key] || fallback;
export const whatsappText = (value:string) => value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
const comparable = (value:string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
export function whatsappDefinition<T extends {key:string;label:string}>(input:string,definitions:T[]):T|undefined {
 const token=comparable(input),number=Number(input);
 if(/^\d{1,2}$/.test(input.trim())&&number>0)return definitions[number-1];
 const aliases:Record<string,string[]>={plaque:['registration'],immatriculation:['registration'],formule:['formulaNumber'],titulaire:['holderIdentity'],nom:['buyerLastName','lastName'],prenom:['buyerFirstName','firstName'],prenoms:['buyerFirstName','firstName'],naissance:['buyerBirthDate','birthDate'],adresse:['deliveryAddress','holderAddress','address'],cartegrise:['registration_certificate'],cession:['sale_certificate'],identite:['buyer_identity','holder_identity','requester_identity'],cni:['buyer_identity','holder_identity','requester_identity'],complement:['supporting_document']};
 const matches=definitions.filter(d=>comparable(d.key)===token||comparable(d.label)===token||comparable(whatsappFieldLabel(d.key,d.label))===token||aliases[token]?.includes(d.key));
 return matches.length===1?matches[0]:undefined;
}
export function whatsappFieldValue(field:{type:string;key?:string},value:string){
 const v=value.trim();if(field.key==='registration')return registrationNumber(v)||v;
 return field.type==='date'&&/^\d{2}\/\d{2}\/\d{4}$/.test(v)?v.slice(6)+'-'+v.slice(3,5)+'-'+v.slice(0,2):v;
}
/** WhatsApp contact copies may contain invisible bidirectional formatting marks. */
export function whatsappPhone(value: string) {
 const phone=value.normalize('NFKC').replace(/[\p{Cf}\s().-]/gu,'').replace(/^(?:\+|00)/,'');
 if(!/^[1-9]\d{6,14}$/.test(phone))throw new Error('Indiquez un numéro international valide, par exemple +33… ou +31… (15 chiffres maximum).');
 return phone;
}

export const whatsappAutomaticHelp='*Komisio · Dépôt automatique*\n\n1. Envoyez cg, ww ou services.\n2. Ajoutez les photos/PDF et les informations en un message.\n3. Le dossier complet est transmis automatiquement.\n\nstatut 1042 · modifier #1042 · annuler 1042\nGuide détaillé : guide.';
