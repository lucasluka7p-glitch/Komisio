import {providerStatusLabels} from './presidentsiv-status';
/** Keep supplier response bodies private; record only transport evidence and a safe code. */
export function unconfirmedProviderResponse(status:number,body:Record<string,unknown>){
 const code=typeof body.code==='string'&&/^[A-Z][A-Z_]{2,79}$/.test(body.code)?body.code:null;
 const reason=status===401||status===403?'Accès au dépôt refusé. Vérifiez l’autorisation fournisseur.':status===400||status===422?'Les données du dépôt ont été refusées. Vérifiez le formulaire fournisseur.':status===429?'Le fournisseur limite les dépôts.':status>=500?'Le service fournisseur a rencontré une erreur.':'Aucune référence de dépôt exploitable n’a été reçue.';
 return {code,message:`${reason} (HTTP ${status}${code?' · '+code:''}). Vérifiez le site fournisseur avant toute reprise ; aucune relance automatique.`};
}
export function providerTransmissionSummary(row:{status:string;externalReference:string|null;externalStatus:string|null}|undefined){
 if(!row)return '';
 if(row.status==='REJECTED')return 'Le fournisseur a refusé la création du dépôt. Aucun dossier créé.';
 if(row.status==='WAITING_BILLING')return 'En attente du rattachement de facturation fournisseur par l’équipe.';
 if(row.status==='UNKNOWN')return '⚠️ Transmission fournisseur non confirmée. L’équipe doit vérifier le dépôt.';
 if(row.externalReference)return `Fournisseur : ${row.externalStatus?providerStatusLabels[row.externalStatus]||'À vérifier':'Dépôt confirmé'} · ${row.externalReference}`;
 if(row.status==='WAITING_AUTH')return 'Transmission en attente de l’autorisation fournisseur.';
 if(row.status==='NEEDS_REVIEW')return 'Transmission en attente de vérification par l’équipe.';
 if(row.status==='CANCELLED')return 'Transmission annulée.';
 return 'Transmission fournisseur en attente de confirmation.';
}
