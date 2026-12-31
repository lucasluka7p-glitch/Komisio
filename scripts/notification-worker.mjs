import { setTimeout as delay } from 'node:timers/promises';
import { startPeriodicMemoryTelemetry } from './memory-telemetry.mjs';
import { nextPresidentSivWait, PRESIDENTSIV_ERROR_INTERVAL_MS } from '../lib/worker-backoff.mjs';
const base = process.env.APP_INTERNAL_URL || 'http://app:3000';
if(!process.env.CRON_SECRET || process.env.CRON_SECRET.length < 32)throw Error('CRON_SECRET requis');
let stopped=false;
const shutdown = new AbortController();
const memoryTelemetry = startPeriodicMemoryTelemetry({ processName: 'notification-worker', logImmediate: true });
const stop = () => { stopped = true; memoryTelemetry.stop(); shutdown.abort(); };
process.on('SIGTERM',stop);process.on('SIGINT',stop);
// Also stop if the supervisor exits, including on Windows without POSIX signals.
if (process.connected) process.once('disconnect', stop);
if (process.env.WHATSAPP_ENABLED === 'true') console.info('WhatsApp worker: traitement continu activé (file texte + file OCR dédiée concurrence 1), contrôle à vide toutes les 2 secondes.');
// Render starts this process beside Next. Wait for readiness instead of logging
// five false outages and delaying the first notification by thirty seconds.
while(!stopped){
 try{const response=await fetch(new URL('/api/health',base),{signal:AbortSignal.any([shutdown.signal,AbortSignal.timeout(2000)]),headers:{authorization:`Bearer ${process.env.CRON_SECRET}`}});await response.body?.cancel();if(response.ok)break;}catch{}
 if(!stopped)await delay(500,undefined,{signal:shutdown.signal}).catch(()=>{});
}
async function waitForPresidentSivWakeOrTimeout(url, sinceVersion, waitMs) {
 try {
  const wakeUrl = new URL(url.toString());
  wakeUrl.searchParams.set('since', String(sinceVersion));
  wakeUrl.searchParams.set('timeout', String(waitMs));
  const response = await fetch(wakeUrl, {
   method: 'GET',
   headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
   signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(waitMs + 5000)]),
  });
  if (!response.ok) {
   await response.body?.cancel();
   await delay(Math.min(waitMs, 5000), undefined, { signal: shutdown.signal }).catch(() => {});
   return { woke: false, wakeVersion: sinceVersion };
  }
  const data = await response.json();
  return { woke: data?.woke === true, wakeVersion: typeof data?.wakeVersion === 'number' ? data.wakeVersion : sinceVersion };
 } catch {
  if (!stopped) await delay(Math.min(waitMs, 5000), undefined, { signal: shutdown.signal }).catch(() => {});
  return { woke: false, wakeVersion: sinceVersion };
 }
}
async function loop(path, whatsapp = false) {
 const url = new URL(path, base);
 const isPresidentSiv = path === '/api/cron/presidentsiv';
 const isSupplier = path === '/api/cron/whatsapp/supplier';
 let idleStreak = 0;
 let wakeVersion = 0;
 while (!stopped) {
  let wait = whatsapp ? 2000 : 30000;
  let useWakeWait = false;
  try {
   const headers = {authorization:`Bearer ${process.env.CRON_SECRET}`};
   if (path === '/api/cron/whatsapp') {
    headers['x-komisio-separate-outbox'] = '1';
    headers['x-komisio-separate-ocr'] = '1';
   } else if (path === '/api/cron/whatsapp/ocr') {
    headers['x-komisio-separate-outbox'] = '1';
   }
   const response = await fetch(url, {method:'POST',headers,signal:AbortSignal.any([shutdown.signal, AbortSignal.timeout(65000)])});
   if (!response.ok) { await response.body?.cancel();console.error(JSON.stringify({event:'worker_http_error',worker:path,status:response.status})); wait = isPresidentSiv ? PRESIDENTSIV_ERROR_INTERVAL_MS : whatsapp ? 5000 : 30000; }
   else {
    const result = await response.json();
    if (isPresidentSiv) {
     if (typeof result.wakeVersion === 'number') wakeVersion = result.wakeVersion;
     const next = nextPresidentSivWait(result, idleStreak);
     wait = next.waitMs;
     idleStreak = next.idleStreak;
     useWakeWait = next.idle;
    } else if (isSupplier && result.supplier?.configured === false) {
     wait = 30000;
    } else {
     if(whatsapp&&result.sync?.synced)wait=250;
     if (whatsapp && (result.jobs?.processed || result.outbox?.sent || result.supplier?.sent || result.presidentsiv?.submitted)) wait = 25;
    }
   }
  } catch { if (!stopped) console.error(JSON.stringify({event:'worker_unavailable',worker:path})); wait = isPresidentSiv ? PRESIDENTSIV_ERROR_INTERVAL_MS : whatsapp ? 5000 : 30000; }
  if (!stopped) {
   if (useWakeWait) {
    const wake = await waitForPresidentSivWakeOrTimeout(url, wakeVersion, wait);
    wakeVersion = wake.wakeVersion;
    if (wake.woke) idleStreak = 0;
   } else {
    await delay(wait, undefined, { signal: shutdown.signal }).catch(() => {});
   }
  }
 }
}
try {
  await Promise.all([loop('/api/cron/notifications'),loop('/api/cron/presidentsiv',true), ...(process.env.WHATSAPP_ENABLED === 'true' ? [loop('/api/cron/whatsapp', true), loop('/api/cron/whatsapp/ocr', true), loop('/api/cron/whatsapp/outbox', true),loop('/api/cron/whatsapp/supplier',true)] : [])]);
} finally {
  memoryTelemetry.stop();
}
