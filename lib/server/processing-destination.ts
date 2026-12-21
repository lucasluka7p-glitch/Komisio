import type { Prisma } from '@prisma/client';
import { workflowSettings } from './workflow';
import { queueSupplierDossier,queueSupplierSupplement,queueSupplierCancellation } from './supplier';
import { queuePresidentSivDossier,queuePresidentSivSupplement,queuePresidentSivCancellation } from './presidentsiv';

export async function queueProcessingDossier(tx:Prisma.TransactionClient,orderId:string){
 return (await workflowSettings(tx))?.processingDestination==='PRESIDENTSIV'?queuePresidentSivDossier(tx,orderId):queueSupplierDossier(tx,orderId);
}
export async function queueProcessingSupplement(tx:Prisma.TransactionClient,orderId:string,documentId?:string,note?:{id:string;text:string}){
 return (await workflowSettings(tx))?.processingDestination==='PRESIDENTSIV'?queuePresidentSivSupplement(tx,orderId,documentId,note):queueSupplierSupplement(tx,orderId,documentId,note);
}
export async function queueProcessingCancellation(tx:Prisma.TransactionClient,orderId:string){
 // Always record closure on a provider job that already exists, without a remote cancellation call.
 await queuePresidentSivCancellation(tx,orderId);
 return queueSupplierCancellation(tx,orderId);
}
