import {providerFileId} from './presidentsiv-status';

/** Only use a download anchor the authenticated supplier rendered for this exact form and job. */
export type PortalProbeReason = 'invalid_scope'|'transport_error'|'timeout'|'redirect'|'unauthorized'|'forbidden'|'not_found'|'http_other'|'non_html'|'body_too_large'|'empty_body'|'approval_text'|'anchor_not_matched'|'no_exact_anchor'|'too_many'|'matched';
type NoteReason=(reason:PortalProbeReason)=>void;
export function portalReceiptIds(html:string,origin:string,token:string,reference:string,note?:NoteReason):string[]{
 if(!/^[A-Za-z0-9_-]{20,160}$/.test(token)||!providerFileId(reference)){note?.('invalid_scope');return [];}
 const expected='/api/public/form-links/'+encodeURIComponent(token)+'/jobs/'+encodeURIComponent(reference)+'/receipts/';
 const markup=html.replace(/<!--[\s\S]*?-->|<(script|style|template|textarea)(?=[\s>])[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
 const ids=new Set<string>();let hasReceiptAnchor=false;
 for(const anchor of markup.matchAll(/<a(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)){
  // Tokenize whole attributes, not substrings in e.g. data-href or an aria label.
  const attrs=[...anchor[0].slice(2,-1).matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g)];
  const hrefs=attrs.filter(m=>m[1].toLowerCase()==='href');
  if(hrefs.length!==1)continue;
  const href=hrefs[0][2]??hrefs[0][3]??hrefs[0][4]??'';
  if(!href.startsWith('/api/')&&!href.startsWith(origin+'/api/'))continue;
  let url:URL;try{url=new URL(href,origin);}catch{continue;}
  if(url.origin===origin&&url.pathname.startsWith('/api/public/form-links/')&&url.pathname.includes('/receipts/'))hasReceiptAnchor=true;
  if(url.origin!==origin||url.username||url.password||url.hash||url.search!=='?download=1'||!url.pathname.startsWith(expected))continue;
  const id=url.pathname.slice(expected.length);if(providerFileId(id))ids.add(id);
  if(ids.size>30){note?.('too_many');return [];}
 }
 // Hints only; never log source strings, payloads, headers, URLs or IDs.
 if(ids.size)note?.('matched');
 else if(hasReceiptAnchor)note?.('anchor_not_matched');
 else if(markup.includes('Votre demande attend une validation.')&&markup.includes('Vérifier à nouveau'))note?.('approval_text');
 else note?.('no_exact_anchor');
 return [...ids];
}

export function receiptPortalMode(mode:string|undefined,number:number){
 if(mode===undefined||mode==='on'||mode==='shadow')return mode??'on';
 const first=/^from:([1-9]\d*)$/.exec(mode);
 return first&&number>=Number(first[1])?'on':'off';
}

// Older orders predate automatic portal imports. An operator can request a
// bounded read for a single submission, pinned to its verified delivery route.
export function requestedPortalRead(mode:string|undefined, snapshot:unknown, submission:{
 id:string;externalReference:string|null;configVersion:number
},now=Date.now()){
 if(!mode||!/^from:[1-9]\d*$/.test(mode))return false;
 const form=snapshot as {resultBindingId?:string;resultGroup?:{groupId?:string;botId?:string};
  receiptRecovery?:{submissionId:string;reference:string;configVersion:number;bindingId:string;expiresAt:number}};
 const request=form?.receiptRecovery;
 return !!request&&!!form.resultGroup?.groupId&&!!form.resultGroup.botId&&!!form.resultBindingId&&
  request.bindingId===form.resultBindingId&&request.submissionId===submission.id&&
  !!submission.externalReference&&request.reference===submission.externalReference&&
  request.configVersion===submission.configVersion&&Number.isSafeInteger(request.expiresAt)&&
  request.expiresAt>now&&request.expiresAt<=now+3600000;
}
