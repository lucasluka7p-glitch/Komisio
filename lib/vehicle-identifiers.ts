/** Extract an unambiguous French identifier without retaining neighbouring data. */
export function registrationNumber(input:string):string|null{
  const text=input.toUpperCase().replace(/[‐‑‒–—−]/g,'-');
  const values=new Set<string>();
  for(const match of text.matchAll(/\b([A-Z]{2})[ -]?(\d{3})[ -]?([A-Z]{2})\b/g))values.add(match[1]+'-'+match[2]+'-'+match[3]);
  if(!values.size)for(const match of text.matchAll(/\b(\d{1,4})\s?([A-Z]{1,3})\s?(\d{2,3})\b/g))values.add(match[1]+match[2]+match[3]);
  return values.size===1?[...values][0]:null;
}
export function birthDateInReply(input:string):string|null{
  const found=[...input.matchAll(/\b(\d{2})[ /.-](\d{2})[ /.-]((?:19|20)\d{2})\b/g)];
  const values=new Set(found.map(m=>m[3]+'-'+m[2]+'-'+m[1]));
  if(values.size!==1)return null;
  const value=[...values][0],date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value&&value<=new Date().toISOString().slice(0,10)?value:null;
}
