import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { handle, json } from "@/lib/server/http";

export const GET = handle(async (request: Request) => {
  const user = await requireUser(request);
  const drafts = await db.whatsAppDraft.findMany({
    where: user.role === "ADMIN" ? {} : { userId: user.id, status: { in: ["OPEN", "SUBMITTING"] }, orderId: null },
    orderBy: { updatedAt: "desc" },
    take: 50,
    select: {
      id: true,
      number: true,
      status: true,
      version: true,
      reviewedVersion: true,
      customerName: true,
      serviceId: true,
      orderId: true,
      replacesOrderId: true,
      fields: true,
      createdAt: true,
      updatedAt: true,
      service: { select: { id: true, name: true, category: true, priceCents: true, requiresQuote: true } },
      user: { select: { firstName: true, login: true } },
      files: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          fileName: true,
          mimeType: true,
          bytes: true,
          fieldKey: true,
          detectedKeys: true,
          ocrStatus: true,
          warnings: true,
          documentId: true,
          createdAt: true,
        },
      },
    },
  });
  return json({ drafts });
});
