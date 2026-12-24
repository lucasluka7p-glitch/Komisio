import { queueCustomerNotification } from "@/lib/server/customer-notifications";
import { z } from "zod";
import { assertOriginalDocumentReturned } from "@/lib/original-document";
import { OrderStatus } from "@prisma/client";
import { requireUser } from "@/lib/server/auth";
import { serializable } from "@/lib/server/db";
import { body, handle, HttpError, json } from "@/lib/server/http";
import { orderInclude } from "@/lib/server/orders";
import { classifyAndPersistOrderInTx } from "@/lib/server/order-error-cause";
import { captureOrderWallet, releaseOrderWallet } from "@/lib/server/order-wallet";
import { publishOrderDeliverables } from "@/lib/server/order-delivery";
import { queueProcessingCancellation } from '@/lib/server/processing-destination';
const transitions: Record<OrderStatus, OrderStatus[]> = {
  AWAITING_QUOTE: ["AWAITING_QUOTE", "CANCELLED"],
  QUOTE_PROPOSED: ["QUOTE_PROPOSED", "CANCELLED"],
  QUOTE_REJECTED: [],
  AWAITING_PAYMENT: ["AWAITING_PAYMENT", "CANCELLED"],
  PROCESSING: ["PROCESSING", "ACTION_REQUIRED", "COMPLETED", "CANCELLED"],
  ACTION_REQUIRED: ["ACTION_REQUIRED", "PROCESSING", "COMPLETED", "CANCELLED"],
  COMPLETED: ["COMPLETED"],
  CANCELLED: [],
};
const labels: Record<OrderStatus, string> = {
  AWAITING_QUOTE: "En attente de devis",
  QUOTE_PROPOSED: "Devis à valider",
  QUOTE_REJECTED: "Devis refusé",
  AWAITING_PAYMENT: "En attente de confirmation du solde",
  PROCESSING: "En cours de traitement",
  ACTION_REQUIRED: "Action requise",
  COMPLETED: "Terminé",
  CANCELLED: "Annulé",
};
const inputSchema = z.object({
  status: z.nativeEnum(OrderStatus),
  note: z.string().trim().max(4000).optional(),
  deliverableId: z.string().max(100).optional(),
  deliverableIds:z.array(z.string().min(1).max(100)).max(30).optional(),
  deliveryLabel:z.string().trim().min(1).max(60).regex(/^[^\r\n\x00-\x1f]+$/).optional(),
});
export const PATCH = handle(
  async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const admin = await requireUser(request, true);
    const { id } = await context.params;
    const input = inputSchema.parse(await body(request));
    return json(
      await serializable(async (tx) => {
        const order = await tx.order.findUnique({
          where: { id },
          include: { user: true, documents: true, originalDocument: true, walletReservation:true },
        });
        if (!order) throw new HttpError(404, "Dossier introuvable");
        if (!transitions[order.status].includes(input.status))
          throw new HttpError(409, "Transition de statut refusée.");
        if (input.status === "ACTION_REQUIRED" && !input.note)
          throw new HttpError(
            400,
            "Précisez le document ou l’action attendue.",
          );
        const deliverableIds=input.deliverableIds??(input.deliverableId?[input.deliverableId]:order.documents.filter(doc=>doc.kind==='DELIVERABLE'&&!doc.publishedAt).map(doc=>doc.id));
        if(new Set(deliverableIds).size!==deliverableIds.length||deliverableIds.some(docId=>!order.documents.some(doc=>doc.id===docId&&doc.kind==='DELIVERABLE')))throw new HttpError(400,'Livrable introuvable pour ce dossier.');
        const closing=input.status==='COMPLETED'&&order.status!=='COMPLETED';
        if (closing) {
          if(order.billingMode!=='DIRECT'&&!order.paidAt&&order.walletReservation?.status!=='RESERVED')throw new HttpError(409,'Confirmez la réservation du montant avant de terminer le dossier.');
          try { assertOriginalDocumentReturned(order.originalDocument); } catch (error) { throw new HttpError(409, (error as Error).message); }
        }
        if (
          closing && !order.originalDocument &&
          !deliverableIds.length && !order.documents.some(document=>document.kind==='DELIVERABLE'&&document.publishedAt)
        )
          throw new HttpError(
            400,
            "Ajoutez le livrable avant de terminer le dossier.",
          );
        if(closing)await captureOrderWallet(tx,id,admin.id);
        const released=input.status==='CANCELLED'?await releaseOrderWallet(tx,id,admin.id):false;
        if(input.status==='CANCELLED')await queueProcessingCancellation(tx,id);
        if (input.status === "CANCELLED" && order.paidAt && !released) {
          const refund = await tx.user.update({
            where: { id: order.userId },
            data: { balanceCents: { increment: order.priceCents } },
          });
          await tx.ledgerEntry.create({
            data: {
              userId: order.userId,
              orderId: id,
              amountCents: order.priceCents,
              balanceAfter: refund.balanceCents,
              kind: "REFUND",
              reference: `refund-order:${id}`,
              actorId: admin.id,
              reason: `Annulation du dossier #${order.number} : crédit au portefeuille`,
            },
          });
        }
        const updated = await tx.order.update({
          where: { id },
          data: {
            status: input.status,
            ...(input.deliveryLabel?{deliveryLabel:input.deliveryLabel}:{}),
            events: {
              create: {
                status: input.status,
                note: input.note || null,
                actorId: admin.id,
              },
            },
          },
          include: orderInclude,
        });
        await tx.auditLog.create({
          data: {
            actorId: admin.id,
            action: "ORDER_UPDATE",
            targetId: id,
            details: { previousStatus: order.status, ...input },
          },
        });
        if (input.status === "ACTION_REQUIRED" || input.status === "CANCELLED" || input.status === "COMPLETED") {
          await classifyAndPersistOrderInTx(tx, id);
        }
        if(input.status==='COMPLETED'){
          const count=await publishOrderDeliverables(tx,id,deliverableIds,admin.id);
          if(closing&&!count)await queueCustomerNotification(tx,order.user,`🔔 Dossier #${order.number} terminé.${input.note?'\n'+input.note:''}`,undefined,undefined,undefined,order.id);
        } else await queueCustomerNotification(
          tx,
          order.user,
          `🔔 Dossier #${order.number} · ${labels[input.status]}.${input.note ? `\n${input.note}` : ""}${released ? "\nLa réservation a été libérée sur votre portefeuille." : input.status === "CANCELLED" && order.paidAt ? "\nLe montant a été recrédité sur votre portefeuille." : ""}`,
          undefined,undefined,undefined,order.id
        );
        return input.status==='COMPLETED'?tx.order.findUniqueOrThrow({where:{id},include:orderInclude}):updated;
      }),
    );
  },
);
