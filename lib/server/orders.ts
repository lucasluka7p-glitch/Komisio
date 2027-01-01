import {resolveStrictSiretFields,sirenResolutionMessage} from './siren-resolution';
import {correctedFields} from './funded-correction';
import {correctionSource} from './correction-policy';
import {automaticResultDestination} from '../whatsapp-result-route';
import {resultRouteSelect,resultRouteWhere} from './whatsapp-result-route';
import {prepareWhatsAppProvider,providerCustomerName,providerCanonicalKey} from './whatsapp-provider';
import {preparePresidentSiv} from '../presidentsiv';
import { resolvePrice } from "../pricing";
import { documentMatches } from "../document-matching";
import { z } from "zod";
import { isVehicleTransferService, usesStructuredCustomer, serviceCustomerName } from "../catalog";
import { Prisma } from "@prisma/client";
import { db, serializable } from "./db";
import { classifyAndPersistOrderInTx } from "./order-error-cause";
import { HttpError } from "./http";
import {
  fieldDefinition,
  documentDefinition,
  idempotency,
  validIsoDate,
} from "./validation";
import { queueAdmins } from "./telegram";
import { reserveOrderWallet } from "./order-wallet";
import { directProcessingEnabled } from './workflow';
import { queueProcessingDossier } from './processing-destination';

export const orderBaseInput = z.object({
  resultBindingId:z.string().min(1).max(100).nullable().optional(),
  expectedBillingMode:z.enum(['PREPAID','DIRECT']).optional(),
  serviceId: z.string().min(1).max(100),
  expectedPriceCents: z.number().int().min(0).max(10_000_000).optional(),
  expectedRequiresQuote: z.boolean().optional(),
  expectedPricingVersion: z.number().int().min(0).optional(),
  expectedServiceUpdatedAt: z.string().datetime().optional(),
  customerName: z.string().trim().min(2).max(150).optional(),
  customerEmail: z
    .union([z.string().email().max(254), z.literal("")])
    .optional(),
  fields: z.record(z.string().max(5000)),
  documentIds: z.array(z.string().min(1).max(100)).max(30),
  paymentMethod: z.enum(["WALLET", "CRYPTO"]).default("CRYPTO"),
  idempotencyKey: idempotency,
});
export const orderInput = orderBaseInput.transform((input, ctx) => {
  if (usesStructuredCustomer(input.serviceId) && !isVehicleTransferService(input.serviceId)) {
    const schema = input.serviceId === "acces-donnees-personnelles"
      ? z.object({ lastName: z.string().trim().min(1).max(70), firstName: z.string().trim().min(1).max(70), birthDate: z.string().refine(value => validIsoDate(value) && value <= new Date().toISOString().slice(0, 10), "Date de naissance invalide") })
      : input.serviceId === "situation-vehicule" ? z.object({ registration: z.string().trim().min(1).max(30) })
      : ["controle-convoyage", "douane-suisse"].includes(input.serviceId) ? z.object({ mileage: z.string().regex(/^\d{1,8}$/, "Kilométrage entier requis") })
      : ["ww", "ww-modification"].includes(input.serviceId) ? z.object({ holderAddress: z.string().trim().min(3).max(1000) })
      : z.object({});
    const result = schema.safeParse(input.fields);
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue({ ...issue, path: ["fields", ...issue.path] });
      return z.NEVER;
    }
    return { ...input, customerName: serviceCustomerName(input.serviceId, input.fields), customerEmail: undefined };
  }
  if (!isVehicleTransferService(input.serviceId)) {
    const name = z.string().trim().min(2).max(150).safeParse(input.customerName);
    if (!name.success) {
      for (const issue of name.error.issues) ctx.addIssue({ ...issue, path: ["customerName", ...issue.path] });
      return z.NEVER;
    }
    return { ...input, customerName: name.data };
  }
  const parsed = z.object({
    buyerLastName: z.string().trim().min(1).max(70),
    buyerFirstName: z.string().trim().min(1).max(70),
    buyerBirthPlace: z.string().trim().min(1).max(200),
    buyerBirthDate: z.string().refine(value => validIsoDate(value) && value <= new Date().toISOString().slice(0, 10), "Date de naissance invalide"),
  }).safeParse(input.fields);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, path: ["fields", ...issue.path] });
    return z.NEVER;
  }
  const buyer = parsed.data;
  // Keep the searchable order label without asking for the same identity twice.
  return { ...input, customerName: `${buyer.buyerLastName} ${buyer.buyerFirstName}`, customerEmail: undefined };
});

