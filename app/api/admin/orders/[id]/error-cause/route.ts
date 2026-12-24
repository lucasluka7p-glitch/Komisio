import { z } from "zod";
import { ORDER_ERROR_CAUSES } from "@/lib/order-error-cause";
import { requireUser } from "@/lib/server/auth";
import { serializable } from "@/lib/server/db";
import { body, handle, HttpError, json } from "@/lib/server/http";
import { applyManualOrderErrorCause } from "@/lib/server/order-error-cause";

const inputSchema = z.object({
  errorCause: z.enum(ORDER_ERROR_CAUSES),
  underlyingErrorCause: z.enum(ORDER_ERROR_CAUSES).nullable().optional(),
});

export const PATCH = handle(
  async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const admin = await requireUser(request, true);
    const { id } = await context.params;
    const input = inputSchema.parse(await body(request));

    return json(
      await serializable(async (tx) => {
        const existing = await tx.order.findUnique({
          where: { id },
          select: { id: true, number: true },
        });
        if (!existing) throw new HttpError(404, "Dossier introuvable");

        const result = await applyManualOrderErrorCause(tx, {
          orderId: id,
          errorCause: input.errorCause,
          reviewedById: admin.id,
          ...(input.underlyingErrorCause !== undefined
            ? { underlyingErrorCause: input.underlyingErrorCause }
            : {}),
        });
        if (!result.updated) {
          throw new HttpError(
            409,
            "Ce dossier historique est exclu de la classification des causes.",
          );
        }

        await tx.auditLog.create({
          data: {
            actorId: admin.id,
            action: "ORDER_ERROR_CAUSE_MANUAL",
            targetId: id,
            details: {
              orderNumber: existing.number,
              errorCause: input.errorCause,
              underlyingErrorCause: input.underlyingErrorCause ?? null,
            },
          },
        });

        return tx.order.findUniqueOrThrow({
          where: { id },
          select: {
            id: true,
            number: true,
            errorCause: true,
            errorCauseConfidence: true,
            errorCauseRule: true,
            errorCauseLockedByHuman: true,
            errorCauseReviewedById: true,
            errorCauseUpdatedAt: true,
            errorCauseVersion: true,
            underlyingErrorCause: true,
          },
        });
      }),
    );
  },
);
