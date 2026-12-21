import { queueCustomerNotification } from "./customer-notifications";
import { quotePrice, resolvePrice, type PriceRule, type PricingSnapshot } from "../pricing";
import { quoteTotal, type QuoteItem } from '../quote-items';
import { estimateVehicleTax } from "../vehicle-estimate";
import { z } from "zod";
import { db, serializable } from "./db";
import { HttpError } from "./http";
import { orderInclude } from "./orders";
import { reserveOrderWallet } from "./order-wallet";
import { queueAdmins } from "./telegram";
import { directProcessingEnabled } from './workflow';
export const proposalInput = z.object({
  amountCents: z.number().int().min(100).max(10_000_000),
  vehicleEstimate: z.object({ region: z.string().max(10),department:z.string().trim().min(2).max(5).optional(), fiscalPower: z.number().int(), firstRegistration: z.string().max(10), ordinaryFrenchUsedCar: z.boolean() }).strict().optional(),
  expectedVersion: z.number().int().min(0),
  note: z.string().trim().max(4000).default(""),
  expectedPricingVersion: z.number().int().min(0).optional(),
  supplements: z.array(z.discriminatedUnion('kind',[
    z.object({kind:z.literal('CATALOGUE'),serviceId:z.string().min(1).max(100),referenceCents:z.number().int().min(100).max(10_000_000),expectedServiceUpdatedAt:z.string().datetime()}).strict(),
    z.object({kind:z.literal('CUSTOM'),label:z.string().trim().min(2).max(120),amountCents:z.number().int().min(100).max(10_000_000)}).strict(),
  ])).max(10).default([]),
}).strict();
export async function orderQuoteOptions(id:string){
  const order=await db.order.findUnique({where:{id},include:{user:true,_count:{select:{payments:true}}}});
  if(!order)throw new HttpError(404,'Dossier introuvable.');
  const [services,rules]=await Promise.all([db.service.findMany({where:{active:true,id:{not:order.serviceId}},orderBy:{name:'asc'}}),db.clientServicePrice.findMany({where:{userId:order.userId}})]);
  return {canPropose:!order.paidAt&&!order.quoteAcceptedAt&&order._count.payments===0&&['AWAITING_QUOTE','QUOTE_PROPOSED','AWAITING_PAYMENT'].includes(order.status),pricingVersion:order.user.pricingVersion,services:services.map(service=>{
    const resolved=resolvePrice(service,order.user,rules.find(rule=>rule.serviceId===service.id) as PriceRule|undefined);
    return {id:service.id,name:service.name,referenceCents:resolved.pricing.basePriceCents,pricing:resolved.pricing,updatedAt:service.updatedAt.toISOString()};
  })};
}
export const decisionInput = z.object({ action: z.enum(["accept", "reject"]), quoteVersion: z.number().int().positive() }).strict();
export async function proposeOrderQuote(id: string, actorId: string, rawInput: z.input<typeof proposalInput>) {
  const input=proposalInput.parse(rawInput);
  return serializable(async tx => {
    if(await directProcessingEnabled(tx))throw new HttpError(409,'Les devis sont désactivés : les nouveaux dossiers passent en traitement direct.');
    const order = await tx.order.findUnique({ where: { id }, include: { user: true,_count:{select:{payments:true}} } });
    if (!order) throw new HttpError(404, "Dossier introuvable.");
    const supplementingFixed=!order.requiresQuote&&order.status==='AWAITING_PAYMENT'&&input.supplements.length>0;
    if ((!supplementingFixed&&(!order.requiresQuote||!["AWAITING_QUOTE", "QUOTE_PROPOSED"].includes(order.status))) || order.paidAt || order.quoteAcceptedAt)
      throw new HttpError(409, "Ce dossier ne peut plus recevoir de devis.");
    if(order._count.payments)throw new HttpError(409,'Une facture existe déjà. Commandez les prestations supplémentaires séparément.');
    if (order.quoteVersion !== input.expectedVersion) throw new HttpError(409, "Le devis a changé. Actualisez le dossier.");
    if (input.vehicleEstimate) {
      if (!["carte-grise", "carte-grise-sans-ct"].includes(order.serviceId)) throw new HttpError(400, "Ce calcul concerne uniquement les cartes grises.");
      try { if (estimateVehicleTax(input.vehicleEstimate).referenceCents !== input.amountCents) throw new Error("L’estimation ne correspond plus au montant de référence."); } catch (error) { throw new HttpError(400, (error as Error).message); }
    }
    if(input.supplements.length&&input.expectedPricingVersion!==order.user.pricingVersion)throw new HttpError(409,'Les tarifs du client ont changé. Rechargez les prestations.');
    const ids=input.supplements.flatMap(item=>item.kind==='CATALOGUE'?[item.serviceId]:[]);
    if(ids.includes(order.serviceId)||new Set(ids).size!==ids.length)throw new HttpError(400,'Une prestation ne peut figurer deux fois dans ce devis.');
    const [services,rules]=await Promise.all([tx.service.findMany({where:{id:{in:ids},active:true}}),tx.clientServicePrice.findMany({where:{userId:order.userId,serviceId:{in:ids}}})]);
    const items:QuoteItem[]=input.supplements.map(item=>{
      if(item.kind==='CUSTOM')return {serviceId:null,label:item.label,referenceCents:item.amountCents,priceCents:item.amountCents,pricing:null};
      const service=services.find(s=>s.id===item.serviceId);
      if(!service||service.updatedAt.toISOString()!==item.expectedServiceUpdatedAt)throw new HttpError(409,'Une prestation a changé ou a été désactivée. Rechargez le devis.');
      const resolved=resolvePrice(service,order.user,rules.find(rule=>rule.serviceId===service.id) as PriceRule|undefined);
      return {serviceId:service.id,label:service.name,referenceCents:item.referenceCents,priceCents:quotePrice(item.referenceCents,resolved.pricing),pricing:resolved.pricing};
    });
    const baseCents=quotePrice(input.amountCents, order.pricingSnapshot as PricingSnapshot | null);
    let amountCents:number;
    try{amountCents=quoteTotal(baseCents,items);}catch(error){throw new HttpError(400,(error as Error).message);}
    const updated = await tx.order.update({ where: { id }, data: {
      status: "QUOTE_PROPOSED", requiresQuote:true,priceCents: amountCents, quoteReferenceCents: input.amountCents, quoteVersion: { increment: 1 },
      quoteItems:items as unknown as import('@prisma/client').Prisma.InputJsonValue,
      events: { create: { status: "QUOTE_PROPOSED", actorId, note: `Prix proposé : ${(amountCents / 100).toFixed(2)} €. ${input.note}`.trim() } },
    }, include: orderInclude });
    await tx.auditLog.create({ data: { actorId, action: "ORDER_QUOTE_PROPOSED", targetId: id, details: { amountCents, referenceCents: input.amountCents, baseCents, supplements:items as unknown as import('@prisma/client').Prisma.InputJsonArray, ...(input.vehicleEstimate ? { vehicleEstimate: input.vehicleEstimate, calculation: estimateVehicleTax(input.vehicleEstimate) } : {}), quoteVersion: updated.quoteVersion, note: input.note } } });
    const breakdown=items.length?`\n${order.serviceName} : ${(baseCents/100).toFixed(2)} €\n`+items.map(item=>`${item.label} : ${(item.priceCents/100).toFixed(2)} €`).join('\n'):'';
    await queueCustomerNotification(tx, order.user, `💬 Dossier #${order.number} : prix proposé ${(amountCents / 100).toFixed(2)} €. Confirmez pour réserver ce montant sur votre portefeuille, ou refusez.${breakdown}${input.note ? `\n${input.note}` : ""}`,undefined,`💬 *Devis #${order.number} · ${(amountCents/100).toFixed(2)} €*${breakdown}${input.note?`\n${input.note}`:''}\nLe montant sera réservé sur votre solde.\naccepter ${order.number} · refuser ${order.number}`,{orderId:order.id,version:updated.quoteVersion});
    return updated;
  });
}
export async function decideOrderQuote(id: string, userId: string, input: z.infer<typeof decisionInput>) {
  return serializable(async tx => {
    const order = await tx.order.findFirst({ where: { id, userId } });
    if (!order) throw new HttpError(404, "Dossier introuvable.");
    if (!order.requiresQuote || order.quoteVersion !== input.quoteVersion) throw new HttpError(409, "Le devis a changé. Vérifiez le nouveau montant.");
    if (input.action === "accept" && order.quoteAcceptedAt && !["CANCELLED", "QUOTE_REJECTED"].includes(order.status)) {
      await reserveOrderWallet(tx,order.id,true);
      return tx.order.findUniqueOrThrow({ where: { id }, include: orderInclude });
    }
    if (input.action === "reject" && order.status === "QUOTE_REJECTED") return tx.order.findUniqueOrThrow({ where: { id }, include: orderInclude });
    if (order.status !== "QUOTE_PROPOSED" || order.paidAt || order.quoteAcceptedAt) throw new HttpError(409, "Ce devis n’est plus disponible.");
    const accepted = input.action === "accept";
    const status = accepted ? "AWAITING_PAYMENT" : "QUOTE_REJECTED";
    const updated = await tx.order.update({ where: { id }, data: { status, ...(accepted ? { quoteAcceptedAt: new Date() } : {}), events: { create: { status, actorId: userId, note: accepted ? `Devis confirmé : ${(order.priceCents / 100).toFixed(2)} €. Réservation sur le portefeuille demandée.` : "Devis refusé par le revendeur. Aucun paiement." } } }, include: orderInclude });
    await tx.auditLog.create({ data: { actorId: userId, action: accepted ? "ORDER_QUOTE_ACCEPTED" : "ORDER_QUOTE_REJECTED", targetId: id, details: { quoteVersion: order.quoteVersion, amountCents: order.priceCents } } });
    if(accepted)await reserveOrderWallet(tx,order.id,true);
    await queueAdmins(tx, `📋 Devis du dossier #${order.number} ${accepted ? "confirmé" : "refusé"}.${accepted && order.serviceId === "douane-suisse" ? " Rendez-vous de récupération de la carte grise originale à fixer." : ""}`);
    return tx.order.findUniqueOrThrow({where:{id},include:orderInclude});
  });
}
