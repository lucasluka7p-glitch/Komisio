import { createHmac,timingSafeEqual } from 'node:crypto';
import { HttpError } from './http';
export function supplierFileToken(id:string,expires:number){
 const key=process.env.SESSION_SECRET||'';if(key.length<32)throw new HttpError(503,'Téléchargement indisponible.');
 return createHmac('sha256',key).update(`supplier-file:${id}:${expires}`).digest('hex');
}
export function verifySupplierFileToken(id:string,token:string,now=Date.now()){
 const match=token.match(/^(\d{10,13})\.([a-f0-9]{64})$/);if(!match)return false;
 const expires=Number(match[1]);if(expires<=now||expires>now+7*86400000+60000)return false;
 return timingSafeEqual(Buffer.from(match[2],'hex'),Buffer.from(supplierFileToken(id,expires),'hex'));
}
export function supplierDownloadUrl(id:string){
 const expires=Date.now()+7*86400000,base=new URL(process.env.APP_URL||'');
 const url=new URL('/api/supplier-files/'+encodeURIComponent(id),base);url.searchParams.set('token',`${expires}.${supplierFileToken(id,expires)}`);return url.toString();
}
