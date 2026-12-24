import {providerReceiptProbe} from '../presidentsiv-receipt-probe';
import { createCipheriv,createDecipheriv,hkdfSync,randomBytes } from 'node:crypto';
import {providerFileId} from '../presidentsiv-status';
import {portalReceiptIds,type PortalProbeReason} from '../presidentsiv-portal';
import {inspectExactDetail,type DetailShape} from './presidentsiv-detail-shape';
import { HttpError } from './http';

const vendorOrigin='https://presidentsiv.com';
type Cookie={name:string;value:string;path:string;expires?:number};
export type PresidentSivResponse={status:number;body:Record<string,unknown>};

export function presidentSivFormToken(value:string){
 let url:URL;try{url=new URL(value);}catch{throw new HttpError(400,'Lien fournisseur invalide.');}
 const match=url.pathname.match(/^\/f\/([A-Za-z0-9_-]{20,160})\/?$/);
 if(url.origin!==vendorOrigin||url.username||url.password||url.search||url.hash||!match)throw new HttpError(400,'Utilisez le lien de formulaire HTTPS presidentsiv.com.');
 return match[1];
}
function key(purpose:string){
 const secret=process.env.SESSION_SECRET||'';if(secret.length<32)throw new HttpError(503,'Le chiffrement fournisseur est indisponible.');
 return Buffer.from(hkdfSync('sha256',secret,'komisio-presidentsiv-v1',purpose,32));
}
export function encryptPresidentSiv(value:string,purpose:'token'|'cookies'){
 const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(purpose),nonce);cipher.setAAD(Buffer.from('komisio-presidentsiv:'+purpose));
 const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return ['v1',nonce.toString('base64url'),cipher.getAuthTag().toString('base64url'),data.toString('base64url')].join('.');
}
export function decryptPresidentSiv(value:string,purpose:'token'|'cookies'){
 try{const [version,nonce,tag,data,...extra]=value.split('.');if(version!=='v1'||extra.length||!nonce||!tag||data===undefined)throw Error();const decipher=createDecipheriv('aes-256-gcm',key(purpose),Buffer.from(nonce,'base64url'));decipher.setAAD(Buffer.from('komisio-presidentsiv:'+purpose));decipher.setAuthTag(Buffer.from(tag,'base64url'));return Buffer.concat([decipher.update(Buffer.from(data,'base64url')),decipher.final()]).toString('utf8');}catch{throw new HttpError(503,'La connexion fournisseur doit être configurée à nouveau.');}
}
function base(){
 const override=process.env.PRESIDENTSIV_TEST_BASE_URL;if(!override)return vendorOrigin;
 let url:URL;try{url=new URL(override);}catch{throw new HttpError(503,'Adresse de test fournisseur invalide.');}
 if(process.env.NODE_ENV==='production'||url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw new HttpError(503,'Adresse de test fournisseur refusée.');
 return url.origin;
}
export class PresidentSivClient {
 private cookies:Cookie[]=[];
 private readonly origin=base();
 constructor(private readonly token:string,cookieJar?:string){
  if(!/^[A-Za-z0-9_-]{20,160}$/.test(token))throw new HttpError(503,'Connexion fournisseur invalide.');
  if(cookieJar){try{const parsed=JSON.parse(cookieJar);if(!Array.isArray(parsed)||parsed.length>50)throw Error();this.cookies=parsed.filter(cookie=>cookie&&typeof cookie.name==='string'&&typeof cookie.value==='string'&&typeof cookie.path==='string'&&/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(cookie.name)&&!/[\r\n;]/.test(cookie.value)&&cookie.value.length<8192&&cookie.path.startsWith('/')&&cookie.path.length<1024&&(!cookie.expires||typeof cookie.expires==='number'));}catch{throw new HttpError(503,'La session fournisseur doit être reconnectée.');}}
 }
 cookieJar(){return JSON.stringify(this.cookies.filter(cookie=>!cookie.expires||cookie.expires>Date.now()));}
 private saveCookies(response:Response,path:string){
  for(const value of response.headers.getSetCookie()){
   const [pair,...attributes]=value.split(';'),index=pair.indexOf('=');if(index<1)continue;
   const cookie:Cookie={name:pair.slice(0,index).trim(),value:pair.slice(index+1).trim(),path:path.slice(0,path.lastIndexOf('/')+1)||'/'};
   if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(cookie.name)||/[\r\n;]/.test(cookie.value)||cookie.value.length>8192)continue;
   let refused=false,maxAge:number|undefined;
   for(const attribute of attributes){const split=attribute.indexOf('='),name=(split<0?attribute:attribute.slice(0,split)).trim().toLowerCase(),data=split<0?'':attribute.slice(split+1).trim();if(name==='domain'&&data.replace(/^\./,'').toLowerCase()!=='presidentsiv.com')refused=true;if(name==='path'&&data.startsWith('/')&&data.length<1024)cookie.path=data;if(name==='max-age'&&/^-?\d+$/.test(data))maxAge=Number(data);if(name==='expires'){const expires=Date.parse(data);if(Number.isFinite(expires))cookie.expires=expires;}}
   if(refused)continue;if(maxAge!==undefined)cookie.expires=Date.now()+Math.max(0,maxAge)*1000;
   this.cookies=this.cookies.filter(old=>old.name!==cookie.name||old.path!==cookie.path);if(!cookie.expires||cookie.expires>Date.now())this.cookies.push(cookie);this.cookies=this.cookies.slice(-50);
  }
 }
 private async request(path:string,method='GET',payload?:unknown,redirects=false,timeoutMs=15000):Promise<PresidentSivResponse>{
  let url=new URL(path,this.origin),currentMethod=method,currentPayload=payload;
  for(let count=0;count<6;count++){
   if(url.origin!==this.origin||url.username||url.password||!/^\/(api|f)\//.test(url.pathname))throw new HttpError(502,'Redirection fournisseur refusée.');
   const cookie=this.cookies.filter(cookie=>(!cookie.expires||cookie.expires>Date.now())&&(url.pathname===cookie.path||url.pathname.startsWith(cookie.path.endsWith('/')?cookie.path:cookie.path+'/'))).map(cookie=>cookie.name+'='+cookie.value).join('; ');
   const response=await fetch(url,{method:currentMethod,headers:{accept:'application/json',origin:vendorOrigin,referer:vendorOrigin+'/f/'+encodeURIComponent(this.token),'user-agent':'Komisio/1.0 (+https://komisio.onrender.com)',...(cookie?{cookie}:{}),...(currentPayload!==undefined?{'content-type':'application/json'}:{})},...(currentPayload!==undefined?{body:JSON.stringify(currentPayload)}:{}),cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(timeoutMs)});
   this.saveCookies(response,url.pathname);
   if(redirects&&[301,302,303,307,308].includes(response.status)){
    const location=response.headers.get('location');await response.body?.cancel();if(!location)throw new HttpError(502,'Redirection fournisseur invalide.');
    url=new URL(location,url);if(response.status===303||[301,302].includes(response.status)&&currentMethod==='POST'){currentMethod='GET';currentPayload=undefined;}continue;
   }
   const reader=response.body?.getReader();let bytes=0;const parts:Uint8Array[]=[];
   if(reader)for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>1024*1024){await reader.cancel();throw new HttpError(502,'Réponse fournisseur trop volumineuse.');}parts.push(part.value);}
   let body:Record<string,unknown>={};try{const data=JSON.parse(Buffer.concat(parts,bytes).toString('utf8'));if(data&&typeof data==='object'&&!Array.isArray(data))body=data;}catch{}
   return {status:response.status,body};
  }
  throw new HttpError(502,'Trop de redirections fournisseur.');
 }
 /** A single ordinary read in the application's existing session. No redirects, no claiming, no session retention changes. */
 async inspectCompletedHistory(number:number,reference:string,onReceipt?:(id:string)=>void):Promise<import('./presidentsiv-history-shadow').HistoryShadowResult|import('./presidentsiv-history-shadow').HistoryObservation>{
  const path='/f/'+encodeURIComponent(this.token)+'/saisies';
  const cookie=this.cookies.filter(c=>(!c.expires||c.expires>Date.now())&&(path===c.path||path.startsWith(c.path.endsWith('/')?c.path:c.path+'/'))).map(c=>c.name+'='+c.value).join('; ');
  if(!cookie)return 'session_unavailable';
  let r:Response;
  try{
   r=await fetch(new URL(path+'?vue=termines',this.origin),{headers:{accept:'text/html',cookie,referer:this.origin+'/f/'+encodeURIComponent(this.token),'user-agent':'Komisio/1.0 (+https://komisio.onrender.com)'},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(7000)});
  }catch(error){return error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError')?'fetch_timeout':'fetch_failed';}
  if(r.status!==200){await r.body?.cancel().catch(()=>{});return r.status===401||r.status===403||r.status>=300&&r.status<400?'approval_or_redirect':'not_available';}
  if(!/^text\/html(?:;|$)/i.test(r.headers.get('content-type')||'')){await r.body?.cancel().catch(()=>{});return 'not_html';}
  let html:string;
  try{
   const stream=r.body?.getReader();if(!stream)return 'no_body';let size=0;const chunks:Uint8Array[]=[];
   for(;;){const x=await stream.read();if(x.done)break;size+=x.value.length;if(size>2*1024*1024){await stream.cancel().catch(()=>{});return 'oversize';}chunks.push(x.value);}
   html=Buffer.concat(chunks,size).toString('utf8');
  }catch(error){return error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError')?'read_timeout':'read_failed';}
  let inspect:typeof import('./presidentsiv-history-shadow').inspectHistoryHtml;
  try{inspect=(await import('./presidentsiv-history-shadow')).inspectHistoryHtml;if(typeof inspect!=='function')return 'parser_load_failed';}
  catch{return 'parser_load_failed';}
  try{
   const observation:import('./presidentsiv-history-shadow').HistoryObservation={outcome:'parser_failed',inventory:null};
   const candidates=new Set<string>();
   observation.outcome=inspect(html,this.token,number,reference,this.origin,observation,id=>candidates.add(id));
   if(onReceipt&&['no_exact_row','no_exact_anchor','found'].includes(observation.outcome)){
    const {serializedReceiptIds}=await import('./presidentsiv-history-shadow');
    for(const id of serializedReceiptIds(html,this.token,reference))candidates.add(id);
    if(candidates.size>1)return 'ambiguous';
    if(candidates.size===1)onReceipt([...candidates][0]);
   }
   return observation;
  }
  catch{return 'parser_failed';}
 }
 /** Read-only reconciliation scan across active and completed SIV24 history views. */
 async findSubmissionReferences(orderNumber:number):Promise<{outcome:'found'|'not_found'|'ambiguous'|'unavailable';references:string[];reason?:string}>{
  const path='/f/'+encodeURIComponent(this.token)+'/saisies';
  const cookie=this.cookies.filter(c=>(!c.expires||c.expires>Date.now())&&(path===c.path||path.startsWith(c.path.endsWith('/')?c.path:c.path+'/'))).map(c=>c.name+'='+c.value).join('; ');
  if(!cookie)return {outcome:'unavailable',references:[],reason:'session_unavailable'};
  const {findReferencesInHistoryHtml}=await import('./presidentsiv-history-shadow');
  const found=new Set<string>();
  const views=[path,path+'?vue=termines'];
  for(const viewPath of views){
   let r:Response;
   try{
    r=await fetch(new URL(viewPath,this.origin),{headers:{accept:'text/html',cookie,referer:this.origin+'/f/'+encodeURIComponent(this.token),'user-agent':'Komisio/1.0 (+https://komisio.onrender.com)'},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(7000)});
   }catch(error){return {outcome:'unavailable',references:[],reason:error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError')?'fetch_timeout':'fetch_failed'};}
   if(r.status!==200){await r.body?.cancel().catch(()=>{});return {outcome:'unavailable',references:[],reason:r.status===401||r.status===403||r.status>=300&&r.status<400?'approval_or_redirect':'not_available'};}
   if(!/^text\/html(?:;|$)/i.test(r.headers.get('content-type')||'')){await r.body?.cancel().catch(()=>{});return {outcome:'unavailable',references:[],reason:'not_html'};}
   let html:string;
   try{
    const stream=r.body?.getReader();if(!stream)return {outcome:'unavailable',references:[],reason:'no_body'};
    let size=0;const chunks:Uint8Array[]=[];
    for(;;){const x=await stream.read();if(x.done)break;size+=x.value.length;if(size>2*1024*1024){await stream.cancel().catch(()=>{});return {outcome:'unavailable',references:[],reason:'oversize'};}chunks.push(x.value);}
    html=Buffer.concat(chunks,size).toString('utf8');
   }catch(error){return {outcome:'unavailable',references:[],reason:error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError')?'read_timeout':'read_failed'};}
   const scanned=findReferencesInHistoryHtml(html,this.token,orderNumber,this.origin);
   if(scanned.outcome==='malformed_markup'||scanned.outcome==='markup_limit'||scanned.outcome==='not_available'||scanned.outcome==='oversize'){
    return {outcome:'unavailable',references:[],reason:scanned.outcome};
   }
   for(const ref of scanned.references)found.add(ref);
  }
  const references=[...found].sort();
  if(references.length===1)return {outcome:'found',references};
  if(references.length>1)return {outcome:'ambiguous',references};
  return {outcome:'not_found',references:[]};
 }

 /** Private bounded transport proof. Does not read/import a receipt through the admin flow. */
 async proveExactReceiptPdf(reference:string,id:string,scopeSha256:string):Promise<string>{
  const {createHash}=await import('node:crypto');
  if(!/^[a-f0-9]{64}$/.test(scopeSha256)||createHash('sha256').update(this.token).digest('hex')!==scopeSha256)return 'scope_mismatch';
  if(!/^SIV24-[A-Za-z0-9_-]{1,100}$/.test(reference)||!providerFileId(id))return 'invalid_identity';
  const path='/api/public/form-links/'+encodeURIComponent(this.token)+'/jobs/'+encodeURIComponent(reference)+'/receipts/'+encodeURIComponent(id);
  const ts=Date.now(),cookie=this.cookies.filter(c=>(c.expires===undefined||Number.isFinite(c.expires)&&c.expires>ts)&&(path===c.path||path.startsWith(c.path.endsWith('/')?c.path:c.path+'/'))).map(c=>c.name+'='+c.value).join('; ');
  if(!cookie)return 'session_unavailable';
  let response:Response;
  try{
   response=await fetch(new URL(path+'?download=1',this.origin),{method:'GET',headers:{cookie,accept:'application/pdf',origin:this.origin,referer:this.origin+'/f/'+encodeURIComponent(this.token)},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(15000)});
  }catch{return 'request_failed';}
  const discard=async()=>{await response.body?.cancel().catch(()=>{});};
  if(response.status!==200){await discard();return response.status===401||response.status===403?'authorization_denied':response.status>=300&&response.status<400?'redirect_denied':response.status===404?'not_found':'http_non_200';}
  if((response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase()!=='application/pdf'){await discard();return 'not_pdf_mime';}
  const cap=10*1024*1024,cl=response.headers.get('content-length');
  if(cl!==null&&(!/^[0-9]{1,8}$/.test(cl)||Number(cl)>cap||Number(cl)<5)){await discard();return 'invalid_length';}
  const reader=response.body?.getReader();if(!reader)return 'no_body';
  let size=0;const pdf=[37,80,68,70,45];
  try{
   for(;;){
    const chunk=await reader.read();if(chunk.done)break;
    const bytes=chunk.value;
    if(size+bytes.length>cap){await reader.cancel().catch(()=>{});return 'oversize';}
    for(let i=0;i<bytes.length&&size+i<pdf.length;i++)if(bytes[i]!==pdf[size+i]){await reader.cancel().catch(()=>{});return 'not_pdf_signature';}
    size+=bytes.length;
   }
   return size>=pdf.length?'pdf_transport_confirmed':'not_pdf_signature';
  }catch{return 'read_failed';}finally{reader.releaseLock();}
 }
 claimSession(){return this.request('/api/session?'+new URLSearchParams({token:this.token}),'GET',undefined,true);}
 checkStatus(){return this.request('/api/check-status?'+new URLSearchParams({token:this.token}));}
 presence(windowId:string){return this.request('/api/presence','POST',{token:this.token,presence:'online',frameSize:'0x0',windowId});}
 disableEmptyAccounting(){return this.request('/api/public/form-links/'+encodeURIComponent(this.token)+'/accounting','POST',{action:'settings',enabled:false});}
 accounting(){return this.request('/api/public/form-links/'+encodeURIComponent(this.token)+'/accounting');}
 withdraw(reference:string){if(!providerFileId(reference))throw new HttpError(400,'Référence fournisseur invalide.');return this.request('/api/public/form-links/'+encodeURIComponent(this.token)+'/jobs/'+encodeURIComponent(reference)+'/withdraw','POST',{});}
 submit(payload:{demarcheType:string;clientName:string;payload:Record<string,unknown>;accountingCustomerId?:string}){return this.request('/api/public/form-links/'+encodeURIComponent(this.token)+'/jobs','POST',payload);}
 async lookup(reference:string){
  const response=await this.request('/api/public/form-links/'+encodeURIComponent(this.token)+'/jobs/'+encodeURIComponent(reference));
  const probe=response.status===200?providerReceiptProbe(response.body):null;
  if(probe)console.info(JSON.stringify(probe));
  return response;
 }
 lookupVin(registration:string){return this.request('/api/vin-lookup?'+new URLSearchParams({token:this.token,plaque:registration}),'GET',undefined,false,3500);}
 /** Only the receipt endpoint advertised by this supplier. Never follow file URLs from a response. */
 receipt(reference:string,id:string){return this.file(reference,id,'receipts');}
 shot(reference:string,id:string){return this.file(reference,id,'shots');}
 async receiptIdsFromPortal(reference:string,note?:(reason:PortalProbeReason|'session_unavailable')=>void,shapeOnly?:(shape:DetailShape)=>void){
  const empty=(reason:PortalProbeReason):string[]=>{note?.(reason);return [];};
  if(!providerFileId(reference))return empty('invalid_scope');
  const path='/f/'+encodeURIComponent(this.token)+'/saisies/'+encodeURIComponent(reference);
  const shapeNow=shapeOnly?Date.now():0;
  const scopedCookies=shapeOnly?this.cookies.filter(c=>c&&typeof c.path==='string'&&c.path.length>0&&
   (c.expires===undefined||(typeof c.expires==='number'&&Number.isFinite(c.expires)&&c.expires>shapeNow))&&
   (path===c.path||path.startsWith(c.path.endsWith('/')?c.path:c.path+'/'))&&
   typeof c.name==='string'&&c.name.trim().length>0&&typeof c.value==='string'&&c.value.trim().length>0)
   :this.cookies.filter(c=>(!c.expires||c.expires>Date.now())&&(path===c.path||path.startsWith(c.path.endsWith('/')?c.path:c.path+'/')));
  if(shapeOnly&&!scopedCookies.length){note?.('session_unavailable');return [];}
  const cookie=scopedCookies.map(c=>c.name+'='+c.value).join('; ');
  try{
  const response=await fetch(new URL(path,this.origin),{headers:{accept:'text/html',referer:vendorOrigin+'/f/'+encodeURIComponent(this.token),'user-agent':'Komisio/1.0 (+https://komisio.onrender.com)',...(cookie?{cookie}:{})},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)});
  if(!response.ok||!/^text\/html(?:;|$)/i.test(response.headers.get('content-type')||'')){
   await response.body?.cancel();
   const n=response.status;
   return empty(response.ok?'non_html':n>=300&&n<400?'redirect':n===401?'unauthorized':n===403?'forbidden':n===404?'not_found':'http_other');
  }
  const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
  if(reader)for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>2*1024*1024){await reader.cancel();return empty('body_too_large');}chunks.push(part.value);}
  if(!size)return empty('empty_body');
  const html=Buffer.concat(chunks,size).toString('utf8');
  if(shapeOnly){
   shapeOnly(inspectExactDetail(html,this.origin,this.token,reference));
   return []; // diagnostic caller must not run normal anchor/parser/delivery logic
  }
  let blocked=false;
  const anchors=portalReceiptIds(html,this.origin,this.token,reference,reason=>{
   blocked=['approval_text','too_many','invalid_scope'].includes(reason);note?.(reason);
  });
  if(blocked)return [];
  const {serializedReceiptIds}=await import('./presidentsiv-history-shadow');
  return [...new Set([...anchors,...serializedReceiptIds(html,this.token,reference)])];
  }catch(e){note?.(e instanceof Error&&(e.name==='TimeoutError'||e.name==='AbortError')?'timeout':'transport_error');throw e;}
 }
 private async file(reference:string,id:string,kind:'receipts'|'shots'){
  if(![reference,id].every(providerFileId))throw new HttpError(502,'Référence de livrable fournisseur invalide.');
  const path='/api/public/form-links/'+encodeURIComponent(this.token)+'/jobs/'+encodeURIComponent(reference)+'/'+kind+'/'+encodeURIComponent(id)+(kind==='receipts'?'?download=1':'');
  const cookie=this.cookies.filter(c=>(!c.expires||c.expires>Date.now())&&path.startsWith(c.path)).map(c=>c.name+'='+c.value).join('; ');
  const response=await fetch(new URL(path,this.origin),{headers:{cookie,accept:'application/pdf,image/png,image/jpeg',origin:vendorOrigin,referer:vendorOrigin+'/f/'+encodeURIComponent(this.token)},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(kind==='shots'?30000:15000)});
  if(response.status!==200||kind==='receipts'&&!/^application\/pdf(?:;|$)/i.test(response.headers.get('content-type')||''))throw new HttpError(502,'Le livrable fournisseur est momentanément indisponible.');
  const reader=response.body?.getReader(),parts:Uint8Array[]=[];let size=0;
  if(reader)for(;;){const p=await reader.read();if(p.done)break;size+=p.value.length;if(size>10*1024*1024){await reader.cancel();throw new HttpError(502,'Livrable fournisseur trop volumineux.');}parts.push(p.value);}
  return Buffer.concat(parts);
 }
}
