import {createHmac} from 'node:crypto';
import {signalLabels,type SignalObservation} from '../operations-signals';
import {db} from './db';
const DAY=86400000;
export const retentionDays=30;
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
