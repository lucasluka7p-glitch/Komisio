/** Only an authenticated connector's explicit pre-send refusal can be retried. */
export class WhatsAppNotAttempted extends Error {
 constructor(readonly status:number,readonly retryable:boolean){super('Le connecteur confirme qu’aucun message n’a été envoyé.');}
}
export function whatsappDeliveryFailure(error:unknown,attempts:number,now=Date.now()){
 if(error instanceof WhatsAppNotAttempted){
  if(error.retryable)return {status:'PENDING',nextAttemptAt:new Date(now+Math.min(300000,5000*2**Math.min(Math.max(0,attempts-1),6))),error:'Connecteur temporairement indisponible. Aucun envoi tenté ; nouvelle tentative programmée.'};
  return {status:'FAILED',nextAttemptAt:null,error:'Envoi refusé avant transmission. Aucun message envoyé ; configuration à vérifier.'};
 }
 return {status:'UNKNOWN',nextAttemptAt:null,error:'Résultat d’envoi inconnu. Vérifiez le connecteur avant de renvoyer ; aucun renvoi automatique.'};
}
