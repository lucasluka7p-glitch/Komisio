import { db } from "@/lib/server/db";
import { requireWhatsAppBridge, whatsappBotIdPattern } from "@/lib/server/whatsapp-bots";
import { handle, HttpError, json } from "@/lib/server/http";
export const runtime = "nodejs";
/** Private bridge preflight: do not download documents from unrelated phone conversations. */
export const GET = handle(async (request: Request) => {
  requireWhatsAppBridge(request);
  const botId = new URL(request.url).searchParams.get("botId") || "primary";
  if (!whatsappBotIdPattern.test(botId)) throw new HttpError(400, "Numéro du bot invalide.");
  const bindings = await db.whatsAppBinding.findMany({ where: { botId, active: true, bot: { enabled: true, archived: false }, user: { disabled: false, accessReady: true, pricingVersion: { gte: 1 } } }, select: { phone: true, groupId: true }, take: 1000 });
  return json({ bindings });
});
