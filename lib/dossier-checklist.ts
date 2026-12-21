import { mappedDocumentMatches } from './document-matching';
type Definition={key:string;label:string;type?:string;required:boolean};
type Piece={id:string;fileName:string;mimeType:string;fieldKey?:string|null;ocrStatus?:string;detectedKeys?:string[]};
export function dossierChecklist(templates:Definition[],files:Piece[],map:Record<string,string>){
  const missing=templates.filter(t=>t.required&&!files.some(f=>mappedDocumentMatches({...t,type:t.type||'document'},f,map[f.id]??f.fieldKey??'')));
  const unreadable=files.filter(f=>(map[f.id]??f.fieldKey)!=='excluded_document'&&['MANUAL_REQUIRED','FAILED'].includes(f.ocrStatus||''));
  return {missing,unreadable};
}
