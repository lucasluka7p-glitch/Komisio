import { requireUser } from './auth';
import { verifyDossierAccessToken } from './whatsapp-deposit-token';
import { db } from './db';
import { HttpError } from './http';

export function bearerToken(request:Request) {
  const raw=request.headers.get('authorization')||'';
  return raw.startsWith('Bearer ') ? raw.slice(7) : null;
}

// Scope is always the exact draft ID, never a user, an order list, or a full session.
export async function dossierActor(request:Request, id:string, allowPasswordChange=false) {
  const token=bearerToken(request);
  if(token===null){
    const user=await requireUser(request,false,allowPasswordChange);
    return {id:user.id,admin:user.role==='ADMIN',guest:false,changePassword:user.mustChangePassword&&user.role!=='ADMIN'};
  }
  if(verifyDossierAccessToken(token)!==id) throw new HttpError(404,'Lien de dossier invalide.');
  const draft=await db.whatsAppDraft.findFirst({
    where:{id,serviceId:'carte-grise',binding:{active:true,bot:{enabled:true,archived:false}},user:{accessReady:true,disabled:false}},
    select:{userId:true,binding:{select:{userId:true}}},
  });
  if(!draft||draft.binding.userId!==draft.userId) throw new HttpError(404,'Lien de dossier indisponible.');
  return {id:draft.userId,admin:false,guest:true,changePassword:false};
}
