import {z} from 'zod';
import {requireUser} from '@/lib/server/auth';
import {body,handle,json,HttpError} from '@/lib/server/http';
import {db} from '@/lib/server/db';
import {preparePresidentSiv,PRESIDENTSIV_SERVICE_MAP} from '@/lib/presidentsiv';
import {providerCanonicalText,providerMessageDefinitions,parseProviderMessage} from '@/lib/server/whatsapp-provider';
import {parseWhatsAppIntake} from '@/lib/whatsapp-intake';
import {addressCommune,birthCommune,departmentFromInput} from '@/lib/server/french-geography';

const requestSchema=z.object({
 serviceId:z.string().min(1).max(100),
 text:z.string().trim().max(5000),
 values:z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/),z.string().max(5000))
}).strict();

// Suggestions only. The client sees and can edit every value before submitting.
export const POST=handle(async(request:Request)=>{
 await requireUser(request);
 const {serviceId,text,values}=requestSchema.parse(await body(request));
 if(!Object.hasOwn(PRESIDENTSIV_SERVICE_MAP,serviceId)||!await db.service.findFirst({where:{id:serviceId,active:true}}))
   throw new HttpError(400,'Démarche indisponible.');
 const order={serviceId,number:1,customerName:''};
 const initial=preparePresidentSiv({...order,fields:{}},values);
 const parsed=parseWhatsAppIntake(providerCanonicalText(text,initial),providerMessageDefinitions(serviceId),{}, {pendingFieldKey:null,explicitEdit:false,allowPromptedValue:false});
 const answers=parseProviderMessage(order,{},values,text,parsed.fields,null,false);
 const suggestions=preparePresidentSiv({...order,fields:parsed.fields},answers);
 const next:Record<string,string>={};
 for(const field of suggestions.fields)if(field.value&&!values[field.key])next[field.key]=field.value;
 const combined={...next,...Object.fromEntries(Object.entries(values).filter(([,v])=>v))};
 const {lieuNaissanceCommune:place,lieuNaissanceDepartement:dept,adresseVille:city,adresseCodePostal:zip}=combined;
 if(place&&place.length<=90&&combined.neEtranger!=='true'&&!dept&&/^[\p{L} ’'-]+$/u.test(place)){
  const town=await birthCommune(place);
  if(town){next.lieuNaissanceDepartement=town.codeDepartement;if(!combined.neEtranger)next.neEtranger='false';}
 }
 if(dept&&!/^\d{2,3}$|^2[AB]$/.test(dept)&&dept.length<=60){
   const code=await departmentFromInput(dept);
   if(code)next.lieuNaissanceDepartement=code;
 }
 if(city&&/^[\p{L} ’'-]{1,90}$/u.test(city)&&/^\d{5}$/.test(zip)){
   const town=await addressCommune(city,zip);
   if(town&&town.nom.toUpperCase()!==city.toUpperCase())next.adresseVille=town.nom;
 }
 return json({next});
});
