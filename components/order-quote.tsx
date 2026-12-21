"use client";
import { VehicleEstimator } from "./vehicle-estimator";
import { quotePrice, pricingHint, carteGriseIds } from "@/lib/pricing";
import { quoteTotal, type QuoteItem, type QuoteOption } from '@/lib/quote-items';
import type { VehicleEstimateInput } from "@/lib/vehicle-estimate";
import "./client-accounts.css";
import { useEffect, useState, type FormEvent } from "react";
import { FileText, Check, X, Plus, Trash2 } from "lucide-react";
import { euro, initialServices as demoServices, type Order } from "@/lib/catalog";
type Props = { order: Order; live: boolean; admin?: boolean; onUpdate: (order: Order) => void; notify: (message: string, error?: boolean) => void };
type Row={id:string;serviceId:string;label:string;value:string};
const referenceFrom=(order:Order)=>order.quoteReferenceCents??(!order.requiresQuote?(order.pricingSnapshot?.basePriceCents??order.amount):order.amount);
const rowsFrom=(order:Order):Row[]=>(order.quoteItems||[]).map((item,i)=>({id:String(i),serviceId:item.serviceId||'',label:item.label,value:((item.serviceId?item.referenceCents:item.priceCents)/100).toFixed(2)}));
function cents(value:string){if(!/^\d+(?:[.,]\d{1,2})?$/.test(value))throw new Error('Saisissez un montant avec deux décimales maximum.');const result=Math.round(Number(value.replace(',','.'))*100);if(!Number.isSafeInteger(result)||result<100||result>10_000_000)throw new Error('Montant attendu : de 1 € à 100 000 €.');return result;}
export function OrderQuote({ order, live, admin = false, onUpdate, notify }: Props) {
  const [price, setPrice] = useState(referenceFrom(order) > 0 ? (referenceFrom(order) / 100).toFixed(2) : "");
  const [vehicleEstimate, setVehicleEstimate] = useState<VehicleEstimateInput | null>(null);
  const [note, setNote] = useState("");
  const [rows,setRows]=useState<Row[]>(()=>rowsFrom(order));
  const [options,setOptions]=useState<QuoteOption[]>([]),[pricingVersion,setPricingVersion]=useState<number|null>(null),[loading,setLoading]=useState(false);
  const [busy, setBusy] = useState(false);
  const [expanded,setExpanded]=useState(!!order.requiresQuote),[canPropose,setCanPropose]=useState(true);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const consentKey = `${order.quoteVersion}:${order.amount}`;
  const fixedEditable=admin&&!order.requiresQuote&&order.status==='AWAITING_PAYMENT'&&!order.paidAt;
  const pending = ["AWAITING_QUOTE", "QUOTE_PROPOSED"].includes(order.status)||fixedEditable;
  useEffect(()=>{setPrice(referenceFrom(order)>0?(referenceFrom(order)/100).toFixed(2):'');setExpanded(!!order.requiresQuote);setRows(rowsFrom(order));setVehicleEstimate(null);setConfirmed(null);setNote('');},[order.id,order.quoteVersion]);
  useEffect(()=>{
    if(!admin||!pending||order.billingMode==='DIRECT'||order.quotesPaused)return;
    if(!live){setOptions(demoServices.filter(s=>s.active&&s.id!==order.serviceId).map(s=>({id:s.id,name:s.title,referenceCents:s.price,updatedAt:'',pricing:s.pricing||{mode:'FIXED',basePriceCents:s.price,discountBps:0,minimumCents:100,source:'CATALOGUE',version:0}})));setPricingVersion(0);return;}
    const controller=new AbortController();setLoading(true);setOptions([]);setPricingVersion(null);
    void fetch(`/api/admin/orders/${order.id}/quote`,{signal:controller.signal}).then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.error||'Chargement des prestations impossible.');setOptions(data.services);setPricingVersion(data.pricingVersion);setCanPropose(data.canPropose);}).catch(error=>{if(!controller.signal.aborted)notify(error.message,true);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[order.id,order.serviceId,admin,live,pending,order.billingMode,order.quotesPaused]);
  function previewRows():QuoteItem[]{return rows.map(row=>{const reference=cents(row.value);if(!row.serviceId){if(row.label.trim().length<2)throw new Error('Nommez la prestation supplémentaire.');return {serviceId:null,label:row.label.trim(),referenceCents:reference,priceCents:reference,pricing:null};}const option=options.find(o=>o.id===row.serviceId);if(!option)throw new Error('Sélectionnez une prestation disponible.');return {serviceId:option.id,label:option.name,referenceCents:reference,priceCents:quotePrice(reference,option.pricing),pricing:option.pricing};});}
  let baseCents:number|null=null,totalCents:number|null=null,preview:QuoteItem[]=[];
  try{baseCents=quotePrice(cents(price),order.pricingSnapshot);preview=previewRows();totalCents=quoteTotal(baseCents,preview);}catch{}
  const savedItems=order.quoteItems||[];
  const savedBase=order.quoteReferenceCents?quotePrice(order.quoteReferenceCents,order.pricingSnapshot):order.amount-savedItems.reduce((sum,item)=>sum+item.priceCents,0);
  const breakdown=(items:QuoteItem[],base:number,total:number)=><div className="quote-breakdown"><div><span>{order.serviceTitle}</span><strong>{euro(base)}</strong></div>{items.map((item,index)=><div key={index}><span>{item.label}</span><strong>{euro(item.priceCents)}</strong></div>)}<div className="quote-breakdown-total"><span>Total proposé</span><strong>{euro(total)}</strong></div></div>;
  if(order.billingMode==='DIRECT'||order.quotesPaused||!order.requiresQuote&&!fixedEditable)return null;
  if(fixedEditable&&!expanded)return <section className="order-quote-panel"><h3>Compléter cette commande</h3><p>Ajoutez une prestation avant le règlement. Le client recevra le nouveau total à accepter.</p><button type="button" className="button button-secondary" disabled={loading||!canPropose} onClick={()=>setExpanded(true)}><Plus size={17}/>Ajouter une prestation</button>{!canPropose&&<p>Une facture existe déjà : commandez les prestations séparément.</p>}</section>;
  if(!pending&&order.status!=='QUOTE_REJECTED')return savedItems.length?<section className="order-quote-panel"><h3>Prestations du dossier</h3>{breakdown(savedItems,savedBase,order.amount)}</section>:null;
  function updateRow(id:string,patch:Partial<Row>){setRows(current=>current.map(row=>row.id===id?{...row,...patch}:row));}
  async function change(action: "propose" | "accept" | "reject") {
    if (busy) return;
    setBusy(true);
    try {
      let amountCents=order.amount,items:QuoteItem[]=[];
      if(action==='propose'){amountCents=cents(price);items=previewRows();quoteTotal(quotePrice(amountCents,order.pricingSnapshot),items);if(rows.length&&pricingVersion===null)throw new Error('Attendez le chargement des tarifs du client.');}
      let updated: Order;
      if (live) {
        const supplements=action==='propose'?rows.map(row=>row.serviceId?{kind:'CATALOGUE',serviceId:row.serviceId,referenceCents:cents(row.value),expectedServiceUpdatedAt:options.find(o=>o.id===row.serviceId)!.updatedAt}:{kind:'CUSTOM',label:row.label.trim(),amountCents:cents(row.value)}):[];
        const response = await fetch(`/api/${admin ? "admin/" : ""}orders/${order.id}/quote`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action === "propose" ? { amountCents, expectedVersion: order.quoteVersion ?? 0, note,supplements,...(rows.length?{expectedPricingVersion:pricingVersion}:{}), ...(vehicleEstimate ? { vehicleEstimate } : {}) } : { action, quoteVersion: order.quoteVersion }) });
        const raw = await response.json();
        if (!response.ok) throw new Error(raw.error || "Le devis n’a pas pu être mis à jour.");
        updated = { ...order, status: raw.status, amount: raw.priceCents,requiresQuote:raw.requiresQuote,quoteItems:raw.quoteItems, pricingSnapshot: raw.pricingSnapshot, quoteReferenceCents: raw.quoteReferenceCents, quoteVersion: raw.quoteVersion, quoteAcceptedAt: raw.quoteAcceptedAt, walletReservation:raw.walletReservation,paidAt:raw.paidAt, note: raw.events?.at(-1)?.note || order.note };
      } else {
        const finalCents=action==='propose'?quoteTotal(quotePrice(amountCents,order.pricingSnapshot),items):amountCents;
        updated = { ...order, amount: finalCents, ...(action === "propose" ? { quoteReferenceCents: amountCents,quoteItems:items,requiresQuote:true } : {}), status: action === "propose" ? "QUOTE_PROPOSED" : action === "accept" ? "AWAITING_PAYMENT" : "QUOTE_REJECTED", quoteVersion: (order.quoteVersion ?? 0) + (action === "propose" ? 1 : 0), quoteAcceptedAt: action === "accept" ? new Date().toISOString() : null,
          note: action === "propose" ? `Prix proposé : ${euro(finalCents)}.${note ? ` ${note}` : ""}` : action === "accept" ? "Devis accepté. Le traitement commencera après paiement." : "Devis refusé. Aucun paiement effectué." };
      }
      onUpdate(updated);setConfirmed(null);
      notify(action === "propose" ? "Devis proposé au revendeur." : action === "accept" ? updated.walletReservation?.status==='RESERVED'?'Dossier confirmé. Montant réservé sur votre solde.':'Devis confirmé. Rechargez votre solde pour lancer le traitement.' : "Devis refusé.");
    } catch (error) { notify((error as Error).message, true); }
    finally { setBusy(false); }
  }
  return <section className="order-quote-panel">
    <div className="order-quote-heading"><FileText size={22} /><div><h3>{order.status==='AWAITING_QUOTE'?'Préparer le devis':order.status==='QUOTE_PROPOSED'?'Devis proposé':'Devis refusé'}</h3><p>{admin?'Définissez la base et ajoutez les prestations du même dossier.':'Vérifiez les prestations et le total avant de répondre.'}</p></div></div>
    {order.status==='QUOTE_PROPOSED'&&breakdown(savedItems,savedBase,order.amount)}
    {admin && pending && carteGriseIds.includes(order.serviceId) && <VehicleEstimator key={order.id} order={order} onUse={(value, input) => { setPrice((value / 100).toFixed(2)); setVehicleEstimate(input); }} />}
    {admin&&pending?<form className="order-quote-form" onSubmit={(event:FormEvent)=>{event.preventDefault();void change('propose');}}>
      <label className="form-field">Prix de base avant remise (€)<input required inputMode="decimal" value={price} onChange={event=>{setPrice(event.target.value);setVehicleEstimate(null);}} placeholder="Ex. 150,00" /></label>
      {baseCents!==null&&<div className="client-price-preview"><span>{euro(cents(price))}{order.pricingSnapshot?.discountBps?` − ${order.pricingSnapshot.discountBps/100} %`:''}</span><strong>Prestation principale : {euro(baseCents)}</strong><small>{pricingHint(order.pricingSnapshot)||'Montant sans remise'}</small></div>}
      <div className="quote-supplements"><h4>Prestations supplémentaires</h4>{rows.map((row,index)=>{const option=options.find(o=>o.id===row.serviceId);let rowNet:number|null=null;try{rowNet=row.serviceId&&option?quotePrice(cents(row.value),option.pricing):cents(row.value);}catch{}return <div className="quote-supplement" key={row.id}>
        <label className="form-field">Prestation {index+1}<select aria-label={`Prestation supplémentaire ${index+1}`} value={row.serviceId} onChange={event=>{const selected=options.find(o=>o.id===event.target.value);updateRow(row.id,{serviceId:event.target.value,label:selected?.name||'',value:selected&&selected.referenceCents>0?(selected.referenceCents/100).toFixed(2):''});}}><option value="">Autre prestation · prix final</option>{row.serviceId&&!option&&<option value={row.serviceId} disabled>Prestation à recharger</option>}{options.filter(o=>o.id===row.serviceId||!rows.some(other=>other.serviceId===o.id)).map(o=><option value={o.id} key={o.id}>{o.name}</option>)}</select></label>
        {!row.serviceId&&<label className="form-field">Intitulé<input required maxLength={120} value={row.label} onChange={event=>updateRow(row.id,{label:event.target.value})} placeholder="Nom de la prestation" /></label>}
        <label className="form-field">{row.serviceId?'Base avant remise (€)':'Prix final (€)'}<input required inputMode="decimal" value={row.value} onChange={event=>updateRow(row.id,{value:event.target.value})} placeholder="0,00" /></label>
        <div className="quote-supplement-footer"><span>{rowNet!==null?euro(rowNet):'Montant à renseigner'}{option?.pricing.discountBps?` · −${option.pricing.discountBps/100} %`:''}</span><button type="button" className="button button-secondary" aria-label={`Retirer la prestation ${index+1}`} onClick={()=>setRows(current=>current.filter(item=>item.id!==row.id))}><Trash2 size={16}/> Retirer</button></div>
      </div>;})}<button type="button" className="button button-secondary" disabled={loading||rows.length>=10||pricingVersion===null} onClick={()=>setRows(current=>[...current,{id:crypto.randomUUID(),serviceId:'',label:'',value:''}])}><Plus size={17}/>{loading?'Chargement…':'Ajouter une prestation'}</button></div>
      {totalCents!==null&&baseCents!==null&&breakdown(preview,baseCents,totalCents)}
      <label className="form-field">Message au revendeur (facultatif)<textarea maxLength={4000} value={note} onChange={event=>setNote(event.target.value)} placeholder="Précisions utiles…" /></label>
      <button className="button button-primary" disabled={busy||totalCents===null||!canPropose||(fixedEditable&&!rows.length)}>{busy?'Envoi…':order.status==='QUOTE_PROPOSED'?'Actualiser la proposition':'Envoyer le devis'}</button>
    </form>:!admin&&order.status==='QUOTE_PROPOSED'?<div className="order-quote-actions"><label className="consent"><input type="checkbox" checked={confirmed===consentKey} onChange={event=>setConfirmed(event.target.checked?consentKey:null)}/><span>Je confirme les prestations et la réservation de {euro(order.amount)} sur mon solde. Le débit sera définitif à la livraison.</span></label><div><button className="button button-primary" disabled={busy||confirmed!==consentKey} onClick={()=>void change('accept')}><Check size={17}/>Confirmer le devis</button><button className="button button-secondary" disabled={busy} onClick={()=>void change('reject')}><X size={17}/>Refuser</button></div></div>:null}
  </section>;
}
