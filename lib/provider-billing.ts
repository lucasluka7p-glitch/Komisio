import {providerFileId} from './presidentsiv-status';
export type ProviderBillingCustomer={id:string;name:string};
export type ProviderBillingReadinessReason='disabled'|'configured'|'unrecognized'|'no_customers'|'selection_required';
export type ProviderBillingReadiness={
 ready:boolean;
 enabled:boolean;
 reason:ProviderBillingReadinessReason;
 accountingCustomerId:string|null;
 message:string|null;
};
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
export function assessLiveProviderBilling(body:Record<string,unknown>,configured:string|null):ReturnType<typeof selectProviderBilling>&{reason:ProviderBillingReadinessReason;message:string|null}{
 const billing=selectProviderBilling(body,configured);
 if(!billing.recognized)return {...billing,reason:'unrecognized',message:'Configuration de facturation SIV24 non reconnue. Vérifiez les réglages fournisseur avant tout dépôt.'};
 if(!billing.enabled)return {...billing,reason:'disabled',message:null};
 if(billing.selected)return {...billing,reason:'configured',message:null};
 if(!billing.customers.length)return {...billing,reason:'no_customers',message:'Facturation SIV24 activée sans client actif (ACCOUNTING_CUSTOMER_REQUIRED). Créez un client de facturation sur SIV24 ou désactivez la facturation vide avant dépôt.'};
 return {...billing,reason:'selection_required',message:'Client de facturation SIV24 requis (ACCOUNTING_CUSTOMER_REQUIRED) : sélectionnez un client actif dans les réglages fournisseur Komisio avant dépôt.'};
}
export function assessCachedProviderBilling(connection:{billingEnabled:boolean;accountingCustomerId:string|null;billingCustomers?:unknown}):ProviderBillingReadiness{
 if(!connection.billingEnabled)return {ready:true,enabled:false,reason:'disabled',accountingCustomerId:null,message:null};
 const customers=providerBillingSnapshot({enabled:true,customers:connection.billingCustomers}).customers;
 const configured=connection.accountingCustomerId&&providerFileId(connection.accountingCustomerId)?connection.accountingCustomerId:null;
 if(configured&&(!customers.length||customers.some(c=>c.id===configured))){
  return {ready:true,enabled:true,reason:'configured',accountingCustomerId:configured,message:null};
 }
 if(!customers.length){
  return {ready:false,enabled:true,reason:'no_customers',accountingCustomerId:null,message:'Facturation SIV24 activée sans client de facturation configuré (ACCOUNTING_CUSTOMER_REQUIRED). Configurez le client dans les réglages fournisseur avant transmission.'};
 }
 if(!configured&&customers.length===1){
  return {ready:true,enabled:true,reason:'configured',accountingCustomerId:customers[0].id,message:null};
 }
 return {ready:false,enabled:true,reason:'selection_required',accountingCustomerId:null,message:'Client de facturation SIV24 manquant ou obsolète (ACCOUNTING_CUSTOMER_REQUIRED). Sélectionnez le client de facturation dans les réglages fournisseur Komisio.'};
}
export function rejectedBeforeCreation(status:number|null,code:string|null){return status===409&&code==='ACCOUNTING_CUSTOMER_REQUIRED';}
export function accountingCustomerRequiredAlert(orderNumber:number,configuredCustomerId:string|null){
 return `Alerte facturation SIV24 (ACCOUNTING_CUSTOMER_REQUIRED) sur le dossier #${orderNumber} : le dépôt a été refusé avant création${configuredCustomerId?' (client configuré non accepté)':' (aucun client de facturation configuré)'}. Sélectionnez un client de facturation actif dans les réglages fournisseur Komisio.`;
}