export const documentSelection = {
  id: true,
  fileName: true,
  mimeType: true,
  bytes: true,
  fieldKey: true,
  kind: true,
  createdAt: true,
  publishedAt: true,
} satisfies Prisma.DocumentSelect;
export const orderInclude = {
  service: true,
  originalDocument: true,
  walletReservation: true,
  documents: { select: documentSelection },
  events: { orderBy: { createdAt: "asc" as const } },
} satisfies Prisma.OrderInclude;

/** Projection légère pour les listes de dossiers (évite de charger l'historique complet des événements, pièces et JSON volumineux). */
export const orderSummarySelect = {
  id: true,
  number: true,
  userId: true,
  serviceId: true,
  serviceName: true,
  customerName: true,
  customerEmail: true,
  priceCents: true,
  requiresQuote: true,
  billingMode: true,
  quoteVersion: true,
  quoteReferenceCents: true,
  quoteAcceptedAt: true,
  paidAt: true,
  status: true,
  deliveryLabel: true,
  rootOrderId: true,
  errorCause: true,
  createdAt: true,
  updatedAt: true,
  originalDocument: true,
  walletReservation: true,
  events: {
    where: { note: { not: null } },
    orderBy: { createdAt: "desc" as const },
    take: 1,
    select: { id: true, status: true, note: true, createdAt: true },
  },
  _count: { select: { documents: true } },
} satisfies Prisma.OrderSelect;

export function parseOrderListLimit(url: string, fallback: number, max: number): number {
  const raw = new URL(url).searchParams.get("limit");
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(max, parsed);
}


/**
 * Charge uniquement le numéro d'immatriculation (sans transférer tout le JSON `fields` ni PII)
 * afin de conserver la recherche par plaque dans les listes admin légères.
 */
export async function attachSearchableRegistrations<T extends { id: string }>(
  rows: T[],
  queryFn?: (ids: string[]) => Promise<Array<{ id: string; registration: string | null }>>,
): Promise<Array<T & { fields: Record<string, string> }>> {
  if (!rows.length) return [];
  const ids = rows.map(row => row.id);
  const plates = queryFn
    ? await queryFn(ids)
    : await db.$queryRaw<Array<{ id: string; registration: string | null }>>(
        Prisma.sql`SELECT id, NULLIF(TRIM(COALESCE(fields->>'registration', fields->>'immatriculation', fields->>'plate', fields->>'licensePlate', '')), '') AS registration FROM "Order" WHERE id IN (${Prisma.join(ids)})`,
      );
  const byId = new Map<string, string>();
  for (const item of plates) {
    if (item.registration) byId.set(item.id, item.registration);
  }
  return rows.map(row => {
    const registration = byId.get(row.id);
    const fields: Record<string, string> = registration ? { registration } : {};
    return { ...row, fields };
  });
}

export const customerOrderInclude={...orderInclude,documents:{select:documentSelection,where:{OR:[{kind:'ATTACHMENT' as const},{kind:'PROVIDER_FEEDBACK' as const,publishedAt:{not:null}},{kind:'DELIVERABLE' as const,publishedAt:{not:null},order:{status:'COMPLETED' as const}}]}}} satisfies Prisma.OrderInclude;

export async function payOrderWithWallet(
  tx: Prisma.TransactionClient,
  order: {
    id: string;
    userId: string;
    priceCents: number;
    number: number;
    serviceName: string;
    status: string;
    paidAt: Date | null;
    requiresQuote?: boolean;
    quoteAcceptedAt?: Date | null;
  },
) {
  await reserveOrderWallet(tx, order.id);
}

