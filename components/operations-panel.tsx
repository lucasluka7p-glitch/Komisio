"use client";
import { useEffect,useState,type FormEvent } from 'react';
import { Activity,RefreshCw } from 'lucide-react';
import { dateFR, euro } from '@/lib/catalog';
import {signalLabels,type SignalKind} from '@/lib/operations-signals';
type SignalRow={id:string;kind:SignalKind;subject:string|null;status:number|null;elapsedMs:number|null;createdAt:string};
type SignalView={retentionDays:number;groups:{kind:SignalKind;count:number}[];repeats:{kind:SignalKind;subject:string|null;count:number}[];latest:SignalRow[]};
type Waiting={key:string;number:number;service:string;since:string;kind:string;reason:string;href:string|null};
type State={waiting?:Waiting[];signals?:SignalView|null;configurationIssues:string[];notifications:{pending:number;failed:number};invoices:{id:string;amountCents:number;payCurrency:string}[];withdrawalsEnabled:boolean;cryptoPaymentsEnabled:boolean};
export function OperationsPanel({isLive,notify}:{isLive:boolean;notify:(text:string,error?:boolean)=>void}) {
 const [data,setData]=useState<State|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [filter,setFilter]=useState('all');
 const waiting=(data?.waiting||[]).filter(row=>filter==='all'||filter===row.kind);
 async function request(url:string,body?:unknown){const r=await fetch(url,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});const value=await r.json();if(!r.ok)throw Error(value.error||'Vérification indisponible.');return value;}
 async function refresh(){try{setError('');setData(await request('/api/admin/operations'));}catch(e){setError((e as Error).message);}}
 useEffect(()=>{if(isLive)void refresh();},[isLive]);
 async function retry(){setBusy(true);try{const r=await request('/api/admin/operations',{action:'retry_notifications'});notify(`${r.retried} notification(s) remise(s) en file.`);await refresh();}catch(e){notify((e as Error).message,true);}finally{setBusy(false);}}
 async function configureBot(){setBusy(true);try{const r=await request('/api/admin/operations',{action:'configure_telegram'});notify(`Bot @${r.botUsername} raccordé.`);}catch(e){notify((e as Error).message,true);}finally{setBusy(false);}}
 async function link(e:FormEvent<HTMLFormElement>,id:string){e.preventDefault();const form=e.currentTarget;const providerPaymentId=String(new FormData(form).get('providerPaymentId')||'');setBusy(true);try{await request(`/api/admin/payments/${id}/link`,{providerPaymentId});notify('Facture vérifiée et rattachée.');await refresh();}catch(e){notify((e as Error).message,true);}finally{setBusy(false);}}
 return <section className="panel admin-section"><div className="section-heading"><div><h2><Activity size={19}/> État de la plateforme</h2><p>Connexions, notifications et factures à vérifier.</p></div>{isLive&&<button className="button button-secondary" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={15}/>Actualiser</button>}</div>
 {!isLive?<div className="notice"><p>Version de démonstration : les connexions de production ne sont pas activées.</p></div>:<>
 {error&&<p role="alert">{error}</p>}{!data&&!error&&<p>Vérification en cours…</p>}{data&&<>
 <section aria-label="Journal des incidents" style={{marginBottom:24}}>
 <h3>Journal des incidents</h3>
 {!data.signals?<p>Journal momentanément indisponible.</p>:<>
 <p>{data.signals.retentionDays} derniers jours, depuis l’installation. Pas de noms, de messages ni de pièces dans ce journal.</p>
 {data.signals.groups.length?<ul>{data.signals.groups.map(row=><li key={row.kind}>{signalLabels[row.kind]||'Autre incident'} : <strong>{row.count}</strong></li>)}</ul>:<p>Aucun incident enregistré pour l’instant.</p>}
 {data.signals.repeats.length>0&&<details><summary>Tentatives et difficultés répétées</summary><ul>{data.signals.repeats.map(row=><li key={row.kind+':'+row.subject}>{signalLabels[row.kind]||'Autre incident'} : {row.count} fois · réf. {row.subject?.slice(0,10)}</li>)}</ul></details>}
 {data.signals.latest.length>0&&<details><summary>Derniers événements ({data.signals.latest.length})</summary><ul>{data.signals.latest.map(row=><li key={row.id}>{new Date(row.createdAt).toLocaleString('fr-FR')} · {signalLabels[row.kind]||'Autre incident'}{row.status?' · HTTP '+row.status:''}{row.elapsedMs?' · '+Math.round(row.elapsedMs/1000)+' s':''}{row.subject?' · réf. '+row.subject.slice(0,10):''}</li>)}</ul></details>}
 </>}
 </section>
 <section aria-label="Dossiers en attente" style={{marginBottom:24}}>
 <h3>Dossiers en attente</h3><p>Les plus anciens en premier, selon le dernier mouvement du dossier.</p>
 <label className="form-field">Filtrer les dossiers<select value={filter} onChange={e=>setFilter(e.target.value)}>
 <option value="all">Tous</option><option value="client">Dépôt à compléter</option><option value="action">Action ou complément demandé</option><option value="provider">Attente du fournisseur</option><option value="team">À traiter par l’équipe</option>
 </select></label>
 {!waiting.length?<p>Aucun dossier dans cette liste.</p>:<ul style={{listStyle:'none',padding:0}}>
 {waiting.map(row=><li key={row.key} style={{padding:'12px 0',borderBottom:'1px solid var(--line)'}}>
 <strong>{row.href?<a href={row.href}>#{row.number} · {row.service}</a>:<>#{row.number} · {row.service}</>}</strong>
 <div>{row.reason} · depuis le {dateFR(row.since)}</div>
 </li>)}
 </ul>}
 </section>
 <button className="button button-secondary" disabled={busy} onClick={()=>void configureBot()}>Raccorder le bot Telegram</button>
 <p style={{marginTop:12}}>{data.configurationIssues.length?'Configuration à compléter :':'Configuration complète.'}</p>{data.configurationIssues.length>0&&<ul>{data.configurationIssues.map(issue=><li key={issue}>{issue}</li>)}</ul>}
 {!data.cryptoPaymentsEnabled&&<div className="notice" role="status" style={{marginTop:12}}><p>Paiements crypto suspendus. Les comptes clients, le catalogue et le suivi des dossiers restent disponibles.</p></div>}
 <p style={{marginTop:12,fontSize:13}}>Notifications : {data.notifications.pending} en attente · {data.notifications.failed} en échec. Retraits : {data.withdrawalsEnabled?'activés':'désactivés'}.</p>
 {data.notifications.failed>0&&<button className="button button-secondary" style={{marginTop:12}} disabled={busy} onClick={()=>void retry()}>Relancer les notifications en échec</button>}
 {data.invoices.length>0&&<details style={{marginTop:18}}><summary style={{cursor:'pointer',padding:'12px 0'}}>Factures en attente de synchronisation ({data.invoices.length})</summary><p style={{fontSize:12,lineHeight:1.8}}>Retrouvez la facture dans la passerelle avec sa référence locale. Le serveur vérifiera le montant, la devise et le propriétaire avant de la rattacher.</p>{data.invoices.map(invoice=><form key={invoice.id} onSubmit={e=>void link(e,invoice.id)} style={{display:'flex',flexWrap:'wrap',gap:10,padding:'16px 0',borderBottom:'1px solid var(--line)'}}><div style={{width:'100%',overflowWrap:'anywhere',fontSize:12}}>{invoice.id} · {euro(invoice.amountCents)} · {invoice.payCurrency}</div><input className="input" aria-label={`Identifiant fournisseur pour ${invoice.id}`} name="providerPaymentId" required maxLength={100} placeholder="Identifiant fournisseur" style={{flex:'1 1 180px',minWidth:0}}/><button className="button button-secondary" disabled={busy}>Vérifier et rattacher</button></form>)}</details>}
 </>}
 </>}
 </section>;
}
