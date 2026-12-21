import { safeEqual } from "./auth";
import { HttpError } from "./http";

export const primaryWhatsAppBot = "primary";
export const whatsappBotIdPattern = /^[a-zA-Z0-9_-]{1,80}$/;

export function requireWhatsAppBridge(request: Request) {
  const secret = process.env.WHATSAPP_BRIDGE_SECRET || "";
  if (process.env.WHATSAPP_ENABLED !== "true" || process.env.WHATSAPP_TRANSPORT === "CLOUD" || secret.length < 32) throw new HttpError(503, "Connecteur désactivé.");
  if (!safeEqual(request.headers.get("authorization") || "", `Bearer ${secret}`)) throw new HttpError(401, "Accès refusé.");
}

/** Fixed private bridge operations only; never accepts a URL from the browser. */
export async function whatsappBridgeGet(path: "status" | "groups" | "sessions", botId = primaryWhatsAppBot) {
  const secret = process.env.WHATSAPP_BRIDGE_SECRET || "";
  if (process.env.WHATSAPP_ENABLED !== "true" || secret.length < 32 || !process.env.WHATSAPP_BRIDGE_URL) throw new HttpError(503, "Le service WhatsApp reste à raccorder sur Render.");
  if (!whatsappBotIdPattern.test(botId)) throw new HttpError(400, "Numéro du bot invalide.");
  const url = new URL(process.env.WHATSAPP_BRIDGE_URL);
  const local = ["127.0.0.1", "localhost", "whatsapp", "whatsapp-bridge"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === "https:" || (url.protocol === "http:" && local))) throw new HttpError(503, "Adresse du connecteur invalide.");
  url.pathname = `/${path}`;
  url.searchParams.set("botId", botId);
  const response = await fetch(url, { headers: { authorization: `Bearer ${secret}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new HttpError(503, "Connecteur indisponible. Vérifiez son hébergement et sa connexion.");
  const max = path === "sessions" ? 128000 : 100000;
  if (Number(response.headers.get("content-length") || 0) > max) throw new HttpError(502, "Réponse du connecteur invalide.");
  const reader = response.body?.getReader(); if (!reader) throw new HttpError(502, "Réponse du connecteur absente.");
  const chunks: Uint8Array[] = []; let total = 0;
  for (;;) { const part = await reader.read(); if (part.done) break; total += part.value.length; if (total > max) { await reader.cancel(); throw new HttpError(502, "Réponse du connecteur invalide."); } chunks.push(part.value); }
  return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
}

/** A configuration flag alone does not prove that the linked-account service is running. */
export async function whatsappBridgeSessions(): Promise<any[]> {
  const data = await whatsappBridgeGet("sessions");
  if (!data || !Array.isArray(data.sessions)) throw new HttpError(503, "Le connecteur WhatsApp n’est pas disponible. Aucun QR ne peut être généré pour le moment.");
  return data.sessions.slice(0, 100);
}
