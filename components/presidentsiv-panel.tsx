"use client";
import { createVisibilityPoller } from '@/lib/client-polling';

import {providerQueue,providerStatusLabels} from '@/lib/presidentsiv-status';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ArrowRight,CheckCircle2,ClipboardCopy,Eye,EyeOff,FileText,Globe2,Link2,LoaderCircle,Pause,RefreshCw,ShieldCheck} from 'lucide-react';
import {DossierDateInput} from './dossier-date-input';
import {isDossierDate} from '@/lib/dossier-date';
import {Modal} from './ui';
import './presidentsiv-panel.css';

type Settings={version:number;configured:boolean;enabled:boolean;status:string;lastError:string|null;accountingCustomerId?:string|null;accountingCustomerName?:string|null;billingEnabled?:boolean;billingCustomers?:{id:string;name:string}[];destination:'WHATSAPP_GROUP'|'PRESIDENTSIV'};
type Field={key:string;label:string;type:'text'|'date'|'select';value:string;required:boolean;options?:{value:string;label:string}[];source?:string;documentId?:string|null};
type Prepared={fields:Field[];missing:string[];issues:string[];unsupportedReason?:string};
type Submission={id:string;version:number;status:string;reviewRequired?:boolean;feedbackDocumentId?:string|null;externalReference:string|null;externalStatus:string|null;externalError?:string|null;error:string|null;syncError?:string|null;lastSyncedAt?:string|null;supplierAmountCents?:number|null;receiptCount?:number;documents?:{id:string;name:string;type:string}[];order:{number:number;serviceName:string;customerName:string;registration?:string};prepared:Prepared};
type View={settings:Settings;submissions:Submission[];limited?:boolean;services?:{id:string;name:string;mode:string;label:string;operation:string|null}[]};
const initial:Settings={version:0,configured:false,enabled:false,status:'NOT_CONFIGURED',lastError:null,destination:'WHATSAPP_GROUP'};
const connectionLabels:Record<string,string>={NOT_CONFIGURED:'À configurer',DISCONNECTED:'À connecter',WAITING_AUTH:'Autorisation attendue',CONNECTED:'Connexion vérifiée',BLOCKED:'Connexion à vérifier'};
const submissionLabels:Record<string,string>={PENDING:'En attente d’envoi',SUBMITTING:'Envoi en cours',SUBMITTED:'Déposé chez le fournisseur',NEEDS_REVIEW:'À compléter ou vérifier',WAITING_AUTH:'Connexion requise',WAITING_BILLING:'Facturation à rattacher',REJECTED:'Dépôt refusé avant création',UNKNOWN:'Envoi à vérifier',CANCELLED:'Envoi annulé'};
const externalLabels:Record<string,string>={QUEUED:'En file',ASSIGNED:'Attribué',RUNNING:'En cours',PAUSED:'En attente',COMPLETED:'Terminé',FAILED:'Échec',NEEDS_MANUAL:'Vérification nécessaire',CANCELLED:'Annulé',PENDING:'En vérification',REFUSED:'Refusé'};
const changedEvent='komisio-provider-changed';

async function request(data?:unknown):Promise<View|{ok:boolean}>{
 const response=await fetch('/api/admin/presidentsiv',data?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}:{cache:'no-store'});
 const value=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(value.error||'Impossible de joindre le fournisseur. Réessayez dans quelques instants.');
 return value;
}

type ResultFile={id:string;kind:'receipt'|'shot'};
type ManualResult={reference:string;status:string;error:string|null;configVersion:number;files:ResultFile[]};

