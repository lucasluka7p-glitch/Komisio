import {assertReceipt} from './verified-receipt';
import {parseDetailShapeArm,type DetailShape} from './presidentsiv-detail-shape';
import {receiptPortalMode,requestedPortalRead,type PortalProbeReason as DetailShapeProbeReason} from '../presidentsiv-portal';
import {recordSignal} from './operations-signals';
import {providerFailureSignal} from '../operations-signals';
import {feedbackState,isProviderFailure,providerFeedbackKey,providerFailureNote} from '../provider-feedback';
import {publishProviderFeedback} from './provider-feedback';
import {customerSiv24Explanation} from './siv24-error-context';
import {randomUUID,createHash} from 'node:crypto';
import {db,serializable} from './db';
import {getCachedPresidentSivConnectionMeta} from './platform-cache';
import {classifyAndPersistOrderInTx} from './order-error-cause';
import {PresidentSivClient,decryptPresidentSiv,encryptPresidentSiv} from './presidentsiv-client';
import {providerSnapshot} from '../presidentsiv-status';
import {fileMime,storeFile,removeFile} from './storage';
import {captureOrderWallet} from './order-wallet';
import {publishOrderDeliverables} from './order-delivery';
import {queueCustomerNotification} from './customer-notifications';
import {assertOriginalDocumentReturned} from '../original-document';
const leaseMs=5*60000;
const receiptConfirmationMs=2000;
/** Read-only polling of existing references. Never creates, retries, cancels or modifies a remote job. */
const syncSubmissionSelect={
 id:true,orderId:true,configVersion:true,version:true,externalReference:true,reference:true,
 demarcheType:true,externalStatus:true,externalError:true,reviewRequired:true,
 payload:true,importedReceipts:true,feedbackState:true,lastSyncedAt:true,nextSyncAt:true,
} as const;
const TERMINAL_EXTERNAL_STATUSES=['COMPLETED','FAILED','REFUSED','CANCELLED'];

