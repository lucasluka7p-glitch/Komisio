type Field={key:string;label:string;type?:string};
const clean=(value:string)=>value.replace(/\p{Cf}/gu,'').replace(/\r\n?/g,'\n').trim();
const privateField=(key:string)=>/password|mot.?de.?passe|secret|token|api.?key|\botp\b|session|credential/i.test(key);
export function supplierPacket(order:{number:number;serviceName:string;customerName:string;fields:unknown;formSnapshot:unknown;quoteItems?:unknown}){
 const values=order.fields&&typeof order.fields==='object'&&!Array.isArray(order.fields)?order.fields as Record<string,string>:{};
 const snapshot=order.formSnapshot as {fields?:Field[]}|null,definitions=Array.isArray(snapshot?.fields)?snapshot.fields:[];
 const title=`📁 Dossier #${order.number}${values.registration?' · '+clean(values.registration).replace(/\n/g,' ').slice(0,40):''}`;
 const lines=[title,`🧾 ${clean(order.serviceName)}`,`👤 ${clean(order.customerName)}`,''];
 if(Array.isArray(order.quoteItems))for(const item of order.quoteItems)if(item&&typeof item.label==='string')lines.push('🧩 Prestation complémentaire : '+clean(item.label));
 for(const field of definitions){
  if(privateField(field.key)||privateField(field.label)||!values[field.key]?.trim())continue;
  let value=clean(values[field.key]);if(field.type==='date'&&/^\d{4}-\d{2}-\d{2}$/.test(value))value=value.slice(8)+'/'+value.slice(5,7)+'/'+value.slice(0,4);
  lines.push(`${clean(field.label)} : ${value}`);
 }
 const chunks:string[]=[];let body='';
 for(const line of lines){let remaining=line;do{const room=3400-body.length;if(remaining.length+1<=room){body+=(body?'\n':'')+remaining;remaining='';}else if(body){chunks.push(body);body='';}else{chunks.push(remaining.slice(0,3400));remaining=remaining.slice(3400);}}while(remaining);}
 if(body)chunks.push(body);
 return chunks.map((body,index)=>index?`${title} · informations ${index+1}/${chunks.length}\n${body}`:body);
}