function ManualResultLookup({disabled}:{disabled:boolean}){
 const [reference,setReference]=useState(''),[result,setResult]=useState<ManualResult|null>(null);
 const [loading,setLoading]=useState(false),[error,setError]=useState('');
 async function lookup(file?:ResultFile){
  if(loading||disabled)return;
  setLoading(true);setError('');
  if(!file)setResult(null);
  try{
   const response=await fetch('/api/admin/presidentsiv',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({action:'readResult',reference:reference.trim(),file:file&&{...file,configVersion:result?.configVersion}})});
   if(!response.ok)throw Error((await response.json().catch(()=>({}))).error||'Consultation momentanément indisponible.');
   if(!file){setResult(await response.json());return;}
   const filename=response.headers.get('content-disposition')?.match(/filename="(SIV24-[A-Z0-9]{8}-(?:accuse|erreur)-\d+\.(?:png|jpg|pdf))"/)?.[1];
   if(!filename)throw Error('Téléchargement indisponible. Relancez la recherche.');
   const link=document.createElement('a');
   link.href=URL.createObjectURL(await response.blob());link.download=filename;
   document.body.appendChild(link);link.click();link.remove();
   setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  }catch(e){setError(e instanceof Error?e.message:'Consultation impossible.');}
  finally{setLoading(false);}
 }
 return <section aria-label="Résultat d’un dépôt manuel">
  <form className="president-existing" onSubmit={event=>{event.preventDefault();void lookup();}}>
   <label className="form-field">Consulter un dépôt manuel SIV24
    <input required autoComplete="off" disabled={loading} placeholder="SIV24-XXXXXXXX" value={reference}
     pattern="SIV24-[A-Z0-9]{8}" title="SIV24- suivi de 8 lettres ou chiffres"
     onChange={event=>{setReference(event.target.value.trim().toUpperCase());setResult(null);setError('');}}/>
   </label>
   <button className="button button-secondary" disabled={disabled||loading||!reference}>{loading?'Consultation…':'Voir le résultat'}</button>
   <small>Copiez la référence dans « Mes saisies » sur Président SIV. Cette consultation ne crée aucun dossier et ne transmet rien au client.</small>
   {result&&<small role="status"><strong>{result.reference} · {providerStatusLabels[result.status]}</strong>
    {result.error&&<p>{result.error}</p>}
    {result.status==='COMPLETED'&&!result.files.length&&<p>Accusé encore indisponible. Relancez la recherche plus tard.</p>}
   </small>}
   {result?.files.map((file,i)=><button type="button" className="button button-secondary" key={file.id} disabled={disabled||loading} onClick={()=>void lookup(file)}>
    <FileText size={16}/>{file.kind==='shot'?'Télécharger la capture d’erreur':`Télécharger l’accusé${result.files.length>1?' '+(i+1):''}`}
   </button>)}
  </form>
  {error&&<p className="president-error" role="alert">{error}</p>}
 </section>;
}