export async function syncPresidentSivResults(submissionId?:string,pilot=false){
 if(pilot&&!submissionId)throw Error("Pilote sans référence.");
 const now=new Date();
 const since30d=new Date(Date.now()-30*86400000);
 if(!submissionId&&!pilot){
  const meta=await getCachedPresidentSivConnectionMeta();
  if(!meta?.enabled||meta.status!=='CONNECTED')return {synced:0,hasPending:false};
  const due=await db.presidentSivSubmission.findFirst({
   where:{order:{number:{not:59}},configVersion:meta.configVersion,externalReference:{not:null},submittedAt:{gte:since30d},OR:[{nextSyncAt:null},{nextSyncAt:{lte:now}}]},
   select:{id:true},
  });
  if(!due){
   const waitingActive=await db.presidentSivSubmission.findFirst({
    where:{
     order:{number:{not:59}},
     configVersion:meta.configVersion,
     externalReference:{not:null},
     submittedAt:{gte:since30d},
     OR:[
      {externalStatus:null},
      {externalStatus:{notIn:TERMINAL_EXTERNAL_STATUSES}},
      {order:{status:'PROCESSING'}},
     ],
    },
    select:{id:true},
   });
   return {synced:0,hasPending:!!waitingActive};
  }
 }
 const claim=await serializable(async tx=>{
  const connection=await tx.presidentSivConnection.findUnique({
   where:{id:'platform'},
   select:{id:true,enabled:true,status:true,configVersion:true,sendingAt:true,tokenEncrypted:true,cookiesEncrypted:true},
  });
  if(!connection?.enabled||connection.status!=='CONNECTED'||connection.sendingAt&&connection.sendingAt.getTime()>Date.now()-leaseMs)return null;
  const row=await tx.presidentSivSubmission.findFirst({
   where:{order:{number:pilot?59:{not:59}},configVersion:connection.configVersion,externalReference:{not:null},...(submissionId?{id:submissionId}:{submittedAt:{gte:since30d},OR:[{nextSyncAt:null},{nextSyncAt:{lte:now}}]})},
   orderBy:[{nextSyncAt:{sort:'asc',nulls:'first'}},{createdAt:'asc'}],
   select:syncSubmissionSelect,
  });
  if(!row||pilot&&Object.keys(row.importedReceipts||{}).length)return null;
  await tx.presidentSivConnection.update({where:{id:'platform'},data:{sendingAt:now},select:{id:true}});
  await tx.presidentSivSubmission.update({where:{id:row.id},data:{nextSyncAt:new Date(Date.now()+60000)},select:{id:true}});
  return {connection,row};
 });
 if(!claim)return {synced:0,hasPending:false};
 const {connection,row}=claim;let api:PresidentSivClient|undefined;
 let feedbackImage:{id:string;storageKey:string;mime:string;bytes:number;shotId:string}|undefined,feedbackImageError:string|null=null;
 let stage='download';
 const staged:{receipt:string;id:string;key:string;mime:string;size:number;digest:string}[]=[];let committed=false;
 try{
  api=new PresidentSivClient(decryptPresidentSiv(connection.tokenEncrypted,'token'),connection.cookiesEncrypted?decryptPresidentSiv(connection.cookiesEncrypted,'cookies'):undefined);
  const response=await api.lookup(row.externalReference!);
  if(response.status!==200)throw Error(response.status===401||response.status===403?'Autorisation fournisseur à renouveler.':'Le fournisseur ne répond pas. Nouvelle vérification programmée.');
  const snapshot=providerSnapshot(response.body);
  if(pilot&&(snapshot.status!=='COMPLETED'||Object.keys(row.importedReceipts||{}).length))throw Error('Pilote en attente.');
  if(snapshot.status==='COMPLETED'&&[response.body.reference,response.body.externalReference].some(value=>
    value!=null&&value!==row.externalReference&&value!==row.reference))throw Error('Références incompatibles.');
  if(!snapshot.status)throw Error('Statut fournisseur non reconnu. Vérification manuelle nécessaire.');
  if(snapshot.demarcheType&&snapshot.demarcheType!==row.demarcheType)throw Error('La référence fournisseur ne correspond pas à la démarche. Vérification manuelle nécessaire.');
  const imported=(row.importedReceipts&&typeof row.importedReceipts==='object'&&!Array.isArray(row.importedReceipts)?row.importedReceipts:{}) as Record<string,string>;
  let fromPortal=false,receiptTemporarilyUnavailable=false;
  const mode=process.env.KOMISIO_SIV24_PORTAL_RECEIPTS;
  const scoped=mode?.startsWith('from:')&&snapshot.status==='COMPLETED'&&!snapshot.receipts.length
   ?await db.order.findUniqueOrThrow({where:{id:row.orderId},select:{number:true,status:true,formSnapshot:true}}):null;
  const recovery=scoped?.status==='PROCESSING'&&!row.reviewRequired&&
   !Object.keys(imported).length&&requestedPortalRead(mode,scoped.formSnapshot,row);
  const portalMode=pilot||recovery?'on':receiptPortalMode(mode,scoped?.number??0);
  if(snapshot.status==='COMPLETED'&&(row.reviewRequired||snapshot.receipts.length>1||
    Object.keys(imported).length&&snapshot.receipts.some(id=>!Object.hasOwn(imported,id))))throw Error('Justificatif ambigu.');
  if(snapshot.status==='COMPLETED'&&Object.keys(imported).length&&!snapshot.receipts.length)
   snapshot.receipts=Object.keys(imported);
  // Exact diagnostic only: off by default, does not re-use IDs or modify notification/document state.
  // Never run alongside a normal portal read; keep its global mode explicitly off.
  if((mode===''||mode==='off')&&
     (process.env.KOMISIO_SIV24_HISTORY_SHADOW===undefined||process.env.KOMISIO_SIV24_HISTORY_SHADOW===''||process.env.KOMISIO_SIV24_HISTORY_SHADOW==='off')&&
     (process.env.KOMISIO_SIV24_PDF_PROOF===undefined||process.env.KOMISIO_SIV24_PDF_PROOF===''||process.env.KOMISIO_SIV24_PDF_PROOF==='off')&&
     snapshot.status==='COMPLETED'&&
     row.externalStatus==='COMPLETED'&&!row.reviewRequired&&connection.cookiesEncrypted&&
     snapshot.receipts.length===0&&Object.keys(imported).length===0){
   const arm=parseDetailShapeArm(process.env.KOMISIO_SIV24_DETAIL_SHAPE_ARM_JSON,Date.now());
   if(arm&&row.externalReference===arm.ref&&connection.configVersion===arm.configVersion&&row.version===arm.submissionVersion){
    try{
     const auditId='siv24-exact-detail-shape-v1:'+arm.configVersion+':64';
     const claimed=await serializable(async tx=>{
      const fence=await tx.presidentSivConnection.findFirst({where:{id:'platform',configVersion:arm.configVersion,sendingAt:now,enabled:true,status:'CONNECTED'},select:{id:true}});
      if(!fence||Date.now()>=arm.expiresAt)return false;
      const order=await tx.order.findFirst({where:{id:row.orderId,number:64,status:'PROCESSING'},select:{userId:true}});
      if(!order)return false;
      const same=await tx.presidentSivSubmission.findFirst({where:{id:row.id,configVersion:arm.configVersion,version:arm.submissionVersion,externalReference:arm.ref,orderId:row.orderId,externalStatus:'COMPLETED',reviewRequired:false},select:{id:true}});
      if(!same)return false;
      const marker=await tx.auditLog.createMany({data:[{id:auditId,action:'SIV24_EXACT_DETAIL_SHAPE',actorId:order.userId,targetId:row.id,details:{outcome:'started'}}],skipDuplicates:true});
      return marker.count===1;
     });
     if(claimed){
      let probe:{shape:DetailShape|null;reason:DetailShapeProbeReason|'expired'|'shape_only'|'session_unavailable'}={shape:null,reason:'transport_error'};
      if(Date.now()>=arm.expiresAt){probe.reason='expired';}
      else {try{await api.receiptIdsFromPortal(arm.ref,v=>{probe.reason=v;},v=>{probe.shape=v;probe.reason='shape_only';});}
      catch{/* Closed reason only, never raw exception text. */}}
      await db.auditLog.update({where:{id:auditId},data:{details:{outcome:probe.shape?'inspected':'not_inspected',reason:probe.reason,shape:probe.shape}}});
     }
    }catch{/* Observational diagnostic must not break established sync. */}
   }
  }
  if(snapshot.status==='COMPLETED'&&!snapshot.receipts.length&&(portalMode==='shadow'||portalMode==='on')){
   let ids:string[]=[],reason='transport_error';
   try{ids=await api.receiptIdsFromPortal(row.externalReference!,v=>{reason=v;});}
   catch{/* Keep routine supplier polling and do not treat a portal outage as a missing job. */}
   console.info(JSON.stringify({event:'komisio_siv24_portal_receipts',count:ids.length,shadow:portalMode==='shadow',reason}));
   if(portalMode==='on'){
    if(!ids.length){
     const order=scoped??await db.order.findUniqueOrThrow({where:{id:row.orderId},select:{number:true}});
     const result=await api.inspectCompletedHistory(order.number,row.externalReference!,id=>ids.push(id));
     console.info(JSON.stringify({event:'komisio_siv24_history',outcome:typeof result==='string'?result:result.outcome,count:ids.length}));
    }
    if(ids.length>1)throw Error('Justificatifs ambigus.');
    if(ids.length){snapshot.receipts=ids;fromPortal=true;}
   }
  }
  if(snapshot.status==='COMPLETED')for(const receipt of snapshot.receipts.filter(id=>!imported[id]).slice(0,1)){
   if(imported[receipt])continue;
   let bytes:Buffer;
   try{bytes=await api.receipt(row.externalReference!,receipt);}catch{receiptTemporarilyUnavailable=true;break;}
   try{await assertReceipt(bytes,row.externalReference!,row.payload,fromPortal&&!pilot);}
   catch{
    console.warn(JSON.stringify({event:'komisio_siv24_unverified'}));
    throw Error('Justificatif non confirmé.');
   }
   const mime=fileMime(bytes);if(!mime||fromPortal&&(mime!=='application/pdf'||!bytes.subarray(0,5).equals(Buffer.from('%PDF-'))))throw Error('Le fournisseur a renvoyé un fichier non reconnu. Vérifiez le livrable.');
   staged.push({receipt,digest:createHash('sha256').update(bytes).digest('hex'),id:randomUUID(),key:await storeFile(bytes),mime,size:bytes.length});
  }
  // Disabled by default. A human-attested same-form grant is required before this one-shot probe is enabled.
  if(!pilot&&process.env.KOMISIO_SIV24_PDF_PROOF==='once_v1'&&snapshot.status==='COMPLETED'&&row.externalStatus==='COMPLETED'&&
     !row.reviewRequired&&connection.cookiesEncrypted&&snapshot.receipts.length===0&&Object.keys(imported).length===0){
   const rawGrant=process.env.KOMISIO_SIV24_PDF_PROOF_GRANT||'';
   try{
    if(rawGrant.length>0&&rawGrant.length<=768){
     const g=JSON.parse(rawGrant),t=Date.now();
     if(g&&typeof g==='object'&&!Array.isArray(g)&&Object.keys(g).length===6&&g.order===64&&Number.isSafeInteger(g.configVersion)&&g.configVersion===connection.configVersion&&g.reference===row.externalReference&&
        typeof g.reference==='string'&&/^SIV24-[A-Za-z0-9_-]{1,100}$/.test(g.reference)&&
        typeof g.receiptId==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(g.receiptId)&&g.scopeSha256&&typeof g.scopeSha256==='string'&&/^[a-f0-9]{64}$/.test(g.scopeSha256)&&
        Number.isSafeInteger(g.expiresAt)&&g.expiresAt>t&&g.expiresAt-t<=30*60000){
      const auditId='siv24-pdf-proof-v1:'+connection.configVersion+':'+g.order;
      const claim=await serializable(async tx=>{
       const fence=await tx.presidentSivConnection.findFirst({where:{id:'platform',configVersion:connection.configVersion,sendingAt:now,enabled:true,status:'CONNECTED'},select:{id:true}});
       if(!fence)return false;
       const order=await tx.order.findFirst({where:{id:row.orderId,number:g.order,status:'PROCESSING'},select:{userId:true}});
       if(!order)return false;
       stage='read';
   const current=await tx.presidentSivSubmission.findFirst({where:{id:row.id,configVersion:connection.configVersion,version:row.version,externalReference:g.reference,orderId:row.orderId,reviewRequired:false},select:{id:true}});
       if(!current)return false;
       const marker=await tx.auditLog.createMany({data:[{id:auditId,action:'SIV24_PDF_TRANSPORT_PROOF',actorId:order.userId,targetId:row.id,details:{outcome:'started'}}],skipDuplicates:true});
       return marker.count===1;
      });
      if(claim){
       const outcome=Date.now()>=g.expiresAt?'grant_expired':await api.proveExactReceiptPdf(g.reference,g.receiptId,g.scopeSha256);
       await db.auditLog.update({where:{id:auditId},data:{details:{outcome}}});
       console.info(JSON.stringify({event:'komisio_siv24_pdf_transport_proof',outcome}));
      }
     }
    }
   }catch{console.info(JSON.stringify({event:'komisio_siv24_pdf_transport_proof',outcome:'proof_unavailable'}));}
  }
  // Private once-only shadow. Default off. Runs under existing platform lease; no receipt or notification flow.
  const shOrder=process.env.KOMISIO_SIV24_HISTORY_SHADOW_ORDER||'',shRef=process.env.KOMISIO_SIV24_HISTORY_SHADOW_REFERENCE||'';
  if(process.env.KOMISIO_SIV24_HISTORY_SHADOW==='once_inventory_v5'&&shOrder==='64'&&/^SIV24-[A-Za-z0-9_-]{1,100}$/.test(shRef)&&row.externalReference===shRef&&
     snapshot.status==='COMPLETED'&&row.externalStatus==='COMPLETED'&&!row.reviewRequired&&connection.cookiesEncrypted&&snapshot.receipts.length===0&&Object.keys(imported).length===0){
   try{
    const auditId='siv24-history-shadow-v5-inventory:'+connection.configVersion+':'+shOrder;
    const claimProbe=await serializable(async tx=>{
     const fence=await tx.presidentSivConnection.findFirst({where:{id:'platform',configVersion:connection.configVersion,sendingAt:now,enabled:true,status:'CONNECTED'},select:{id:true}});
     if(!fence)return false;
     const order=await tx.order.findFirst({where:{id:row.orderId,number:Number(shOrder),status:'PROCESSING'},select:{userId:true}});
     if(!order)return false;
     const same=await tx.presidentSivSubmission.findFirst({where:{id:row.id,configVersion:connection.configVersion,version:row.version,externalReference:shRef,orderId:row.orderId,reviewRequired:false},select:{id:true}});
     if(!same)return false;
     const marker=await tx.auditLog.createMany({data:[{id:auditId,action:'SIV24_HISTORY_SHADOW',actorId:order.userId,targetId:row.id,details:{outcome:'started'}}],skipDuplicates:true});
     return marker.count===1;
    });
    if(claimProbe){
     const result=await api.inspectCompletedHistory(Number(shOrder),shRef);
     const outcome=typeof result==='string'?result:result.outcome,inventory=typeof result==='string'?null:result.inventory;
     const details={outcome,matched:outcome==='found'?1:0,inventory};
     await db.auditLog.update({where:{id:auditId},data:{details}});
     console.info(JSON.stringify({event:'komisio_siv24_history_shadow',diagnostic:'bounded_inventory_v5',...details}));
    }
   }catch{console.info(JSON.stringify({event:'komisio_siv24_history_shadow',diagnostic:'bounded_inventory_v5',outcome:'shadow_unavailable',matched:0,inventory:null}));}
  }
  if(isProviderFailure(snapshot.status)){
   const prior=feedbackState(row.feedbackState),same=prior.key===providerFeedbackKey(snapshot.status!,snapshot.error);
   const order=await db.order.findUnique({where:{id:row.orderId},select:{status:true}});
   if(order&&['PROCESSING','ACTION_REQUIRED'].includes(order.status)&&snapshot.shotId&&(!same||!prior.documentId)){
    try{const bytes=await api.shot(row.externalReference!,snapshot.shotId),mime=fileMime(bytes);if(mime!=='image/png'&&mime!=='image/jpeg')throw Error('Invalid screenshot');feedbackImage={id:randomUUID(),storageKey:await storeFile(bytes),mime,bytes:bytes.length,shotId:snapshot.shotId};}
    catch{feedbackImageError='Capture fournisseur momentanément indisponible. Le motif a été conservé ; nouvelle vérification programmée.';}
   }
  }
  // Explication client calculée hors transaction (appel Gemini borné, fallback déterministe garanti).
  let customerExplanation:string|null=null;
  if(isProviderFailure(snapshot.status)){
   try{customerExplanation=(await customerSiv24Explanation(row.orderId,'whatsapp',{snapshot:{externalStatus:snapshot.status,externalError:snapshot.error}}))?.text??null;}catch{customerExplanation=null;}
  }
  await serializable(async tx=>{
   stage='read';
   const current=await tx.presidentSivSubmission.findUniqueOrThrow({where:{id:row.id}}),order=await tx.order.findUniqueOrThrow({where:{id:row.orderId},include:{user:true,walletReservation:true,originalDocument:true}});
   if(staged.length&&(current.reviewRequired||current.version!==row.version||current.orderId!==row.orderId||
      Object.keys(current.importedReceipts||{}).length))throw Error('Dossier modifié.');
   if(current.externalReference!==row.externalReference||current.configVersion!==connection.configVersion)throw Error('La référence du dossier a changé.');
   const docs={...(current.importedReceipts as Record<string,string>)};
   stage='create_document';
   for(const file of staged){if(docs[file.receipt])throw Error('Un autre import a déjà enregistré le fichier.');await tx.document.create({data:{id:file.id,orderId:order.id,ownerId:order.userId,serviceId:order.serviceId,kind:'DELIVERABLE',fileName:`Dossier-${order.number}-${Object.keys(docs).length+1}.${file.mime==='application/pdf'?'pdf':file.mime==='image/png'?'png':'jpg'}`,mimeType:file.mime,bytes:file.size,storageKey:file.key,fieldKey:'supplier_receipt'}});docs[file.receipt]=file.id;}
   if(pilot){
    const rule=await tx.dossierRestriction.findUnique({where:{orderId:order.id}});
    if(order.number!==59||!rule||rule.revokedAt||rule.userId!==order.userId||current.reviewRequired||
       !['PROCESSING','COMPLETED'].includes(order.status)||order.billingMode!=='DIRECT'||order.walletReservation||
       current.externalStatus!=='COMPLETED'||staged.length!==1||Object.keys(docs).length!==1||
       await tx.document.count({where:{orderId:order.id,fieldKey:'supplier_receipt'}})!==1)
     throw Error('Publication pilote refusée.');
    assertOriginalDocumentReturned(order.originalDocument);
    if(order.status==='PROCESSING')await tx.order.update({where:{id:order.id},data:{status:'COMPLETED',deliveryLabel:'SIV24',
     events:{create:{status:'COMPLETED',actorId:order.userId,note:'Justificatif vérifié et disponible dans ce dossier.'}}}});
    const pinned=await tx.dossierRestriction.updateMany({where:{orderId:order.id,revokedAt:null,receiptId:null},
     data:{receiptId:staged[0].id,receiptSha256:staged[0].digest}});
    if(pinned.count!==1)throw Error('Justificatif déjà rattaché ou accès révoqué.');
    await tx.document.update({where:{id:staged[0].id},data:{publishedAt:now}});
    await tx.presidentSivSubmission.update({where:{id:row.id},data:{importedReceipts:docs,externalStatus:'COMPLETED',
     lastSyncedAt:now,syncError:null,version:{increment:1}},select:{id:true}});
    await classifyAndPersistOrderInTx(tx,order.id);
    return;
   }
   const statusChanged=current.externalStatus!==snapshot.status,active=['PROCESSING','ACTION_REQUIRED'].includes(order.status),action=['FAILED','REFUSED','NEEDS_MANUAL','CANCELLED'].includes(snapshot.status!);
   let localError:string|null=feedbackImageError;
   if(snapshot.status==='COMPLETED'&&active){
    if(!snapshot.receipts.length)localError='Traitement terminé chez le fournisseur, livrable encore indisponible.';
    else if(receiptTemporarilyUnavailable)localError='Justificatif annoncé par le fournisseur, téléchargement encore indisponible.';
    else if(snapshot.receipts.some(id=>!docs[id]))localError='Récupération des livrables en cours.';
    else if(current.reviewRequired)localError='Un complément ou une annulation locale doit être vérifié avant livraison.';
    else if(order.billingMode!=='DIRECT'&&!order.paidAt&&order.walletReservation?.status!=='RESERVED')localError='Financement à vérifier avant livraison.';
    else {try{assertOriginalDocumentReturned(order.originalDocument);}catch{localError='Retour du document original à confirmer avant clôture.';}}
    if(!localError){
   stage='wallet';
     await captureOrderWallet(tx,order.id,order.userId);
   stage='complete';
     await tx.order.update({where:{id:order.id},data:{status:'COMPLETED',deliveryLabel:'SIV24',events:{create:{status:'COMPLETED',actorId:order.userId,note:'✅ Accusé positif. Votre démarche est terminée. Téléchargez le justificatif ci-dessous.'}}}});
   stage='publish';
     await publishOrderDeliverables(tx,order.id,Object.values(docs),order.userId);
    }
   }else if(snapshot.status==='COMPLETED'&&order.status==='COMPLETED'&&!current.reviewRequired&&!receiptTemporarilyUnavailable){await publishOrderDeliverables(tx,order.id,Object.values(docs),order.userId);}
   else if(active&&action&&(statusChanged||current.externalError!==snapshot.error||order.status!=='ACTION_REQUIRED')){
    await tx.order.update({where:{id:order.id},data:{status:'ACTION_REQUIRED',events:{create:{status:'ACTION_REQUIRED',actorId:order.userId,note:isProviderFailure(snapshot.status)?(customerExplanation||providerFailureNote(order,snapshot.error,false,snapshot.status!)):snapshot.error||'Vérification demandée par le fournisseur.'}}}});
    if(!isProviderFailure(snapshot.status))await queueCustomerNotification(tx,order.user,`⚠️ Dossier #${order.number} · Vérification nécessaire.\nL’équipe vérifie le retour du fournisseur.`,undefined,undefined,undefined,order.id);
   }else if(active&&statusChanged&&snapshot.status==='RUNNING'){
    await tx.orderEvent.create({data:{orderId:order.id,status:order.status,actorId:order.userId,note:'Traitement en cours chez le fournisseur.'}});
    await queueCustomerNotification(tx,order.user,`📋 Dossier #${order.number} · En cours de traitement.`,undefined,undefined,undefined,order.id);
   }
   stage='feedback';
   const nextFeedback=active&&isProviderFailure(snapshot.status)?await publishProviderFeedback(tx,{submissionId:row.id,previous:current.feedbackState,order,status:snapshot.status!,error:snapshot.error,image:feedbackImage,explanation:customerExplanation}):isProviderFailure(snapshot.status)?feedbackState(current.feedbackState):{};
   const terminal=['COMPLETED','FAILED','REFUSED','CANCELLED'].includes(snapshot.status!);
   // "Terminé" is detected by the polling worker, not a supplier webhook. A single
   // fast confirmation handles the brief gap between status and a readable file.
   const completed=snapshot.status==='COMPLETED',unimported=completed&&snapshot.receipts.some(id=>!docs[id]);
   const firstCompletion=completed&&active&&!current.reviewRequired&&(statusChanged||!current.lastSyncedAt);
   const needsConfirmation=firstCompletion&&(!snapshot.receipts.length||receiptTemporarilyUnavailable);
   const syncDelay=feedbackImageError?120000:needsConfirmation?receiptConfirmationMs:receiptTemporarilyUnavailable?120000:unimported?2000:terminal?300000:30000;
   stage='save';
   await tx.presidentSivSubmission.update({where:{id:row.id},data:{externalStatus:snapshot.status,externalError:snapshot.error,feedbackState:nextFeedback,lastSyncedAt:now,nextSyncAt:new Date(Date.now()+syncDelay),syncError:localError,importedReceipts:docs,version:{increment:1}},select:{id:true}});
   stage='audit';
   if(statusChanged||staged.length||feedbackImage)await tx.auditLog.create({data:{actorId:order.userId,action:'PRESIDENTSIV_SYNC',targetId:row.id,details:{externalStatus:snapshot.status,files:staged.length,feedbackImage:!!feedbackImage}}});
   if(statusChanged||snapshot.status==='COMPLETED'||action||isProviderFailure(snapshot.status))await classifyAndPersistOrderInTx(tx,order.id);
  });
  committed=true;
  if(isProviderFailure(snapshot.status)&&(row.externalStatus!==snapshot.status||row.externalError!==snapshot.error))await recordSignal({kind:providerFailureSignal(snapshot.error,snapshot.status!),ref:'order:'+row.orderId});
  return {synced:1,files:staged.length,feedbackImage:!!feedbackImage};
 }catch(error){
  if(staged.length){
   const code=(error as {code?:unknown})?.code;
   const safeCode=typeof code==='string'&&/^P[0-9]{4}$/.test(code)?code:null;
   const kind=error instanceof TypeError?'type':error instanceof ReferenceError?'reference':error instanceof Error&&error.message==='Dossier modifié.'?'modified':'other';
   console.warn(JSON.stringify({event:'komisio_siv24_publish_failure',stage,kind,code:safeCode}));
  }
  const message=error instanceof Error&&error.message==='Justificatif non confirmé.'?'PDF reçu, correspondance avec le véhicule à vérifier.':error instanceof Error&&/^(?:Autorisation fournisseur|Le fournisseur|Statut fournisseur|La référence|Un autre import)/.test(error.message)?error.message:'Synchronisation interrompue. Les données sont conservées ; nouvelle vérification programmée.';
  await db.presidentSivSubmission.update({where:{id:row.id},data:{syncError:message,nextSyncAt:new Date(Date.now()+120000)},select:{id:true}});
  await recordSignal({kind:'provider_lookup_failed',ref:'order:'+row.orderId});
  return {synced:0,waiting:true};
 }finally{
  if(!committed)for(const file of staged){try{if(!await db.document.findUnique({where:{storageKey:file.key},select:{id:true}}))await removeFile(file.key);}catch{/* Preserve a file if the database cannot confirm whether its commit succeeded. */}}
  if(feedbackImage){try{if(!await db.document.findUnique({where:{storageKey:feedbackImage.storageKey},select:{id:true}}))await removeFile(feedbackImage.storageKey);}catch{}}
  await db.presidentSivConnection.updateMany({where:{id:'platform',configVersion:connection.configVersion,sendingAt:now},data:{sendingAt:null,...(api?{cookiesEncrypted:encryptPresidentSiv(api.cookieJar(),'cookies')}:{})}});
 }
}
