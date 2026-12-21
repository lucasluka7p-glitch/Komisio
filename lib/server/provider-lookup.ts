import {Prisma} from '@prisma/client';
import {db,serializable} from './db';
import {PresidentSivClient,decryptPresidentSiv} from './presidentsiv-client';
/** Optional, read-only enrichment. A lookup failure never holds up a local dossier. */
export async function enrichWhatsAppVehicle(id:string){
 const draft=await db.whatsAppDraft.findUnique({where:{id}});if(!draft||draft.status!=='OPEN')return false;
 const fields=draft.fields as Record<string,string>,registration=(fields.registration||'').replace(/\s/g,'').toUpperCase();
 if(!/^[A-HJ-NP-TV-Z]{2}-?\d{3}-?[A-HJ-NP-TV-Z]{2}$/.test(registration)||fields.vin?.trim())return false;
 const state=(draft.ocrState||{}) as Record<string,Prisma.JsonValue>,previous=state.providerLookup as {plate?:string;checkedAt?:number;status?:string}|undefined;
 if(previous?.plate===registration&&previous.checkedAt&&Date.now()-previous.checkedAt<(previous.status==='found'?86400000:120000))return false;
 const [connection,workflow]=await Promise.all([db.presidentSivConnection.findUnique({where:{id:'platform'}}),db.workflowSettings.findUnique({where:{id:'platform'}})]);
 if(!connection?.enabled||connection.status!=='CONNECTED'||workflow?.processingDestination!=='PRESIDENTSIV')return false;
 let facts:Record<string,string>={},status='unavailable';
 try{
  const api=new PresidentSivClient(decryptPresidentSiv(connection.tokenEncrypted,'token'),connection.cookiesEncrypted?decryptPresidentSiv(connection.cookiesEncrypted,'cookies'):undefined),r=await api.lookupVin(registration),value=r.body;
  if(r.status===200&&value.found===true&&typeof value.vin==='string'&&/^[A-HJ-NPR-Z0-9]{17}$/i.test(value.vin)){facts={vin:value.vin.toUpperCase()};for(const key of ['marque','modele'])if(typeof value[key]==='string'&&value[key].length<=100)facts[key]=value[key];status='found';}
  else if(r.status===404||r.status===200&&value.found===false)status='not_found';
 }catch{}
 return serializable(async tx=>{
  const changed=await tx.whatsAppDraft.updateMany({where:{id,status:'OPEN',version:draft.version},data:{fields:{...fields,...facts},ocrState:{...state,providerLookup:{plate:registration,checkedAt:Date.now(),status,keys:Object.keys(facts)}},...(Object.keys(facts).length?{version:{increment:1},reviewedVersion:null,reviewSnapshot:Prisma.DbNull}:{})}});
  if(changed.count&&Object.keys(facts).length)await tx.auditLog.create({data:{actorId:draft.userId,action:'PROVIDER_VEHICLE_ENRICHED',targetId:id,details:{keys:Object.keys(facts),source:'PresidentSIV'}}});
  return !!changed.count&&!!Object.keys(facts).length;
 });
}
