export const isBirthDate = (key:string) => /^(?:buyerBirthDate|birthDate|dateNaissance|cotiDateNaissance|ecraDateNaissance)$/i.test(key);

export function birthValue(text:string, yearOnly=false, today=new Date().toISOString().slice(0,10)) {
  const raw=text.trim();
  if(yearOnly && /^\d{4}$/.test(raw) && +raw>=1000 && raw<=today.slice(0,4)) return raw;
  const fr=/^(\d{2})([./ -]?)(\d{2})\2(\d{4})$/.exec(raw);
  const iso=fr?`${fr[4]}-${fr[3]}-${fr[1]}`:raw;
  if(!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(iso)||iso>today)return null;
  const date=new Date(iso+'T00:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().startsWith(iso)?iso:null;
}

export const displayBirth = (value:string) => value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
