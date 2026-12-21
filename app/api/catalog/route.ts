import { PRESIDENTSIV_SERVICE_MAP } from '@/lib/presidentsiv';
import { resolvePrice } from "@/lib/pricing";
import { db } from "@/lib/server/db";
import { handle, json } from "@/lib/server/http";
import { requireUser } from "@/lib/server/auth";
import { directProcessingEnabled } from '@/lib/server/workflow';
export const GET = handle(async (request: Request) => {
  const user = await requireUser(request);
  const directProcessing=await directProcessingEnabled();
  const workflow=await db.workflowSettings.findUnique({where:{id:'platform'},select:{processingDestination:true}});
  const rules = await db.clientServicePrice.findMany({ where: { userId: user.id } });
  const services = await db.service.findMany({
      where: { active: true },
      orderBy: [{ category: "asc" }, { name: "asc" }],
    });
  return json(services.map(service => ({ ...service, supplierForm:workflow?.processingDestination==='PRESIDENTSIV'&&Object.hasOwn(PRESIDENTSIV_SERVICE_MAP,service.id)&&!(service.id==='situation-vehicule'&&/fiche|police|\bpo\b/i.test(service.name)), ...resolvePrice(service, user, rules.find(rule => rule.serviceId === service.id) as import("@/lib/pricing").PriceRule | undefined),directProcessing,...(directProcessing?{requiresQuote:false}:{}) })));
});
