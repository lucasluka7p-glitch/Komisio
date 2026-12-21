export type DetailShape=Readonly<{status:"insufficient"|"no_recognized_link"|"recognized_link"|"ambiguous_links";rawOnly:true;exactRef:boolean;downloadControl:boolean;exactReceiptRoute:boolean;uniqueReceiptRoute:boolean;jsonScriptTag:boolean}>;
type Frame={name:string;excluded:boolean;markerExcluded:boolean;interactive:boolean;href:string;route:string|null;detail:boolean};
export function inspectExactDetail(input:string,origin:string,form:string,job:string):DetailShape {
  /** @type {'insufficient'|'no_recognized_link'|'recognized_link'|'ambiguous_links'} */
  let status: DetailShape["status"] = "insufficient";
  let exactRef=false,downloadControl=false,jsonScriptTag=false;
  const no=():DetailShape=>({status:"insufficient",rawOnly:true,exactRef:false,downloadControl:false,exactReceiptRoute:false,uniqueReceiptRoute:false,jsonScriptTag:false});
  if(typeof input!=="string"||!input.trim().startsWith("<")||input.length>2_000_000||typeof origin!=="string"||!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(origin)||typeof form!=="string"||!(/^[A-Za-z0-9_-]{20,160}$/).test(form)||typeof job!=="string"||!(/^SIV24-[A-Za-z0-9_-]{1,100}$/).test(job))return no();
  const route=`/api/public/form-links/${form}/jobs/${job}/receipts/`,detail=`/f/${form}/saisies/${job}`;
  const refMatch=new RegExp(`(^|[^a-zA-Z0-9_-])${job}([^a-zA-Z0-9_-]|$)`);
  const control=/t[ée]l[ée]charger|accus[ée]/i;
  const voidTags=new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
  const rawTags=new Set(["script","style","title","textarea","xmp","iframe","noscript","noembed","noframes"]);
  const opaque=new Set(["svg","math","template","dialog","object"]);
  /** @type {Array<{name:string; excluded:boolean; markerExcluded:boolean; interactive:boolean; href:string; route:string|null; detail:boolean}>} */
  const stack:Frame[]=[];
  const observed=new Set<string>();
  const attr=/\s+([^\s=<'"/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
  const tag=/<\/?([A-Za-z][A-Za-z0-9:-]*)(?=\s|\/?>)/y;
  const close=/\s*\/?>/y;
  let i=0,steps=0;
  while(i<input.length) {
    if(++steps>180000||stack.length>250)return no();
    const prev=stack.at(-1),excluded=prev?.excluded??false, markerEx=prev?.markerExcluded??false;
    if(input[i]!=="<") {
      let j=input.indexOf("<",i);
      if(j<0)j=input.length;
      if(!excluded){const s=input.slice(i,j);if(refMatch.test(s))exactRef=true;if(control.test(s)&&stack.some(x=>x.interactive))downloadControl=true;}
      i=j;continue;
    }
    if(input.startsWith("<!--",i)){const j=input.indexOf("-->",i+4);if(j<0)return no();i=j+3;continue;}
    if(/^<!doctype\s+html\s*>/i.test(input.slice(i,i+32))){i+=input.slice(i,i+32).indexOf(">")+1;continue;}
    tag.lastIndex=i;
    const m=tag.exec(input);if(!m){if(input[i+1]==="!"||input[i+1]==="/"||input[i+1]==="?")return no();i++;continue;}
    let x=tag.lastIndex;const name=m[1].toLowerCase(),closing=m[0][1]==="/";
    const attrs=new Map<string,string>();let malformed=false;
    for(;;) {
      close.lastIndex=x;const z=close.exec(input);
      if(z){x=close.lastIndex;break;}
      if(attrs.size>=100)return no();
      attr.lastIndex=x;const a=attr.exec(input);if(!a)return no();x=attr.lastIndex;
      const k=a[1].toLowerCase();if(attrs.has(k))malformed=true;attrs.set(k,a[2]??a[3]??a[4]??"");
    }
    i=x;
    if(closing) {
      if(attrs.size)return no();
      let n=stack.findLastIndex(y=>y.name===name);
      if(n<0)continue;
      if(stack.slice(n+1).some(y=>opaque.has(y.name)||y.name==="a"))return no();
      const f=stack[n];stack.length=n;
      if(!f.excluded&&f.name==="a"){
        if(f.detail)exactRef=true;
        if(f.route){observed.add(f.route);exactRef=true;downloadControl=true;}
      }
      continue;
    }
    const hide=attrs.has("hidden")||attrs.has("inert")||(!attrs.has("open")&&name==="details")||(attrs.get("aria-hidden")??"").trim().toLowerCase()==="true"||/(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.get("style")??"");
    if(name==="base"&&!markerEx&&attrs.has("href"))return no();
    if(name==="plaintext"&&!markerEx)return no();
    if(rawTags.has(name)){
      const term=new RegExp(`</${name}\\s*>`,"ig");term.lastIndex=i;const end=term.exec(input);if(!end)return no();
      if(name==="script"&&!markerEx&&!malformed&&!hide&&attrs.get("type")==="application/json")jsonScriptTag=true;
      i=term.lastIndex;continue;
    }
    const ban=excluded||hide||malformed||opaque.has(name)||name==="head";
    const markerBan=markerEx||hide||malformed||opaque.has(name);
    const interactive=!ban&&(name==="button"||name==="a"||attrs.get("role")==="button");
    if(interactive&&(control.test(attrs.get("title")??"")||control.test(attrs.get("aria-label")??"")))downloadControl=true;
    const href=name==="a"&&!ban?(attrs.get("href")??""):"";
    const lex=href.startsWith(origin+"/")?href.slice(origin.length):href;
    const exact=lex.length<1000&&lex.startsWith(route)&&/^[A-Za-z0-9_-]{1,120}\?download=1$/.test(lex.slice(route.length));
    if(!voidTags.has(name))stack.push({name,excluded:ban,markerExcluded:markerBan,interactive,href,route:exact?lex:null,detail:lex===detail});
  }
  if(stack.length>250||stack.some(x=>x.name==="a"||opaque.has(x.name)))return no();
  status=observed.size>1?"ambiguous_links":observed.size===1?"recognized_link":"no_recognized_link";
  return {status,rawOnly:true,exactRef,downloadControl,exactReceiptRoute:observed.size>0,uniqueReceiptRoute:observed.size===1,jsonScriptTag};
}

type DetailShapeArm=Readonly<{armed:true;order:64;ref:string;configVersion:number;submissionVersion:number;expiresAt:number}>;
export function parseDetailShapeArm(raw:string|undefined,now:number):DetailShapeArm|null {
 if(!raw||raw.length>384||!Number.isSafeInteger(now))return null;
 try{
  const x:unknown=JSON.parse(raw);
  if(!x||typeof x!=='object'||Array.isArray(x))return null;
  const r=x as Record<string,unknown>;
  const keys=['armed','order','ref','configVersion','submissionVersion','expiresAt'];
  if(Object.keys(r).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(r,k)))return null;
  const boundedInt=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
  if(r.armed!==true||r.order!==64||typeof r.ref!=='string'||!/^SIV24-[A-Za-z0-9_-]{1,100}$/.test(r.ref)||
     !boundedInt(r.configVersion,1,2_147_483_647)||!boundedInt(r.submissionVersion,0,2_147_483_647)||
     !boundedInt(r.expiresAt,now+1,now+15*60*1000))return null;
  return r as DetailShapeArm;
 }catch{return null;}
}
