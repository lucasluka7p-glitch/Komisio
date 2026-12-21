import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { handle, json, HttpError } from "@/lib/server/http";
import { whatsappBotIdPattern, whatsappBridgeGet } from "@/lib/server/whatsapp-bots";
export const GET = handle(async (request: Request) => {
  await requireUser(request, true);
  const botId = new URL(request.url).searchParams.get("botId") || "primary";
  if (!whatsappBotIdPattern.test(botId)) throw new HttpError(400, "Numéro du bot invalide.");
  if (process.env.WHATSAPP_TRANSPORT === "CLOUD") throw new HttpError(409, "La liste des groupes concerne WhatsApp Web.");
  const bot = await db.whatsAppBot.findUnique({ where: { id: botId } });
  if (!bot || bot.archived || !bot.enabled) throw new HttpError(409, "Connectez d’abord ce numéro du bot.");
  const value = await whatsappBridgeGet("groups", botId);
  return json({ groups: (Array.isArray(value.groups) ? value.groups : []).slice(0, 200).filter((group: any) => typeof group.id === "string" && /^\d{5,25}(?:-\d{5,25})?@g\.us$/.test(group.id)).map((group: any) => ({ id: group.id, name: String(group.name || "Groupe").slice(0, 120) })) });
});
