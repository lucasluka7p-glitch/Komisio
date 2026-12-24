import { processWhatsAppOcrJobs, processWhatsAppOutbox } from "@/lib/server/whatsapp";
import { safeEqual } from "@/lib/server/auth";
import { handle, HttpError, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Dedicated concurrency-1 OCR/media worker lane so heavy image/PDF reads never
 * block fast text messages on /api/cron/whatsapp.
 */
export const POST = handle(async (request: Request) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) throw new HttpError(503, "Planificateur non configuré.");
  if (!safeEqual(request.headers.get("authorization") || "", `Bearer ${secret}`)) throw new HttpError(401, "Accès refusé.");
  const jobs = await processWhatsAppOcrJobs();
  const outbox = !jobs.processed && request.headers.get("x-komisio-separate-outbox") === "1"
    ? { sent: 0 } : await processWhatsAppOutbox();
  return json({ jobs, outbox });
});
