import { z } from 'zod';
import { requireUser } from '@/lib/server/auth';
import { body, handle, json, sameOrigin } from '@/lib/server/http';
import { lookupPlateForWebForm } from '@/lib/server/web-plate-lookup';

const schema = z.object({
  formKey: z.string().uuid(),
  plate: z.string().max(30),
  vin: z.string().max(40).optional(),
  values: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/), z.string().max(5000)).refine(v => Object.keys(v).length <= 150).optional(),
}).strict();

// Suggestions uniquement : le dossier continue normalement si la recherche échoue ou est désactivée.
export const POST = handle(async (request: Request) => {
  sameOrigin(request);
  const user = await requireUser(request);
  return json(await lookupPlateForWebForm(user.id, schema.parse(await body(request))));
});
