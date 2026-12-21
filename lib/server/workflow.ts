import type { Prisma } from '@prisma/client';
import { db } from './db';
export async function workflowSettings(tx:Prisma.TransactionClient=db){
 if(!process.env.DATABASE_URL)return null;
 return tx.workflowSettings.findUnique({where:{id:'platform'}});
}
export async function directProcessingEnabled(tx:Prisma.TransactionClient=db){return (await workflowSettings(tx))?.directProcessing===true;}

export async function automaticWhatsAppEnabled(tx:Prisma.TransactionClient=db){const settings=await workflowSettings(tx);return settings?.directProcessing===true&&settings.whatsappAutoSubmit===true;}
