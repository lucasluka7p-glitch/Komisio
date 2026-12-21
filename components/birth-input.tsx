import {useState} from 'react';
import {birthValue,displayBirth} from '@/lib/birth-date';

export function BirthInput({value,change,required,disabled,yearOnly=false}:{
  value:string;change:(value:string)=>void;required?:boolean;disabled?:boolean;yearOnly?:boolean
}){
  const [typing,setTyping]=useState<string|null>(null);
  const invalid=!!value&&!birthValue(value,yearOnly);
  return <input type="text" inputMode="numeric" autoComplete="off" maxLength={32}
    placeholder={yearOnly?'JJ/MM/AAAA ou année':'JJ/MM/AAAA'}
    required={required} disabled={disabled} aria-invalid={invalid&&typing===null}
    value={typing??displayBirth(value)}
    onChange={event=>{
      const raw=event.target.value;
      setTyping(raw);
      change(birthValue(raw,yearOnly)??raw);
    }}
    onBlur={()=>setTyping(null)}
    ref={node=>{node?.setCustomValidity(invalid?'Vérifiez la date de naissance (JJ/MM/AAAA).':'');}}/>;
}