export function PresidentSivPanel({isLive,notify}:{isLive:boolean;notify:(message:string,error?:boolean)=>void}){
 const [filter,setFilter]=useState('all'),[search,setSearch]=useState(''),[catalog,setCatalog]=useState<NonNullable<View['services']>>([]),[limited,setLimited]=useState(false),[preview,setPreview]=useState('');
 const [settings,setSettings]=useState(initial),[submissions,setSubmissions]=useState<Submission[]>([]),[loaded,setLoaded]=useState(false);
 const [formUrl,setFormUrl]=useState(''),[reveal,setReveal]=useState(false),[number,setNumber]=useState('');
 const [busy,setBusy]=useState(false),[loadError,setLoadError]=useState(''),[actionError,setActionError]=useState('');
 const [reviewing,setReviewing]=useState<Submission|null>(null),[reviewNote,setReviewNote]=useState('');
 const [editing,setEditing]=useState<Submission|null>(null),[values,setValues]=useState<Record<string,string>>({}),[allFields,setAllFields]=useState(false);
 const [matching,setMatching]=useState<Submission|null>(null),[reference,setReference]=useState(''),[confirmed,setConfirmed]=useState(false);
 const requestKey=useRef(crypto.randomUUID()),busyRef=useRef(false),fetchSequence=useRef(0);

 async function refresh(){
  if(!isLive)return;
  const sequence=++fetchSequence.current;
  try{
   const data=await request() as View;
   if(sequence!==fetchSequence.current)return;
   setSettings({...initial,...data.settings});setSubmissions(Array.isArray(data.submissions)?data.submissions:[]);setCatalog(data.services||[]);setLimited(!!data.limited);setLoadError('');setLoaded(true);return data;
  }catch(error){if(sequence===fetchSequence.current)setLoadError((error as Error).message);}
 }
 const submissionsRef=useRef<Submission[]>(submissions);
 submissionsRef.current=submissions;
 useEffect(()=>{
  void refresh();
  if(!isLive)return;
  const changed=()=>{if(!busyRef.current)void refresh();};
  window.addEventListener(changedEvent,changed);
  const poller=createVisibilityPoller({
   run:()=>{if(!busyRef.current)return refresh();},
   getIntervalMs:()=>{
    const hasActive=submissionsRef.current.some(s=>['PENDING','SUBMITTING','WAITING_AUTH'].includes(s.status)||(s.status==='SUBMITTED'&&!['COMPLETED','FAILED','REFUSED','CANCELLED'].includes(s.externalStatus||'')));
    return hasActive?15000:45000;
   },
  });
  poller.start();
  return()=>{poller.stop();window.removeEventListener(changedEvent,changed);fetchSequence.current++;};
 },[isLive]);

 async function act(data:unknown,message:string,onSuccess?:()=>void,onRefreshed?:(data:View)=>void){
  if(busyRef.current)return;
  busyRef.current=true;fetchSequence.current++;setBusy(true);setActionError('');
  try{await request(data);onSuccess?.();const next=await refresh();if(next)onRefreshed?.(next);window.dispatchEvent(new Event(changedEvent));notify(message);}
  catch(error){setActionError((error as Error).message);notify((error as Error).message,true);}
  finally{busyRef.current=false;setBusy(false);}
 }
 function openEditor(item:Submission){setActionError('');setEditing(item);setValues(Object.fromEntries(item.prepared.fields.map(field=>[field.key,field.value||''])));setAllFields(false);setPreview(item.documents?.[0]?.id||'');}
 function openMatch(item:Submission){setActionError('');setMatching(item);setReference('');setConfirmed(false);}
 async function copyReference(value:string){try{if(!navigator.clipboard)throw Error('Clipboard unavailable');await navigator.clipboard.writeText(value);notify('Référence copiée.');}catch{notify('Copie indisponible sur cet appareil.',true);}}
 function saveLink(event:FormEvent){event.preventDefault();void act({action:'configure',formUrl:formUrl.trim(),expectedVersion:settings.version},'Lien fournisseur enregistré.',()=>{setFormUrl('');setReveal(false);});}
 const queues=[['all','Tous'],['review','À vérifier'],['ready','Prêts / en attente'],['supplier','Chez le fournisseur'],['action','Action requise'],['completed','Terminés'],['cancelled','Annulés']];
 const shown=submissions.filter(s=>(filter==='all'||providerQueue(s.status,s.externalStatus,s.syncError)===filter)&&[s.order.number,s.order.serviceName,s.order.customerName,s.order.registration,s.externalReference].join(' ').toLocaleLowerCase('fr').includes(search.trim().toLocaleLowerCase('fr')));
 const websiteSelected=settings.destination==='PRESIDENTSIV';
 const connectionReady=settings.status==='CONNECTED';
 const pending=submissions.filter(item=>!['SUBMITTED','CANCELLED'].includes(item.status)).length;
 const missingKeys=new Set(editing?.prepared.missing||[]);
 const missingFields=editing?.prepared.fields.filter(field=>missingKeys.has(field.key)||missingKeys.has(field.label)||(field.required&&!field.value?.trim()))||[];
 const editorFields=editing?(allFields||!missingFields.length?editing.prepared.fields:missingFields):[];

 return <section className="president-panel panel" aria-label="PresidentSIV : dépôt automatique">
  <header className="president-heading"><div><span className="president-eyebrow"><Globe2 size={15}/> SITE FOURNISSEUR</span><h3>PresidentSIV</h3><p>Déposez les dossiers complets chez votre fournisseur depuis Komisio.</p></div><button type="button" className="button button-secondary" disabled={!isLive||busy} onClick={()=>void refresh()}><RefreshCw size={16}/>Actualiser</button></header>
  {!isLive?<p className="president-notice">La connexion et les dépôts sont disponibles dans votre espace connecté.</p>:<>
   {!loaded&&!loadError&&<p className="president-loading" role="status"><LoaderCircle size={16} className="spin"/>Chargement du fournisseur…</p>}
   {loadError&&<p className="president-error" role="alert">{loadError}</p>}
   <div className="president-connection">
    <div className="president-state-row"><span className="president-icon"><ShieldCheck size={22}/></span><div><strong>Connexion au fournisseur</strong><span className="president-state" data-tone={connectionReady?'success':['BLOCKED','WAITING_AUTH'].includes(settings.status)?'attention':'neutral'} role="status">{!loaded?(loadError?'État indisponible':'Vérification…'):connectionLabels[settings.status]||'À vérifier'}</span></div></div>
    <form className="president-link-form" onSubmit={saveLink}>
     <label className="form-field">{settings.configured?'Remplacer le lien privé':'Lien privé du formulaire'}<span className="president-private-input"><input type={reveal?'text':'password'} inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} value={formUrl} onChange={event=>setFormUrl(event.target.value)} maxLength={1000} placeholder="Collez votre lien fournisseur" aria-label="Lien privé PresidentSIV" required disabled={busy}/><button type="button" aria-label={reveal?'Masquer le lien fournisseur':'Afficher le lien fournisseur'} onClick={()=>setReveal(value=>!value)} disabled={busy}>{reveal?<EyeOff size={18}/>:<Eye size={18}/>}</button></span><small>{settings.configured?'Un lien privé est enregistré. Il n’est pas réaffiché ici.':'Le lien restera privé et sera masqué après son enregistrement.'}</small></label>
     <button className="button button-secondary" disabled={busy||!loaded||!formUrl.trim()}><Link2 size={16}/>Enregistrer le lien</button>
    </form>
    <div className="president-actions"><button type="button" className="button button-secondary" disabled={busy||!loaded||!settings.configured} onClick={()=>void act({action:'connect',expectedVersion:settings.version},'État de connexion actualisé.')}><Link2 size={16}/>{connectionReady?'Reconnecter le fournisseur':'Se connecter au fournisseur'}</button><button type="button" className="button button-secondary" disabled={busy||!loaded||!settings.configured} onClick={()=>void act({action:'refreshConnection',expectedVersion:settings.version},'État de connexion actualisé.')}><RefreshCw size={16}/>Vérifier l’autorisation</button></div>
    {settings.status==='WAITING_AUTH'&&<p className="president-notice">Vérifiez la demande de connexion chez le fournisseur, puis appuyez sur « Vérifier l’autorisation ».</p>}
    {settings.lastError&&<p className="president-error" role="status">{settings.lastError}</p>}
   </div>
   <div className="president-destination">
    <div><span className="president-eyebrow">DESTINATION DES NOUVEAUX DOSSIERS</span><strong>{!loaded?'Destination non chargée':websiteSelected?'Site PresidentSIV':'Groupe WhatsApp fournisseur'}</strong><p>{!loaded?'Actualisez pour vérifier la destination configurée.':websiteSelected?(settings.enabled?'Les dossiers prêts sont déposés automatiquement. Les données manquantes restent à compléter dans Komisio.':'Les envois vers PresidentSIV sont suspendus. Les dossiers restent enregistrés.'):'Le groupe reste la destination actuelle tant que vous n’activez pas PresidentSIV.'}</p></div>
    <div className="president-actions">{websiteSelected&&settings.enabled?<button type="button" className="button button-secondary" disabled={busy} onClick={()=>void act({action:'pause',expectedVersion:settings.version},'Envois PresidentSIV suspendus.')}><Pause size={16}/>Suspendre les dépôts</button>:<button type="button" className="button button-primary" disabled={busy||!loaded||!connectionReady} onClick={()=>void act({action:'activate',expectedVersion:settings.version},'PresidentSIV est la destination des nouveaux dossiers.')}><ArrowRight size={16}/>{websiteSelected?'Reprendre les dépôts':'Activer PresidentSIV'}</button>}</div>
    <p className="president-footnote">Une seule destination traite chaque dossier. Les anciennes transmissions restent dans l’historique. Les PDF et photos d’origine restent disponibles dans Komisio.</p>
   </div>
   <div className="president-billing"><h4>Facturation chez le fournisseur</h4><p>Le compte choisi sera joint automatiquement aux dépôts. Ce rattachement ne change pas les tarifs ou le solde Komisio.</p><button type="button" className="button button-secondary" disabled={busy||!settings.configured} onClick={()=>void act({action:'refreshBilling',expectedVersion:settings.version},'Clients de facturation actualisés.')}><RefreshCw size={16}/>Charger les clients fournisseur</button>{settings.billingEnabled?<label className="form-field">Client de facturation<select value={settings.accountingCustomerId||''} disabled={busy} onChange={event=>{if(event.target.value)void act({action:'saveBilling',accountingCustomerId:event.target.value,expectedVersion:settings.version},'Rattachement enregistré pour les prochains dépôts.');}}><option value="">Choisir une fois le compte à utiliser</option>{(settings.billingCustomers||[]).map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>:<p>Le fournisseur ne demande pas encore de compte de facturation, ou sa liste reste à charger.</p>}{settings.billingEnabled&&!(settings.billingCustomers||[]).length&&<button type="button" className="button button-primary" disabled={busy} onClick={()=>void act({action:'disableEmptyBilling',expectedVersion:settings.version},'Comptabilité fournisseur vide désactivée. Les dépôts utilisent la saisie libre.')}><Link2 size={16}/>Utiliser la comptabilité Komisio</button>}{settings.accountingCustomerName&&<p>Compte enregistré : {settings.accountingCustomerName}</p>}</div>
   <form className="president-existing" onSubmit={event=>{event.preventDefault();void act({action:'dispatchExisting',orderNumber:Number(number),requestKey:requestKey.current},'Dossier ajouté à la file fournisseur.');}}><label className="form-field">Reprendre un dossier existant<input inputMode="numeric" pattern="[0-9]+" value={number} onChange={event=>{setNumber(event.target.value.replace(/\D/g,''));requestKey.current=crypto.randomUUID();}} placeholder="Numéro du dossier" required disabled={busy}/></label><button className="button button-secondary" disabled={busy||!websiteSelected||!settings.enabled||!number}><FileText size={16}/>Préparer ce dossier</button><small>Les dossiers déjà transmis sont contrôlés avant toute reprise pour éviter un double traitement.</small></form>
   {actionError&&!editing&&!matching&&<p className="president-error" role="alert">{actionError}</p>}
   <details className="president-catalog"><summary>Démarches et connexion automatique</summary><p>Les démarches reliées utilisent les formulaires fournisseur. Les autres restent en traitement manuel. Le dépôt peut nécessiter une vérification.</p><div>{catalog.map(s=><article key={s.id}><strong>{s.name}</strong><span>{s.mode==='automatic'?'Formulaire relié':'Traitement manuel'}</span><small>{s.label}</small></article>)}</div></details>
   {connectionReady&&<ManualResultLookup disabled={busy}/>}
   <div className="president-history"><header><h4>Suivi des dépôts Komisio</h4>{pending>0&&<span>{pending} à suivre</span>}</header>
    <label className="form-field">Rechercher un dépôt<input type="search" placeholder="Numéro, plaque, client, référence…" value={search} onChange={e=>setSearch(e.target.value)}/></label><div className="president-queue-filters" role="group" aria-label="File de traitement">{queues.map(([key,label])=><button type="button" key={key} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{label} <span>{key==='all'?submissions.length:submissions.filter(s=>providerQueue(s.status,s.externalStatus,s.syncError)===key).length}</span></button>)}</div>{limited&&<p>Les 200 derniers dépôts sont affichés. Recherchez les dossiers plus anciens dans la liste des dossiers.</p>}
    {!shown.length?<div className="president-empty"><FileText size={25}/><strong>Aucun dépôt dans cette vue</strong><p>Modifiez les filtres ou attendez les nouveaux dossiers.</p></div>:shown.map(item=><article key={item.id} className="president-submission"><header><div><strong>Dossier #{item.order.number}</strong><span>{item.order.serviceName}</span><small>{item.order.customerName}</small></div><span className="president-state" data-tone={providerQueue(item.status,item.externalStatus,item.syncError)==='completed'?'success':['NEEDS_REVIEW','UNKNOWN','WAITING_AUTH'].includes(item.status)?'attention':'neutral'}>{submissionLabels[item.status]||'À vérifier'}</span></header>
      {item.externalReference&&<div className="president-reference"><CheckCircle2 size={16}/><span>Référence fournisseur <strong>{item.externalReference}</strong></span><button type="button" className="president-copy" aria-label={`Copier la référence fournisseur du dossier ${item.order.number}`} onClick={()=>void copyReference(item.externalReference||'')}><ClipboardCopy size={16}/></button></div>}
      {item.externalStatus&&<p className="president-external-status">Chez le fournisseur : {providerStatusLabels[item.externalStatus]||'État à vérifier'}</p>}
      {item.lastSyncedAt&&<p className="president-sync-time">Vérifié le {new Date(item.lastSyncedAt).toLocaleString('fr-FR')}{item.receiptCount?` · ${item.receiptCount} livrable(s) récupéré(s)`:''}</p>}{item.syncError&&<p className="president-submission-error" role="status">{item.syncError}</p>}{item.supplierAmountCents!=null&&<p>Coût fournisseur enregistré : {(item.supplierAmountCents/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'})} · prix revendeur conservé</p>}
      {item.prepared.unsupportedReason&&<p className="president-notice">{item.prepared.unsupportedReason}</p>}
      {item.feedbackDocumentId&&<a className="button button-secondary" href={`/api/documents/${item.feedbackDocumentId}?preview=1`} target="_blank" rel="noopener noreferrer">Voir la capture d’échec</a>}
      {item.externalError&&<p className="president-submission-error">Retour fournisseur : {item.externalError}</p>}
      {item.error&&<p className="president-submission-error">{item.error}</p>}
      {item.status==='UNKNOWN'&&<p className="president-notice">Vérifiez si ce dossier existe chez le fournisseur. Aucun second dépôt automatique ne sera lancé.</p>}
      {!['CANCELLED','SUBMITTED'].includes(item.status)&&item.prepared.missing.length>0&&<p className="president-missing">{item.prepared.missing.length} information{item.prepared.missing.length>1?'s':''} à compléter</p>}
      <div className="president-actions">{item.reviewRequired&&item.externalReference&&<button type="button" className="button button-secondary" disabled={busy} onClick={()=>{setReviewing(item);setReviewNote('');}}>Vérifier le complément</button>}{item.externalReference&&<button type="button" className="button button-secondary" disabled={busy} onClick={()=>void act({action:'syncResults',submissionId:item.id},'Vérification fournisseur effectuée.')}><RefreshCw size={16}/>Vérifier le suivi</button>}{item.status==='NEEDS_REVIEW'&&!item.externalReference&&!item.prepared.unsupportedReason&&<button type="button" className="button button-secondary" disabled={busy} onClick={()=>openEditor(item)}>Compléter les données<ArrowRight size={15}/></button>}{item.status==='UNKNOWN'&&<button type="button" className="button button-secondary" disabled={busy} onClick={()=>openMatch(item)}>Rapprocher un dossier existant</button>}</div>
     </article>)}
   </div>
  </>}
  {editing&&<Modal title={`Dossier #${editing.order.number}`} subtitle="Compléter les données fournisseur" onClose={()=>!busy&&setEditing(null)} wide><form className="president-editor" onSubmit={event=>{event.preventDefault();void act({action:'saveFields',submissionId:editing.id,values:Object.fromEntries(editing.prepared.fields.map(field=>[field.key,values[field.key]||''])),expectedVersion:editing.version},'Données du dossier enregistrées.',undefined,data=>{const next=data.submissions.find(item=>item.id===editing.id);if(!next||next.status!=='NEEDS_REVIEW'){setEditing(null);return;}setEditing(next);setValues(previous=>({...previous,...Object.fromEntries(next.prepared.fields.map(field=>[field.key,field.value||'']))}));setAllFields(false);});}}>
   <p className="president-notice">Les données déjà reconnues sont conservées. Complétez les éléments manquants pour préparer le dépôt.</p>
   {editing.prepared.issues.length>0&&<ul className="president-issues">{editing.prepared.issues.map((issue,index)=><li key={index}>{issue}</li>)}</ul>}
   {editing.prepared.fields.length>missingFields.length&&missingFields.length>0&&<button type="button" className="president-fields-toggle" onClick={()=>setAllFields(value=>!value)}>{allFields?'Afficher seulement les champs manquants':'Voir tous les champs'}</button>}
   <div className="president-review-columns"><div className="president-source-preview">{editing.documents?.length?<><label className="form-field">Document source<select value={preview} onChange={e=>setPreview(e.target.value)}>{editing.documents.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>{preview&&(editing.documents.find(d=>d.id===preview)?.type.startsWith('image/')?<img src={`/api/documents/${preview}?preview=1`} alt="Document source du dossier"/>:<iframe src={`/api/documents/${preview}?preview=1`} title="Document source du dossier"/>)}</>:<p>Aucun document joint.</p>}</div><div className="president-fields">{editorFields.map(field=><label className="form-field" key={field.key}>{field.label}{field.required?' *':''}{field.type==='select'?<select value={values[field.key]||''} onChange={event=>setValues(previous=>({...previous,[field.key]:event.target.value}))} disabled={busy}><option value="">Choisir…</option>{field.options?.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>:isDossierDate(field)?<DossierDateInput field={field} disabled={busy} value={values[field.key]||''} change={value=>setValues(previous=>({...previous,[field.key]:value}))}/>:<input type="text" value={values[field.key]||''} onChange={event=>setValues(previous=>({...previous,[field.key]:event.target.value}))} maxLength={1000} disabled={busy}/>}<small>{field.value?field.source:'À compléter'}</small>{field.documentId&&<button type="button" className="president-fields-toggle" onClick={()=>setPreview(field.documentId!)}>Voir la source</button>}</label>)}</div></div>
   {actionError&&<p className="president-error" role="alert">{actionError}</p>}
   <div className="modal-footer president-modal-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={()=>setEditing(null)}>Fermer</button><button className="button button-primary" disabled={busy}>{busy?<LoaderCircle size={16} className="spin"/>:<CheckCircle2 size={16}/>}Enregistrer les compléments</button></div>
  </form></Modal>}
  {reviewing&&<Modal title={`Vérifier le dossier #${reviewing.order.number}`} subtitle="Complément reçu après le dépôt" onClose={()=>!busy&&setReviewing(null)}><form className="president-editor" onSubmit={e=>{e.preventDefault();void act({action:'acknowledgeReview',submissionId:reviewing.id,expectedVersion:reviewing.version,note:reviewNote,confirmed:true},'Vérification enregistrée.',()=>setReviewing(null));}}><p>Vérifiez et transmettez le complément sur le site fournisseur avant de reprendre la livraison automatique. Aucun nouveau dossier ne sera créé.</p><label className="form-field">Vérification effectuée<textarea value={reviewNote} onChange={e=>setReviewNote(e.target.value)} minLength={10} maxLength={500} required placeholder="Complément transmis et vérifié chez le fournisseur…"/></label>{actionError&&<p className="president-error" role="alert">{actionError}</p>}<div className="modal-footer president-modal-actions"><button type="button" className="button button-secondary" onClick={()=>setReviewing(null)} disabled={busy}>Fermer</button><button className="button button-primary" disabled={busy||reviewNote.trim().length<10}>Confirmer la vérification</button></div></form></Modal>}
  {matching&&<Modal title={`Rapprocher le dossier #${matching.order.number}`} subtitle="Éviter un second dépôt" onClose={()=>!busy&&setMatching(null)}><form className="president-editor" onSubmit={event=>{event.preventDefault();void act({action:'linkReference',submissionId:matching.id,reference:reference.trim(),confirmed:true},'Dossier fournisseur associé.',()=>setMatching(null));}}><p className="president-notice">Recherchez « KOMISIO-{matching.order.number} » sur PresidentSIV et indiquez la référence du dossier retrouvé. Komisio vérifiera la correspondance avant de l’associer.</p><label className="form-field">Référence fournisseur<input value={reference} onChange={event=>setReference(event.target.value)} required maxLength={150} autoComplete="off" disabled={busy}/></label><label className="consent"><input type="checkbox" required checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={busy}/><span>J’ai retrouvé ce dossier chez le fournisseur.</span></label>{actionError&&<p className="president-error" role="alert">{actionError}</p>}<div className="modal-footer president-modal-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={()=>setMatching(null)}>Annuler</button><button className="button button-primary" disabled={busy||!confirmed||!reference.trim()}><Link2 size={16}/>Associer cette référence</button></div></form></Modal>}
 </section>;
}
