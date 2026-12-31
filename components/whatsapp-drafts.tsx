"use client";
import {DossierDateInput} from './dossier-date-input';
import {isDossierDate,fieldDateValue,displayDate} from '@/lib/dossier-date';
import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Check, CheckCircle2, FileSearch, FileText, LoaderCircle, MessageCircle, RefreshCw, ShieldCheck } from "lucide-react";
import { dossierChecklist } from '@/lib/dossier-checklist';
import {excludedDocument,includedDocument,mappedDocumentMatches} from "@/lib/document-matching";
import { euro, usesStructuredCustomer, type Service } from "@/lib/catalog";
import { Modal } from "./ui";
import "./whatsapp-drafts.css";

export type WhatsAppDraftFile = { id: string; fileName: string; mimeType: string; fieldKey?: string | null; ocrStatus?: string; warnings?: unknown; detectedKeys?: string[]; };
function readingLabel(file: WhatsAppDraftFile) {
  switch (file.ocrStatus) {
    case "SIMULATED": return "Lecture fictive";
    case "DONE": case "COMPLETED": case "SUCCEEDED": return "Lecture effectuée · à contrôler";
    case "NOT_APPLICABLE": return "Vidéo reçue · sans lecture de texte";
    case "MANUAL_REQUIRED": return "Aucun champ fiable. Complétez les informations ou envoyez une photo plus nette.";
    case "FAILED": return "Lecture interrompue. Tapez /relire dans la conversation WhatsApp du dossier.";
    default: return "Lecture en cours";
  }
}
export type WhatsAppDraftView = { replacesOrderId?:string|null; id: string; number?:number; userId?: string; serviceId: string; status: string; fields: Record<string, string>; customerName?: string | null; version: number; reviewedVersion?: number | null; orderId?: string | null; updatedAt?: string; files?: WhatsAppDraftFile[]; user?: { firstName?: string; login?: string | null }; service?: { id: string; name: string; fields?: Service["fields"]; requiredDocuments?: { key: string; label: string; required: boolean; type?: string }[] }; };
type Detail = {plateVinNotice?:{message:string;confirmed:boolean}|null; provider?:import('@/lib/presidentsiv').PresidentSivPrepared|null; draft: WhatsAppDraftView; pricing?: { fundedOrderNumber?:number;priceCents: number; requiresQuote: boolean;directProcessing?:boolean }; missing?: string[]; processing?: number; ownership?: {required:boolean;confirmed:boolean;former:string;next:string;co:string;registeredHolder?:string;professional?:string} };
type Props = { services: Service[]; isLive: boolean; notify: (message: string, error?: boolean) => void; admin?: boolean; onSubmitted?: () => void; focusedDraft?: WhatsAppDraftView; accessToken?: string; inline?: boolean; waitingForOcr?: boolean; };
const key = "komisio-whatsapp-demo-drafts";
export async function whatsappCall(path: string, value?: unknown, method = "POST", accessToken?:string) {
  const headers=new Headers();
  if(accessToken) headers.set("Authorization","Bearer "+accessToken);
  if(value!==undefined)headers.set("Content-Type","application/json");
  const response = await fetch(path, { cache: "no-store", headers, ...(accessToken?{credentials:"omit" as const}:{}), ...(value !== undefined ? { method, body: JSON.stringify(value) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || data.issues?.[0]?.message || "Impossible de traiter cette demande.");
  return data;
}
export async function downloadDossierFile(path:string, fileName:string, accessToken:string) {
  const r=await fetch(path,{headers:{Authorization:"Bearer "+accessToken},cache:"no-store",credentials:"omit"});
  if(!r.ok)throw new Error("Document indisponible.");
  const url=URL.createObjectURL(await r.blob()), link=document.createElement("a");
  link.href=url;link.download=fileName;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30_000);
}
const label = (draft: WhatsAppDraftView) => draft.orderId ? "Dossier créé" : draft.status === "CANCELLED" ? "Annulé" : draft.status === "SUBMITTING" ? "Création en cours" : "À vérifier";
const record = (input: unknown): Record<string, string> => Object.fromEntries(Object.entries(input && typeof input === "object" ? input : {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
function normalized(raw: any): Detail {
  const draft = raw.draft || raw;
  return { ...raw, draft: { ...draft, fields: record(draft.fields), files: Array.isArray(draft.files) ? draft.files : [] } };
}
function DraftPanel({inline,title,subtitle,onClose,children}:{inline?:boolean;title:string;subtitle:string;onClose:()=>void;children:ReactNode}) {
  return inline ? <><header className="wa-drafts-heading"><div><span className="wa-eyebrow">ÉTAPE 2</span><h2>{title}</h2></div></header>{children}</> : <Modal title={title} subtitle={subtitle} onClose={onClose} wide>{children}</Modal>;
}
export function WhatsAppDrafts({ services, isLive, notify, admin = false, onSubmitted, focusedDraft, accessToken, inline, waitingForOcr }: Props) {
  const [items, setItems] = useState<WhatsAppDraftView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [providerEdits,setProviderEdits]=useState<Record<string,string>>({});
  const [detail, setDetail] = useState<Detail | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stage, setStage] = useState<"edit" | "review">("edit");
  const [confirmed, setConfirmed] = useState(false);
  const [rolesChecked,setRolesChecked]=useState(false);
  const [loadedStamp,setLoadedStamp]=useState('');
  const stamp=focusedDraft?`${focusedDraft.id}:${focusedDraft.version}:${!!waitingForOcr}`:'';
  useEffect(()=>{
    if(inline&&focusedDraft&&stamp!==loadedStamp&&!busy&&stage==="edit"){
      setLoadedStamp(stamp);
      if(!detail || detail.draft.id!==focusedDraft.id || detail.draft.version<focusedDraft.version || !!detail.processing!==!!waitingForOcr)void open(focusedDraft,true);
    }
  },[inline,stamp,loadedStamp,busy,stage]);

  async function refresh() {
    try {
      if (focusedDraft) { setItems([focusedDraft]); setLoadError(""); return; }
      if (isLive) { const raw = await whatsappCall("/api/whatsapp/drafts"); setItems(Array.isArray(raw) ? raw : raw.drafts || []); }
      else { try { setItems(JSON.parse(localStorage.getItem(key) || "[]")); } catch { setItems([]); } }
      setLoadError("");
    } catch (e) { setLoadError((e as Error).message); } finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); if (isLive && !focusedDraft) { const timer = setInterval(() => void refresh(), 15000); return () => clearInterval(timer); } }, [isLive, admin, focusedDraft?.id]);
  useEffect(() => { if (focusedDraft && !detail && !busy) setItems([focusedDraft]); }, [focusedDraft, detail, busy]);
  function demoSave(next: WhatsAppDraftView[]) { localStorage.setItem(key, JSON.stringify(next)); setItems(next); }
  async function open(draft: WhatsAppDraftView, preserve=false) {
    if(!preserve){setSavedNote("");setProviderEdits({});setError("");setStage("edit");setConfirmed(false);setRolesChecked(false);}
    setBusy(true);
    const before=detail?.draft.id===draft.id?detail.draft:undefined;
    const previousFiles=Object.fromEntries((before?.files||[]).map(file=>[file.id,file.fieldKey||""]));
    try {
      const value = isLive ? normalized(await whatsappCall(`/api/whatsapp/drafts/${draft.id}`,undefined,undefined,accessToken)) : { draft };
      if(before&&before.version!==value.draft.version)setRolesChecked(false);
      setDetail(value);setSavedNote("");
      setFields(old=>({...record(value.draft.fields),...(preserve&&before?Object.fromEntries(Object.entries(old).filter(([key,val])=>val!==(before.fields[key]||""))):{})}));
      setName(old=>preserve&&before&&old!==(before.customerName||"")?old:value.draft.customerName||"");
      setMapping(old=>Object.fromEntries((value.draft.files||[]).map(file=>[file.id,preserve&&before&&file.id in old&&old[file.id]!==previousFiles[file.id]?old[file.id]:file.fieldKey||""])));
    } catch (e) { setError((e as Error).message);if(!inline)notify((e as Error).message, true); } finally { setBusy(false); }
  }
  function demo() {
    const service = services.find(item => item.id === "carte-grise");
    if (!service) return;
    const draft: WhatsAppDraftView = { id: "demo-wa-" + crypto.randomUUID(), serviceId: service.id, status: "DRAFT", version: 1, fields: { registration: "AA-123-AA", vin: "VF000000000000001", holderIdentity: "Société fictive" }, files: [{ id: crypto.randomUUID(), fileName: "carte-grise-fictive.jpg", mimeType: "image/jpeg", fieldKey: "registration_certificate", ocrStatus: "SIMULATED", warnings: ["Exemple fictif : aucun OCR ni envoi WhatsApp n’a été effectué."] }] };
    demoSave([draft, ...items]); void open(draft);
  }
  const current = detail?.draft;
  const service = current ? services.find(item => item.id === current.serviceId) : null;
  const definitions = current?.service?.fields || service?.fields || [];
  const serviceDocuments = current?.service?.requiredDocuments || service?.documents.map((title, index) => ({ key: service.documentKeys?.[index] || `doc_${index}`, label: title, required: service.documentRequired?.[index] !== false, type: service.documentTypes?.[index] || "document" })) || [];
  const documents = [...serviceDocuments, excludedDocument, { key: "supporting_document", label: "Autre justificatif ou dossier PDF", type: "document", required: false }];
  const checklist=dossierChecklist(serviceDocuments,current?.files||[],mapping);
  const providerFields=detail?.provider?.fields;
  const genericName = !providerFields&&!!current && !usesStructuredCustomer(current.serviceId);
  const closed = !!current && (!!current.orderId || ["CANCELLED", "SUBMITTED", "SUBMITTING"].includes(current.status));
  const hints = [...new Set((current?.files || []).filter(file => mapping[file.id] !== excludedDocument.key)
    .flatMap(file => Array.isArray(file.warnings) ? file.warnings.filter((value): value is string => typeof value === "string") : []))];
  const received = (doc: { key: string; type?: string }) =>
    current?.files?.some(file => mappedDocumentMatches(doc, file, mapping[file.id] || "")) ?? false;
  function demoMissing() {
    return [...definitions.filter(field => field.required && !fields[field.key]?.trim()).map(field => field.label), ...documents.filter(doc => doc.required && !received(doc)).map(doc => doc.label), ...(genericName && name.trim().length < 2 ? ["Nom du client final"] : [])];
  }
  const [savedNote,setSavedNote]=useState("");
  async function review(pause=false) {
    if (!current || busy || closed) return;
    setSavedNote("");
    const invalid=(providerFields??definitions).find(field=>{
      const value=providerFields?providerEdits[field.key]??providerFields.find(f=>f.key===field.key)?.value:fields[field.key];
      return isDossierDate(field)&&value&&!fieldDateValue(field,value);
    });
    if(invalid){setError(invalid.label+" — indiquez une date valide (JJ/MM/AAAA).");return;}
    setBusy(true); setError("");
    try {
      let next: Detail;
      if (isLive) {
        let saved = normalized(await whatsappCall(`/api/whatsapp/drafts/${current.id}`, { action: "update", pause, expectedVersion: current.version, fields:providerFields?{}:fields,...(providerFields?{providerValues:providerEdits}:{}), ...(genericName ? { customerName: name } : {}), files: (current.files || []).map(file => ({ id: file.id, fieldKey: mapping[file.id] || null })) }, "PATCH",accessToken));
        setDetail(saved);setProviderEdits({});
        if(pause){
          setSavedNote("Brouillon enregistré. Vous pouvez fermer cette page et reprendre le dossier plus tard.");
          return;
        }
        if(saved.provider){
          saved=normalized(await whatsappCall(`/api/whatsapp/drafts/${current.id}`,{action:'geography',expectedVersion:saved.draft.version},'PATCH',accessToken));
          setDetail(saved);
        }
        if (saved.missing?.length) throw new Error(`À compléter : ${saved.missing.join(" · ")}`);
        next = normalized(await whatsappCall(`/api/whatsapp/drafts/${current.id}`, { action: "review", expectedVersion: saved.draft.version,expectedBillingMode:saved.pricing?.directProcessing?'DIRECT':'PREPAID',...(rolesChecked?{confirmOwnership:true}:{}) }, "PATCH",accessToken));
      } else {
        const missing = demoMissing();
        const draft = { ...current, fields, customerName: name, version: current.version + 1, files: (current.files || []).map(file => ({ ...file, fieldKey: mapping[file.id] || null })) };
        demoSave(items.map(item => item.id === draft.id ? draft : item)); setDetail({ draft, missing });
        if (missing.length) throw new Error(`À compléter : ${missing.join(" · ")}`);
        next = { draft: { ...draft, reviewedVersion: draft.version }, missing: [], pricing: { priceCents: service?.price || 0, requiresQuote: !!service?.requiresQuote } };
      }
      setDetail(next); setStage("review"); setConfirmed(false);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function finish(action: "submit" | "cancel") {
    if (!current || busy || closed || (action === "submit" && !confirmed)) return;
    setBusy(true); setError("");
    try {
      if (isLive) await whatsappCall(`/api/whatsapp/drafts/${current.id}`, { action, expectedVersion: current.version }, "PATCH",accessToken);
      else demoSave(items.map(item => item.id === current.id ? { ...current, status: action === "submit" ? "SUBMITTED" : "CANCELLED", ...(action === "submit" ? { orderId: "demo-order-" + crypto.randomUUID() } : {}) } : item));
      await refresh(); setDetail(null); if (action === "submit" || focusedDraft) onSubmitted?.();
      notify(!isLive ? "Action simulée. Aucun dossier réel ni débit créé." : action === "submit" ? current.replacesOrderId?"Dossier corrigé et déposé sous le n° "+(detail?.pricing?.fundedOrderNumber||current.number)+".":"Dossier confirmé. Le financement est visible dans son suivi." : "Brouillon annulé.");
    } catch (e) {
      if(action==="submit"){setStage("edit");setConfirmed(false);setRolesChecked(false);}
      setError((e as Error).message+(action==="submit"?" Actualisez le dossier pour vérifier son état avant de continuer.":""));
    } finally { setBusy(false); }
  }
  return <section className="wa-drafts panel" aria-label={admin ? "Brouillons reçus sur WhatsApp" : "Mes brouillons WhatsApp"}>
    {!focusedDraft && <header className="wa-drafts-heading"><div><span className="wa-eyebrow"><MessageCircle size={14} /> DE WHATSAPP À VOTRE COMPTE</span><h2>{admin ? "Brouillons des revendeurs" : "Reprendre un brouillon"}</h2><p>Ouvrez un dossier pour retrouver vos pièces et vos informations enregistrées.</p></div><button type="button" className="button button-secondary" onClick={() => void refresh()} disabled={loading || busy}><RefreshCw size={15} /> Actualiser</button></header>}
    {!isLive && <p className="wa-notice">Démonstration uniquement : aucune connexion WhatsApp et aucun document réel traité.</p>}
    {loadError && <p className="wa-error" role="alert">{loadError}</p>}
    {!inline&&(loading ? <p className="wa-loading"><LoaderCircle className="spin" size={18} /> Chargement des brouillons…</p> : items.length ? <div className="wa-draft-list">{items.map(draft => <button className="wa-draft-card" key={draft.id} onClick={() => void open(draft)} disabled={busy}><span className="wa-draft-icon"><FileSearch size={23} /></span><span><strong>{draft.number?`#${draft.number} · `:""}{draft.service?.name || services.find(item => item.id === draft.serviceId)?.title || "Dossier WhatsApp"}</strong><small>{admin && draft.user?.firstName ? `${draft.user.firstName} · ` : ""}{focusedDraft ? "Ouvrir le formulaire prérempli" : `${(draft.files||[]).filter(includedDocument).length} document(s) · ${label(draft)}`}</small></span><ArrowRight size={17} /></button>)}</div> : <div className="wa-empty"><MessageCircle size={28} /><strong>Aucun brouillon pour le moment</strong><p>Sur WhatsApp : choisissez une démarche avec une commande, envoyez les documents, puis vérifiez le récapitulatif.</p>{!isLive && <button className="button button-secondary" onClick={demo}>Essayer un dossier fictif</button>}</div>)}
    {inline&&!current&&(error?<p role="alert">{error} <button type="button" className="button button-secondary" onClick={()=>focusedDraft&&void open(focusedDraft,true)}>Réessayer</button></p>:<p role="status">Ouverture du formulaire…</p>)}
    {current && <DraftPanel inline={inline} title={closed ? "Dossier WhatsApp" : stage === "review" ? "Vérifiez avant de créer le dossier" : "Vérifier mes informations"} subtitle={current.service?.name || service?.title || "Dossier WhatsApp"} onClose={() => { if (!busy) setDetail(null); }}>
      <div className="wa-review-intro"><ShieldCheck size={20} /><p>{current.replacesOrderId?"Correction du dossier · Vérifiez chaque information. Le renvoi remplace le dossier précédent après son refus ou son retrait confirmé.":"Vérifiez les champs préremplis. Vous pouvez enregistrer le brouillon même s’il manque des pièces."}</p></div>
      {!closed&&detail?.provider?.manualReview&&<p className="notice" role="status">{detail.provider.manualReview}</p>}
      {!closed&&!detail?.provider&&detail?.plateVinNotice&&<p className="notice" role="status">{detail.plateVinNotice.message}</p>}
      {closed ? <div className="wa-closed"><CheckCircle2 size={28} /><strong>{label(current)}</strong><p>{current.orderId ? "Le dossier a été transmis. Retrouvez son suivi dans vos commandes." : "Ce brouillon est clôturé."}</p></div> : stage === "edit" ? <>
        {!service && !current.service && <p className="wa-error">La définition de cette prestation est indisponible. Actualisez le catalogue avant de continuer.</p>}
        {detail?.processing || waitingForOcr ? <p role="status">{inline ? "Les champs seront mis à jour automatiquement après la lecture." : "Lecture automatique en cours. Rechargez le formulaire une fois les pièces lues."}</p> : null}{inline&&!waitingForOcr&&(checklist.missing.length>0||checklist.unreadable.length>0)&&<div className="notice wa-next-actions"><div>
          <strong>À compléter avant l’envoi</strong><ul>
          {checklist.missing.map(doc=><li key={doc.key}>Pièce manquante : {doc.label}</li>)}
          {checklist.unreadable.map(file=><li key={file.id}><strong>{file.fileName}</strong> : lecture insuffisante. Ajoutez une copie plus nette ou vérifiez les champs à la main.</li>)}
          </ul>{accessToken&&<a href="#pieces">Ajouter une pièce ou une meilleure copie</a>}
        </div></div>}{detail?.ownership?.required&&<div className="notice wa-next-actions"><div>
          <strong>Déclaration d’achat : vérifiez l’ordre des titulaires</strong>
          <p>Vérifiez qui cède le véhicule à l’acheteur final. Corrigez les champs plus bas si nécessaire.</p>
          <ul>{detail.ownership.registeredHolder&&<li>Titulaire inscrit sur la carte grise : {detail.ownership.registeredHolder}</li>}
          {detail.ownership.professional&&<li>Professionnel acquéreur sur l’ADA : {detail.ownership.professional}</li>}
          <li>Cédant proposé pour la revente : {providerEdits.ancienNom??(detail.ownership.former||fields.holderIdentity||"à renseigner")}</li>
          <li>Nouveau : {providerEdits.raisonSociale||[providerEdits.prenoms??fields.buyerFirstName,providerEdits.nomNaissance??fields.buyerLastName].filter(Boolean).join(" ")||detail.ownership.next||"à renseigner"}</li>
          {detail.ownership.co&&<li>Cotitulaire : {detail.ownership.co}</li>}</ul>
          <label className="consent"><input type="checkbox" checked={rolesChecked} onChange={e=>setRolesChecked(e.target.checked)}/><span>Je confirme l’ordre ancien titulaire → nouveau titulaire.</span></label>
        </div></div>}
        <fieldset disabled={busy} className="wa-field-grid" onChangeCapture={()=>{setSavedNote("");setRolesChecked(false)}}>{genericName && <label className="form-field">Nom du client final<input maxLength={150} value={name} onChange={e => setName(e.target.value)} required /></label>}{providerFields?.map(field=><label className="form-field" key={field.key} data-needs-check={field.required&&!(providerEdits[field.key]??field.value)?"true":undefined}>
          {field.label.replace("AAAA-MM-JJ","JJ/MM/AAAA")}{field.required&&<small>{inline&&!(providerEdits[field.key]??field.value)?"À compléter":"Obligatoire"}</small>}
          {field.type==='select'?<select value={providerEdits[field.key]??field.value} onChange={e=>setProviderEdits({...providerEdits,[field.key]:e.target.value})}>
            <option value="">Choisir…</option>{field.options?.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
          </select>:isDossierDate(field)?<DossierDateInput field={field} value={providerEdits[field.key]??field.value} change={value=>setProviderEdits(old=>({...old,[field.key]:value}))}/>:<input type={field.type} value={providerEdits[field.key]??field.value} onChange={e=>setProviderEdits({...providerEdits,[field.key]:e.target.value})}/>}
        </label>)}{!providerFields&&definitions.map(field => <label className="form-field" key={field.key} data-needs-check={field.required&&!fields[field.key]?"true":undefined}>{field.label}{field.required && <small>{inline&&!fields[field.key]?"À compléter":"Obligatoire"}</small>}{field.type === "select" ? <select value={fields[field.key] || ""} onChange={e => setFields(value => ({ ...value, [field.key]: e.target.value }))}><option value="">Choisir…</option>{field.options?.map(option => <option key={option} value={option}>{option}</option>)}</select> : field.type === "textarea" ? <textarea maxLength={5000} value={fields[field.key] || ""} onChange={e => setFields(value => ({ ...value, [field.key]: e.target.value }))} /> : isDossierDate(field)?<DossierDateInput field={field} value={fields[field.key]||""} change={value=>setFields(old=>({...old,[field.key]:value}))}/>: <input type={field.type === "email" ? "email" : "text"} inputMode={field.type === "number" ? "numeric" : undefined} maxLength={5000} value={fields[field.key] || ""} onChange={e => setFields(value => ({ ...value, [field.key]: e.target.value }))} />}</label>)}</fieldset>
        <section className="wa-files" onChangeCapture={()=>setSavedNote("")}><h3><FileText size={18} /> Pièces reçues</h3>{current.files?.length ? current.files.map(file => <div className="wa-file" key={file.id}><div><strong>{file.fileName}</strong><small>{mapping[file.id] === excludedDocument.key ? "Hors dossier" : readingLabel(file)}</small>{isLive && (accessToken ? <button type="button" className="button button-secondary" onClick={()=>void downloadDossierFile(`/api/whatsapp/drafts/${current.id}/files/${file.id}`,file.fileName,accessToken).catch(e=>setError(e.message))}>Télécharger cette pièce</button> : <a href={`/api/whatsapp/drafts/${current.id}/files/${file.id}`} target="_blank" rel="noopener noreferrer">Consulter le document privé</a>)}</div><label className="form-field">Type de pièce<select aria-label={`Type de pièce pour ${file.fileName}`} value={mapping[file.id] || ""} onChange={e => setMapping(value => ({ ...value, [file.id]: e.target.value }))}><option value="">À identifier</option>{documents.map(doc => <option key={doc.key} value={doc.key}>{doc.label}{doc.required ? " · requise" : " · facultative"}</option>)}</select></label></div>) : <p>Aucune pièce reçue. Ajoutez vos pièces depuis le lien de dépôt ou WhatsApp.</p>}</section>
        {hints.length > 0 && <details className="wa-ocr-warnings"><summary>Points à contrôler après lecture ({hints.length})</summary><ul>{hints.map((hint, index) => <li key={index}>{hint}</li>)}</ul></details>}
        <div className="wa-checklist"><strong>Pièces attendues</strong>{documents.filter(doc=>doc.key!==excludedDocument.key).map(doc => <span key={doc.key} className={received(doc) ? "complete" : ""}>{received(doc) ? <Check size={15} /> : <span aria-hidden="true">○</span>}{doc.label}<small>{doc.required ? "Requise" : "Facultative"}</small></span>)}</div>
      </> : <><dl className="wa-summary">{genericName && <div><dt>Client final</dt><dd>{name}</dd></div>}{providerFields?.filter(field=>field.value).map(field=><div key={field.key}><dt>{field.label}</dt><dd>{field.options?.find(o=>o.value===field.value)?.label||(isDossierDate(field)?displayDate(field.value):field.value)}</dd></div>)}{!providerFields&&definitions.map(field => <div key={field.key}><dt>{field.label}</dt><dd>{(isDossierDate(field)?displayDate(fields[field.key]||""):fields[field.key]) || "Non renseigné"}</dd></div>)}{current.files?.map(file => <div key={file.id}><dt>{documents.find(doc => doc.key === mapping[file.id])?.label || "Pièce à classer"}</dt><dd>{file.fileName}</dd></div>)}</dl><div className="wa-price-summary"><span>{detail?.pricing?.fundedOrderNumber?"Règlement initial conservé":detail?.pricing?.directProcessing?"Traitement direct":detail?.pricing?.requiresQuote ? "Dossier sur devis" : "Prix personnel du dossier"}</span><strong>{detail?.pricing?.fundedOrderNumber?"Aucun nouveau débit":detail?.pricing?.directProcessing?"Aucun paiement demandé":detail?.pricing?.requiresQuote ? "Prix proposé après étude" : detail?.pricing ? euro(detail.pricing.priceCents) : "Vérifié par le serveur avant création"}</strong><small>{detail?.pricing?.fundedOrderNumber?"Le dossier conserve son numéro et son règlement.":detail?.pricing?.directProcessing?"Le dossier part en traitement après vérification des informations et des pièces.":"Pour une prestation à prix fixe, votre confirmation réserve le montant sur le solde. Sur devis, la réservation intervient après acceptation du prix. Le débit devient définitif à la livraison."}</small></div><label className="consent"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /><span>{current.replacesOrderId?'J’ai vérifié les corrections et je confirme le renvoi.':accessToken ? 'J’ai vérifié les informations et les pièces. Je confirme l’envoi de ce dossier.' : 'J’ai vérifié les informations et les pièces. Je souhaite créer ce dossier sur mon compte.'}</span></label></>}
      {savedNote&&stage==="edit"&&<p role="status">{savedNote}</p>}
      {error && <p className="wa-error" role="alert">{error}</p>}
      {!closed && <footer className="wa-review-actions">
        {stage==="edit"&&isLive&&<button type="button" className="button button-secondary" disabled={busy||waitingForOcr||!!detail?.processing} onClick={()=>void review(true)}>Enregistrer pour plus tard</button>}
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => void open(current,stage==="edit")}><RefreshCw size={15} /> Actualiser</button>{stage === "review" && <button type="button" className="button button-secondary" disabled={busy} onClick={() => { setStage("edit"); setConfirmed(false); }}>Corriger</button>}<button type="button" className="button button-primary" disabled={busy || (stage === "review" ? !confirmed : !!(inline ? waitingForOcr : detail?.processing) || !service && !current.service)} onClick={() => void (stage === "edit" ? review() : finish("submit"))}>{busy ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}{stage === "edit" ? "Vérifier le dossier" : current.replacesOrderId?"Confirmer et renvoyer":inline ? "Envoyer le dossier" : "Confirmer le dossier"}</button><button type="button" className="wa-cancel" disabled={busy} onClick={() => { if (window.confirm("Annuler ce dossier ? Le dépôt sera fermé.")) void finish("cancel"); }}>Annuler ce brouillon</button></footer>}
    </DraftPanel>}
  </section>;
}
