/** Contract observed in the supplier's job and receipt views, 22 November 2026. */
export const providerStatusLabels:Record<string,string>={QUEUED:'En file',ASSIGNED:'Attribué',RUNNING:'En cours',PAUSED:'En attente',COMPLETED:'Terminé',FAILED:'Échec',NEEDS_MANUAL:'À vérifier',CANCELLED:'Annulé',PENDING:'En vérification',REFUSED:'Refusé'};
export function providerFileId(value:unknown):value is string{return typeof value==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(value)&&!Object.hasOwn(Object.prototype,value)&&value!=='prototype';}
export function providerSnapshot(body:Record<string,unknown>){
 const status=typeof body.status==='string'&&Object.hasOwn(providerStatusLabels,body.status)?body.status:null;
 const clean=(v:unknown)=>typeof v==='string'?v.replace(/https?:\/\/\S+/g,'[lien fournisseur]').replace(/[\p{Cf}\u0000-\u001f\u007f]/gu,' ').replace(/\s+/g,' ').trim().slice(0,1200):'';
 const raw=[...(Array.isArray(body.receiptIds)?body.receiptIds:[]),body.receiptId];
 const receipts=[...new Set(raw.filter(providerFileId))].slice(0,30);
 const amount=typeof body.amount==='number'?String(body.amount):typeof body.amount==='string'?body.amount:'';
 const match=/^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(amount.trim());
 const amountCents=match?Number(match[1])*100+Number((match[2]||'').padEnd(2,'0')):null;
 const shots=Array.isArray(body.shots)?body.shots.filter((s):s is {id:string;step:string}=>!!s&&typeof s==='object'&&providerFileId((s as Record<string,unknown>).id)&&typeof (s as Record<string,unknown>).step==='string').slice(-100):[];
 const code=typeof body.lastError==='string'?/^([A-Z_]{3,80})\s*:/.exec(body.lastError)?.[1]:null;
 const specific=code?shots.filter(s=>s.step.toUpperCase().includes(code)):[];
 const errorShot=(specific.length?specific:shots).at(-1);
 return {status,receipts,shotId:errorShot?.id||null,error:clean(body.lastError)||null,demarcheType:typeof body.demarcheType==='string'?body.demarcheType:null,amountCents};
}
export function providerQueue(status:string,externalStatus:string|null,syncError?:string|null){
 if(status==='CANCELLED')return 'cancelled';
 if(syncError||status==='UNKNOWN'||['NEEDS_REVIEW','WAITING_BILLING','REJECTED'].includes(status))return 'review';
 if(externalStatus==='COMPLETED')return 'completed';
 if(externalStatus&&['FAILED','REFUSED','NEEDS_MANUAL','CANCELLED'].includes(externalStatus))return 'action';
 return status==='SUBMITTED'?'supplier':'ready';
}
