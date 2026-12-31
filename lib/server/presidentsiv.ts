import {getCachedWorkflowSettings,getCachedPresidentSivConnectionMeta,invalidateWorkflowSettingsCache,invalidatePresidentSivConnectionCache} from './platform-cache';
import {notifyPresidentSivWork} from './presidentsiv-wake';
import {resolveStrictSiretFields,sirenResolutionMessage,blockingSourceSirenFailures,resolvedSirenUpdateWhere,persistResolvedSirenFields} from './siren-resolution';
import {recordSignal} from './operations-signals';
import {accountingCustomerRequiredAlert,assessCachedProviderBilling,assessLiveProviderBilling,selectProviderBilling,rejectedBeforeCreation} from '../provider-billing';
import {compareResubmissionIdentity,extractSubmissionIdentity,identicalResubmissionMessage,registrationOcrGuard} from '../siv24-guardrails';
import {feedbackState,isProviderFailure} from '../provider-feedback';
import {fileMime} from './storage';
import {unconfirmedProviderResponse} from '../provider-transmission';
import {accountingCustomerRequiredNote,billingTransmissionNote,publishUnconfirmedTransmission} from './provider-transmission';
import {queueCustomerNotification} from './customer-notifications';
import {providerCapability,providerContractVersion} from '../provider-catalog';
import {providerQueue,providerSnapshot} from '../presidentsiv-status';
import {prepareWhatsAppProvider,mergeProviderSources} from './whatsapp-provider';
import { randomUUID } from 'node:crypto';
import type { Prisma,PresidentSivConnection,PresidentSivSubmission } from '@prisma/client';
import { db,serializable } from './db';
import {isErrorCauseClassifierEnabled} from '../order-error-cause';
import {buildFirstFailurePatch,classifyAndPersistOrderInTx} from './order-error-cause';
import { HttpError } from './http';
import { preparePresidentSiv,presidentSivOverrideKeys } from '../presidentsiv';
import { PresidentSivClient,decryptPresidentSiv,encryptPresidentSiv,presidentSivFormToken } from './presidentsiv-client';

