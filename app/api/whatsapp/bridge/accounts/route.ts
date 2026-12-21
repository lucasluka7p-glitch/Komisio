import { db } from "@/lib/server/db";
import { requireWhatsAppBridge } from "@/lib/server/whatsapp-bots";
import { handle, json } from "@/lib/server/http";
export const runtime = "nodejs";
export const GET = handle(async (request: Request) => {
  requireWhatsAppBridge(request);
  const accounts = await db.whatsAppBot.findMany({ select: { id: true, enabled: true, archived: true, resetVersion: true }, take: 100, orderBy: { createdAt: "asc" } });
  return json({ accounts });
});
