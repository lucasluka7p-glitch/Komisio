import {PRESIDENTSIV_SERVICE_MAP} from './presidentsiv';
export function providerCapability(id:string,title=''){
 if(id==='situation-vehicule'&&/fiche|police|\bpo\b/i.test(title))return {mode:'manual',label:'À préciser : FIV ou non-gage',operation:null};
 const entry=Object.hasOwn(PRESIDENTSIV_SERVICE_MAP,id)?PRESIDENTSIV_SERVICE_MAP[id]:null;
 return entry?{mode:'automatic',label:entry.label,operation:entry.demarcheType}:{mode:'manual',label:'Traitement manuel',operation:null};
}
export const providerContractVersion='2026-11-22';
