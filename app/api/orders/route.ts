import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { body, handle, json } from "@/lib/server/http";
import { createOrder, orderSummarySelect, parseOrderListLimit, orderInput, orderBaseInput } from "@/lib/server/orders";
import { computeOrderListEtag, matchesIfNoneMatch, notModifiedResponse } from "@/lib/server/order-list-etag";
import { z } from "zod";
import { directProcessingEnabled } from "@/lib/server/workflow";
import { attachDeterministicExplanations } from "@/lib/server/siv24-error-context";

export const GET = handle(async (request: Request) => {
  const user = await requireUser(request);
  const limit = parseOrderListLimit(request.url, 100, 200);
  const quotesPaused = await directProcessingEnabled();
  const etag = await computeOrderListEtag({ userId: user.id, limit, quotesPaused });
  if (matchesIfNoneMatch(request, etag)) return notModifiedResponse(etag);

  const rows = await db.order.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: orderSummarySelect,
  });
  const withExplanations = await attachDeterministicExplanations(rows);
  const payload = withExplanations.map(({ _count, ...order }) => ({
    ...order,
    documentsCount: _count.documents,
    summaryOnly: true,
    quotesPaused,
  }));
  return Response.json(payload, {
    headers: { ETag: etag, "Cache-Control": "private, no-cache" },
  });
});

export const POST = handle(async (request: Request) => {
  const user = await requireUser(request);
  const raw = await body(request);
  if (raw && typeof raw === "object" && "siteAnswers" in raw) {
    const { siteAnswers, ...data } = orderBaseInput.extend({
      siteAnswers: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/), z.string().max(5000)).refine(v => Object.keys(v).length <= 150),
    }).parse(raw);
    return json({ order: await createOrder(user.id, { ...data, customerName: "Dossier en ligne" }, undefined, siteAnswers) }, 201);
  }
  return json(
    {
      order: await createOrder(user.id, orderInput.parse(raw)),
    },
    201,
  );
});
