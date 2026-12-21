import {processProviderCancellation} from '@/lib/server/provider-cancellation';
import { safeEqual } from '@/lib/server/auth';
import { handle,HttpError,json } from '@/lib/server/http';
import { processPresidentSivOutbox } from '@/lib/server/presidentsiv';
import { syncPresidentSivResults } from '@/lib/server/presidentsiv-sync';
export const runtime='nodejs';export const maxDuration=60;
export const POST=handle(async(request:Request)=>{
 const secret=process.env.CRON_SECRET;if(!secret||secret.length<32)throw new HttpError(503,'Planificateur indisponible.');
 if(!safeEqual(request.headers.get('authorization')||'',`Bearer ${secret}`))throw new HttpError(401,'Accès refusé.');
 const cancellation=await processProviderCancellation();
 const presidentsiv=await processPresidentSivOutbox();
 return json({cancellation,presidentsiv,...(presidentsiv.submitted||'needsReview' in presidentsiv||'waitingForConnection' in presidentsiv?{}:{sync:await syncPresidentSivResults()})});
});
