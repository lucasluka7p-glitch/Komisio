import {useState} from 'react';
import {fieldDateValue,displayDate} from '@/lib/dossier-date';

export function DossierDateInput({value,change,required,disabled,field,id,'aria-invalid':ariaInvalid,'aria-describedby':describedBy,'data-wizard-key':wizardKey}:{
  value:string;change:(value:string)=>void;required?:boolean;disabled?:boolean;field:{key:string;type?:string};
  id?:string;'aria-invalid'?:boolean;'aria-describedby'?:string;'data-wizard-key'?:string
}){
  const [typing,setTyping]=useState<string|null>(null);
  const invalid=!!value&&!fieldDateValue(field,value);
  return <input type="text" inputMode="numeric" autoComplete="off" maxLength={32}
    placeholder={field.type!=='date'?'JJ/MM/AAAA ou année':'JJ/MM/AAAA'}
    required={required} disabled={disabled} aria-invalid={ariaInvalid||(invalid&&typing===null)||undefined} id={id} aria-describedby={describedBy} data-wizard-key={wizardKey}
    value={typing??displayDate(value)}
    onChange={event=>{
      const raw=event.target.value;
      setTyping(raw);
      change(fieldDateValue(field,raw)??raw);
    }}
    onBlur={()=>setTyping(null)}
    ref={node=>{node?.setCustomValidity(invalid?'Vérifiez la date (JJ/MM/AAAA).':'');}}/>;
}
