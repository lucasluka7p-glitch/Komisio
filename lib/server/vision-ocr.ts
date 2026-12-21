import { execFile } from 'node:child_process';
import { resolve,isAbsolute } from 'node:path';
import { readFile } from 'node:fs/promises';
import { visionTextLayout, type VisionLine } from '../vision-layout';
export class VisionReadError extends Error {
  constructor(readonly capacityLimited: boolean) { super('Vision unavailable'); }
}
async function boundedResponse(response: Response, limit: number) {
  if (Number(response.headers.get('content-length') || 0) > limit) {
    await response.body?.cancel();
    throw Error('Vision response too large');
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error('Vision response empty');
  const chunks: Uint8Array[] = []; let total = 0;
  for (;;) {
    const part = await reader.read(); if (part.done) break;
    total += part.value.length;
    if (total > limit) { await reader.cancel(); throw Error('Vision response too large'); }
    chunks.push(part.value);
  }
  return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
}
function target() {
  const secret=process.env.WHATSAPP_BRIDGE_SECRET;
  if(process.env.WHATSAPP_ENABLED!=='true'||!secret||secret.length<32||!process.env.WHATSAPP_BRIDGE_URL)return null;
  const url=new URL(process.env.WHATSAPP_BRIDGE_URL);
  const local=['localhost','127.0.0.1','whatsapp','whatsapp-bridge'].includes(url.hostname);
  if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||(local&&url.protocol==='http:')))return null;
  return {url,secret};
}
export async function visionAvailable() {
  if(process.env.NODE_ENV!=='production'&&process.env.KOMISIO_VISION_LOCAL_PYTHON&&isAbsolute(process.env.KOMISIO_VISION_LOCAL_PYTHON))return true;
  const config=target();if(!config)return false;
  try{const r=await fetch(new URL('/capabilities',config.url),{headers:{authorization:'Bearer '+config.secret},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(2500)});if(!r.ok)return false;const d=await r.json();return d.vision===true;}catch{return false;}
}
export async function readVisionImage(path:string,timeout:number) {
  let data:{lines:VisionLine[];alternates?:VisionLine[][];documentCropped?:boolean};
  const python=process.env.NODE_ENV!=='production'?process.env.KOMISIO_VISION_LOCAL_PYTHON:undefined;
  if(python&&isAbsolute(python)){
    const raw=await new Promise<string>((ok,fail)=>execFile(python,[resolve('whatsapp-bridge/vision/recognize.py'),path],{timeout,maxBuffer:2*1024*1024,encoding:'utf8',env:{NODE_ENV:'test',PATH:'/usr/bin:/bin',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1'}},(e,out)=>e?fail(new Error('Local vision unavailable')):ok(out)));
    data=JSON.parse(raw);
  }else{
    const config=target();if(!config)throw Error('Vision disabled');
    const bytes=await readFile(path);
    const mimeType=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':'image/jpeg';
    const response=await fetch(new URL('/ocr',config.url),{method:'POST',headers:{authorization:'Bearer '+config.secret,'content-type':'application/json'},body:JSON.stringify({media:{base64:bytes.toString('base64'),mimeType,filename:'document'}}),redirect:'error',signal:AbortSignal.timeout(Math.min(timeout,35000))});
    if(!response.ok){
      let interrupted=false;
      if(response.status===503){try{const body=await boundedResponse(response,2048);interrupted=body.error==='Lecture photo interrompue.';}catch{}}
      else await response.body?.cancel();
      throw new VisionReadError(interrupted);
    }
    data=await boundedResponse(response,2*1024*1024);
  }
  if(!Array.isArray(data.lines)||data.lines.length>1000||!Array.isArray(data.alternates||[])||(data.alternates||[]).length>1||(data.alternates||[]).some(lines=>!Array.isArray(lines)||lines.length>1000))throw Error('Invalid vision response');
  const reading=(input:VisionLine[])=>{
    const lines=input.filter(v=>v&&typeof v.text==='string'&&v.text.length<=1000&&Number.isFinite(v.confidence)&&Array.isArray(v.box));
    return {text:visionTextLayout(lines),confidence:lines.length?Math.round(lines.reduce((s,l)=>s+l.confidence,0)/lines.length):0};
  };
  const points=data.lines.filter(line=>line.confidence>=70&&Array.isArray(line.box)&&line.box.length===4&&line.box.every(p=>p.length===2&&p.every(Number.isFinite))).flatMap(line=>line.box);
  const bounds=points.length&&!data.documentCropped?{left:Math.min(...points.map(p=>p[0])),top:Math.min(...points.map(p=>p[1])),right:Math.max(...points.map(p=>p[0])),bottom:Math.max(...points.map(p=>p[1]))}:null;
  return {...reading(data.lines),bounds,alternates:(data.alternates||[]).map(reading)};
}
