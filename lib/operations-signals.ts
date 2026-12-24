export const signalLabels={
 http_deposit:'Lien de dépôt : erreur',
 http_form:'Formulaire : erreur',
 http_order:'Dépôt de dossier : erreur',
 http_payment:'Paiement : opération bloquée',
 http_other:'Application : erreur interne',
 http_cron:'Tâche de fond : erreur',
 wa_rejected:'WhatsApp : demande refusée',
 wa_delivery_failed:'WhatsApp : réponse non remise',
 wa_failed:'WhatsApp : traitement en erreur',
 draft_corrected:'Dossier : champ retapé ou corrigé',
 wa_duplicate:'WhatsApp : pièce déjà reçue',
 wa_ocr_retry:'WhatsApp : relecture demandée',
 wa_vehicle_mismatch:'WhatsApp : pièce d’un autre véhicule',
 wa_submit_blocked:'WhatsApp : validation bloquée',
 wa_buyer_review:'WhatsApp : rattachement à confirmer',
 wa_buyer_conflict:'WhatsApp : informations contradictoires',
 wa_slow:'WhatsApp : délai de lecture ou de traitement',
 ocr_manual:'Lecture : vérification manuelle',
 ocr_partial:'Lecture : résultat incomplet',
 provider_submit_unknown:'Fournisseur : envoi non confirmé',
 provider_billing_required:'Fournisseur : client de facturation requis (ACCOUNTING_CUSTOMER_REQUIRED)',
 provider_resubmission_blocked:'Fournisseur : resoumission identique bloquée',
 provider_review:'Fournisseur : vérification avant envoi',
 provider_lookup_failed:'Fournisseur : suivi indisponible',
 provider_holder:'Fournisseur : titulaire ou acquéreur à vérifier',
 provider_vehicle:'Fournisseur : véhicule ou références à vérifier',
 provider_address:'Fournisseur : adresse ou naissance à vérifier',
 provider_ct:'Fournisseur : contrôle technique à vérifier',
 provider_technical:'Fournisseur : incident technique',
 provider_failed:'Fournisseur : dossier refusé ou en échec',
 provider_manual:'Fournisseur : intervention demandée',
} as const;
export type SignalKind=keyof typeof signalLabels;
export type SignalObservation={kind:SignalKind;ref?:string;status?:number;elapsedMs?:number};
/** Select a fixed route family. Never retain the URL or any user-supplied path. */
export function httpSignal(path:string,method:string,status:number):SignalKind|null{
 if(![400,409,413,422,429].includes(status)&&!(status>=500&&status<=599))return null;
 if(/^\/api\/(?:depot(?:\/|$)|whatsapp\/deposit(?:\/|$)|whatsapp\/drafts\/[^/]+\/portal(?:\/|$))/.test(path))return 'http_deposit';
 if(/^\/api\/whatsapp\/drafts(?:\/|$)/.test(path)&&!['GET','HEAD'].includes(method))return 'http_form';
 if(path==='/api/orders'&&method==='POST')return 'http_order';
 if(/^\/api\/payments(?:\/|$)/.test(path)&&!['GET','HEAD'].includes(method))return 'http_payment';
 if(/^\/api\/cron\/(?:notifications|presidentsiv|whatsapp)$/.test(path)&&status>=500)return 'http_cron';
 return status>=500&&path.startsWith('/api/')?'http_other':null;
}

/** Return a bounded category only; never keep or emit the provider's raw text. */
export function providerFailureSignal(raw:string|null,status:string):SignalKind{
 const t=(raw||'').slice(0,2000).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 if(/timeout|network|session|authentif|indisponible|quota|navigation/.test(t))return 'provider_technical';
 if(/controle.technique|ct_requis/.test(t))return 'provider_ct';
 if(/titulaire|acquereur|cession|siret|raison sociale/.test(t))return 'provider_holder';
 if(/vehicule|immatricul|\bvin\b|formule/.test(t))return 'provider_vehicle';
 if(/adresse|postale?|naissance|commune/.test(t))return 'provider_address';
 return status==='NEEDS_MANUAL'?'provider_manual':'provider_failed';
}
