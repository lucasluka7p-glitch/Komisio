import { safeEqual } from '@/lib/server/auth';
import { handle,HttpError,json } from '@/lib/server/http';
import { processSupplierOutbox } from '@/lib/server/supplier';
export const runtime='nodejs';export const maxDuration=60;
export const POST=handle(async(request:Request)=>{
 const secret=process.env.CRON_SECRET;if(!secret||secret.length<32)throw new HttpError(503,'Planificateur indisponible.');
 if(!safeEqual(request.headers.get('authorization')||'',`Bearer ${secret}`))throw new HttpError(401,'Accès refusé.');
 return json({supplier:await processSupplierOutbox()});
});
