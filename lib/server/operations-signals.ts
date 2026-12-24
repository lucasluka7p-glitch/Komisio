import {createHmac} from 'node:crypto';
import {signalLabels,type SignalObservation} from '../operations-signals';
import {db} from './db';
const DAY=86400000;
export const retentionDays=30;
export const DEFAULT_SIGNAL_DEDUPE_WINDOW_MS=DAY;
const FALLBACK_ANONYMOUS_DEDUPE_WINDOW_MS=5*60*1000;

export type OperationsSignalStore={
 findFirst:(args:{where:{kind:string;subject:string|null;createdAt:{gte:Date}};orderBy:{createdAt:'desc'};select:{id:true;status:true;elapsedMs:true}})=>Promise<{id:string;status:number|null;elapsedMs:number|null}|null>;
 update:(args:{where:{id:string};data:{status:number|null;elapsedMs:number|null;createdAt:Date}})=>Promise<unknown>;
 create:(args:{data:{kind:string;subject:string|null;status:number|null;elapsedMs:number|null;createdAt:Date};select:{id:true}})=>Promise<{id:string}>;
};

export function signalData(input:SignalObservation,secret=process.env.SESSION_SECRET||''){
 if(!Object.hasOwn(signalLabels,input.kind))return null;
 const number=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max?v:null;
 const ref=typeof input.ref==='string'&&input.ref.length<=180&&input.ref.length>0&&secret.length>=32?
    createHmac('sha256',secret).update('ops-v1:').update(input.ref).digest('hex').slice(0,24):null;
 return {kind:input.kind,subject:ref,status:number(input.status,100,599),elapsedMs:number(input.elapsedMs,0,600000)};
}
export async function recordSignal(input:SignalObservation){
 const data=signalData(input);if(!data)return;
 // Telemetry must not interfere with the workflow or expose a failed payload.
 let timeout:ReturnType<typeof setTimeout>|undefined;
 try{await Promise.race([
   db.operationsSignal.create({data}).then(()=>console.info(JSON.stringify({event:'komisio_operations_signal',kind:data.kind,status:data.status}))),
   new Promise(resolve=>{timeout=setTimeout(resolve,300);}),
 ]);}
 catch{console.warn('Operations signal unavailable.');}finally{clearTimeout(timeout);}
}

/**
 * Records an operational signal while deduplicating repeated occurrences of the
 * same (kind, subject) incident within the deduplication window.
 */
export async function recordDeduplicatedSignal(
 input:SignalObservation,
 options?:{windowMs?:number;now?:Date;secret?:string;store?:OperationsSignalStore},
):Promise<{recorded:boolean;deduplicated:boolean;id?:string}>{
 const data=signalData(input,options?.secret);if(!data)return {recorded:false,deduplicated:false};
 const now=options?.now??new Date();
 const requestedWindow=options?.windowMs??DEFAULT_SIGNAL_DEDUPE_WINDOW_MS;
 const effectiveWindow=data.subject===null?Math.min(requestedWindow,FALLBACK_ANONYMOUS_DEDUPE_WINDOW_MS):requestedWindow;
 const since=new Date(now.getTime()-Math.max(0,effectiveWindow));
 const store:OperationsSignalStore=options?.store??db.operationsSignal;
 let timeout:ReturnType<typeof setTimeout>|undefined;
 try{
  const result=await Promise.race([
   (async()=>{
    const existing=await store.findFirst({
     where:{kind:data.kind,subject:data.subject,createdAt:{gte:since}},
     orderBy:{createdAt:'desc'},
     select:{id:true,status:true,elapsedMs:true},
    });
    if(existing){
     await store.update({
      where:{id:existing.id},
      data:{status:data.status??existing.status,elapsedMs:data.elapsedMs??existing.elapsedMs,createdAt:now},
     });
     console.info(JSON.stringify({event:'komisio_operations_signal',kind:data.kind,status:data.status,deduplicated:true}));
     return {recorded:true,deduplicated:true,id:existing.id};
    }
    const created=await store.create({data:{...data,createdAt:now},select:{id:true}});
    console.info(JSON.stringify({event:'komisio_operations_signal',kind:data.kind,status:data.status,deduplicated:false}));
    return {recorded:true,deduplicated:false,id:created.id};
   })(),
   new Promise<{recorded:boolean;deduplicated:boolean}>(resolve=>{timeout=setTimeout(()=>resolve({recorded:false,deduplicated:false}),300);}),
  ]);
  return result;
 }catch{
  console.warn('Operations signal unavailable.');
  return {recorded:false,deduplicated:false};
 }finally{clearTimeout(timeout);}
}

let nextPrune=0;
export async function pruneSignals(now=new Date()){
 if(Date.now()<nextPrune)return;
 nextPrune=Date.now()+3600000;
 try{await db.operationsSignal.deleteMany({where:{createdAt:{lt:new Date(now.getTime()-retentionDays*DAY)}}});}
 catch{console.warn('Operations signal cleanup unavailable.');}
}
export async function operationsSignalSummary(now=new Date()){
 const where={createdAt:{gte:new Date(now.getTime()-retentionDays*DAY)}};
 // Aggregate in SQL. Only the recent fixed classifications, not raw records,
 // are shown individually. References are opaque and go only to admin.
 const [groups,latest,repeats]=await Promise.all([
   db.operationsSignal.groupBy({by:['kind'],where,_count:{_all:true},orderBy:{_count:{kind:'desc'}}}),
   db.operationsSignal.findMany({where,select:{id:true,kind:true,subject:true,status:true,elapsedMs:true,createdAt:true},orderBy:{createdAt:'desc'},take:30}),
   db.operationsSignal.groupBy({by:['kind','subject'],where:{...where,subject:{not:null}},_count:{_all:true},having:{subject:{_count:{gte:2}}},orderBy:{_count:{subject:'desc'}},take:10}),
 ]);
 return {retentionDays,groups:groups.map(g=>({kind:g.kind,count:g._count._all})),latest,repeats:repeats.map(g=>({kind:g.kind,subject:g.subject,count:g._count._all}))};
}
