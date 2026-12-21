"use client";
import { useState } from 'react';
import { Calculator,ExternalLink } from 'lucide-react';
import { estimateVehicleTax,officialVehicleSimulator,vehicleRates,vehicleLocation,vehiclePostalCode,type VehicleEstimateInput } from '@/lib/vehicle-estimate';
import { euro,type Order } from '@/lib/catalog';
import { quotePrice } from '@/lib/pricing';
export function VehicleEstimator({onUse,order}:{onUse:(referenceCents:number,input:VehicleEstimateInput)=>void;order?:Order}){
 const initialPostal=vehiclePostalCode(order?.fields.deliveryAddress||'');
 const [department,setDepartment]=useState(initialPostal),[region,setRegion]=useState(initialPostal?vehicleLocation(initialPostal).region:''),[power,setPower]=useState(order?.fields.fiscalPower||''),[first,setFirst]=useState(order?.fields.firstRegistration||''),[ordinary,setOrdinary]=useState(false);
 const [result,setResult]=useState<ReturnType<typeof estimateVehicleTax>|null>(null),[error,setError]=useState('');
 const clear=()=>{setResult(null);setError('');};
 const input:VehicleEstimateInput={region,department:department.trim()||undefined,fiscalPower:Number(power),firstRegistration:first,ordinaryFrenchUsedCar:ordinary};
 const personal=result&&order&&order.pricingSnapshot?.mode!=='QUOTE'?quotePrice(result.referenceCents,order.pricingSnapshot):null;
 return <details className="vehicle-estimator"><summary><Calculator size={18}/>Calculer la carte grise · gratuit</summary><div>
  <p>Voiture particulière d’occasion déjà immatriculée en France. Vérifiez le domicile du nouveau titulaire, les CV en P.6 et la date en B.</p>
  <div className="client-form-grid">
   <label className="form-field">Code postal ou département du titulaire<input inputMode="numeric" autoComplete="off" maxLength={5} placeholder="Ex. 74300 ou 74" value={department} onChange={event=>{const value=event.target.value;setDepartment(value);try{setRegion(vehicleLocation(value).region);}catch{setRegion('');}clear();}}/>{region&&<small>{vehicleRates.find(rate=>rate.id===region)?.name}</small>}{initialPostal&&<small>Prérempli depuis la livraison : confirmez qu’il s’agit aussi du domicile du titulaire.</small>}</label>
   <label className="form-field">Puissance fiscale · P.6<input type="number" min={1} max={1000} step={1} inputMode="numeric" value={power} onChange={event=>{setPower(event.target.value);clear();}}/></label>
   <label className="form-field">Première immatriculation · B<input type="date" min="1900-01-01" max={new Date().toISOString().slice(0,10)} value={first} onChange={event=>{setFirst(event.target.value);clear();}}/></label>
  </div>
  <details><summary>Saisir une région directement</summary><label className="form-field">Région du nouveau titulaire<select value={region} onChange={event=>{setRegion(event.target.value);setDepartment('');clear();}}><option value="">Choisir la région</option>{vehicleRates.map(rate=><option key={rate.id} value={rate.id}>{rate.name}</option>)}</select></label></details>
  <label className="consent"><input type="checkbox" checked={ordinary} onChange={event=>{setOrdinary(event.target.checked);clear();}}/><span>Je confirme : voiture particulière essence ou diesel d’occasion en France, sans importation, malus résiduel, exonération ou transformation.</span></label>
  <button type="button" className="button button-secondary" onClick={()=>{try{setResult(estimateVehicleTax(input));setError('');}catch(error){setResult(null);setError((error as Error).message);}}}>Calculer l’estimation</button>
  {error&&<p role="alert" className="client-error">{error}</p>}
  {result&&<div className="client-price-preview"><strong>{euro(result.referenceCents)} · taxes de référence</strong>{personal!==null&&<strong>{euro(personal)} · tarif revendeur indicatif</strong>}<span>{result.region}{result.department?` · département ${result.department}`:''}</span><span>{result.fiscalPower} CV × {euro(result.rateCents)}{result.oldVehicle?' × 50 % (ancienneté)':''} → {euro(result.regionalCents)} après arrondi de la taxe régionale.</span><span>Taxe fixe : {euro(result.fixedCents)} · Acheminement : {euro(result.deliveryCents)}</span><span>Barème 2026 vérifié le 11/11/2026. La remise du revendeur est commerciale ; les taxes dues à l’État restent distinctes. Autre véhicule ou situation particulière : utilisez le simulateur officiel.</span><button type="button" className="button button-primary" onClick={()=>onUse(result.referenceCents,input)}>Utiliser comme référence du devis</button></div>}
  <a className="text-link" href={officialVehicleSimulator} target="_blank" rel="noopener noreferrer">Vérifier dans le simulateur officiel <ExternalLink size={14}/></a>
 </div></details>;
}
