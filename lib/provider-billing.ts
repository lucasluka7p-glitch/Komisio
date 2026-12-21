import {providerFileId} from './presidentsiv-status';
export type ProviderBillingCustomer={id:string;name:string};
export function providerBillingSnapshot(body:Record<string,unknown>){
 const customers:ProviderBillingCustomer[]=Array.isArray(body.customers)?body.customers.flatMap(value=>{
  if(!value||typeof value!=='object')return [];
  const r=value as Record<string,unknown>;
  return providerFileId(r.id)&&typeof r.name==='string'&&r.name.trim()&&!r.archivedAt?[{id:r.id,name:r.name.trim().replace(/[\p{Cf}\u0000-\u001f]/gu,' ').slice(0,150)}]:[];
 }):[];
 return {recognized:typeof body.enabled==='boolean',enabled:body.enabled===true,customers};
}
export function selectProviderBilling(body:Record<string,unknown>,configured:string|null){
 const view=providerBillingSnapshot(body);
 if(!view.recognized)return {...view,selected:null,ready:false};
 if(!view.enabled)return {...view,selected:null,ready:true};
 const selected=configured?view.customers.find(c=>c.id===configured):view.customers.length===1?view.customers[0]:null;
 return {...view,selected:selected||null,ready:!!selected};
}
export function rejectedBeforeCreation(status:number|null,code:string|null){return status===409&&code==='ACCOUNTING_CUSTOMER_REQUIRED';}
