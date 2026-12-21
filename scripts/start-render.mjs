import { spawn,spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
if(!process.env.APP_URL && process.env.RENDER_EXTERNAL_URL)process.env.APP_URL=process.env.RENDER_EXTERNAL_URL;
if(!process.env.MINI_APP_URL && process.env.APP_URL)process.env.MINI_APP_URL=process.env.APP_URL;
// Free web instances have no separate paid worker or persistent local disk.
function run(args){const r=spawnSync(process.execPath,args,{stdio:'inherit'});if(r.status!==0)process.exit(r.status||1);}
run(['node_modules/tsx/dist/cli.mjs','scripts/check-production.ts']);
run(['node_modules/prisma/build/index.js','migrate','deploy']);
run(['node_modules/tsx/dist/cli.mjs','prisma/seed.ts']);
const ocrRoot = resolve(process.env.KOMISIO_OCR_ROOT || '.next/standalone/.native/ocr');
const env={...process.env,HOSTNAME:'0.0.0.0',...(existsSync(ocrRoot) ? {KOMISIO_OCR_ROOT:ocrRoot} : {})};
const server=spawn(process.execPath,['.next/standalone/server.js'],{env,stdio:'inherit'});
const worker=spawn(process.execPath,['scripts/notification-worker.mjs'],{env:{...env,APP_INTERNAL_URL:`http://127.0.0.1:${process.env.PORT||3000}`},stdio:['inherit','inherit','inherit','ipc']});
let stopping=false;
function stop(){
  if(stopping)return;
  stopping=true;
  if(worker.connected) worker.disconnect();
  server.kill('SIGTERM');
  setTimeout(() => {
    for (const child of [worker, server]) {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    }
  }, 10000).unref();
}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
for (const [name, child] of Object.entries({server, worker})) {
  const failed = () => {
    if (stopping) return;
    console.error(JSON.stringify({event:'unexpected_process_stop', process:name}));
    process.exitCode = 1;
    stop();
  };
  child.once('error', failed);
  child.once('exit', failed);
}
