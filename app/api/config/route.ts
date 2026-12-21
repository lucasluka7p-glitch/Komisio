import { cryptoPaymentsEnabled, cryptoPaymentsPausedMessage } from '@/lib/crypto-availability';
export const dynamic = 'force-dynamic';
import { workflowSettings } from '@/lib/server/workflow';
export async function GET() {
  const username=process.env.TELEGRAM_BOT_USERNAME || '';
  const settings = await workflowSettings();
  const directProcessing = settings?.directProcessing === true;
  return Response.json({whatsappAutoSubmit: directProcessing && settings?.whatsappAutoSubmit === true, directProcessing,telegramBotUrl: /^[a-zA-Z0-9_]{5,32}$/.test(username) ? `https://t.me/${username}` : null, whatsappSupportUrl: whatsappSupportUrl(process.env.WHATSAPP_SUPPORT_NUMBER),cryptoPaymentsEnabled:cryptoPaymentsEnabled(),paymentNotice:cryptoPaymentsEnabled()?null:cryptoPaymentsPausedMessage }, { headers: { 'Cache-Control':'no-store' } });
}
import { whatsappSupportUrl } from '@/lib/whatsapp-public';
