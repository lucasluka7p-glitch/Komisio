import { dossierActor } from "@/lib/server/dossier-access";
import { directProcessingEnabled } from "@/lib/server/workflow";
import { handle, json, body, sameOrigin, HttpError } from "@/lib/server/http";
import { draftAction, editWhatsAppDraft, getWhatsAppDraft } from "@/lib/server/whatsapp-drafts";

function clientView(data:Awaited<ReturnType<typeof getWhatsAppDraft>>, guest:boolean) {
  if(!guest) return data;
  const {draft,provider,ownership,missing,processing,pricing,plateVinNotice}=data;
  return {plateVinNotice:plateVinNotice?{message:plateVinNotice.message,confirmed:plateVinNotice.confirmed}:null,provider:provider?{fields:provider.fields,manualReview:provider.manualReview}:null,ownership,missing,processing,
    pricing:{fundedOrderNumber:pricing.fundedOrderNumber,priceCents:pricing.priceCents,requiresQuote:pricing.requiresQuote,directProcessing:pricing.directProcessing},
    draft:{id:draft.id,replacesOrderId:draft.replacesOrderId?'correction':null,number:draft.number,serviceId:draft.serviceId,status:draft.status,fields:draft.fields,
      customerName:draft.customerName,version:draft.version,reviewedVersion:draft.reviewedVersion,orderId:draft.orderId,
      files:draft.files.map(({id,fileName,mimeType,fieldKey,ocrStatus,warnings,detectedKeys})=>({id,fileName,mimeType,fieldKey,ocrStatus,warnings,detectedKeys})),
      service:{id:draft.service.id,name:draft.service.name,fields:draft.service.fields,requiredDocuments:draft.service.requiredDocuments}},
  };
}
export const GET = handle(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  const {id}=await context.params, actor=await dossierActor(request,id);
  return json(clientView(await getWhatsAppDraft(id,actor.admin?undefined:actor.id),actor.guest));
});
export const PATCH = handle(async (request: Request, context: { params: Promise<{ id: string }> }) => {
  sameOrigin(request);
  const {id}=await context.params, actor=await dossierActor(request,id);
  const action=draftAction.parse(await body(request));
  if(actor.guest && (action.action==='review'||action.action==='submit')){
    if(!await directProcessingEnabled())throw new HttpError(403,'La confirmation avec paiement reste réservée au compte partenaire. Les corrections sont conservées.');
    if(action.action==='review')action.expectedBillingMode='DIRECT';
    else {
      const current=await getWhatsAppDraft(id,actor.id);
      if((current.draft.reviewSnapshot as {expectedBillingMode?:string}|null)?.expectedBillingMode!=='DIRECT')
        throw new HttpError(409,'Vérifiez à nouveau le formulaire avant l’envoi.');
    }
  }
  return json(clientView(await editWhatsAppDraft(id,actor.id,actor.admin,action,actor.guest),actor.guest));
});
