/** Bounded, read-only HTML scanner for normal authorized history pages.
 * No SSR private dependency, DOM emulation, executable markup, navigation or downloads.
 */
export type HistoryShadowResult='found'|'no_exact_row'|'reference_mismatch'|'no_exact_anchor'|'ambiguous'|'session_unavailable'|'approval_or_redirect'|'not_html'|'not_available'|'oversize'|'no_body'|'fetch_timeout'|'fetch_failed'|'read_timeout'|'read_failed'|'parser_load_failed'|'parser_failed'|'malformed_markup'|'markup_limit';
export type HistoryInventory={recognizedDossiers:number;otherDossiers:number;countCapped:boolean};
export type HistoryObservation={outcome:HistoryShadowResult;inventory:HistoryInventory|null};
const inventoryCap=100;
const formRe=/^[A-Za-z0-9_-]{20,160}$/,refRe=/^SIV24-[A-Za-z0-9_-]{1,100}$/;
const voidTags=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const rawTags=new Set(['script','style','textarea','title','xmp','iframe','noembed','noframes','noscript']);
const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',hyphen:'-',colon:':',sol:'/',equals:'=',quest:'?'};
const decode=(s:string)=>s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi,(all,key:string)=>{
 if(!key.startsWith('#'))return Object.hasOwn(entities,key)?entities[key]:all;
 const hex=key[1].toLowerCase()==='x',n=Number.parseInt(key.slice(hex?2:1),hex?16:10);
 return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):all;
});
const space=(ch:string|undefined)=>ch!==undefined&&/^[\t\n\f\r ]$/.test(ch);
const asciiFold=(s:string)=>s.replace(/[A-Z]+/g,c=>c.toLowerCase());
type Tag={name:string;attrs:Map<string,string>;duplicate:Set<string>;end:number;closed:boolean};
function tagAt(html:string,at:number):Tag|null{
 let p=at;const name=html.slice(p,p+65).match(/^[a-z][a-z0-9:_-]*/i)?.[0];
 if(!name||name.length>64)return null;p+=name.length;
 const attrs=new Map<string,string>(),duplicate=new Set<string>(),limit=Math.min(html.length,at+128*1024);
 while(p<limit){
  while(p<limit&&space(html[p]))p++;
  if(html[p]==='>')return {name:asciiFold(name),attrs,duplicate,end:p+1,closed:false};
  if(html[p]==='/'&&html[p+1]==='>')return {name:asciiFold(name),attrs,duplicate,end:p+2,closed:true};
  const begin=p;
  while(p<limit&&!space(html[p])&&!'=/>\'"<'.includes(html[p]))p++;
  if(p===begin||p-begin>120)return null;
  const key=asciiFold(html.slice(begin,p));while(p<limit&&space(html[p]))p++;
  let value='';
  if(html[p]==='='){
   p++;while(p<limit&&space(html[p]))p++;
   if(html[p]==='"'||html[p]==="'"){
    const q=html[p++],end=html.indexOf(q,p);if(end<0||end>=limit)return null;
    value=html.slice(p,end);p=end+1;
   }else{
    const j=p;while(p<limit&&!space(html[p])&&html[p]!=='>'){if('"\'<`='.includes(html[p]))return null;p++;}
    if(p===j)return null;value=html.slice(j,p);
   }
  }
  if(attrs.has(key))duplicate.add(key);else attrs.set(key,value);
 }
 return null;
}
type Location={text:string};
type Row={whole:Location;cells:Location[];label:string;detail:boolean;receiptHrefs:Set<string>;detailRefs:Set<string>;malformed:boolean};
type Frame={name:string;hidden:boolean;foreign:boolean;row?:Row;cell?:Location};

