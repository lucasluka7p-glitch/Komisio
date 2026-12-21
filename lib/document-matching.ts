export const supportingDocument = { key: 'supporting_document', label: 'Autre justificatif ou dossier PDF', type: 'document' as const, required: false };
export const excludedDocument = {key:'excluded_document',label:'Hors dossier',type:'document' as const,required:false};
export function includedDocument(file:{fieldKey?:string|null}){return file.fieldKey!==excludedDocument.key;}
export function documentMimeAccepted(type: string, mime: string) {
  return type === 'video' ? ['video/mp4', 'video/quicktime'].includes(mime) : type === 'image' ? ['image/jpeg', 'image/png', 'application/pdf'].includes(mime) : ['image/jpeg', 'image/png', 'application/pdf'].includes(mime);
}
export function documentMatches(definition: { key: string; type: string }, file: { fieldKey: string | null; detectedKeys?: string[]; mimeType: string }) {
  return includedDocument(file) && (file.fieldKey === definition.key || file.detectedKeys?.includes(definition.key) === true) && documentMimeAccepted(definition.type, file.mimeType);
}

/** Match the server's treatment of a combined scan until the reviewer reclassifies it. */
export function mappedDocumentMatches(
  definition: { key: string; type?: string },
  file: { fieldKey?: string | null; detectedKeys?: string[]; mimeType: string },
  selection: string,
) {
  const fieldKey = selection || null;
  return documentMatches({ key: definition.key, type: definition.type || "document" }, {
    mimeType: file.mimeType, fieldKey,
    detectedKeys: fieldKey === file.fieldKey ? file.detectedKeys : [],
  });
}
