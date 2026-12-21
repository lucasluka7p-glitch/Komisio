import type { PricingSnapshot } from './pricing';
/** Accepted quotes retain each supplement and its personal-price calculation. */
export type QuoteItem = {
  serviceId: string | null;
  label: string;
  referenceCents: number;
  priceCents: number;
  pricing: PricingSnapshot | null;
};
export type QuoteOption = {
  id: string;
  name: string;
  referenceCents: number;
  pricing: PricingSnapshot;
  updatedAt: string;
};
export function quoteTotal(baseCents: number, items: Pick<QuoteItem,'priceCents'>[]) {
  if(!Number.isSafeInteger(baseCents)||baseCents<100||items.length>10||items.some(item=>!Number.isSafeInteger(item.priceCents)||item.priceCents<100))throw new Error('Montant de prestation invalide.');
  const total=items.reduce((sum,item)=>sum+item.priceCents,baseCents);
  if(!Number.isSafeInteger(total)||total<100||total>10_000_000)throw new Error('Le total doit être compris entre 1 € et 100 000 €.');
  return total;
}