export function inspectHistoryHtml(html:string,scope:string,number:number,reference:string,origin:string,diagnostic?:{inventory:HistoryInventory|null},onReceipt?:(id:string)=>void):HistoryShadowResult{
 if(diagnostic)diagnostic.inventory=null;
 if(!html||!formRe.test(scope)||!refRe.test(reference)||!Number.isSafeInteger(number)||number<1)return 'not_available';
 if(html.length>2*1024*1024)return 'oversize';
 const text=asciiFold(html),label=new RegExp('(?:^|[^A-Z0-9_-])KOMISIO-'+number+'(?=$|[^A-Z0-9_-])','i');
 const detailsPrefix='/f/'+scope+'/saisies/',base=detailsPrefix+reference,prefix='/api/public/form-links/'+scope+'/jobs/'+reference+'/receipts/';
 const stack:Frame[]=[];let idx=0,tags=0,unsafe=false;const found:Row[]=[];
 const dossiers=new Map<string,boolean>();let countCapped=false;
 const closestRow=()=>stack.findLastIndex(f=>f.row!==undefined);
 function addText(end:number){
  if(end<=idx||stack.at(-1)?.hidden)return;
  const at=closestRow();if(at<0)return;const row=stack[at].row!;
  const cell=stack.slice(at+1).findLast(f=>f.cell)?.cell;
  const target=cell??row.whole;
  if(target.text.length+end-idx>16384){row.malformed=true;return;}
  target.text+=html.slice(idx,end);
 }
 function endRow(row:Row,closed:boolean){
  const visible=row.cells.length?row.cells.map(c=>c.text):[row.whole.text];
  if(diagnostic&&closed&&!row.malformed&&row.detailRefs.size===1){
   const numbers=new Set<string>();
   for(const s of visible)for(const m of decode(s).matchAll(/(?:^|[^A-Z0-9_-])KOMISIO-([1-9][0-9]{0,8})(?=$|[^A-Z0-9_-])/gi)){numbers.add(m[1]);if(numbers.size>1)break;}
   if(numbers.size===1){
    const n=numbers.values().next().value!,r=row.detailRefs.values().next().value!,other=n!==String(number)&&r!==reference;
    if(dossiers.has(r))dossiers.set(r,Boolean(dossiers.get(r))&&other);
    else if(dossiers.size<inventoryCap)dossiers.set(r,other);
    else countCapped=true;
   }
  }
  if([row.label,...visible].some(t=>label.test(decode(t)))){
   if(!closed||row.malformed)unsafe=true;else found.push(row);
  }
 }
 while(idx<html.length){
  const next=html.indexOf('<',idx);if(next<0){addText(html.length);break;}addText(next);idx=next;
  if(++tags>180000||stack.length>255)return 'markup_limit';
  if(html.startsWith('<!--',idx)){
   const end=html.indexOf('-->',idx+4);if(end<0)return 'malformed_markup';idx=end+3;continue;
  }
  if(html[idx+1]==='!'||html[idx+1]==='?'){
   const end=html.indexOf('>',idx+2);if(end<0)return 'malformed_markup';idx=end+1;continue;
  }
  if(html[idx+1]==='/'){
   const close=text.slice(idx+2,idx+80).match(/^([a-z][a-z0-9:_-]{0,63})[\t\n\f\r ]*>/);
   if(!close){const r=stack[closestRow()]?.row;if(r)r.malformed=true;idx++;continue;}
   const end=stack.findLastIndex(f=>f.name===close[1]);idx+=close[0].length+2;
   if(end<0)continue;
   for(let j=stack.length-1;j>=end;j--){const f=stack.pop()!;if(f.name==='a'&&j!==end){const row=stack[closestRow()]?.row;if(row)row.malformed=true;}if(f.row)endRow(f.row,j===end);}
   continue;
  }
  if(!/^[a-z]$/.test(text[idx+1]||'')){idx++;continue;}
  const tag=tagAt(html,idx+1);if(!tag)return 'malformed_markup';idx=tag.end;
  if(rawTags.has(tag.name)){
   const marker='</'+tag.name;let end=text.indexOf(marker,idx);
   while(end>=0&&text[end+marker.length]!=='>'&&!space(text[end+marker.length]))end=text.indexOf(marker,end+marker.length);
   if(end<0)return 'malformed_markup';
   const last=text.indexOf('>',end+marker.length);if(last<0)return 'malformed_markup';idx=last+1;continue;
  }
  const parent=stack.at(-1),foreign=Boolean(parent?.foreign||tag.name==='svg'||tag.name==='math'),role=decode(tag.attrs.get('role')||'').trim();
  const hidden=Boolean(parent?.hidden||foreign||tag.name==='template'||tag.attrs.has('hidden')||asciiFold(decode(tag.attrs.get('aria-hidden')||'').trim())==='true'||/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(decode(tag.attrs.get('style')||'')));
  const frame:Frame={name:tag.name,hidden,foreign};
  const targetRow=stack[closestRow()]?.row;
  const rowTag=tag.name==='tr'||tag.name==='article'||role==='row';
  if(!hidden&&rowTag){
   frame.row={whole:{text:''},cells:[],label:tag.attrs.get('aria-label')||'',detail:false,receiptHrefs:new Set<string>(),detailRefs:new Set<string>(),malformed:['role','aria-label','hidden','aria-hidden','style'].some(x=>tag.duplicate.has(x))};
   if(tag.closed)return 'malformed_markup';
  }else if(!hidden&&targetRow){
   if(['td','th'].includes(tag.name)||role==='cell'||role==='gridcell'){
    frame.cell={text:''};targetRow.cells.push(frame.cell);if(targetRow.cells.length>128)return 'markup_limit';
   }
   if(tag.name==='a'){
    if(tag.duplicate.has('href')||stack.some(f=>f.name==='a'))targetRow.malformed=true;
    const href=decode(tag.attrs.get('href')||'').trim();
    if(href.length<=1000&&!/[\u0000-\u0020\u007f\\]/.test(href)&&(href.startsWith('/')&&!href.startsWith('//')||href.startsWith(origin+'/'))){
     let u:URL|undefined;try{u=new URL(href,origin);}catch{/* Unusable link. */}
     if(u?.origin===origin&&!u.username&&!u.password&&!u.hash){
      if(u.pathname===base&&!u.search)targetRow.detail=true;
      if(diagnostic&&!u.search&&u.pathname.startsWith(detailsPrefix)&&targetRow.detailRefs.size<2){const r=u.pathname.slice(detailsPrefix.length);if(refRe.test(r))targetRow.detailRefs.add(r);}
      if(u.pathname.startsWith(prefix)&&u.search==='?download=1'&&/^[A-Za-z0-9_-]{1,120}$/.test(u.pathname.slice(prefix.length)))targetRow.receiptHrefs.add(u.pathname);
     }
    }
   }
  }
  if(!voidTags.has(tag.name)&&!(tag.closed&&foreign))stack.push(frame);
 }
 for(const f of stack)if(f.row)endRow(f.row,false);
 if(unsafe)return 'malformed_markup';
 if(diagnostic)diagnostic.inventory={recognizedDossiers:dossiers.size,otherDossiers:[...dossiers.values()].filter(Boolean).length,countCapped};
 if(found.length>1)return 'ambiguous';
 if(!found.length)return 'no_exact_row';const r=found[0];
 if(onReceipt&&r.detail&&r.detailRefs.size===1&&r.receiptHrefs.size===1&&!r.malformed)
  onReceipt([...r.receiptHrefs][0].slice(prefix.length));
 return !r.detail?'reference_mismatch':r.receiptHrefs.size===1?'found':r.receiptHrefs.size>1?'ambiguous':'no_exact_anchor';
}