const leaseTimeout=5*60000;
const connectionId='platform';
const orderSelection={formSnapshot:true,id:true,userId:true,number:true,serviceId:true,serviceName:true,customerName:true,fields:true,status:true,billingMode:true,paidAt:true} satisfies Prisma.OrderSelect;
type ProviderOrder=Prisma.OrderGetPayload<{select:typeof orderSelection}>;
function record(value:unknown):Record<string,string>{return value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).filter((entry):entry is [string,string]=>typeof entry[1]==='string')):{};}
function prepared(submission:PresidentSivSubmission,order:ProviderOrder){return preparePresidentSiv({...order,fields:submission.sourceFields},record(submission.overrides));}
function preparedData(value:ReturnType<typeof preparePresidentSiv>){return {demarcheType:value.demarcheType,clientName:value.clientName,payload:value.payload as Prisma.InputJsonObject,missing:value.missing,issues:value.issues};}
function hasLease(date:Date|null){return !!date&&date.getTime()>Date.now()-leaseTimeout;}
function client(connection:{tokenEncrypted:string;cookiesEncrypted:string|null}){return new PresidentSivClient(decryptPresidentSiv(connection.tokenEncrypted,'token'),connection.cookiesEncrypted?decryptPresidentSiv(connection.cookiesEncrypted,'cookies'):undefined);}
async function sourceFields(tx:Prisma.TransactionClient,order:ProviderOrder,documentIds:string[]){
 const files=documentIds.length?await tx.whatsAppFile.findMany({where:{documentId:{in:documentIds}},select:{extraction:true,fieldKey:true}}):[];
 return mergeProviderSources(record(order.fields),files);
}
export async function queuePresidentSivDossier(tx:Prisma.TransactionClient,orderId:string){
 const settings=await tx.workflowSettings.findUnique({where:{id:'platform'}});if(settings?.processingDestination!=='PRESIDENTSIV')return false;
 const connection=await tx.presidentSivConnection.findUnique({where:{id:connectionId}});if(!connection)return false;
 const previous=await tx.presidentSivSubmission.findUnique({where:{orderId_configVersion:{orderId,configVersion:connection.configVersion}}});if(previous){if(previous.status==='CANCELLED'&&!previous.attempts&&!previous.externalReference)await tx.presidentSivSubmission.update({where:{id:previous.id},data:{status:'NEEDS_REVIEW',error:'Reprise demandée. Vérifiez les informations avant de transmettre.',version:{increment:1}}});return true;}
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId},select:{...orderSelection,walletReservation:true,documents:{where:{kind:'ATTACHMENT'},select:{id:true},orderBy:{createdAt:'asc'}}}});
 if(!['PROCESSING','ACTION_REQUIRED'].includes(order.status)||(order.billingMode!=='DIRECT'&&!order.paidAt&&order.walletReservation?.status!=='RESERVED'))return false;
 const documentIds=order.documents.map(document=>document.id),fields=await sourceFields(tx,order,documentIds);
 const intake=await tx.whatsAppDraft.findUnique({where:{number:order.number}});const checked=intake?.serviceId===order.serviceId&&intake.userId===order.userId?await prepareWhatsAppProvider(tx,intake):null;const overrides=checked?.resolvedOverrides||record((order.formSnapshot as {siteAnswers?:unknown}|null)?.siteAnswers);
 const value=preparePresidentSiv({...order,fields},overrides);
 const linkedFiles=documentIds.length?await tx.whatsAppFile.findMany({where:{documentId:{in:documentIds}},select:{fieldKey:true,detectedKeys:true,ocrStatus:true,extraction:true}}):[];
 const ocrConfirmed=Boolean(intake&&typeof intake.version==='number'&&(intake.ocrState as {ocrManualConfirmedVersion?:number}|null)?.ocrManualConfirmedVersion===intake.version);
 const ocrGuard=registrationOcrGuard(linkedFiles,ocrConfirmed);
 const candidateIdentity=extractSubmissionIdentity({payload:value.payload,sourceFields:fields,overrides});
 let duplicateError:string|null=null;
 if(candidateIdentity.plate||candidateIdentity.vin){
  const priorRefused=await tx.presidentSivSubmission.findMany({
   where:{orderId:{not:orderId},externalStatus:{in:['REFUSED','FAILED']},order:{userId:order.userId,serviceId:order.serviceId}},
   orderBy:{createdAt:'desc'},take:50,
   select:{payload:true,sourceFields:true,overrides:true,order:{select:{number:true}}},
  });
  for(const prev of priorRefused){
   const cmp=compareResubmissionIdentity(candidateIdentity,extractSubmissionIdentity(prev));
   if(cmp.identical){duplicateError=identicalResubmissionMessage(prev.order.number,cmp.matched);break;}
  }
 }
 const billingCheck=assessCachedProviderBilling(connection);
 const exported=await tx.supplierMessage.findFirst({where:{status:{in:['SENT','SENDING','UNKNOWN']},dispatch:{orderId}}});
 const priorProvider=await tx.presidentSivSubmission.findFirst({where:{orderId,OR:[{attempts:{gt:0}},{externalReference:{not:null}}]}});
 const reviewError=exported?'Ce dossier a déjà été transmis sur WhatsApp. Vérifiez le traitement avant tout transfert.':priorProvider?'Ce dossier possède déjà une transmission fournisseur. Vérifiez sa référence.':duplicateError||(ocrGuard.blocked?ocrGuard.message:null)||value.manualReview||value.unsupportedReason||null;
 const needsReview=Boolean(reviewError||value.missing.length||value.issues.length);
 const initialStatus=needsReview?'NEEDS_REVIEW':!billingCheck.ready?'WAITING_BILLING':'PENDING';
 const initialError=needsReview?reviewError:!billingCheck.ready?billingCheck.message:null;
 await tx.presidentSivSubmission.create({data:{reference:`presidentsiv:${orderId}:config:${connection.configVersion}`,orderId,configVersion:connection.configVersion,sourceFields:fields,overrides,documentIds,...preparedData(value),status:initialStatus,error:initialError},select:{id:true}});
 notifyPresidentSivWork();
 return true;
}
export async function queuePresidentSivSupplement(tx:Prisma.TransactionClient,orderId:string,documentId?:string,note?:{id:string;text:string}){
 const submission=await tx.presidentSivSubmission.findFirst({where:{orderId,status:{not:'CANCELLED'}},orderBy:{createdAt:'desc'}});if(!submission)return;
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId},select:orderSelection});
 if(documentId){const document=await tx.document.findFirst({where:{id:documentId,orderId,kind:'ATTACHMENT'},select:{id:true}});if(!document)return;}
 const attempted=submission.attempts>0||!!submission.externalReference;
 const ids=Array.isArray(submission.documentIds)?submission.documentIds.filter((id):id is string=>typeof id==='string'):[];if(documentId&&!ids.includes(documentId))ids.push(documentId);
 const fields=attempted?submission.sourceFields:await sourceFields(tx,order,ids);
 const value=preparePresidentSiv({...order,fields},record(submission.overrides));
 await tx.presidentSivSubmission.update({where:{id:submission.id},data:{sourceFields:fields as Prisma.InputJsonObject,documentIds:ids,...(!attempted?preparedData(value):{}),status:submission.status==='SUBMITTING'||submission.status==='UNKNOWN'?submission.status:'NEEDS_REVIEW',reviewRequired:attempted,version:{increment:1},error:attempted?'Un complément a été reçu après la transmission. Vérifiez-le sur le site fournisseur ; aucun nouvel envoi automatique.':note?'Un message complémentaire a été reçu. Vérifiez le dossier avant son envoi.':'Une pièce complémentaire a été reçue. Vérifiez les informations avant son envoi.'}});
}
export async function queuePresidentSivCancellation(tx:Prisma.TransactionClient,orderId:string){
 const rows=await tx.presidentSivSubmission.findMany({where:{orderId,status:{not:'CANCELLED'}}});
 for(const row of rows)await tx.presidentSivSubmission.update({where:{id:row.id},data:{status:row.status==='SUBMITTING'||row.status==='UNKNOWN'?row.status:row.attempts||row.externalReference?'NEEDS_REVIEW':'CANCELLED',reviewRequired:!!(row.attempts||row.externalReference),version:{increment:1},error:row.attempts||row.externalReference?'Dossier annulé dans Komisio. Prévenez le fournisseur : aucune annulation distante automatique.':'Dossier annulé avant sa transmission.'}});
}
type ConnectionResult={status:'CONNECTED'|'WAITING_AUTH'|'BLOCKED'|'DISCONNECTED';lastError:string|null};
async function verifyConnection(api:PresidentSivClient,windowId:string):Promise<ConnectionResult>{
 const result=await api.checkStatus();if(result.status===429)return {status:'DISCONNECTED',lastError:'Le fournisseur limite les connexions. Patientez avant de vérifier à nouveau.'};
 if(result.status!==200)return {status:'DISCONNECTED',lastError:'Le fournisseur ne confirme pas la connexion. Réessayez ultérieurement.'};
 const status=result.body.status;
 if(status==='pending')return {status:'WAITING_AUTH',lastError:'Connexion en attente de validation sur le site fournisseur.'};
 if(status==='refused'||status==='blocked')return {status:'BLOCKED',lastError:'La connexion a été refusée ou bloquée par le fournisseur.'};
 if(status==='claimable')return {status:'DISCONNECTED',lastError:'Aucune session approuvée. Utilisez Connecter puis vérifiez la demande sur le site fournisseur.'};
 if(status!=='active')return {status:'DISCONNECTED',lastError:'État de connexion fournisseur non reconnu. Vérifiez votre accès.'};
 const presence=await api.presence(windowId);
 if(presence.status>=200&&presence.status<300)return {status:'CONNECTED',lastError:null};
 if(presence.status===409&&presence.body.code==='WINDOW_CONFLICT')return {status:'BLOCKED',lastError:'Une autre fenêtre utilise cette session. Fermez les fenêtres fournisseur en double puis reconnectez normalement.'};
 const code=typeof presence.body.code==='string'&&/^[A-Z_]{1,50}$/.test(presence.body.code)?' · '+presence.body.code:'';
 return {status:'DISCONNECTED',lastError:`Contrôle de session fournisseur refusé (HTTP ${presence.status}${code}). Reconnectez normalement le fournisseur.`};
}
async function takeConnection(expectedVersion?:number){
 return serializable(async tx=>{
  const connection=await tx.presidentSivConnection.findUnique({where:{id:connectionId}});if(!connection)throw new HttpError(409,'Configurez d’abord le lien fournisseur.');
  if(expectedVersion!==undefined&&connection.version!==expectedVersion)throw new HttpError(409,'Les réglages fournisseur ont changé. Actualisez la page.');
  if(hasLease(connection.sendingAt))throw new HttpError(409,'Une opération fournisseur est en cours. Patientez quelques instants.');
  const lockedAt=new Date();await tx.presidentSivConnection.update({where:{id:connectionId},data:{sendingAt:lockedAt}});return {connection,lockedAt};
 });
}
export async function refreshPresidentSivConnection(expectedVersion?:number,claim=false){
 const {connection,lockedAt}=await takeConnection(expectedVersion);let api:PresidentSivClient|undefined,result:ConnectionResult={status:'DISCONNECTED',lastError:'Le fournisseur est momentanément inaccessible.'};
 try{api=client(connection);if(claim&&connection.status!=='CONNECTED')await api.claimSession();result=await verifyConnection(api,connection.windowId);}catch{}
 finally{await db.presidentSivConnection.updateMany({where:{id:connectionId,sendingAt:lockedAt,configVersion:connection.configVersion},data:{...result,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{}),checkedAt:new Date(),sendingAt:null,version:{increment:1}}});invalidatePresidentSivConnectionCache();}
 return db.presidentSivConnection.findUniqueOrThrow({where:{id:connectionId}});
}
export async function presidentSivAdminState(orderId?:string){
 const [connection,workflow,submissions,services]=await Promise.all([db.presidentSivConnection.findUnique({where:{id:connectionId}}),db.workflowSettings.findUnique({where:{id:'platform'}}),db.presidentSivSubmission.findMany({where:orderId?{orderId}:undefined,take:200,orderBy:{createdAt:'desc'},include:{order:{select:{...orderSelection,documents:{where:{kind:'ATTACHMENT'},select:{id:true,fileName:true,mimeType:true},orderBy:{createdAt:'asc'}}}}}}),db.service.findMany({where:{active:true},select:{id:true,name:true},orderBy:{name:'asc'}})]);
 const files=await db.whatsAppFile.findMany({where:{documentId:{in:submissions.flatMap(s=>s.order.documents.map(d=>d.id))}},select:{documentId:true,extraction:true}});
 return {settings:{version:connection?.version||0,configured:!!connection,enabled:!!connection?.enabled,status:connection?.status||'NOT_CONFIGURED',lastError:connection?.lastError||null,accountingCustomerId:connection?.accountingCustomerId||null,accountingCustomerName:connection?.accountingCustomerName||null,billingCustomers:connection?.billingCustomers||[],billingEnabled:!!connection?.billingEnabled,destination:workflow?.processingDestination||'WHATSAPP_GROUP',directProcessing:!!workflow?.directProcessing},contractVersion:providerContractVersion,services:services.map(s=>({...s,...providerCapability(s.id,s.name)})),limited:submissions.length===200,submissions:submissions.map(row=>({id:row.id,version:row.version,status:row.status,reviewRequired:row.reviewRequired,feedbackDocumentId:feedbackState(row.feedbackState).documentId||null,queue:providerQueue(row.status,row.externalStatus,row.syncError),externalReference:row.externalReference,externalStatus:row.externalStatus,externalError:row.externalError,responseHttpStatus:row.responseHttpStatus,responseCode:row.responseCode,error:row.error,syncError:row.syncError,lastSyncedAt:row.lastSyncedAt,supplierAmountCents:row.supplierAmountCents,receiptCount:Object.keys(record(row.importedReceipts)).length,documents:row.order.documents.map(d=>({id:d.id,name:d.fileName,type:d.mimeType})),order:{id:row.orderId,number:row.order.number,serviceName:row.order.serviceName,customerName:row.order.customerName,registration:record(row.order.fields).registration||''},prepared:(()=>{
 const value=prepared(row,row.order),manual=record(row.overrides),source=record(row.sourceFields);
 return {fields:value.fields.map(f=>{
  const canonical=({immatriculation:'registration',numeroFormule:'formulaNumber',ancienNom:'holderIdentity',nomNaissance:'buyerLastName',prenoms:'buyerFirstName',dateNaissance:'buyerBirthDate',lieuNaissanceCommune:'buyerBirthPlace'} as Record<string,string>)[f.key]||f.key;
  const evidence=files.filter(file=>row.order.documents.some(d=>d.id===file.documentId)&&!!file.extraction&&typeof file.extraction==='object'&&!Array.isArray(file.extraction)).find(file=>{const x=file.extraction as {fields?:Record<string,string>;providerFields?:Record<string,string>};return [x.fields?.[canonical],x.providerFields?.[canonical],x.providerFields?.[f.key]].some(v=>v&&v.toUpperCase()===f.value.toUpperCase());});
  return {...f,source:!f.value?'À compléter':Object.hasOwn(manual,f.key)?'Correction enregistrée':evidence?'Document':source[canonical]||source[f.key]?'Information du dossier':'Déduit des informations du dossier',documentId:evidence?.documentId||null};
 }),missing:value.missing,issues:value.issues,...(value.unsupportedReason?{unsupportedReason:value.unsupportedReason}:{})};
 })()}))};
}
export async function configurePresidentSiv(formUrl:string,expectedVersion:number,actorId:string){
 const token=presidentSivFormToken(formUrl),encrypted=encryptPresidentSiv(token,'token');
 await serializable(async tx=>{
  const current=await tx.presidentSivConnection.findUnique({where:{id:connectionId}});
  if((current?.version||0)!==expectedVersion)throw new HttpError(409,'Les réglages ont changé. Actualisez la page.');
  if(current&&(current.enabled||hasLease(current.sendingAt)))throw new HttpError(409,'Suspendez les envois avant de modifier le lien fournisseur.');
  if(current)await tx.presidentSivSubmission.updateMany({where:{attempts:0,status:{in:['PENDING','WAITING_AUTH','NEEDS_REVIEW']}},data:{status:'CANCELLED',error:'Lien fournisseur modifié. Aucune transmission automatique vers la nouvelle destination.',version:{increment:1}}});
  await tx.presidentSivConnection.upsert({where:{id:connectionId},create:{id:connectionId,tokenEncrypted:encrypted,windowId:randomUUID(),version:1},update:{tokenEncrypted:encrypted,cookiesEncrypted:null,windowId:randomUUID(),enabled:false,status:'DISCONNECTED',lastError:null,configVersion:{increment:1},version:{increment:1},checkedAt:null}});
  await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_CONFIGURE',targetId:connectionId,details:{configured:true}}});
 });
}
export async function activatePresidentSiv(expectedVersion:number,actorId:string){
 const checked=await refreshPresidentSivConnection(expectedVersion);
 if(checked.status!=='CONNECTED')throw new HttpError(409,checked.lastError||'La connexion fournisseur doit être approuvée.');
 await serializable(async tx=>{
  const connection=await tx.presidentSivConnection.findUniqueOrThrow({where:{id:connectionId}}),workflow=await tx.workflowSettings.upsert({where:{id:'platform'},create:{id:'platform'},update:{}});
  if(connection.version!==checked.version||connection.status!=='CONNECTED')throw new HttpError(409,'La connexion a changé. Vérifiez-la à nouveau.');
  if(hasLease(workflow.sendingAt)||hasLease(connection.sendingAt))throw new HttpError(409,'Un envoi est en cours. Réessayez dans quelques instants.');
  await tx.supplierMessage.updateMany({where:{status:'PENDING'},data:{status:'CANCELLED',error:'Destination de traitement passée au site fournisseur. Aucun transfert rétroactif automatique.'}});
  await tx.workflowSettings.update({where:{id:'platform'},data:{processingDestination:'PRESIDENTSIV',sendingAt:null,version:{increment:1}}});
  await tx.presidentSivConnection.update({where:{id:connectionId},data:{enabled:true,version:{increment:1}}});
  await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_ACTIVATE',targetId:connectionId,details:{destination:'PRESIDENTSIV'}}});
 });
}
export async function pausePresidentSiv(expectedVersion:number,actorId:string){
 await serializable(async tx=>{const connection=await tx.presidentSivConnection.findUnique({where:{id:connectionId},select:{version:true}});if(!connection||connection.version!==expectedVersion)throw new HttpError(409,'Les réglages ont changé. Actualisez la page.');await tx.presidentSivConnection.update({where:{id:connectionId},data:{enabled:false,version:{increment:1}},select:{id:true}});await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_PAUSE',targetId:connectionId,details:{paused:true}}});});
 invalidatePresidentSivConnectionCache();
}
export async function savePresidentSivFields(submissionId:string,values:Record<string,string>,expectedVersion:number,actorId:string){
 {
  const resolved=await resolveStrictSiretFields(values);
  if(resolved.failures.length)throw new HttpError(400,sirenResolutionMessage('SIRET',resolved.failures[0].reason));
  if(resolved.changed.length)values={...values,...resolved.values};
 }
 await serializable(async tx=>{
  const row=await tx.presidentSivSubmission.findUnique({where:{id:submissionId},include:{order:{select:orderSelection}}});if(!row)throw new HttpError(404,'Transmission introuvable.');
  if(row.version!==expectedVersion)throw new HttpError(409,'Le dossier a changé. Actualisez la page.');
  if(row.attempts||row.externalReference||['SUBMITTING','UNKNOWN','SUBMITTED','CANCELLED'].includes(row.status))throw new HttpError(409,'Ce dossier a déjà fait l’objet d’un envoi. Vérifiez sa référence fournisseur.');
  const allowed=new Set(presidentSivOverrideKeys(row.order.serviceId));if(Object.keys(values).some(key=>!allowed.has(key)))throw new HttpError(400,'Champ fournisseur inconnu.');
  const overrides={...record(row.overrides),...values},value=preparePresidentSiv({...row.order,fields:row.sourceFields},overrides);
  const exported=await tx.supplierMessage.findFirst({where:{status:{in:['SENT','SENDING','UNKNOWN']},dispatch:{orderId:row.orderId}}});
  const priorProvider=await tx.presidentSivSubmission.findFirst({where:{orderId:row.orderId,id:{not:row.id},OR:[{attempts:{gt:0}},{externalReference:{not:null}}]}});
  await tx.presidentSivSubmission.update({where:{id:row.id},data:{overrides,...preparedData(value),reviewRequired:false,version:{increment:1},status:exported||priorProvider||value.manualReview||value.unsupportedReason||value.missing.length||value.issues.length?'NEEDS_REVIEW':'PENDING',error:exported?'Ce dossier a déjà été transmis sur WhatsApp. Vérifiez le traitement avant tout transfert.':priorProvider?'Ce dossier possède déjà une transmission fournisseur. Vérifiez sa référence.':value.manualReview||value.unsupportedReason||null}});
  await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_SAVE_FIELDS',targetId:row.id,details:{fields:Object.keys(values)}}});
 });
}
export async function dispatchPresidentSivExisting(orderNumber:number,requestKey:string,actorId:string){
 await serializable(async tx=>{const workflow=await tx.workflowSettings.findUnique({where:{id:'platform'}});if(workflow?.processingDestination!=='PRESIDENTSIV')throw new HttpError(409,'Activez d’abord le site fournisseur comme destination.');const order=await tx.order.findUnique({where:{number:orderNumber}});if(!order)throw new HttpError(404,'Dossier introuvable.');if(!await queuePresidentSivDossier(tx,order.id))throw new HttpError(409,'Le dossier doit être en traitement avant sa transmission.');await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_DISPATCH',targetId:order.id,details:{requestKey}}});});
}
/** Manual deposits have no Komisio order. Keep this path separate from delivery and billing. */
export async function readPresidentSivResult(reference:string,actorId:string,file?:{id:string;kind:'receipt'|'shot';configVersion:number}){
 const {connection,lockedAt}=await takeConnection();
 let api:PresidentSivClient|undefined;
 try{
  if(connection.status!=='CONNECTED')throw new HttpError(409,'Connectez le fournisseur avant la consultation.');
  if(file&&file.configVersion!==connection.configVersion)throw new HttpError(409,'Le lien fournisseur a changé. Relancez la recherche.');
  api=client(connection);
  const response=await api.lookup(reference);
  if(response.status===404)throw new HttpError(404,'Référence introuvable sur ce lien fournisseur.');
  if(response.status!==200)throw new HttpError(502,'Consultation impossible. Vérifiez la connexion au fournisseur.');
  const result=providerSnapshot(response.body);
  if(!result.status)throw new HttpError(502,'Statut fournisseur non reconnu.');
  const files=result.status==='COMPLETED'
   ?result.receipts.map(id=>({id,kind:'receipt' as const}))
   :isProviderFailure(result.status)&&result.shotId?[{id:result.shotId,kind:'shot' as const}]:[];
  // Recheck the live job on every download, including the file type and session generation.
  if(file&&!files.some(item=>item.id===file.id&&item.kind===file.kind))throw new HttpError(409,'Ce fichier ne figure plus dans le résultat. Relancez la recherche.');
  const bytes=file?await (file.kind==='shot'?api.shot(reference,file.id):api.receipt(reference,file.id)):null;
  const mime=bytes&&fileMime(bytes);
  if(file&&(!mime||!['image/png','image/jpeg',...(file.kind==='receipt'?['application/pdf']:[])].includes(mime)))throw new HttpError(502,'Format de fichier fournisseur non reconnu.');
  await db.auditLog.create({data:{actorId,action:file?'PRESIDENTSIV_RESULT_DOWNLOAD':'PRESIDENTSIV_RESULT_VIEW',targetId:reference,details:{status:result.status,kind:file?.kind||null}}});
  if(bytes&&mime&&file){
   const ext=mime==='application/pdf'?'pdf':mime==='image/png'?'png':'jpg';
   const index=files.findIndex(item=>item.id===file.id)+1;
   return new Response(new Uint8Array(bytes),{headers:{
    'Content-Type':mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
    'Content-Disposition':`attachment; filename="${reference}-${file.kind==='shot'?'erreur':'accuse'}-${index}.${ext}"`
   }});
  }
  return {reference,status:result.status,error:isProviderFailure(result.status)?result.error:null,files,configVersion:connection.configVersion};
 }finally{
  await db.presidentSivConnection.updateMany({where:{id:connectionId,sendingAt:lockedAt},data:{sendingAt:null,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{})}});
 }
}
export async function linkPresidentSivReference(submissionId:string,reference:string,actorId:string){
 const row=await db.presidentSivSubmission.findUnique({where:{id:submissionId}});if(!row||row.status!=='UNKNOWN')throw new HttpError(409,'Seul un envoi incertain peut être rapproché.');
 const {connection,lockedAt}=await takeConnection();let api:PresidentSivClient|undefined;
 try{
  if(row.configVersion!==connection.configVersion)throw new HttpError(409,'Ce dossier dépend d’un ancien lien fournisseur. Vérification manuelle requise.');
  api=client(connection);const response=await api.lookup(reference);
  if(response.status!==200||response.body.clientName!==row.clientName)throw new HttpError(409,'Le fournisseur ne confirme pas que cette référence appartient au dossier Komisio. Aucun nouvel envoi effectué.');
  await serializable(async tx=>{const current=await tx.presidentSivSubmission.findUniqueOrThrow({where:{id:row.id}});if(current.status!=='UNKNOWN'||current.version!==row.version)throw new HttpError(409,'Le dossier a changé. Actualisez-le.');await tx.presidentSivSubmission.update({where:{id:row.id},data:{status:current.reviewRequired?'NEEDS_REVIEW':'SUBMITTED',externalReference:reference,externalStatus:typeof response.body.status==='string'?response.body.status.slice(0,80):null,error:current.reviewRequired?current.error:null,submittedAt:new Date(),version:{increment:1}}});await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_LINK_REFERENCE',targetId:row.id,details:{reference}}});});
 }finally{await db.presidentSivConnection.updateMany({where:{id:connectionId,sendingAt:lockedAt},data:{sendingAt:null,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{}),version:{increment:1}}});}
}
/** Reconcile an UNKNOWN submission (missing externalReference) against SIV24 before any retry. */
export async function reconcileUnknownPresidentSivSubmission(submissionId:string,actorId:string,allowRequeueIfAbsent=false){
 const row=await db.presidentSivSubmission.findUnique({where:{id:submissionId},include:{order:{select:{number:true}}}});
 if(!row||row.status!=='UNKNOWN'||row.externalReference)throw new HttpError(409,'Seul un envoi incertain (UNKNOWN) sans référence fournisseur peut être rapproché.');
 const {connection,lockedAt}=await takeConnection();let api:PresidentSivClient|undefined;
 try{
  if(row.configVersion!==connection.configVersion)throw new HttpError(409,'Ce dossier dépend d’un ancien lien fournisseur. Vérification manuelle requise.');
  api=client(connection);
  const scan=await api.findSubmissionReferences(row.order.number);
  if(scan.outcome==='unavailable'){
   return {outcome:'unavailable' as const,references:[] as string[],reason:scan.reason||'unavailable',linked:false,requeued:false};
  }
  if(scan.outcome==='ambiguous'){
   await db.auditLog.create({data:{actorId,action:'PRESIDENTSIV_UNKNOWN_RECONCILED_AMBIGUOUS',targetId:row.id,details:{orderNumber:row.order.number,references:scan.references}}});
   return {outcome:'ambiguous' as const,references:scan.references,linked:false,requeued:false};
  }
  if(scan.outcome==='found'){
   const reference=scan.references[0];
   const lookup=await api.lookup(reference);
   const remoteName=typeof lookup.body.clientName==='string'?lookup.body.clientName:'';
   const matchesOrder=remoteName===row.clientName||remoteName.startsWith(`KOMISIO-${row.order.number} `)||remoteName===`KOMISIO-${row.order.number}`;
   if(lookup.status!==200||!matchesOrder){
    return {outcome:'unavailable' as const,references:[reference],reason:'lookup_mismatch',linked:false,requeued:false};
   }
   await serializable(async tx=>{
    const current=await tx.presidentSivSubmission.findUniqueOrThrow({where:{id:row.id}});
    if(current.status!=='UNKNOWN'||current.externalReference||current.version!==row.version)throw new HttpError(409,'Le dossier a changé. Actualisez-le.');
    await tx.presidentSivSubmission.update({where:{id:row.id},data:{status:current.reviewRequired?'NEEDS_REVIEW':'SUBMITTED',externalReference:reference,externalStatus:typeof lookup.body.status==='string'?lookup.body.status.slice(0,80):null,error:current.reviewRequired?current.error:null,submittedAt:new Date(),version:{increment:1}}});
    await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_UNKNOWN_RECONCILED_LINKED',targetId:row.id,details:{orderNumber:row.order.number,reference}}});
   });
   return {outcome:'found' as const,references:[reference],linked:true,requeued:false};
  }
  // Confirmed absent on both active and completed SIV24 views.
  let requeued=false;
  await serializable(async tx=>{
   const current=await tx.presidentSivSubmission.findUniqueOrThrow({where:{id:row.id}});
   if(current.status!=='UNKNOWN'||current.externalReference||current.version!==row.version)throw new HttpError(409,'Le dossier a changé. Actualisez-le.');
   if(allowRequeueIfAbsent){
    await tx.presidentSivSubmission.update({where:{id:row.id},data:{status:'NEEDS_REVIEW',reviewRequired:false,error:'Rapprochement SIV24 : aucun dossier trouvé chez le fournisseur. Vérifiez les données avant reprise manuelle.',version:{increment:1}}});
    requeued=true;
   }
   await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_UNKNOWN_RECONCILED_ABSENT',targetId:row.id,details:{orderNumber:row.order.number,requeued}}});
  });
  return {outcome:'not_found' as const,references:[] as string[],linked:false,requeued};
 }finally{
  await db.presidentSivConnection.updateMany({where:{id:connectionId,sendingAt:lockedAt},data:{sendingAt:null,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{}),version:{increment:1}}});
 }
}

export async function processPresidentSivOutbox(){
 const now=new Date(),expired=new Date(now.getTime()-leaseTimeout);
 const [cachedWorkflow,cachedConnection]=await Promise.all([getCachedWorkflowSettings(),getCachedPresidentSivConnectionMeta()]);
 if(cachedWorkflow?.processingDestination!=='PRESIDENTSIV'||!cachedConnection?.enabled){
  return {configured:false,submitted:0,hasPending:false};
 }
 await db.presidentSivSubmission.updateMany({where:{status:'SUBMITTING',lockedAt:{lt:expired}},data:{status:'UNKNOWN',lockedAt:null,error:'Envoi interrompu. Vérifiez le site fournisseur avant toute intervention.',version:{increment:1}}});
 await publishUnconfirmedTransmission();
 if(cachedConnection.status==='BLOCKED')return {configured:true,submitted:0,waitingForConnection:true,hasPending:false};
 // Pré-contrôle léger (id uniquement) avant de lire les jetons/cookies chiffrés et l'ordre complet.
 const candidateWhere={configVersion:cachedConnection.configVersion,status:{in:['PENDING' as const,'WAITING_AUTH' as const,'WAITING_BILLING' as const,'REJECTED' as const]},OR:[{status:{in:['PENDING' as const,'WAITING_AUTH' as const]}},{status:'WAITING_BILLING' as const,updatedAt:{lt:new Date(Date.now()-30000)}},...(!cachedConnection.billingEnabled||cachedConnection.accountingCustomerId?[{status:'REJECTED' as const,responseHttpStatus:409,responseCode:'ACCOUNTING_CUSTOMER_REQUIRED',attempts:{lt:3},updatedAt:{lt:new Date(Date.now()-30000)}}]:[])]};
 const precheck=await db.presidentSivSubmission.findFirst({where:candidateWhere,select:{id:true}});
 if(!precheck){
  const activePending=await db.presidentSivSubmission.findFirst({
   where:{configVersion:cachedConnection.configVersion,status:{in:['PENDING','WAITING_AUTH','WAITING_BILLING','SUBMITTING']}},
   select:{id:true},
  });
  return {configured:true,submitted:0,hasPending:!!activePending};
 }
 const claim=await serializable(async tx=>{
  const [workflow,connection]=await Promise.all([
   tx.workflowSettings.findUnique({where:{id:'platform'},select:{id:true,processingDestination:true,sendingAt:true}}),
   tx.presidentSivConnection.findUnique({where:{id:connectionId},select:{id:true,enabled:true,status:true,configVersion:true,windowId:true,sendingAt:true,checkedAt:true,billingEnabled:true,accountingCustomerId:true,tokenEncrypted:true,cookiesEncrypted:true}}),
  ]);
  if(workflow?.processingDestination!=='PRESIDENTSIV'||!connection?.enabled)return null;
  if(hasLease(workflow.sendingAt)||hasLease(connection.sendingAt))return {waiting:true as const};
  if(connection.status==='BLOCKED')return {waiting:true as const};
  if(connection.status!=='CONNECTED'&&connection.checkedAt&&connection.checkedAt.getTime()>Date.now()-(connection.status==='WAITING_AUTH'?3000:15000))return {waiting:true as const};
  const row=await tx.presidentSivSubmission.findFirst({where:{configVersion:connection.configVersion,status:{in:['PENDING','WAITING_AUTH','WAITING_BILLING','REJECTED']},OR:[{status:{in:['PENDING','WAITING_AUTH']}},{status:'WAITING_BILLING',updatedAt:{lt:new Date(Date.now()-30000)}},...(!connection.billingEnabled||connection.accountingCustomerId?[{status:'REJECTED' as const,responseHttpStatus:409,responseCode:'ACCOUNTING_CUSTOMER_REQUIRED',attempts:{lt:3},updatedAt:{lt:new Date(Date.now()-30000)}}]:[])]},orderBy:{createdAt:'asc'},include:{order:{select:orderSelection}}});
  if(!row)return {idle:true as const};
  if(await tx.providerCancellation.findUnique({where:{orderId:row.orderId},select:{orderId:true}}))return {idle:true as const};
  await tx.workflowSettings.update({where:{id:'platform'},data:{sendingAt:now},select:{id:true}});
  await tx.presidentSivConnection.update({where:{id:connectionId},data:{sendingAt:now},select:{id:true}});
  return {workflow,connection,row};
 });
 if(!claim)return {configured:false,submitted:0,hasPending:false};if('idle'in claim)return {configured:true,submitted:0,hasPending:false};if('waiting'in claim)return {configured:true,submitted:0,waitingForConnection:true,hasPending:true};
 let api:PresidentSivClient|undefined,connectionState:ConnectionResult|undefined,started=false;
 try{
  api=client(claim.connection);connectionState=await verifyConnection(api,claim.connection.windowId);
  if(connectionState.status!=='CONNECTED'){
   if(claim.row)await db.presidentSivSubmission.updateMany({where:{id:claim.row.id,status:{in:['PENDING','WAITING_AUTH','WAITING_BILLING','REJECTED']}},data:{status:connectionState.status==='WAITING_AUTH'?'WAITING_AUTH':'PENDING',error:connectionState.lastError,version:{increment:1}}});
   return {configured:true,submitted:0,waitingForConnection:true};
  }
  let row=claim.row;if(!row)return {configured:true,submitted:0};
  {
   // Dernier filet avant l'envoi SIV24 : un SIREN à 9 chiffres sur un champ SIRET strict devient le SIRET 14 chiffres du siège.
   const overridesNow=record(row.overrides),sourceNow=record(row.sourceFields);
   const [ro,rs]=await Promise.all([resolveStrictSiretFields(overridesNow),resolveStrictSiretFields(sourceNow)]);
   if(ro.changed.length||rs.changed.length){
    // Verrouillage optimiste : ne jamais écraser une modification concurrente (admin) survenue pendant la recherche SIREN.
    const saved=await persistResolvedSirenFields(args=>db.presidentSivSubmission.updateMany(args as Parameters<typeof db.presidentSivSubmission.updateMany>[0]),row,{...(ro.changed.length?{overrides:ro.values}:{}),...(rs.changed.length?{sourceFields:rs.values}:{})});
    if(!saved)return {configured:true,submitted:0};
    row={...row,version:row.version+1,...(ro.changed.length?{overrides:ro.values}:{}),...(rs.changed.length?{sourceFields:rs.values}:{})};
   }
   const effectiveOverrides=ro.changed.length?ro.values:overridesNow;
   const failure=[...ro.failures,...blockingSourceSirenFailures(rs.failures,effectiveOverrides,row.demarcheType)][0];
   if(failure){
    await db.presidentSivSubmission.updateMany({where:resolvedSirenUpdateWhere(row.id,row.version),data:{status:'NEEDS_REVIEW',error:sirenResolutionMessage('SIRET',failure.reason),version:{increment:1}}});
    return {configured:true,submitted:0,needsReview:true};
   }
  }
  const value=prepared(row,row.order);
  if(!['PROCESSING','ACTION_REQUIRED'].includes(row.order.status)){await db.presidentSivSubmission.updateMany({where:{id:row.id,version:row.version,status:{in:['PENDING','WAITING_AUTH','WAITING_BILLING','REJECTED']}},data:{status:'CANCELLED',error:'Dossier clôturé avant sa transmission.',version:{increment:1}}});return {configured:true,submitted:0};}
  if(!value.demarcheType||value.missing.length||value.issues.length||value.unsupportedReason){await db.presidentSivSubmission.updateMany({where:{id:row.id,version:row.version,status:{in:['PENDING','WAITING_AUTH','WAITING_BILLING','REJECTED']}},data:{...preparedData(value),status:'NEEDS_REVIEW',error:value.manualReview||value.unsupportedReason||null,version:{increment:1}}});await recordSignal({kind:'provider_review',ref:'order:'+row.orderId});return {configured:true,submitted:0,needsReview:true};}
  const accounting=await api.accounting();
  if(accounting.status!==200){
   await db.presidentSivSubmission.updateMany({where:{id:row.id,version:row.version},data:{status:'WAITING_BILLING',error:'Rattachement de facturation fournisseur indisponible. Les données sont conservées.',version:{increment:1}}});
   await publishUnconfirmedTransmission();return {configured:true,submitted:0,needsReview:true};
  }
  const billing=assessLiveProviderBilling(accounting.body,claim.connection.accountingCustomerId);
  await db.presidentSivConnection.updateMany({where:{id:connectionId,sendingAt:now},data:{billingEnabled:billing.enabled,billingCustomers:billing.customers,billingCheckedAt:new Date(),...(billing.selected?{accountingCustomerId:billing.selected.id,accountingCustomerName:billing.selected.name}:{})}});
  if(!billing.ready||(billing.enabled&&!billing.selected)){
   const billingCode=billing.enabled?'ACCOUNTING_CUSTOMER_REQUIRED':null;
   await serializable(async tx=>{
    const changed=await tx.presidentSivSubmission.updateMany({where:{id:row.id,version:row.version},data:{status:'WAITING_BILLING',responseCode:billingCode,error:billing.message||'Choisissez une fois le client de facturation dans les réglages fournisseur Komisio.',version:{increment:1},...(isErrorCauseClassifierEnabled()?buildFirstFailurePatch(row,{code:billingCode}):{})}});
    if(changed.count)await classifyAndPersistOrderInTx(tx,row.orderId);
   });
   await recordSignal({kind:'provider_billing_required',ref:'order:'+row.orderId});
   await publishUnconfirmedTransmission();return {configured:true,submitted:0,needsReview:true};
  }
  const changed=await serializable(async tx=>{const [workflow,connection,current]=await Promise.all([tx.workflowSettings.findUnique({where:{id:'platform'},select:{processingDestination:true}}),tx.presidentSivConnection.findUnique({where:{id:connectionId},select:{enabled:true,sendingAt:true}}),tx.presidentSivSubmission.findUnique({where:{id:row.id},select:{version:true,status:true}})]);if(await tx.providerCancellation.findUnique({where:{orderId:row.orderId}}))return false;if(workflow?.processingDestination!=='PRESIDENTSIV'||!connection?.enabled||connection.sendingAt?.getTime()!==now.getTime()||!current||current.version!==row.version||!['PENDING','WAITING_AUTH','WAITING_BILLING','REJECTED'].includes(current.status))return false;
   if(await tx.supplierMessage.findFirst({where:{status:{in:['SENT','SENDING','UNKNOWN']},dispatch:{orderId:row.orderId}}})){await tx.presidentSivSubmission.update({where:{id:row.id},data:{status:'NEEDS_REVIEW',error:'Ce dossier a déjà été transmis sur WhatsApp. Vérifiez son traitement.',version:{increment:1}}});return false;}
   if(await tx.presidentSivSubmission.findFirst({where:{orderId:row.orderId,id:{not:row.id},OR:[{attempts:{gt:0}},{externalReference:{not:null}}]}})){await tx.presidentSivSubmission.update({where:{id:row.id},data:{status:'NEEDS_REVIEW',error:'Ce dossier possède déjà une transmission fournisseur. Vérifiez sa référence.',version:{increment:1}}});return false;}
   await tx.presidentSivSubmission.update({where:{id:row.id},data:{status:'SUBMITTING',responseHttpStatus:null,responseCode:null,lockedAt:now,attempts:{increment:1},version:{increment:1}},select:{id:true}});return true;});
  if(!changed)return {configured:true,submitted:0};started=true;
  const response=await api.submit({demarcheType:value.demarcheType,clientName:row.clientName,payload:value.payload,...(billing.selected?{accountingCustomerId:billing.selected.id}:{})});
  const reference=response.body.reference;
  if(response.status>=200&&response.status<300&&response.body.ok!==false&&typeof reference==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(reference)){
   await serializable(async tx=>{const latest=await tx.presidentSivSubmission.findUniqueOrThrow({where:{id:row.id}});if(latest.attempts!==row.attempts+1||latest.externalReference&&latest.externalReference!==reference)return;
    const order=await tx.order.findUniqueOrThrow({where:{id:row.orderId},include:{user:true}}),review=latest.reviewRequired||order.status==='CANCELLED';
    await tx.presidentSivSubmission.update({where:{id:row.id},data:{status:review?'NEEDS_REVIEW':'SUBMITTED',reviewRequired:review,externalReference:reference,externalStatus:typeof response.body.status==='string'?response.body.status.slice(0,80):null,responseHttpStatus:response.status,responseCode:null,submittedAt:new Date(),lockedAt:null,error:review?latest.error:null,version:{increment:1}},select:{id:true}});
    if(order.status!=='CANCELLED')await queueCustomerNotification(tx,order.user,`📤 Dossier #${order.number} transmis au fournisseur.\nRéférence : ${reference}\nLes retours et livrables arriveront ici.`,undefined,undefined,undefined,order.id);
    const lastEvent=await tx.orderEvent.findFirst({where:{orderId:order.id},orderBy:{createdAt:'desc'},select:{note:true}});
    const resumed=order.status==='ACTION_REQUIRED'&&(lastEvent?.note===billingTransmissionNote||lastEvent?.note===accountingCustomerRequiredNote);
    if(resumed)await tx.order.update({where:{id:order.id},data:{status:'PROCESSING'}});
    await tx.orderEvent.create({data:{orderId:order.id,status:resumed?'PROCESSING':order.status,actorId:order.userId,note:`Dépôt fournisseur confirmé : ${reference}`}});
    await classifyAndPersistOrderInTx(tx,order.id);
   });return {configured:true,submitted:1};
  }
  const problem=unconfirmedProviderResponse(response.status,response.body);
  const accountingRejected=rejectedBeforeCreation(response.status,problem.code);
  const rejectionError=accountingRejected?accountingCustomerRequiredAlert(row.order.number,claim.connection.accountingCustomerId):problem.message;
  await serializable(async tx=>{
   const changed=await tx.presidentSivSubmission.updateMany({where:{id:row.id,status:'SUBMITTING',lockedAt:now},data:{status:accountingRejected?'REJECTED':'UNKNOWN',responseHttpStatus:response.status,responseCode:problem.code,lockedAt:null,error:rejectionError,version:{increment:1},...(isErrorCauseClassifierEnabled()?buildFirstFailurePatch(row,{httpStatus:response.status,code:problem.code}):{})}});
   if(changed.count){
    await tx.auditLog.create({data:{actorId:row.order.userId,action:accountingRejected?'PRESIDENTSIV_ACCOUNTING_CUSTOMER_REQUIRED':'PRESIDENTSIV_SUBMISSION_UNCONFIRMED',targetId:row.id,details:{httpStatus:response.status,code:problem.code,orderNumber:row.order.number,configuredCustomerId:claim.connection.accountingCustomerId}}});
    if(accountingRejected){
     await tx.presidentSivConnection.updateMany({where:{id:connectionId,configVersion:claim.connection.configVersion},data:{billingEnabled:true,accountingCustomerId:null,accountingCustomerName:null}});
    }
    await classifyAndPersistOrderInTx(tx,row.orderId);
   }
  });
  await recordSignal({kind:accountingRejected?'provider_billing_required':'provider_submit_unknown',ref:'order:'+row.orderId,status:response.status});
  await publishUnconfirmedTransmission();return {configured:true,submitted:0};
 }catch{
  if(started&&claim.row){const failedRow=claim.row;await serializable(async tx=>{const changed=await tx.presidentSivSubmission.updateMany({where:{id:failedRow.id,status:'SUBMITTING',lockedAt:now},data:{status:'UNKNOWN',lockedAt:null,error:'Résultat du dépôt incertain. Vérifiez le site fournisseur ; aucune relance automatique.',version:{increment:1}}});if(changed.count)await classifyAndPersistOrderInTx(tx,failedRow.orderId);});}
  else connectionState={status:'DISCONNECTED',lastError:'Le fournisseur est momentanément inaccessible. Reconnectez-le avant de reprendre les envois.'};
  if(started&&claim.row){await recordSignal({kind:'provider_submit_unknown',ref:'order:'+claim.row.orderId});await publishUnconfirmedTransmission();}
  return {configured:true,submitted:0};
 }finally{
  await db.presidentSivConnection.updateMany({where:{id:connectionId,sendingAt:now,configVersion:claim.connection.configVersion},data:{sendingAt:null,...(connectionState?{...connectionState,checkedAt:new Date()}:{}),...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{} )}});
  await db.workflowSettings.updateMany({where:{id:'platform',sendingAt:now},data:{sendingAt:null}});
 }
}

/** A human confirms an already forwarded complement. This never submits another job. */
export async function acknowledgePresidentSivReview(id:string,expectedVersion:number,note:string,actorId:string){
 await serializable(async tx=>{
  const row=await tx.presidentSivSubmission.findUnique({where:{id}});
  if(!row||row.version!==expectedVersion||!row.externalReference||!row.reviewRequired||['SUBMITTING','UNKNOWN'].includes(row.status))throw new HttpError(409,'Le dossier a changé ou ne nécessite pas cette vérification.');
  await tx.presidentSivSubmission.update({where:{id},data:{reviewRequired:false,status:'SUBMITTED',error:null,nextSyncAt:new Date(),version:{increment:1}}});
  await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_REVIEW_ACKNOWLEDGED',targetId:id,details:{note}}});
 });
}

/** A verified invoice cost is independent of reseller prices, Y6 and wallet movements. */
export async function savePresidentSivCost(id:string,expectedVersion:number,amountCents:number,actorId:string){
 await serializable(async tx=>{
  const row=await tx.presidentSivSubmission.findUnique({where:{id}});if(!row||row.version!==expectedVersion)throw new HttpError(409,'Le suivi a changé. Actualisez avant d’enregistrer le coût.');
  await tx.presidentSivSubmission.update({where:{id},data:{supplierAmountCents:amountCents,version:{increment:1}}});
  await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_COST_SET',targetId:id,details:{previousCents:row.supplierAmountCents,amountCents}}});
 });
}

export async function refreshPresidentSivBilling(expectedVersion?:number){
 const {connection,lockedAt}=await takeConnection(expectedVersion);let api:PresidentSivClient|undefined;
 try{
  api=client(connection);const response=await api.accounting();if(response.status!==200)throw new HttpError(502,'Les clients de facturation fournisseur sont indisponibles.');
  const view=selectProviderBilling(response.body,connection.accountingCustomerId);
  await db.presidentSivConnection.update({where:{id:connectionId},data:{billingEnabled:view.enabled,billingCustomers:view.customers,billingCheckedAt:new Date(),...(view.selected?{accountingCustomerId:view.selected.id,accountingCustomerName:view.selected.name}:{}),version:{increment:1}},select:{id:true}});
  invalidatePresidentSivConnectionCache();
 }finally{await db.presidentSivConnection.updateMany({where:{id:connectionId,sendingAt:lockedAt},data:{sendingAt:null,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{} )}});}
}
export async function savePresidentSivBilling(id:string,expectedVersion:number,actorId:string){
 await serializable(async tx=>{
  const connection=await tx.presidentSivConnection.findUniqueOrThrow({where:{id:connectionId}});
  if(connection.version!==expectedVersion||hasLease(connection.sendingAt))throw new HttpError(409,'Les réglages ont changé. Actualisez la page.');
  const selected=(connection.billingCustomers as {id:string;name:string}[]).find(c=>c.id===id);if(!selected)throw new HttpError(400,'Choisissez un client de facturation actif dans la liste chargée.');
  await tx.presidentSivConnection.update({where:{id:connectionId},data:{accountingCustomerId:selected.id,accountingCustomerName:selected.name,version:{increment:1}},select:{id:true}});
  await tx.presidentSivSubmission.updateMany({where:{configVersion:connection.configVersion,status:'WAITING_BILLING'},data:{status:'PENDING',error:null,version:{increment:1}}});
  await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_BILLING_SELECTED',targetId:connectionId,details:{accountingCustomerId:id}}});
 });
}

/** Use the supplier's official free-name mode when its optional accounting workspace is empty. */
export async function disableEmptyPresidentSivBilling(expectedVersion:number,actorId:string){
 const {connection,lockedAt}=await takeConnection(expectedVersion);let api:PresidentSivClient|undefined;
 try{
  api=client(connection);const before=await api.accounting();
  if(before.status!==200||typeof before.body.enabled!=='boolean'||!Array.isArray(before.body.customers))throw new HttpError(502,'Impossible de vérifier la comptabilité du portail fournisseur.');
  if(before.body.customers.length)throw new HttpError(409,'Des clients existent dans la comptabilité fournisseur. Sélectionnez le compte à utiliser ; aucun réglage modifié.');
  if(before.body.enabled){const changed=await api.disableEmptyAccounting();if(changed.status<200||changed.status>=300||changed.body.ok===false)throw new HttpError(502,`Le fournisseur ne confirme pas le mode de saisie libre (HTTP ${changed.status}).`);}
  const after=await api.accounting();if(after.status!==200||after.body.enabled!==false)throw new HttpError(502,'Le changement de mode reste à vérifier chez le fournisseur.');
  await serializable(async tx=>{
   await tx.presidentSivConnection.update({where:{id:connectionId},data:{billingEnabled:false,accountingCustomerId:null,accountingCustomerName:null,billingCustomers:[],billingCheckedAt:new Date(),lastError:null,version:{increment:1}}});
   await tx.presidentSivSubmission.updateMany({where:{configVersion:connection.configVersion,status:'WAITING_BILLING'},data:{status:'PENDING',error:null,version:{increment:1}}});
   await tx.auditLog.create({data:{actorId,action:'PRESIDENTSIV_EMPTY_ACCOUNTING_DISABLED',targetId:connectionId,details:{customerCount:0,ratesChanged:false,historyDeleted:false}}});
  });
 }finally{await db.presidentSivConnection.updateMany({where:{id:connectionId,sendingAt:lockedAt},data:{sendingAt:null,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{} )}});}
}
