import {communesByPostcode,geographicName} from './french-geography';
/** Resolve only an explicitly supplied postcode; never borrow an old address. */
export async function normalizePacketAddress(input:string){
 const match=/^(.*?)\s+(\d{5})\s*$/.exec(input.trim());if(!match)return input;
 const prefix=match[1].replace(/[,;]+$/,'').trim(),rows=await communesByPostcode(match[2]);
 const possibilities=rows.flatMap(town=>{
  const words=prefix.split(/\s+/);for(let i=2;i<words.length;i++){
   if(geographicName(words.slice(i).join(' '))===geographicName(town.nom)){const street=words.slice(0,i).join(' ');if(!/\b(?:de|du|des|la|le|les|d')$/i.test(street))return [{street,town}];}
  }return [];
 });
 if(possibilities.length===1){const {street,town}=possibilities[0];return `${street} ${match[2]} ${town.nom}`;}
 if(rows.length===1)return `${prefix} ${match[2]} ${rows[0].nom}`;
 return input;
}