// Inspect string data only. Never evaluate script content or follow a supplied URL.
export function serializedReceiptIds(html:string,scope:string,reference:string):string[]{
 if(!formRe.test(scope)||!refRe.test(reference)||html.length>2*1024*1024)return [];
 const prefix='/api/public/form-links/'+scope+'/jobs/'+reference+'/receipts/';
 const ids=new Set<string>();
 for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)){
  const source=match[1].trim();
  const packet=/^self\.__next_f\.push\(([\s\S]*)\);?$/.exec(source);
  if(!packet)continue;
  let data:unknown;
  try{data=JSON.parse(packet[1]);}catch{continue;}
  if(!Array.isArray(data)||data[0]!==1||typeof data[1]!=='string')continue;
  for(const entry of data[1].matchAll(/"([^"\r\n]*)"/g)){
   const value=entry[1];
   if(!value.startsWith(prefix))continue;
   const receipt=/^([A-Za-z0-9_-]{1,120})\?download=1$/.exec(value.slice(prefix.length));
   if(receipt)ids.add(receipt[1]);
  }
 }
 return [...ids];
}


export type HistoryReconcileOutcome =
 | 'found'
 | 'not_found'
 | 'ambiguous'
 | 'not_available'
 | 'oversize'
 | 'malformed_markup'
 | 'markup_limit';

export type HistoryReconcileResult = {
 outcome: HistoryReconcileOutcome;
 references: string[];
};

