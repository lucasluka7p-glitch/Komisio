import type {Prisma} from '@prisma/client';
import {HttpError} from './http';
import {rejectedBeforeCreation} from '../provider-billing';

export const correctionInclude={
  documents:{where:{kind:'DELIVERABLE'},select:{id:true}},
  walletReservation:{select:{status:true,amountCents:true}},
  presidentSivSubmissions:{orderBy:{createdAt:'desc'},select:{
    status:true,externalStatus:true,externalReference:true,importedReceipts:true,
    responseHttpStatus:true,responseCode:true,attempts:true,
  }},
} satisfies Prisma.OrderInclude;

type Source=Pick<Prisma.OrderGetPayload<{include:typeof correctionInclude}>,'status'|'documents'|'presidentSivSubmissions'>;
export function correctionState(order:Source){
  const rows=order.presidentSivSubmissions;
  if(order.status==='COMPLETED'||order.documents.length||rows.some(row=>
    row.externalStatus==='COMPLETED'||Object.keys(row.importedReceipts||{}).length)) return 'delivered';
  if(order.status==='CANCELLED')return 'withdrawn';
  if(!['PROCESSING','ACTION_REQUIRED'].includes(order.status))return 'unavailable';
  if(rows.length && rows.every(row=>{
    if(['UNKNOWN','SUBMITTING'].includes(row.status))return false;
    if(row.externalReference)return ['FAILED','REFUSED','CANCELLED'].includes(row.externalStatus||'');
    return !row.attempts||rejectedBeforeCreation(row.responseHttpStatus,row.responseCode);
  }))return 'replaceable';
  return 'pending';
}

export async function correctionSource(tx:Prisma.TransactionClient,id:string,userId:string){
  const order=await tx.order.findFirst({where:{id,userId},include:correctionInclude});
  if(!order)throw new HttpError(404,'Dossier introuvable sur votre compte.');
  const state=correctionState(order);
  if(state==='delivered')throw new HttpError(409,'Dossier terminé ou justificatif reçu. Aucune modification possible.');
  if(state==='unavailable')throw new HttpError(409,'Ce dossier n’est pas encore en traitement.');
  return {order,state};
}
