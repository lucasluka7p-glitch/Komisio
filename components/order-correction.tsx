"use client";
import {useState} from "react";
import {api} from "@/lib/client-api";
import type {Order,Service} from "@/lib/catalog";
import {WhatsAppDrafts,type WhatsAppDraftView} from "./whatsapp-drafts";

export function OrderCorrection({order,services,notify,onDone,onOpen,admin=false}:{
  order:Order;services:Service[];notify:(message:string,error?:boolean)=>void;
  onDone:()=>void;onOpen?:()=>void;admin?:boolean;
}){
  const [draft,setDraft]=useState<WhatsAppDraftView>();
  const [loading,setLoading]=useState(false);
  if(order.deliverable||order.status==='COMPLETED')return <p className="muted">Dossier terminé · Les informations sont verrouillées.</p>;
  if(!['ACTION_REQUIRED','PROCESSING'].includes(order.status))return null;
  async function open(){
    setLoading(true);
    try{
      const data=await api('/api/orders/'+order.id+'/correction',{method:'POST'});
      setDraft(data.draft);
      onOpen?.();
    }catch(error){notify((error as Error).message,true);}
    finally{setLoading(false);}
  }
  if(draft)return <WhatsAppDrafts inline admin={admin} focusedDraft={draft} isLive services={services} notify={notify} onSubmitted={onDone}/>;
  return <div className="notice"><div>
    <p>Les informations et les pièces seront reprises. Vous pourrez les modifier avant de confirmer le renvoi.</p>
    <button type="button" className="button button-primary" disabled={loading} onClick={open}>{loading?'Ouverture…':'Corriger et renvoyer'}</button>
  </div></div>;
}
