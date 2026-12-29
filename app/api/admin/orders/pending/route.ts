import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { handle, json } from "@/lib/server/http";
import { orderInclude } from "@/lib/server/orders";
import { directProcessingEnabled } from '@/lib/server/workflow';
import { TERMINAL_ORDER_STATUSES, draftWaitingReason, orderWaitingReason } from '@/lib/admin-pending';

export const dynamic = 'force-dynamic';

/**
 * Tous les dossiers en attente, sans la limite des 500 derniers dossiers de la liste principale,
 * plus les brouillons WhatsApp / web non encore envoyés. Réservé aux administrateurs.
 */
export const GET = handle(async (request: Request) => {
  await requireUser(request, true);
  const quotesPaused = await directProcessingEnabled();
  const [orders, drafts] = await Promise.all([
    db.order.findMany({
      where: { status: { notIn: [...TERMINAL_ORDER_STATUSES] } },
      orderBy: { createdAt: 'desc' },
      include: {
        ...orderInclude,
        user: { select: { id: true, firstName: true, username: true, telegramId: true } },
        presidentSivSubmissions: {
          orderBy: { createdAt: 'desc' }, take: 1,
          select: { status: true, externalStatus: true, externalReference: true },
        },
        providerCancellation: { select: { status: true } },
      },
    }),
    db.whatsAppDraft.findMany({
      where: { status: { in: ['OPEN', 'SUBMITTING'] }, orderId: null },
      orderBy: { updatedAt: 'asc' },
      select: {
        id: true, number: true, status: true, version: true, reviewedVersion: true, replacesOrderId: true,
        customerName: true, ocrState: true, createdAt: true, updatedAt: true, serviceId: true,
        service: { select: { name: true } },
        user: { select: { id: true, firstName: true } },
        _count: { select: { files: true } },
      },
    }),
  ]);
  const pendingOrders = orders.map(order => {
    const lastNote = [...order.events].reverse().find(event => event.note)?.note ?? null;
    return {
      ...order,
      quotesPaused,
      pendingKind: 'order' as const,
      waitingReason: orderWaitingReason({
        status: order.status,
        billingMode: order.billingMode,
        presidentSivSubmissions: order.presidentSivSubmissions,
        providerCancellation: order.providerCancellation,
        lastNote,
      }),
    };
  });
  const pendingDrafts = drafts.map(draft => {
    const state = (draft.ocrState || {}) as { pendingAutoResubmit?: unknown; manualReview?: unknown };
    return {
      pendingKind: 'draft' as const,
      id: 'draft:' + draft.id,
      draftId: draft.id,
      number: draft.number,
      status: draft.status,
      replacesOrderId: draft.replacesOrderId,
      customerName: draft.customerName,
      serviceId: draft.serviceId,
      serviceName: draft.service.name,
      userId: draft.user.id,
      user: { id: draft.user.id, firstName: draft.user.firstName },
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      filesCount: draft._count.files,
      waitingReason: draftWaitingReason({
        status: draft.status,
        replacesOrderId: draft.replacesOrderId,
        reviewedVersion: draft.reviewedVersion,
        version: draft.version,
        filesCount: draft._count.files,
        manualReview: state.manualReview === true,
        pendingAutoResubmit: !!state.pendingAutoResubmit && typeof state.pendingAutoResubmit === 'object',
      }),
    };
  });
  return json({ orders: pendingOrders, drafts: pendingDrafts, count: pendingOrders.length + pendingDrafts.length });
});
