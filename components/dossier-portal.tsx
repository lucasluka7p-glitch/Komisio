'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Brand } from './brand';
import { ClientLogin } from './client-login';
import { downloadDossierFile, WhatsAppDrafts, whatsappCall, type WhatsAppDraftView } from './whatsapp-drafts';
import { dateFR, statusLabels, type OrderStatus } from '@/lib/catalog';
import './dossier-portal.css';

type Portal = {
  draft: WhatsAppDraftView;
  files: number;
  queued: number;
  readOnly?: boolean;
  uploadAvailable: boolean;
  order?: {
    number: number;
    transmitted: boolean;
    responseAvailable: boolean;
    status: OrderStatus;
    updatedAt: string;
    events: {status:OrderStatus;createdAt:string;note?:string|null}[];customerErrorExplanation?:{text:string}|null;
    documents: {id:string;fileName:string;kind:string}[];
  } | null;
};
type Gate = 'loading'|'login'|'password'|'denied'|'ready';

export function DossierPortal({id}:{id:string}) {
  const accessToken=useRef<string|undefined>(undefined);
  const [portal,setPortal] = useState<Portal|null>(null);
  const [gate,setGate] = useState<Gate>('loading');
  const [toast,setToast] = useState<{message:string;error?:boolean}|null>(null);
  const [error,setError] = useState('');
  const [uploading,setUploading] = useState(false);
  const [uploadNote,setUploadNote] = useState<{text:string;error?:boolean}|null>(null);
  const requestId = useRef(0);
  const attemptedTelegram = useRef(false);
  const refresh = useCallback(async (tryTelegram=false) => {
    const editing=()=>!tryTelegram&&document.activeElement?.matches('.wa-field-grid :is(input,textarea,select)');
    if(editing())return;
    const n=++requestId.current;
    try {
      const url='/api/whatsapp/drafts/'+encodeURIComponent(id)+'/portal';
      if(tryTelegram){
        const hash=window.location.hash.slice(1);
        if(hash&&!/^[a-zA-Z0-9_-]{1,80}\.dossier1\.[a-f0-9]{64}$/.test(hash)){setGate('denied');setError('Lien de dossier invalide.');return;}
        if(/^[a-zA-Z0-9_-]{1,80}\.dossier1\.[a-f0-9]{64}$/.test(hash))accessToken.current=hash;
      }
      const token=accessToken.current;
      let response=await fetch(url,{cache:'no-store',...(token?{headers:{Authorization:'Bearer '+token},credentials:'omit' as const}:{})});
      if (response.status===401 && !token && tryTelegram && !attemptedTelegram.current) {
        attemptedTelegram.current=true;
        try {
          const sdk=(await import('@twa-dev/sdk')).default;
          if (sdk.initData) {
            await whatsappCall('/api/auth/telegram',{initData:sdk.initData});
            response=await fetch(url,{cache:'no-store'});
          }
        } catch { /* Password login remains available outside Telegram. */ }
      }
      const data=await response.json();
      if(n!==requestId.current)return;
      setError('');
      if(response.ok&&editing()&&data.draft?.status==='OPEN')return;
      if(response.ok){setPortal(data);setGate('ready');return;}
      setPortal(null);
      if(response.status===401&&!token){setGate('login');return;}
      if(data.changePassword){setGate('password');return;}
      setGate('denied');setError(data.error||'Le dossier est momentanément indisponible.');
    }catch{
      if(n!==requestId.current)return;
      if(!tryTelegram&&accessToken.current&&document.querySelector('.wa-field-grid')){
        setToast({message:'Connexion interrompue. Vos modifications restent à enregistrer.',error:true});return;
      }
      setPortal(null);setGate('denied');setError('Connexion interrompue. Actualisez pour réessayer.');
    }
  },[id]);
  useEffect(()=>{void refresh(true); return()=>{requestId.current++;};},[refresh]);
  useEffect(()=>{
    if(gate!=='ready') return;
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},portal?.queued?1800:portal?.draft.status==='OPEN'?4500:12000);
    return()=>clearInterval(timer);
  },[gate,refresh,portal?.queued,portal?.draft.status]);
  async function upload(e:FormEvent<HTMLFormElement>,supplement=false) {
    e.preventDefault();
    const form=e.currentTarget,input=form.querySelector<HTMLInputElement>('input[type=file]');
    const files=Array.from(input?.files||[]);
    const token=accessToken.current;
    if((!token&&!supplement)||!files.length||uploading)return;
    setUploading(true);
    let received=0,duplicates=0;
    const rejected:string[]=[];
    try{
      for(const [i,file] of files.entries()){
        setUploadNote({text:`Envoi de la pièce ${i+1} sur ${files.length}…`});
        try {
          if(file.size>10*1024*1024)throw Error('10 Mo maximum par pièce.');
          const data=new FormData();data.append('file',file);
          const endpoint=supplement?'/api/whatsapp/drafts/'+encodeURIComponent(id)+'/portal/supplements':'/depot';
          const r=await fetch(endpoint,{method:'POST',...(token?{headers:{Authorization:'Bearer '+token},credentials:'omit' as const}:{}),body:data,cache:'no-store'});
          const result=await r.json();
          if(!r.ok)throw Error(result.error||'Envoi impossible.');
          if(result.duplicate)duplicates++;else received++;
        }catch(error){rejected.push((error as Error).message||'Envoi impossible.');}
      }
      if(input)input.value='';
      setUploadNote({error:!!rejected.length,text:[received?(supplement?`${received} pièce(s) reçue(s) par Komisio pour vérification.`:`${received} pièce(s) reçue(s).`):'',duplicates?`${duplicates} déjà reçue(s), sans doublon.`:'',rejected.length?`${rejected.length} non envoyée(s) : ${rejected[0]}`:''].filter(Boolean).join(' ')});
      await refresh();
    } finally {setUploading(false);}
  }
  async function signOut(){
    await whatsappCall('/api/auth/logout',{});
    setPortal(null);setToast(null);setGate('login');
  }
  if(gate==='login'||gate==='password')return <ClientLogin
    message="Le formulaire et le suivi sont réservés au revendeur rattaché et à l’administrateur."
    changePassword={gate==='password'}
    onLogin={async(login,password)=>{await whatsappCall('/api/auth/password',{login,password});await refresh();}}
    onChangePassword={async(currentPassword,password)=>{await whatsappCall('/api/auth/change-password',{currentPassword,password});await refresh();}}
    onSignOut={signOut}/>;
  const draft=portal?.draft, order=portal?.order;
  const supplementNote='Komisio a reçu une pièce complémentaire. Elle reste à vérifier par l’équipe.';
  const note=order?.events.find(event=>event.note&&event.note!==supplementNote)?.note;
  const complement=!portal?.readOnly&&order?.status==='ACTION_REQUIRED';
  return <main className="dossier-portal">
    <header className="dossier-portal-top"><Brand/><a href="/">Espace Komisio</a></header>
    <div className="dossier-portal-page">
      {gate==='loading'&&<p role="status">Ouverture du dossier…</p>}
      {gate==='denied'&&<section className="panel dossier-portal-card">
        <h1>Dossier privé</h1><p role="alert">{error}</p>
        <div className="dossier-portal-actions"><button className="button button-secondary" onClick={()=>void refresh()}>Réessayer</button><button className="button button-secondary" onClick={()=>void signOut().catch(e=>setError(e.message))}>Changer de compte</button></div>
      </section>}
      {draft&&gate==='ready'&&<>
        <section className="panel dossier-portal-card">
          {accessToken.current&&<p>Ce lien donne accès à ce dossier. Partagez-le uniquement avec les personnes concernées.</p>}
          <small>{portal?.readOnly?'DOSSIER KOMISIO · LECTURE SEULE':'DOSSIER KOMISIO'}</small>
          <h1>{draft.service?.name||'Carte grise'} · #{order?.number??draft.number}</h1>
          {order?<p><strong>{statusLabels[order.status]}</strong> · Mis à jour le {dateFR(order.updatedAt)}</p>:
            draft.status==='CANCELLED'?<p>Le dossier a été annulé. Le dépôt est fermé.</p>:
            draft.status==='SUBMITTING'?<p role="status">Envoi en cours. Le suivi s’affichera ici après la confirmation.</p>:
            <p>Ajoutez vos pièces puis vérifiez les informations. Gardez ce lien pour reprendre votre dossier.</p>}
          {order&&<ol className="dossier-steps" aria-label="Suivi du dossier">
            <li data-done={!!order}><strong>1. Reçu par Komisio</strong><small>Dossier enregistré</small></li>
            <li data-done={!!order?.transmitted}><strong>2. Transmis au fournisseur</strong><small>{order?.transmitted?'Transmission confirmée':order?'Transmission non confirmée':'Après validation'}</small></li>
            <li data-done={!!order?.responseAvailable}><strong>3. Réponse disponible</strong><small>{order?.responseAvailable?'Voir ci-dessous':'En attente'}</small></li>
          </ol>}
          {!portal?.readOnly&&order?.status==="PROCESSING"&&<p>Pour signaler une correction, ouvrez le dossier #{order.number} dans <a href="/?view=orders"><strong>Mes dossiers</strong></a> avec votre compte partenaire.</p>}
          {order&&<button type="button" className="button button-secondary" onClick={()=>void refresh()}>Actualiser le suivi</button>}
        </section>
        {!order&&draft.status==='OPEN'&&<>
          <section className="panel dossier-portal-card">
            <small>ÉTAPE 1</small><h2>Déposer mes pièces</h2>
            <p>Une photo ou un PDF suffit pour lancer la lecture automatique.</p>
            {portal!.uploadAvailable?<form className="dossier-upload" onSubmit={upload}>
              <label htmlFor="pieces">Photos ou PDF, 10 Mo maximum par pièce</label>
              <input id="pieces" type="file" accept="image/jpeg,image/png,application/pdf" multiple required disabled={uploading}/>
              <div><button className="button button-primary" type="submit" disabled={uploading}>{uploading?'Envoi en cours…':'Envoyer les pièces'}</button></div>
            </form>:<p>{accessToken.current?'Le délai de dépôt web est passé. Vous pouvez encore consulter le dossier.':'Utilisez le lien de dépôt reçu sur WhatsApp pour ajouter des pièces.'}</p>}
            {uploadNote&&<p role={uploadNote.error?'alert':'status'}>{uploadNote.text}</p>}
            <p role="status">{portal!.queued?'Lecture automatique en cours…':portal!.files?`${portal!.files} pièce(s) dans le dossier. Vérifiez le formulaire ci-dessous.`:'Aucune pièce reçue pour le moment.'}</p>
          </section>
          <WhatsAppDrafts services={[]} isLive focusedDraft={draft} accessToken={accessToken.current} inline waitingForOcr={uploading||!!portal!.queued} notify={(message,error)=>setToast({message,error})} onSubmitted={()=>void refresh()}/>
        </>}
        {toast&&<p role={toast.error?'alert':'status'}>{toast.message}</p>}
        {order&&<section className="panel dossier-portal-card">
          <h2>{portal?.readOnly?'Justificatif PDF':'Réponse et justificatifs'}</h2>
          {order.customerErrorExplanation?.text?<p className="dossier-portal-note" style={{whiteSpace:'pre-line'}}>{order.customerErrorExplanation.text}</p>:(order.responseAvailable||complement)&&note&&<p className="dossier-portal-note">{note}</p>}
          {!order.responseAvailable&&!complement&&<p>Aucun retour pour le moment. Revenez sur ce même lien pour le consulter.</p>}
          {complement&&<div className="dossier-complement">
            <h3>Reprendre ce dossier</h3>
            <p>{order.events.some(e=>e.note===supplementNote)?supplementNote:'Vos pièces seront ajoutées au dossier existant pour que l’équipe les vérifie.'}</p>
            <form className="dossier-upload" onSubmit={e=>void upload(e,true)}>
              <label htmlFor="pieces-complementaires">Photos ou PDF, 10 Mo maximum par pièce</label>
              <input id="pieces-complementaires" type="file" accept="image/jpeg,image/png,application/pdf" multiple required disabled={uploading}/>
              <div><button className="button button-primary" type="submit" disabled={uploading}>{uploading?'Envoi en cours…':'Ajouter la pièce demandée'}</button></div>
            </form>
            {uploadNote&&<p role={uploadNote.error?'alert':'status'}>{uploadNote.text}</p>}
          </div>}
          {order.documents.map(file=>accessToken.current?<button className="button button-secondary dossier-portal-file" type="button" key={file.id} onClick={()=>{
            const token=accessToken.current;
            if(token)void downloadDossierFile('/api/whatsapp/drafts/'+encodeURIComponent(id)+'/portal/files/'+encodeURIComponent(file.id),file.fileName,token).catch(e=>setToast({message:e.message,error:true}));
          }}>{file.fileName}</button>:<a className="dossier-portal-file" key={file.id} href={'/api/documents/'+encodeURIComponent(file.id)}>{file.fileName}</a>)}
          {!!order.events.length&&<details><summary>Historique du suivi</summary><ul>{order.events.map((ev,i)=><li key={i}>{dateFR(ev.createdAt)} · {statusLabels[ev.status]}</li>)}</ul></details>}
        </section>}
      </>}
    </div>
  </main>;
}
