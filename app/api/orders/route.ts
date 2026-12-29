import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { body, handle, json } from "@/lib/server/http";
import { createOrder, orderInclude, customerOrderInclude, orderInput,orderBaseInput } from "@/lib/server/orders";
import {z} from 'zod';
import { directProcessingEnabled } from '@/lib/server/workflow';
import { attachDeterministicExplanations } from '@/lib/server/siv24-error-context';
import { enforceWebPlateVinConfirmation } from '@/lib/server/web-plate-lookup';
export const GET = handle(async (request: Request) => {
  const user = await requireUser(request);
  const quotesPaused=await directProcessingEnabled();
  return json(
    (await attachDeterministicExplanations(await db.order.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: user.role==='ADMIN'?orderInclude:customerOrderInclude,
    }))).map(order=>({...order,quotesPaused})),
  );
});
export const POST = handle(async (request: Request) => {
  const user = await requireUser(request);
  const raw=await enforceWebPlateVinConfirmation(user.id,await body(request));
  if(raw&&typeof raw==='object'&&'siteAnswers' in raw){
    const {siteAnswers,...data}=orderBaseInput.extend({
      siteAnswers:z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/),z.string().max(5000)).refine(v=>Object.keys(v).length<=150)
    }).parse(raw);
    return json({order:await createOrder(user.id,{...data,customerName:'Dossier en ligne'},undefined,siteAnswers)},201);
  }
  return json(
    {
      order: await createOrder(user.id, orderInput.parse(raw)),
    },
    201,
  );
});
