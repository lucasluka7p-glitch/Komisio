import { configurationIssues } from '@/lib/server/configuration';
import { db } from '@/lib/server/db';
import { storeFile, removeFile } from '@/lib/server/storage';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
let storageCheckedUntil = 0;
let checkingStorage: Promise<void> | undefined;
async function checkStorage() {
  if (Date.now() < storageCheckedUntil) return;
  // Share one write/delete probe across simultaneous health and startup checks.
  checkingStorage ??= storeFile(new Uint8Array([0]))
    .then(removeFile)
    .then(() => { storageCheckedUntil = Date.now() + 30_000; })
    .finally(() => { checkingStorage = undefined; });
  await checkingStorage;
}
export async function GET() {
  let ready = configurationIssues().length === 0;
  try {
    await db.orderWalletReservation.findFirst({select:{orderId:true}});
    if (ready) await checkStorage();
  } catch { ready = false; }
  // Public health reports no secret values, paths, database errors or customer data.
  return Response.json({ status: ready ? 'ok' : 'not_ready', walletFunding:'reserve_capture' }, { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
