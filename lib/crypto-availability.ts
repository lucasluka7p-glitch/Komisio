export const cryptoPaymentsPausedMessage = 'Les paiements crypto et les rechargements sont temporairement suspendus. Vous pouvez envoyer vos dossiers et recevoir vos devis.';

export function cryptoPaymentsEnabled(env: Record<string,string|undefined> = process.env) {
  return env.CRYPTO_PAYMENTS_ENABLED === undefined || env.CRYPTO_PAYMENTS_ENABLED === 'true';
}
