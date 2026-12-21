import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { db, serializable } from './db';
import { HttpError } from './http';
import { fileMime, MAX_FILE_BYTES, removeFile, storeFile } from './storage';

const draftFilter = (id: string) => ({
  id, status: 'OPEN', serviceId: 'carte-grise',
  service: { active: true },
  binding: { active: true, bot: { enabled: true, archived: false } },
  user: { disabled: false, accessReady: true },
}) satisfies Prisma.WhatsAppDraftWhereInput;

export async function assertDepositOpen(id: string) {
  const draft = await db.whatsAppDraft.findFirst({
    where: draftFilter(id), select: { id: true, userId: true, binding: { select: { userId: true } } },
  });
  if (!draft || draft.userId !== draft.binding.userId) throw new HttpError(404, 'Lien expiré ou dossier fermé.');
}
async function existing(tx: Prisma.TransactionClient, id: string, hash: string) {
  if (await tx.whatsAppFile.findUnique({where:{draftId_sha256:{draftId:id,sha256:hash}},select:{id:true}})) return true;
  return !!await tx.whatsAppInbound.findFirst({where:{status:{in:['PENDING','PROCESSING']},AND:[
    {payload:{path:['depositDraftId'],equals:id}},{payload:{path:['depositFingerprint'],equals:hash}},
  ]},select:{id:true}});
}

export async function queueWebDeposit(id: string, bytes: Uint8Array, name: string) {
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new HttpError(413, 'Taille maximale : 10 Mo par pièce.');
  const mimeType = fileMime(bytes);
  if (!mimeType) throw new HttpError(415, 'Formats acceptés : PDF, JPEG et PNG.');
  const hash = createHash('sha256').update(bytes).digest('hex');
  await assertDepositOpen(id);
  if (await existing(db, id, hash)) return false;
  const storageKey = await storeFile(bytes);
  let retained = false;
  try {
    retained = await serializable(async tx => {
      const draft = await tx.whatsAppDraft.findFirst({where:draftFilter(id),select:{bindingId:true,userId:true,ocrState:true,binding:{select:{userId:true}}}});
      if (!draft || draft.userId !== draft.binding.userId) throw new HttpError(404, 'Lien expiré ou dossier fermé.');
      if (await existing(tx,id,hash)) return false;
      const queued = await tx.whatsAppInbound.count({where:{bindingId:draft.bindingId,status:{in:['PENDING','PROCESSING']}}});
      const files = await tx.whatsAppFile.count({where:{draftId:id}});
      // The same versioned update also makes concurrent web uploads conflict/retry.
      if (queued >= 20 || files+queued >= 20) throw new HttpError(429, 'Limite de pièces atteinte : réessayez après la lecture en cours.');
      const monthly = await tx.whatsAppFile.count({ where: { draft: { userId: draft.userId }, createdAt: { gt: new Date(Date.now() - 30 * 86400_000) } } });
      if(monthly+queued>=100)throw new HttpError(429, 'Limite de pièces atteinte. Contactez votre interlocuteur.');
      const jobId='deposit:'+randomUUID(), now = new Date();
      await tx.whatsAppDraft.update({where:{id},data:{version:{increment:1},reviewedVersion:null,reviewSnapshot:Prisma.DbNull,
        ocrState:{...(draft.ocrState as Prisma.JsonObject),webDepositReviewRequired:true}}});
      await tx.whatsAppInbound.create({data:{id:jobId,bindingId:draft.bindingId,messageAt:now,payload:{
        id:jobId,type:'document',storageKey,mimeType,bytes:bytes.length,
        fileName:name.replace(/[\x00-\x1f/\\]/g,'_').slice(0,100)||'piece',
        depositDraftId:id,depositFingerprint:hash,
      }}});
      return true;
    });
    return retained;
  } finally { if (!retained) await removeFile(storageKey).catch(()=>undefined); }
}
