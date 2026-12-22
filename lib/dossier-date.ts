export const isBirthDate = (key:string) => /^(?:buyerBirthDate|birthDate|dateNaissance|cotiDateNaissance|ecraDateNaissance)$/i.test(key);

type DateField = {key:string;type?:string};
export const isDossierDate = (field:DateField) => field.type==='date'||isBirthDate(field.key);
export const fieldDateValue = (field:DateField,text:string) => isBirthDate(field.key)
  ? birthValue(text,field.type!=='date')
  : dateValue(text);

export function birthValue(text:string, yearOnly=false, today=new Date().toISOString().slice(0,10)) {
  const raw=text.trim();
  if(yearOnly && /^\d{4}$/.test(raw) && +raw>=1000 && raw<=today.slice(0,4)) return raw;
  const iso=dateValue(raw);
  return iso && iso<=today ? iso : null;
}

export function dateValue(text:string) {
  const raw=text.trim();
  const fr=/^(\d{2})([./ -]?)(\d{2})\2(\d{4})$/.exec(raw);
  const iso=fr?`${fr[4]}-${fr[3]}-${fr[1]}`:raw;
  if(!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(iso))return null;
  const date=new Date(iso+'T00:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().startsWith(iso)?iso:null;
}

export const displayDate = (value:string) => value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
