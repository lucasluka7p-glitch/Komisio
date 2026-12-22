import { cp,mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
if (process.env.WHATSAPP_OCR_ENABLED === 'true') execFileSync(process.execPath, ['scripts/install-render-ocr.mjs'], { stdio: 'inherit' });
execFileSync('npm',['run','build'],{stdio:'inherit'});
// Small deterministic regression gate: no calls to the database or providers.
execFileSync(process.execPath,['--import','tsx','--test','tests/operations-signals.test.ts','tests/whatsapp-result-route.test.ts','tests/receipt-serialized.test.ts','tests/ownership.test.ts','tests/correction-policy.test.ts','tests/sale-given-names.test.ts'],{stdio:'inherit'});
await mkdir('.next/standalone/.next',{recursive:true});
await cp('.next/static','.next/standalone/.next/static',{recursive:true});
await cp('public','.next/standalone/public',{recursive:true});
if (process.env.WHATSAPP_OCR_ENABLED === 'true') {
  // Standalone deployments must carry their native runtime, including relative library links.
  await cp(process.env.KOMISIO_OCR_ROOT || '.native/ocr', '.next/standalone/.native/ocr', { recursive: true, verbatimSymlinks: true });
}
