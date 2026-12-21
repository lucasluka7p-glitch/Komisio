type DeliveryOrder = { number: number; customerName: string; priceCents: number; fields: unknown; deliveryLabel?: string | null;billingMode?:string };
const line=(value:unknown,max=500)=>typeof value==='string'?value.replace(/[\r\n\p{Cf}]+/gu,' ').replace(/\s+/g,' ').trim().slice(0,max):'';
/** Business values only: never infer an amount or identity from the delivered file. */
export function orderDeliveryCaption(order:DeliveryOrder){
 const fields=order.fields&&typeof order.fields==='object'&&!Array.isArray(order.fields)?order.fields as Record<string,unknown>:{};
 const registration=line(fields.registration,30),name=line(order.customerName,150),address=line(fields.deliveryAddress||fields.holderAddress||fields.address,500);
 return [`📋 Dossier ${registration||'#'+order.number}`,name&&`👤 ${name}`,address&&`📍 ${address}`,order.billingMode==='DIRECT'?'📦 Traitement direct':`💰 ${(order.priceCents/100).toFixed(2)} €`,`🏷️ ${line(order.deliveryLabel||'SIV24',60)}`].filter(Boolean).join('\n');
}