/** Bounded read-only scanner finding SIV24 references associated with KOMISIO-<orderNumber>. */
export function findReferencesInHistoryHtml(
 html: string,
 scope: string,
 orderNumber: number,
 origin: string,
): HistoryReconcileResult {
 if (!html || !formRe.test(scope) || !Number.isSafeInteger(orderNumber) || orderNumber < 1) {
  return { outcome: 'not_available', references: [] };
 }
 if (html.length > 2 * 1024 * 1024) {
  return { outcome: 'oversize', references: [] };
 }
 const text = asciiFold(html);
 const label = new RegExp('(?:^|[^A-Z0-9_-])KOMISIO-' + orderNumber + '(?=$|[^A-Z0-9_-])', 'i');
 const detailsPrefix = '/f/' + scope + '/saisies/';
 const stack: Frame[] = [];
 let idx = 0, tags = 0, unsafe = false;
 const matchedRefs = new Set<string>();
 const closestRow = () => stack.findLastIndex(f => f.row !== undefined);

 function addText(end: number) {
  if (end <= idx || stack.at(-1)?.hidden) return;
  const at = closestRow();
  if (at < 0) return;
  const row = stack[at].row!;
  const cell = stack.slice(at + 1).findLast(f => f.cell)?.cell;
  const target = cell ?? row.whole;
  if (target.text.length + end - idx > 16384) { row.malformed = true; return; }
  target.text += html.slice(idx, end);
 }

 function endRow(row: Row) {
  const visible = row.cells.length ? row.cells.map(c => c.text) : [row.whole.text];
  if (!row.malformed && [row.label, ...visible].some(t => label.test(decode(t)))) {
   for (const ref of row.detailRefs) matchedRefs.add(ref);
  }
 }

 while (idx < html.length) {
  const lt = html.indexOf('<', idx);
  if (lt < 0) { addText(html.length); break; }
  addText(lt);
  if (html.startsWith('<!--', lt)) {
   const end = html.indexOf('-->', lt + 4);
   if (end < 0) { unsafe = true; break; }
   idx = end + 3; continue;
  }
  if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
   const end = html.indexOf('>', lt + 2);
   if (end < 0) { unsafe = true; break; }
   idx = end + 1; continue;
  }
  if (++tags > 50000) return { outcome: 'markup_limit', references: [] };
  if (html[lt + 1] === '/') {
   const m = html.slice(lt + 2, lt + 70).match(/^([a-z][a-z0-9:_-]*)[\t\n\f\r ]*>/i);
   if (!m) { unsafe = true; break; }
   const name = asciiFold(m[1]);
   const at = stack.findLastIndex(f => f.name === name);
   if (at >= 0) for (const popped of stack.splice(at).reverse()) if (popped.row) endRow(popped.row);
   idx = lt + 2 + m[0].length; continue;
  }
  const tag = tagAt(html, lt + 1);
  if (!tag) { unsafe = true; break; }
  idx = tag.end;
  if (rawTags.has(tag.name)) {
   if (!tag.closed) {
    const close = new RegExp('</' + tag.name + '[\t\n\f\r ]*>', 'i');
    const foundClose = close.exec(text.slice(idx));
    if (!foundClose) { unsafe = true; break; }
    idx += foundClose.index + foundClose[0].length;
   }
   continue;
  }
  const parent = stack.at(-1);
  if (tag.name === 'tr') {
   const at = closestRow();
   if (at >= 0) for (const popped of stack.splice(at).reverse()) if (popped.row) endRow(popped.row);
  } else if (tag.name === 'td' || tag.name === 'th') {
   const at = closestRow();
   if (at >= 0) {
    const cellIdx = stack.findLastIndex((f, i) => i > at && f.cell !== undefined);
    if (cellIdx >= 0) stack.splice(cellIdx);
   }
  }
  const role = asciiFold(tag.attrs.get('role') || '');
  const hidden = Boolean(parent?.hidden || tag.attrs.has('hidden') || tag.attrs.get('aria-hidden') === 'true' ||
   tag.name === 'template' || tag.name === 'dialog' || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(tag.attrs.get('style') || ''));
  const foreign = Boolean(parent?.foreign || tag.name === 'svg' || tag.name === 'math');
  const frame: Frame = { name: tag.name, hidden, foreign };
  if (!hidden && !foreign) {
   if (tag.name === 'tr' || role === 'row') {
    frame.row = { whole: { text: '' }, cells: [], label: tag.attrs.get('aria-label') || '', detail: false, receiptHrefs: new Set(), detailRefs: new Set(), malformed: false };
   } else if (closestRow() >= 0 && (tag.name === 'td' || tag.name === 'th' || role === 'cell' || role === 'gridcell')) {
    const cell = { text: '' };
    stack[closestRow()].row!.cells.push(cell);
    frame.cell = cell;
   }
   const at = closestRow();
   if (at >= 0 && tag.name === 'a' && !tag.duplicate.has('href')) {
    const href = tag.attrs.get('href');
    if (href) {
     try {
      const u = new URL(decode(href), origin);
      if (u.origin === origin && !u.search && !u.hash && u.pathname.startsWith(detailsPrefix)) {
       const candidate = u.pathname.slice(detailsPrefix.length);
       if (refRe.test(candidate)) stack[at].row!.detailRefs.add(candidate);
      }
     } catch {}
    }
   }
  }
  if (!voidTags.has(tag.name) && !(tag.closed && foreign)) stack.push(frame);
 }
 for (const f of stack) if (f.row) endRow(f.row);
 if (unsafe) return { outcome: 'malformed_markup', references: [] };
 const references = [...matchedRefs].sort();
 if (references.length === 1) return { outcome: 'found', references };
 if (references.length > 1) return { outcome: 'ambiguous', references };
 return { outcome: 'not_found', references: [] };
}
