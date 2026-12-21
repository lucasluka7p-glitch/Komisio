import { requireUser } from "@/lib/server/auth";
import { handle, json, HttpError } from "@/lib/server/http";
import { db } from "@/lib/server/db";
import { whatsappBotIdPattern, whatsappBridgeGet } from "@/lib/server/whatsapp-bots";
export const runtime = "nodejs";
export const GET = handle(async (request: Request) => {
  await requireUser(request, true);
  const transport = process.env.WHATSAPP_TRANSPORT === "CLOUD" ? "CLOUD" : "WEB";
  if (transport === "CLOUD") return json({ transport, configured: !!process.env.WHATSAPP_ACCESS_TOKEN, connected: false, status: "cloud_configured_separately" });
  const botId = new URL(request.url).searchParams.get("botId") || "primary";
  if (!whatsappBotIdPattern.test(botId)) throw new HttpError(400, "Numéro du bot invalide.");
  const bot = await db.whatsAppBot.findUnique({ where: { id: botId } });
  if (!bot || bot.archived) throw new HttpError(404, "Numéro du bot introuvable.");
  if (process.env.WHATSAPP_ENABLED !== "true" || !process.env.WHATSAPP_BRIDGE_URL) return json({ transport, configured: false, connected: false, status: "not_configured" });
  try {
    const data = await whatsappBridgeGet("status", botId);
    return json({ transport, configured: true, connected: data.connected === true, status: String(data.status || "unknown").slice(0, 80), ...(data.connected !== true && typeof data.qr === "string" && data.qr.length <= 4096 ? { qr: data.qr } : {}) });
  } catch { return json({ transport, configured: true, connected: false, status: "unreachable", error: "Connecteur indisponible. Vérifiez qu’il est démarré et accessible au serveur." }); }
});
