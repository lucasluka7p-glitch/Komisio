import { createHmac, timingSafeEqual } from 'node:crypto';

export const DEPOSIT_VALID_MS = 14 * 86400_000;
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const tokenPattern = /^([a-zA-Z0-9_-]{1,80})\.(\d{13})\.([a-f0-9]{64})$/;

function sign(id: string, expires: number, secret: string) {
  return createHmac('sha256', secret).update(`komisio:whatsapp-deposit:v1:${id}:${expires}`).digest('hex');
}
export function depositToken(id: string, createdAt: Date, secret = process.env.SESSION_SECRET || '') {
  if (!idPattern.test(id) || secret.length < 32) return null;
  const expires = createdAt.getTime() + DEPOSIT_VALID_MS;
  if (!Number.isSafeInteger(expires)) return null;
  return `${id}.${expires}.${sign(id, expires, secret)}`;
}
export function verifyDepositToken(token: string, now = Date.now(), secret = process.env.SESSION_SECRET || '') {
  const match = tokenPattern.exec(token);
  if (!match || secret.length < 32) return null;
  const [, id, rawExpiry, signature] = match;
  const expires = Number(rawExpiry);
  if (expires <= now || expires > now + DEPOSIT_VALID_MS + 60_000) return null;
  return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(id, expires, secret), 'hex')) ? id : null;
}
const accessPattern = /^([a-zA-Z0-9_-]{1,80})\.dossier1\.([a-f0-9]{64})$/;
function signDossierAccess(id:string, secret:string) {
  return createHmac('sha256', secret).update(`komisio:whatsapp-dossier:v1:${id}`).digest('hex');
}
export function dossierAccessToken(id:string, secret=process.env.SESSION_SECRET||'') {
  if (!idPattern.test(id) || secret.length<32) return null;
  return `${id}.dossier1.${signDossierAccess(id,secret)}`;
}
export function verifyDossierAccessToken(token:string, secret=process.env.SESSION_SECRET||'') {
  const match=accessPattern.exec(token);
  if (!match || secret.length<32) return null;
  const [,id,signature]=match;
  return timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(signDossierAccess(id,secret),'hex'))?id:null;
}
export function depositLink(draft: {id:string;status:string;serviceId:string;createdAt:Date}) {
  if (draft.serviceId !== 'carte-grise' || draft.status !== 'OPEN') return '';
  const token = dossierAccessToken(draft.id);
  if (!token) return '';
  try {
    const u = new URL('/dossier-whatsapp/'+encodeURIComponent(draft.id), process.env.APP_URL);
    if (u.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && u.hostname === '127.0.0.1')) return '';
    u.hash = token;
    return '\nDéposer les pièces, corriger ou suivre ce dossier (sans compte) :\n' + u.toString();
  } catch { return ''; }
}
