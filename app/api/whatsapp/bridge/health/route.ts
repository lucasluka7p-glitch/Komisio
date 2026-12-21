import { documentOcrAvailability } from "@/lib/server/document-ocr";
import { requireWhatsAppBridge } from "@/lib/server/whatsapp-bots";
import { handle, json } from "@/lib/server/http";
export const runtime = "nodejs";
/** Minimal private runtime readiness; no customer files, identifiers, or secrets. */
export const GET = handle(async (request: Request) => {
  requireWhatsAppBridge(request);
  return json({ ocr: await documentOcrAvailability() });
});
