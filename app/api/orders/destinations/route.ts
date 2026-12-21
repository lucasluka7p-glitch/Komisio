import {resultDestinations} from '@/lib/whatsapp-result-route';
import {resultRouteWhere} from '@/lib/server/whatsapp-result-route';
import {requireUser} from '@/lib/server/auth';
import {db} from '@/lib/server/db';
import {handle,json} from '@/lib/server/http';
import {whatsappConfigured} from '@/lib/server/whatsapp-transport';

export const GET=handle(async(request:Request)=>{
 const user=await requireUser(request);
 if(!whatsappConfigured())return json([]);
 const rows=await db.whatsAppBinding.findMany({
  where:resultRouteWhere(user.id),
  select:{id:true,botId:true,conversation:true,groupId:true,phone:true,bot:{select:{name:true}}},
  orderBy:[{createdAt:'asc'},{id:'asc'}]
 });
 return json(resultDestinations(rows).map(row=>{
  const suffix=(row.groupId||row.phone).split('@')[0].slice(-6);
  return {id:row.id,group:!!row.groupId,label:row.bot.name+' · '+(row.groupId?'Groupe':'Numéro privé')+' …'+suffix};
 }));
});
