import { randomBytes } from 'node:crypto';
import { HttpError, sameOrigin } from '@/lib/server/http';
import { boundedFormData, MAX_FILE_BYTES } from '@/lib/server/storage';
import { assertDepositOpen, queueWebDeposit } from '@/lib/server/whatsapp-deposit';
import { DEPOSIT_VALID_MS, verifyDepositToken, verifyDossierAccessToken } from '@/lib/server/whatsapp-deposit-token';
import { db } from '@/lib/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'};
export function GET() {
  const nonce = randomBytes(18).toString('base64');
  return new Response(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Déposer mes pièces | Komisio</title>
  <style nonce="${nonce}">*{box-sizing:border-box}body{margin:0;background:#eff4fa;color:#142442;font:16px/1.5 system-ui,sans-serif;padding:32px 16px}main{max-width:535px;margin:6vh auto;background:white;border-radius:20px;padding:clamp(22px,6vw,42px);box-shadow:0 10px 40px #223a651c}small{font-weight:750;color:#174399}h1{font-size:clamp(27px,6vw,39px);line-height:1.13;margin:14px 0}label{display:block;font-weight:650;margin:24px 0 8px}input{width:100%;border:1px solid #9aacc8;padding:14px;border-radius:10px;font:inherit}button{margin-top:16px;width:100%;font:inherit;font-weight:700;color:white;background:#2357d8;border:0;border-radius:10px;padding:14px}a{color:#174399;font-weight:700}aside{margin-top:24px;padding-top:20px;border-top:1px solid #d5deeb}button:disabled{opacity:.55}[role=status]{min-height:1.5em}</style></head>
  <body><main><small>KOMISIO · DÉPÔT DE PIÈCES</small><h1>Déposer mes pièces</h1><p>Ajoutez vos pièces ici ou dans WhatsApp : elles rejoignent le même dossier. Ce lien permet le dépôt pendant 14 jours, tant que le dossier est ouvert.</p><form id="depot"><label for="pieces">Photos ou PDF, 10 Mo maximum par fichier</label><input id="pieces" type="file" accept="image/jpeg,image/png,application/pdf" multiple required><button disabled type="submit">Envoyer les pièces</button></form><p id="statut" role="status" aria-live="polite"></p><aside><small>FORMULAIRE ET SUIVI</small><p>Vérifiez le formulaire et consultez la réponse, même après l’envoi.</p><a id="follow" hidden>Ouvrir mon formulaire ou suivre le dossier →</a></aside><noscript>Activez JavaScript pour envoyer des fichiers.</noscript></main>
  <script nonce="${nonce}">
  const token=location.hash.slice(1),form=document.querySelector('form'),input=document.querySelector('input'),button=document.querySelector('button'),status=document.querySelector('#statut');
  const match=token.match(/^([a-zA-Z0-9_-]{1,80})\\.(\\d{13}|dossier1)\\.[a-f0-9]{64}$/), follow=document.querySelector('#follow');
  if(!match){status.textContent='Ouvrez le lien complet reçu dans WhatsApp.';}else{
    const fullAccess=match[2]==='dossier1';
    follow.href='/dossier-whatsapp/'+encodeURIComponent(match[1])+(fullAccess?'#'+token:'');follow.hidden=false;
    if(fullAccess){location.replace(follow.href);}
    if(!fullAccess)follow.previousElementSibling.textContent='Ce lien de dépôt a été créé avant l’accès sans compte. Connectez-vous pour ouvrir le suivi.';
    if(!fullAccess&&Number(match[2])<=Date.now()){status.textContent='Le dépôt de ce lien est expiré. Le suivi reste accessible au revendeur.';}else{button.disabled=false;}
  }
  form.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;input.disabled=true;const files=Array.from(input.files);let sent=0,dup=0,remaining=[];
  for(const file of files){try{if(file.size>10485760)throw Error('10 Mo maximum par pièce.');const data=new FormData();data.append('file',file);status.textContent='Envoi '+(sent+dup+remaining.length+1)+' sur '+files.length+'…';
  const res=await fetch(location.pathname,{method:'POST',headers:{Authorization:'Bearer '+token},body:data,credentials:'omit',cache:'no-store'});const reply=await res.json();if(!res.ok)throw Error(reply.error||'Envoi impossible.');if(reply.duplicate)dup++;else sent++;
  }catch(error){remaining.push(error.message||'Envoi impossible.');}}
  status.textContent=(sent?sent+' pièce(s) reçue(s), lecture en cours. ':'')+(dup?dup+' déjà reçue(s), sans doublon. ':'')+(remaining.length?remaining.length+' non envoyée(s) : '+remaining[0]:'');input.value='';input.disabled=false;button.disabled=false;});</script></body></html>`,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`}});
}
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const raw = request.headers.get('authorization') || '';
    const token = raw.startsWith('Bearer ') ? raw.slice(7) : '';
    const fullId=verifyDossierAccessToken(token);
    const id=fullId||verifyDepositToken(token);
    if (!id) throw new HttpError(404, 'Lien expiré ou dossier fermé.');
    if(fullId){
      const draft=await db.whatsAppDraft.findUnique({where:{id},select:{createdAt:true}});
      if(!draft||draft.createdAt.getTime()+DEPOSIT_VALID_MS<=Date.now()) throw new HttpError(404,'Dépôt expiré. Le suivi reste accessible.');
    }
    await assertDepositOpen(id);
    const form = await boundedFormData(request);
    const entries = Array.from(form.entries()), file = form.get('file');
    if(entries.length!==1 || !(file instanceof File) || !file.size) throw new HttpError(400, 'Sélectionnez un fichier.');
    if (file.size > MAX_FILE_BYTES) throw new HttpError(413, 'Taille maximale : 10 Mo par pièce.');
    const added = await queueWebDeposit(id, new Uint8Array(await file.arrayBuffer()), file.name);
    return Response.json({duplicate:!added}, {status:added?202:200,headers});
  } catch(error) {
    if (error instanceof HttpError) return Response.json({error:error.message}, {status:error.status,headers});
    console.error('WhatsApp deposit queue unavailable');
    return Response.json({error:'Envoi indisponible. Réessayez dans un instant.'}, {status:503,headers});
  }
}
