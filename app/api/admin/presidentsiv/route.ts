import {requestProviderCancellation} from '@/lib/server/provider-cancellation';
import { z } from 'zod';
import { requireUser } from '@/lib/server/auth';
import { body,handle,json } from '@/lib/server/http';
import { db } from '@/lib/server/db';
import {syncPresidentSivResults} from '@/lib/server/presidentsiv-sync';
import {readPresidentSivResult} from '@/lib/server/presidentsiv';
import {disableEmptyPresidentSivBilling,refreshPresidentSivBilling,savePresidentSivBilling, presidentSivAdminState,configurePresidentSiv,refreshPresidentSivConnection,activatePresidentSiv,pausePresidentSiv,savePresidentSivFields,dispatchPresidentSivExisting,linkPresidentSivReference,reconcileUnknownPresidentSivSubmission,acknowledgePresidentSivReview,savePresidentSivCost } from '@/lib/server/presidentsiv';

const version=z.number().int().min(0);
const input=z.discriminatedUnion('action',[
 z.object({action:z.literal('readResult'),reference:z.string().trim().toUpperCase().regex(/^SIV24-[A-Z0-9]{8}$/),file:z.object({id:z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),kind:z.enum(['receipt','shot']),configVersion:version}).strict().optional()}).strict(),
 z.object({action:z.literal('cancelOrder'),orderNumber:z.number().int().positive(),confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('disableEmptyBilling'),expectedVersion:version}).strict(),
 z.object({action:z.literal('refreshBilling'),expectedVersion:version.optional()}).strict(),
 z.object({action:z.literal('saveBilling'),accountingCustomerId:z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),expectedVersion:version}).strict(),
 z.object({action:z.literal('configure'),formUrl:z.string().trim().min(1).max(500),expectedVersion:version}).strict(),
 z.object({action:z.literal('connect'),expectedVersion:version}).strict(),
 z.object({action:z.literal('refreshConnection'),expectedVersion:version.optional()}).strict(),
 z.object({action:z.literal('activate'),expectedVersion:version}).strict(),
 z.object({action:z.literal('pause'),expectedVersion:version}).strict(),
 z.object({action:z.literal('saveFields'),submissionId:z.string().min(1).max(100),values:z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/),z.string().max(5000)).refine(values=>Object.keys(values).length<=150),expectedVersion:version}).strict(),
 z.object({action:z.literal('dispatchExisting'),orderNumber:z.number().int().positive(),requestKey:z.string().uuid()}).strict(),
 z.object({action:z.literal('linkReference'),submissionId:z.string().min(1).max(100),reference:z.string().trim().regex(/^[A-Za-z0-9_-]{1,120}$/),confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('reconcileUnknown'),submissionId:z.string().min(1).max(100),allowRequeueIfAbsent:z.boolean().optional(),confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('acknowledgeReview'),submissionId:z.string().min(1).max(100),expectedVersion:version,note:z.string().trim().min(10).max(500),confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('saveCost'),submissionId:z.string().min(1).max(100),expectedVersion:version,amountCents:z.number().int().min(0).max(100_000_000)}).strict(),
 z.object({action:z.literal('syncResults'),submissionId:z.string().min(1).max(100)}).strict(),
]);
export const runtime='nodejs';export const maxDuration=60;
export const GET=handle(async(request:Request)=>{await requireUser(request,true);const id=new URL(request.url).searchParams.get('orderId');return json(await presidentSivAdminState(id?z.string().min(1).max(100).parse(id):undefined));});
export const POST=handle(async(request:Request)=>{
 const admin=await requireUser(request,true),value=input.parse(await body(request));
 if(value.action==='readResult'){
  const result=await readPresidentSivResult(value.reference,admin.id,value.file);
  return result instanceof Response?result:json(result);
 }
 if(value.action==='cancelOrder'){const order=await db.order.findUniqueOrThrow({where:{number:value.orderNumber}});await requestProviderCancellation(order.id,order.userId,admin.id);}
 else if(value.action==='disableEmptyBilling')await disableEmptyPresidentSivBilling(value.expectedVersion,admin.id);
 else if(value.action==='refreshBilling')await refreshPresidentSivBilling(value.expectedVersion);
 else if(value.action==='saveBilling')await savePresidentSivBilling(value.accountingCustomerId,value.expectedVersion,admin.id);
 else if(value.action==='configure')await configurePresidentSiv(value.formUrl,value.expectedVersion,admin.id);
 else if(value.action==='connect'||value.action==='refreshConnection'){
  await refreshPresidentSivConnection(value.expectedVersion,value.action==='connect');
  await db.auditLog.create({data:{actorId:admin.id,action:value.action==='connect'?'PRESIDENTSIV_CONNECT':'PRESIDENTSIV_REFRESH',targetId:'platform',details:{checked:true}}});
 }else if(value.action==='activate')await activatePresidentSiv(value.expectedVersion,admin.id);
 else if(value.action==='pause')await pausePresidentSiv(value.expectedVersion,admin.id);
 else if(value.action==='saveFields')await savePresidentSivFields(value.submissionId,value.values,value.expectedVersion,admin.id);
 else if(value.action==='dispatchExisting')await dispatchPresidentSivExisting(value.orderNumber,value.requestKey,admin.id);
 else if(value.action==='linkReference')await linkPresidentSivReference(value.submissionId,value.reference,admin.id);
 else if(value.action==='reconcileUnknown')return json(await reconcileUnknownPresidentSivSubmission(value.submissionId,admin.id,Boolean(value.allowRequeueIfAbsent)));
 else if(value.action==='acknowledgeReview')await acknowledgePresidentSivReview(value.submissionId,value.expectedVersion,value.note,admin.id);
 else if(value.action==='saveCost')await savePresidentSivCost(value.submissionId,value.expectedVersion,value.amountCents,admin.id);
 else if(value.action==='syncResults'){await syncPresidentSivResults(value.submissionId);await db.auditLog.create({data:{actorId:admin.id,action:'PRESIDENTSIV_SYNC_REQUEST',targetId:value.submissionId,details:{requested:true}}});}
 return json({ok:true});
});
