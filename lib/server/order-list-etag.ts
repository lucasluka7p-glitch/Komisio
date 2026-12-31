import { db } from "./db";

export interface OrderListEtagInput {
  userId?: string;
  limit: number;
  quotesPaused: boolean;
}

/**
 * Calcule un ETag faible via 3 agrégats légers (1 ligne chacun) afin de répondre
 * en 304 Not Modified sans relire les dossiers, événements ni explications SIV24
 * quand rien n'a changé depuis le dernier rafraîchissement.
 */
export async function computeOrderListEtag(input: OrderListEtagInput): Promise<string> {
  const orderWhere = input.userId ? { userId: input.userId } : undefined;
  const nestedWhere = input.userId ? { order: { userId: input.userId } } : undefined;
  const [ordersAgg, eventsAgg, subsAgg, docsAgg] = await Promise.all([
    db.order.aggregate({ where: orderWhere, _count: { _all: true }, _max: { updatedAt: true } }),
    db.orderEvent.aggregate({ where: nestedWhere, _max: { createdAt: true } }),
    db.presidentSivSubmission.aggregate({ where: nestedWhere, _max: { updatedAt: true } }),
    db.document.aggregate({ where: nestedWhere, _count: { _all: true } }),
  ]);
  const maxOrder = ordersAgg._max.updatedAt?.getTime() ?? 0;
  const maxEvent = eventsAgg._max.createdAt?.getTime() ?? 0;
  const maxSub = subsAgg._max.updatedAt?.getTime() ?? 0;
  return `W/"ol:${ordersAgg._count._all}:${maxOrder}:${maxEvent}:${maxSub}:${docsAgg._count._all}:${input.quotesPaused ? 1 : 0}:${input.limit}"`;
}

export function matchesIfNoneMatch(request: Request, etag: string): boolean {
  const header = request.headers.get("if-none-match");
  if (!header) return false;
  return header.split(",").some(part => part.trim() === etag);
}

export function notModifiedResponse(etag: string): Response {
  return new Response(null, {
    status: 304,
    headers: {
      ETag: etag,
      "Cache-Control": "private, no-cache",
    },
  });
}
