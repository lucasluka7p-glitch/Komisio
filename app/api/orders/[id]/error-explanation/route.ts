import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { handle, HttpError, json } from "@/lib/server/http";
import { customerSiv24Explanation } from '@/lib/server/siv24-error-context';

/** Explication hybride (Gemini + fallback déterministe) pour la vue web d'un dossier. Lecture seule, aucun dépôt. */
export const GET = handle(
  async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const user = await requireUser(request);
    const { id } = await context.params;
    const order = await db.order.findFirst({ where: { id, ...(user.role === "ADMIN" ? {} : { userId: user.id }) }, select: { id: true, status: true } });
    if (!order) throw new HttpError(404, "Dossier introuvable");
    return json({ explanation: await customerSiv24Explanation(order.id, 'web', { orderStatus: order.status }) });
  },
);
