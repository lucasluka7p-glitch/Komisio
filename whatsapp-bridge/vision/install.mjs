import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdir,readFile,writeFile,rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root = fileURLToPath(new URL('../runtime/vision', import.meta.url));
const requirements = fileURLToPath(new URL('./requirements.txt', import.meta.url));
const script = fileURLToPath(new URL('./recognize.py', import.meta.url));
let interpreter;
for (const candidate of ['/usr/bin/python3.11','/usr/bin/python3','python3.12','python3.11']) {
  try { const version=execFileSync(candidate,['--version'],{encoding:'utf8',stdio:['ignore','pipe','ignore']});if(/^Python 3\.(?:11|12)\./.test(version)){interpreter=candidate;break;} } catch {}
}
if(!interpreter)throw Error('Le moteur photo requiert Python 3.11 ou 3.12.');
await mkdir(root,{recursive:true});
execFileSync(interpreter,['-m','venv','--without-pip',root],{stdio:'inherit'});
const python=root+'/bin/python',bootstrap=JSON.parse(await readFile(new URL('./bootstrap.json',import.meta.url),'utf8'));
const url=new URL(bootstrap.url);
if(url.protocol!=='https:'||url.hostname!=='files.pythonhosted.org'||url.username||url.password)throw Error('Bootstrap OCR invalide.');
const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(45000)});
if(!response.ok)throw Error('Bootstrap OCR indisponible.');
const bytes=Buffer.from(await response.arrayBuffer());
if(bytes.length!==bootstrap.bytes||createHash('sha256').update(bytes).digest('hex')!==bootstrap.sha256)throw Error('Empreinte OCR incorrecte.');
const wheel=root+'/pip-bootstrap.whl';await writeFile(wheel,bytes);
const loader='import sys; sys.path.insert(0,sys.argv.pop(1)); from pip._internal.cli.main import main; sys.exit(main(sys.argv[1:]))';
try {
  execFileSync(python,['-I','-c',loader,wheel,'install','--no-input','--disable-pip-version-check','--only-binary=:all:','--no-deps','--require-hashes','-r',requirements],{stdio:'inherit'});
  execFileSync(python,['-I',script,'--check'],{stdio:'inherit'});
} finally { await rm(wheel,{force:true}); }
console.log('Runtime de lecture photo privé installé et vérifié.');
