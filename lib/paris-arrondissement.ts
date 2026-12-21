/** COG Paris municipal arrondissement code (75101 through 75120). */
export function parisBirthDistrict(input:string) {
  const clean=input.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
  const match=/^paris[\s-]+(0?[1-9]|1\d|20)(?:\s*(?:er|ere|e|eme|ieme))?(?:\s+arr(?:ondissement)?)?\.?$/i.exec(clean);
  if(!match)return null;
  const n=Number(match[1]);
  return {nom:`Paris ${n}${n===1?'er':'e'} Arrondissement`,code:'751'+String(n).padStart(2,'0'),codeDepartement:'75',codesPostaux:[] as string[]};
}
