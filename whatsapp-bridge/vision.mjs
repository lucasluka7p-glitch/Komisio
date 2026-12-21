import { access, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { BridgeError, mediaPayload } from './core.mjs';
export function createVisionOcr(env = process.env) {
  const python = env.WHATSAPP_VISION_PYTHON || fileURLToPath(new URL('./runtime/vision/bin/python', import.meta.url));
  const script = env.NODE_ENV === 'test' && env.KOMISIO_TEST_VISION_SCRIPT || fileURLToPath(new URL('./vision/recognize.py', import.meta.url));
  let busy = false, worker, pending, buffer = '', idle, monitor;
  async function available() { try { await access(python, constants.X_OK); await access(script); return true; } catch { return false; } }
  function close() {
    clearTimeout(idle);clearInterval(monitor);
    const child=worker;worker=undefined;buffer='';
    if(child)child.kill('SIGKILL');
    if(pending){const fail=pending.reject;pending=undefined;fail(new BridgeError(503,'Lecture photo interrompue.',false));}
  }
  function ensureWorker() {
    if(worker)return;
    const fixture = process.platform === 'win32' && env.NODE_ENV === 'test';
    const args = ['-I','-u',script,'--stream'];
    const child=spawn(fixture ? python : 'prlimit',fixture ? args : ['--fsize=33554432','--nofile=64','--',python,...args],{
      windowsHide:true,stdio:['pipe','pipe','ignore'],
      env:{
        ...(fixture ? { SystemRoot:process.env.SystemRoot, PATH:process.env.PATH } : { PATH:'/usr/bin:/bin' }),
        LANG:'C.UTF-8',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',MKL_NUM_THREADS:'1',MALLOC_ARENA_MAX:'2'
      }
    });
    worker=child;
    child.stdin.on('error',()=>{if(worker===child)close();});
    child.on('error',()=>{if(worker===child)close();});
    child.on('exit',()=>{if(worker===child)close();});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      if(worker!==child)return;
      buffer+=chunk.toString('utf8');if(Buffer.byteLength(buffer)>2*1024*1024)return close();
      const end=buffer.indexOf('\n');if(end<0)return;
      const raw=buffer.slice(0,end);buffer=buffer.slice(end+1);
      if(!pending||buffer.trim())return close();
      const item=pending;pending=undefined;
      try{const result=JSON.parse(raw);if(result.error)throw Error();item.resolve(result);}catch{item.reject(new BridgeError(503,'Lecture photo invalide.',false));}
    });
    if (fixture) return;
    monitor=setInterval(()=>{
      if(!child.pid)return;
      void readFile('/proc/'+child.pid+'/status','utf8').then(status=>{
        if(worker!==child)return;
        const rss=Math.ceil(Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1]||0)/1024),budget=Math.min(384,Math.max(128,480-Math.ceil(process.memoryUsage().rss/1048576)));
        if(rss>budget){console.error(JSON.stringify({event:pending?'vision_process_failed':'vision_idle_released',peakMiB:rss,budgetMiB:budget,memoryStopped:!!pending}));close();}
      }).catch(()=>{});
    },100);monitor.unref();
  }
  async function recognize(input) {
    if (busy) throw new BridgeError(503, 'Lecture photo occupée.', false);
    const media = mediaPayload(input);
    if (!['image/png','image/jpeg'].includes(media.mimeType)) throw new BridgeError(400, 'Photo JPEG ou PNG requise.', false);
    if (!await available()) throw new BridgeError(503, 'Lecture photo indisponible.', false);
    if (busy) throw new BridgeError(503, 'Lecture photo occupée.', false);
    busy = true;clearTimeout(idle);
    let directory,timer;
    const started=Date.now();
    try {
      directory = await mkdtemp(join(tmpdir(),'komisio-vision-'));
      const path = join(directory,media.mimeType === 'image/png' ? 'document.png' : 'document.jpg');
      await writeFile(path,Buffer.from(media.base64,'base64'),{mode:0o600});
      const result=await new Promise((resolve,reject)=>{
        ensureWorker();pending={resolve,reject};timer=setTimeout(()=>close(),14000);
        worker.stdin.write(JSON.stringify({path})+'\n',error=>{if(error)close();});
      });
      if(!Array.isArray(result.lines)||result.lines.length>1000||!Array.isArray(result.alternates||[])||(result.alternates||[]).length>1||(result.alternates||[]).some(lines=>!Array.isArray(lines)||lines.length>1000))throw new BridgeError(503,'Lecture photo invalide.',false);
      console.info(JSON.stringify({event:'vision_read',durationMs:Date.now()-started,lines:result.lines.length,alternates:(result.alternates||[]).length,peakMiB:result.peakMiB,memoryProfile:'bounded-640-768',documentCropped:result.documentCropped===true}));
      return {engine:'rapidocr-local',lines:result.lines,alternates:result.alternates||[],documentCropped:result.documentCropped===true};
    } finally {
      clearTimeout(timer);if(directory)await rm(directory,{recursive:true,force:true});busy=false;
      // Reuse the model across an album, then release its memory while idle.
      idle=setTimeout(()=>close(),45000);idle.unref();
    }
  }
  return { available, recognize, close };
}
