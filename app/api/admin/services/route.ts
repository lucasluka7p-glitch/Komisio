import { requireUser } from "@/lib/server/auth";
import { db, serializable } from "@/lib/server/db";
import { body, handle, json } from "@/lib/server/http";
import { serviceInput } from "@/lib/server/validation";
import { directProcessingEnabled } from '@/lib/server/workflow';
import { PRESIDENTSIV_SERVICE_MAP } from '@/lib/presidentsiv';
export const GET = handle(async (request: Request) => {
  await requireUser(request, true);
  const directProcessing=await directProcessingEnabled();
  const workflow=await db.workflowSettings.findUnique({where:{id:'platform'},select:{processingDestination:true}});
  return json(
    (await db.service.findMany({
      orderBy: [{ category: "asc" }, { name: "asc" }],
    })).map(service=>({...service,directProcessing,supplierForm:workflow?.processingDestination==='PRESIDENTSIV'&&Object.hasOwn(PRESIDENTSIV_SERVICE_MAP,service.id)&&!(service.id==='situation-vehicule'&&/fiche|police|\bpo\b/i.test(service.name))})),
  );
});
export const POST = handle(async (request: Request) => {
  const admin = await requireUser(request, true);
  const input = serviceInput.parse(await body(request));
  return json(
    await serializable(async (tx) => {
      const service = await tx.service.create({ data: input });
      await tx.auditLog.create({
        data: {
          actorId: admin.id,
          action: "SERVICE_CREATE",
          targetId: service.id,
          details: input,
        },
      });
      return service;
    }),
    201,
  );
});
