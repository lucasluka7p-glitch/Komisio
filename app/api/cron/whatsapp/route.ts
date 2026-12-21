import { processWhatsAppJobs, processWhatsAppOutbox } from "@/lib/server/whatsapp";
import { safeEqual } from "@/lib/server/auth";
import { handle, HttpError, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const maxDuration = 60;
/** A separate durable worker lane keeps Telegram/payment polling out of chat latency. */
export const POST = handle(async (request: Request) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) throw new HttpError(503, "Planificateur non configuré.");
  if (!safeEqual(request.headers.get("authorization") || "", `Bearer ${secret}`)) throw new HttpError(401, "Accès refusé.");
  const jobs = await processWhatsAppJobs();
  // The continuous worker already polls outgoing messages independently.
  // Still flush newly generated replies promptly and support standalone cron calls.
  const outbox = !jobs.processed && request.headers.get("x-komisio-separate-outbox") === "1"
    ? { sent: 0 } : await processWhatsAppOutbox();
  return json({ jobs, outbox });
});
