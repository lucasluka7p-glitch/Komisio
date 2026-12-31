import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { handle } from "@/lib/server/http";
import { attachSearchableRegistrations, orderSummarySelect, parseOrderListLimit } from "@/lib/server/orders";
import { computeOrderListEtag, matchesIfNoneMatch, notModifiedResponse } from "@/lib/server/order-list-etag";
import { directProcessingEnabled } from "@/lib/server/workflow";

export const GET = handle(async (request: Request) => {
  await requireUser(request, true);
  const limit = parseOrderListLimit(request.url, 150, 500);
  const quotesPaused = await directProcessingEnabled();
  const etag = await computeOrderListEtag({ limit, quotesPaused });
  if (matchesIfNoneMatch(request, etag)) return notModifiedResponse(etag);

  const rows = await db.order.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      ...orderSummarySelect,
      user: {
        select: {
          id: true,
          firstName: true,
          username: true,
          telegramId: true,
        },
      },
    },
  });
  const rowsWithPlates = await attachSearchableRegistrations(rows);
  const payload = rowsWithPlates.map(({ _count, ...order }) => ({
    ...order,
    documentsCount: _count.documents,
    summaryOnly: true,
    quotesPaused,
  }));
  return Response.json(payload, {
    headers: { ETag: etag, "Cache-Control": "private, no-cache" },
  });
});
