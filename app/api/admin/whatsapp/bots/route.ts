import { z } from "zod";
import { requireUser } from "@/lib/server/auth";
import { db, serializable } from "@/lib/server/db";
import { body, handle, HttpError, json } from "@/lib/server/http";
import { whatsappBotIdPattern, whatsappBridgeSessions } from "@/lib/server/whatsapp-bots";
const id = z.string().regex(whatsappBotIdPattern);
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), name: z.string().trim().min(2).max(60) }).strict(),
  z.object({ action: z.literal("rename"), id, name: z.string().trim().min(2).max(60) }).strict(),
  z.object({ action: z.literal("connect"), id }).strict(),
  z.object({ action: z.literal("pause"), id }).strict(),
  z.object({ action: z.literal("replace"), id, confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("archive"), id, confirmed: z.literal(true) }).strict(),
]);
export const runtime = "nodejs";
export const GET = handle(async (request: Request) => {
  await requireUser(request, true);
  const bots = await db.whatsAppBot.findMany({ where: { archived: false }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, enabled: true, resetVersion: true, _count: { select: { bindings: { where: { active: true } } } } } });
  let sessions: any[] = [], bridgeAvailable = false;
  if (process.env.WHATSAPP_TRANSPORT !== "CLOUD") {
    try { sessions = await whatsappBridgeSessions(); bridgeAvailable = true; } catch {}
  }
  return json({ bridgeAvailable, bots: bots.map(bot => {
    const state = sessions.find(session => session.id === bot.id);
    return { ...bot, connected: state?.connected === true, status: state ? String(state.status || "unknown").slice(0, 80) : bridgeAvailable ? "STOPPED" : "HOSTING_REQUIRED", phone: typeof state?.phone === "string" && /^[1-9]\d{5,14}$/.test(state.phone) ? state.phone : null, ...(state?.connected !== true && typeof state?.qr === "string" && state.qr.length <= 4096 ? { qr: state.qr } : {}), ...(typeof state?.error === "string" ? { error: state.error.slice(0, 300) } : {}) };
  }) });
});
export const POST = handle(async (request: Request) => {
  const admin = await requireUser(request, true);
  if (process.env.WHATSAPP_TRANSPORT === "CLOUD") throw new HttpError(409, "La gestion des numéros par QR utilise le mode WhatsApp Web.");
  const value = input.parse(await body(request));
  // Do not record a successful connection/reset request while the service is disabled or offline.
  if (value.action === "connect" || value.action === "replace") await whatsappBridgeSessions();
  return json(await serializable(async tx => {
    if (value.action === "create") {
      if (await tx.whatsAppBot.count() >= 100) throw new HttpError(409, "Historique de connexions plein. Contactez le support avant d’ajouter un numéro.");
      if (await tx.whatsAppBot.count({ where: { archived: false } }) >= 20) throw new HttpError(409, "Limite de 20 numéros configurés atteinte.");
      const bot = await tx.whatsAppBot.create({ data: { name: value.name } });
      await tx.auditLog.create({ data: { actorId: admin.id, action: "WHATSAPP_BOT_CREATED", targetId: bot.id, details: { name: bot.name } } });
      return { bot: { id: bot.id, name: bot.name, enabled: bot.enabled } };
    }
    const existing = await tx.whatsAppBot.findUnique({ where: { id: value.id } });
    if (!existing || existing.archived) throw new HttpError(404, "Numéro du bot introuvable.");
    if(value.action==='archive'&&await tx.workflowSettings.findFirst({where:{supplierBotId:existing.id,supplierEnabled:true}}))throw new HttpError(409,'Suspendez l’envoi au fournisseur avant d’archiver ce numéro.');
    if (value.action === "archive" && await tx.whatsAppBinding.count({ where: { botId: existing.id, active: true } })) throw new HttpError(409, "Désactivez les rattachements de ce numéro avant de l’archiver.");
    const bot = await tx.whatsAppBot.update({ where: { id: existing.id }, data: {
      ...(value.action === "rename" ? { name: value.name } : {}),
      ...(value.action === "connect" ? { enabled: true } : {}),
      ...(value.action === "pause" ? { enabled: false } : {}),
      ...(value.action === "replace" ? { enabled: true, resetVersion: { increment: 1 } } : {}),
      ...(value.action === "archive" ? { enabled: false, archived: true, resetVersion: { increment: 1 } } : {}),
    } });
    await tx.auditLog.create({ data: { actorId: admin.id, action: `WHATSAPP_BOT_${value.action.toUpperCase()}`, targetId: bot.id, details: { resetVersion: bot.resetVersion } } });
    return { bot: { id: bot.id, name: bot.name, enabled: bot.enabled }, pending: true };
  }));
});
