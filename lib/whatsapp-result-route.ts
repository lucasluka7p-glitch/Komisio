export type ResultRoute={botId:string;conversation:string;groupId:string|null};
export type ResultBinding=ResultRoute & {id:string};

export function resultDestinations<T extends ResultBinding>(bindings:T[]):T[]{
 const seen=new Set<string>();
 return bindings.filter(binding=>{
  const key=JSON.stringify([binding.botId,binding.conversation]);
  if(seen.has(key))return false;
  seen.add(key);return true;
 });
}

/** One authorised group wins over private conversations; never guess between groups. */
export function automaticResultDestination<T extends ResultBinding>(bindings:T[]):T|undefined{
 const destinations=resultDestinations(bindings),groups=destinations.filter(binding=>binding.groupId!==null);
 return groups.length===1?groups[0]:groups.length===0&&destinations.length===1?destinations[0]:undefined;
}

export function exactResultDestination<T extends ResultBinding>(bindings:T[],route:ResultRoute):T|undefined{
 return bindings.find(binding=>binding.botId===route.botId&&binding.conversation===route.conversation&&binding.groupId===route.groupId);
}
