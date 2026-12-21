import type {Prisma} from '@prisma/client';
import {automaticResultDestination,exactResultDestination,resultDestinations,type ResultRoute} from '../whatsapp-result-route';
import {whatsappTransport} from './whatsapp-transport';

const DAY=86400_000;
export const resultRouteSelect={id:true,botId:true,conversation:true,groupId:true} as const;
export const resultRouteWhere=(userId:string)=>({
 userId,active:true,bot:{enabled:true,archived:false},
 ...(whatsappTransport()==='CLOUD'&&process.env.WHATSAPP_GROUPS_ENABLED!=='true'?{groupId:null}:{}),
});
const routeOrder=[{createdAt:'asc' as const},{id:'asc' as const}];

export async function notificationDestinations(tx:Prisma.TransactionClient,userId:string,orderId?:string){
 let route:ResultRoute|undefined;
 if(orderId){
  const order=await tx.order.findFirst({where:{id:orderId,userId},select:{formSnapshot:true}});
  if(!order)return [];
  const selected=(order.formSnapshot as {resultBindingId?:string|null}|null)?.resultBindingId;
  if(selected===null)return [];
  if(selected){
   const prior=await tx.whatsAppBinding.findFirst({where:{id:selected,userId},select:resultRouteSelect});
   if(!prior)return [];
   route=prior;
  }else{
   const draft=await tx.whatsAppDraft.findFirst({where:{orderId,userId,binding:{userId}},select:{binding:{select:resultRouteSelect}},orderBy:[{createdAt:'desc'},{id:'desc'}]});
   route=draft?.binding;
  }
 }
 const now=Date.now();
 const eligible=(binding:{lastInboundAt:Date|null})=>whatsappTransport()==='WEB'||(binding.lastInboundAt?.getTime()??0)>now-DAY+60000;
 const bindings=await tx.whatsAppBinding.findMany({
  where:{...resultRouteWhere(userId),...(route?{botId:route.botId,conversation:route.conversation,groupId:route.groupId}:{})},
  orderBy:routeOrder
 });
 if(!orderId)return resultDestinations(bindings.filter(eligible));
 if(!route){
  const destination=automaticResultDestination(bindings);
  if(!destination)return [];
  route=destination;
 }
 const binding=exactResultDestination(bindings.filter(eligible),route);
 return binding?[binding]:[];
}