export async function createOrder(
  userId: string,
  input: z.infer<typeof orderInput>,
  channel?: { whatsappBindingId: string; draftId?: string;automatic?:boolean;adminCorrectionActorId?:string },
  siteAnswers?:Record<string,string>,
) {
  return serializable(async (tx) => {
    const previous = await tx.order.findUnique({
      where: {
        userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey },
      },
      include: orderInclude,
    });
    if (previous) return previous;
    const service = await tx.service.findFirst({
      where: { id: input.serviceId, active: true },
    });
    if (!service) throw new HttpError(404, "Service indisponible");
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    const whatsappBinding = channel ? await tx.whatsAppBinding.findFirst({ where: { id: channel.whatsappBindingId, userId, active: true } }) : null;

    const draft=channel?.draftId?await tx.whatsAppDraft.findFirst({where:{id:channel.draftId,bindingId:channel.whatsappBindingId,userId,serviceId:service.id,submitKey:input.idempotencyKey,status:'SUBMITTING'}}):null;
    if(channel?.automatic){const workflow=await tx.workflowSettings.findUnique({where:{id:'platform'}});if(!workflow?.directProcessing||!workflow.whatsappAutoSubmit)throw new HttpError(409,'Le dépôt automatique est désactivé.');}
    if(channel?.draftId&&!draft)throw new HttpError(409,'Le dossier WhatsApp ne peut plus être déposé.');
    const webCorrection=draft?.replacesOrderId&&!whatsappBinding&&await tx.whatsAppBinding.findFirst({
      where:{id:draft.bindingId,userId,active:false,conversation:'web:'+userId,OR:[{phone:'web:'+userId},{phone:{startsWith:'web:'+userId+':correction:'}}]}
    });
    if(channel&&!webCorrection&&(!whatsappBinding||user.pricingVersion<1))throw new HttpError(403,'Accès WhatsApp indisponible.');
    // A verified admin is acting with their own session, not the client's temporary password.
    const adminRetry = webCorrection && channel?.adminCorrectionActorId && !channel.automatic;
    if (user.disabled || !user.accessReady || (user.mustChangePassword && !whatsappBinding && !adminRetry))
      throw new HttpError(403, "Accès client indisponible.");
    let correctionRoute=null;
    if(draft?.replacesOrderId){
      const {order:previous,state}=await correctionSource(tx,draft.replacesOrderId,userId);
      const directMode=await directProcessingEnabled(tx);
      const billingCompatible=previous.billingMode==='DIRECT'
        ? directMode
        : state==='withdrawn'&&!previous.paidAt&&previous.walletReservation?.status==='RELEASED';
      if(channel?.automatic||!(draft.ocrState as {correctionReady?:boolean}).correctionReady||
         previous.serviceId!==service.id||!billingCompatible)
        throw new HttpError(409,'Vérifiez le mode de traitement et les corrections avant renvoi.');
      if(state==='pending')throw new HttpError(409,'Le retrait du dossier précédent doit être confirmé.');
      if(webCorrection){
        const route=(previous.formSnapshot as {resultBindingId?:string}).resultBindingId;
        if(route)correctionRoute=await tx.whatsAppBinding.findFirst({where:{id:route,userId,active:true},select:resultRouteSelect});
      }
      if(state==='replaceable'){
        await tx.order.update({where:{id:previous.id},data:{status:'CANCELLED',events:{create:{
          actorId:channel?.adminCorrectionActorId ?? userId,status:'CANCELLED',note:'Remplacé après correction par le dossier #'+draft.number+'.'
        }}}});
        await tx.presidentSivSubmission.updateMany({where:{orderId:previous.id},data:{status:'CANCELLED',nextSyncAt:null,version:{increment:1}}});
      }
    }
    if(draft&&await tx.whatsAppInbound.count({where:{bindingId:draft.bindingId,status:{in:['PENDING','PROCESSING']},id:{not:draft.sourceMessageId},...(channel?.automatic?{}:{OR:['image','document','video'].map(type=>({payload:{path:['type'],equals:type}}))})}}))throw new HttpError(409,'Lecture des documents en cours. Le dossier est conservé.');
    const webRoute=!channel&&input.resultBindingId!==null
      ? input.resultBindingId
        ? await tx.whatsAppBinding.findFirst({where:{...resultRouteWhere(userId),id:input.resultBindingId},select:resultRouteSelect})
        : automaticResultDestination(await tx.whatsAppBinding.findMany({where:resultRouteWhere(userId),select:resultRouteSelect,orderBy:[{createdAt:'asc'},{id:'asc'}]}))
      : null;
    if(!channel&&input.resultBindingId&&!webRoute)throw new HttpError(409,'La conversation WhatsApp sélectionnée n’est plus disponible.');
    const resultRoute=whatsappBinding??correctionRoute??webRoute;
    let siteProvider=null;
    let resolvedSiteAnswers:Record<string,string>|undefined;
    if(!channel&&siteAnswers){
      let answers=siteAnswers;
      resolvedSiteAnswers=answers;
      const settings=await tx.workflowSettings.findUnique({where:{id:'platform'}});
      if(settings?.processingDestination!=='PRESIDENTSIV')throw new HttpError(409,'Le formulaire a changé. Actualisez la page.');
      {
        const resolved=await resolveStrictSiretFields(answers);
        if(resolved.failures.length){const failure=resolved.failures[0];throw new HttpError(400,sirenResolutionMessage(failure.key,failure.reason));}
        if(resolved.changed.length)answers={...answers,...resolved.values};resolvedSiteAnswers=answers;
      }
      siteProvider=preparePresidentSiv({number:1,serviceId:service.id,serviceName:service.name,customerName:'',fields:{}},answers);
      if(siteProvider.unsupportedReason||(!siteProvider.demarcheType&&!siteProvider.manualReview)||siteProvider.issues.length||siteProvider.missing.length)
        throw new HttpError(400,siteProvider.unsupportedReason||siteProvider.issues[0]||'Des informations du dossier restent à compléter.');
      const visible=new Set(siteProvider.fields.map(field=>field.key));
      if(Object.keys(answers).some(key=>!visible.has(key)))throw new HttpError(400,'Une réponse ne correspond plus à la démarche.');
      const allowed=new Set(z.array(fieldDefinition).parse(service.fields).map(field=>field.key));
      const values:Record<string,string>={};
      for(const field of siteProvider.fields){
        const key=providerCanonicalKey(field.key)||field.key;
        if(allowed.has(key)&&field.value&&!values[key])values[key]=field.value;
      }
      const address=['adresseLigne1','adresseCodePostal','adresseVille','adresseCommune'].map(k=>answers[k]).filter(Boolean).join(' ');
      if(address)for(const key of ['deliveryAddress','holderAddress'])if(allowed.has(key))values[key]=address;
      input={...input,fields:values,customerName:providerCustomerName(siteProvider,1).replace(/^Dossier 1$/,'Dossier en ligne'),customerEmail:undefined};
    }
    const provider=draft?await prepareWhatsAppProvider(tx,draft):siteProvider;
    if(channel?.automatic&&provider?.manualReview)throw new HttpError(409,provider.manualReview);
    if(provider&&(provider.missing.length||provider.issues.length))throw new HttpError(409,'Complétez les informations fournisseur dans WhatsApp avant de valider.');
    if(draft?.replacesOrderId&&provider)input={...input,fields:correctedFields(service.fields,input.fields,provider)};
    const rule = await tx.clientServicePrice.findUnique({ where: { userId_serviceId: { userId, serviceId: service.id } } });
    const tariff = resolvePrice(service, user, rule as import("../pricing").PriceRule | null);
    const direct=await directProcessingEnabled(tx);
    if(input.expectedBillingMode&&input.expectedBillingMode!==(direct?'DIRECT':'PREPAID'))throw new HttpError(409,'Le mode de traitement a changé. Actualisez le dossier et vérifiez à nouveau les conditions. Aucun montant débité.');
    if (!direct&&((input.expectedPriceCents !== undefined && input.expectedPriceCents !== tariff.priceCents)
      || (input.expectedRequiresQuote !== undefined && input.expectedRequiresQuote !== tariff.requiresQuote)
      || (input.expectedPricingVersion !== undefined && input.expectedPricingVersion !== user.pricingVersion)
      || (input.expectedServiceUpdatedAt !== undefined && input.expectedServiceUpdatedAt !== service.updatedAt.toISOString())))
      throw new HttpError(409, "Le tarif ou les conditions de cette prestation ont changé. Fermez ce formulaire et actualisez le catalogue avant de valider. Aucun débit effectué.");
    const fields = z.array(fieldDefinition).parse(service.fields);
    const definitions = z
      .array(documentDefinition)
      .parse(service.requiredDocuments);
    for (const field of fields) {
      const value = input.fields[field.key]?.trim() ?? "";
      if (!provider && field.required && !value)
        throw new HttpError(400, `Champ requis : ${field.label}`);
      if (!value || provider) continue;
      if (
        field.type === "email" &&
        !z.string().email().safeParse(value).success
      )
        throw new HttpError(400, `Adresse e-mail invalide : ${field.label}`);
      if (field.type === "number" && !Number.isFinite(Number(value)))
        throw new HttpError(400, `Nombre invalide : ${field.label}`);
      if (field.type === "date" && !validIsoDate(value))
        throw new HttpError(400, `Date invalide : ${field.label}`);
      if (field.type === "select" && !field.options?.includes(value))
        throw new HttpError(400, `Option invalide : ${field.label}`);
    }
    if (
      Object.keys(input.fields).some(
        (key) => !fields.some((field) => field.key === key),
      )
    )
      throw new HttpError(400, "Champ de formulaire inconnu");
    if (new Set(input.documentIds).size !== input.documentIds.length)
      throw new HttpError(400, "Document dupliqué");
    const documents = await tx.document.findMany({
      where: {
        id: { in: input.documentIds },
        ownerId: userId,
        serviceId: service.id,
        orderId: null,
        kind: "ATTACHMENT",
      },
    });
    if (documents.length !== input.documentIds.length)
      throw new HttpError(403, "Une pièce jointe est indisponible.");
    for (const definition of definitions) {
      if (
        definition.required &&
        !documents.some((doc) => documentMatches(definition, doc))
      )
        throw new HttpError(400, `Pièce requise : ${definition.label}`);
    }
    const order = await tx.order.create({
      data: {
        userId,
        ...(draft ? {number:draft.number} : {}),
        serviceId: service.id,
        serviceName: service.name,
        priceCents: direct?0:tariff.priceCents,
        billingMode:direct?'DIRECT':'PREPAID',
        pricingSnapshot: tariff.pricing,
        requiresQuote: direct?false:tariff.requiresQuote,
        status:direct?'PROCESSING':tariff.requiresQuote ? "AWAITING_QUOTE" : "AWAITING_PAYMENT",
        customerName: input.customerName,
        customerEmail: input.customerEmail || null,
        fields: input.fields,
        formSnapshot: {
          resultBindingId:resultRoute?.id??null,
          resultGroup:resultRoute?.groupId?{botId:resultRoute.botId,groupId:resultRoute.groupId}:null,
          ...(siteProvider?{siteAnswers:resolvedSiteAnswers??siteAnswers}:{}),
          fields: service.fields,
          requiredDocuments: service.requiredDocuments,
        },
        idempotencyKey: input.idempotencyKey,
        ...(service.id === "douane-suisse" ? { originalDocument: { create: {} } } : {}),
        documents: { connect: documents.map((doc) => ({ id: doc.id })) },
        events: {
          create: {
            status:direct?'PROCESSING':tariff.requiresQuote ? "AWAITING_QUOTE" : "AWAITING_PAYMENT",
            actorId: userId,
            note:provider?.manualReview|| (direct?'Dossier déposé en traitement direct, sans devis ni paiement demandé.':tariff.requiresQuote ? "Dossier déposé pour devis. Aucun paiement demandé." : "Dossier créé."),
          },
        },
      },
    });
    if(direct){await queueAdmins(tx,provider?.manualReview?('📋 Dossier WW #'+order.number+' à vérifier manuellement dans Komisio.'):`📋 Nouveau dossier #${order.number} (${service.name}) en traitement direct.`);await queueProcessingDossier(tx,order.id);}
    else if (tariff.requiresQuote) await queueAdmins(tx, `📋 Nouveau dossier #${order.number} (${service.name}) à étudier pour devis.`);
    else if (input.paymentMethod === "WALLET") await reserveOrderWallet(tx, order.id, true);
    await classifyAndPersistOrderInTx(tx, order.id);
    return tx.order.findUniqueOrThrow({
      where: { id: order.id },
      include: orderInclude,
    });
  });
}
