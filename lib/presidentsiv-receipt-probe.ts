/** Shape only: never emit supplier response data or customer identifiers. */
const rootFields=['receiptId','receiptIds','receipt','receipts','files','documents','attachments','result','output','downloadUrl','pdfUrl','receiptUrl','hasReceipt','hasReceipts','receiptAvailable'] as const;
const objectFields=['id','fileId','receiptId','receiptIds','receipt','receipts','files','documents','attachments','url','downloadUrl','mimeType','pdfUrl'] as const;
function record(x:unknown):x is Record<string,unknown>{return !!x&&typeof x==='object'&&!Array.isArray(x);}
function shape(x:unknown):Record<string,unknown>|undefined{
 if(x===undefined)return undefined;
 if(x===null)return {form:'null'};
 if(typeof x==='string')return {form:x===''?'empty':/^[a-zA-Z0-9_-]{1,120}$/.test(x)?'id_shape':/^https?:\/\//i.test(x)?'url_shape':'other_text'};
 if(typeof x==='number')return {form:Number.isSafeInteger(x)&&x>0?'positive_integer':'other_number'};
 if(typeof x==='boolean')return {form:'boolean',set:x};
 if(Array.isArray(x))return {form:'array',count:Math.min(x.length,100),examples:x.slice(0,3).map(y=>record(y)?{form:'object',keys:objectFields.filter(key=>Object.hasOwn(y,key))}:Array.isArray(y)?{form:'nested_array'}:shape(y))};
 if(record(x))return {form:'object',keys:objectFields.filter(key=>Object.hasOwn(x,key))};
 return {form:'other'};
}
export function providerReceiptProbe(result:unknown){
 if(!record(result)||result.status!=='COMPLETED')return null;
 const shapeFields=Object.fromEntries(rootFields.filter(key=>Object.hasOwn(result,key)).map(key=>[key,shape(result[key])]));
 const unknownDocumentKeys=Object.keys(result).filter(k=>/receipt|document|pdf|attach|download|file|justific|result/i.test(k)&&!(rootFields as readonly string[]).includes(k)).length;
 const knownStringId=typeof result.receiptId==='string'&&/^[a-zA-Z0-9_-]{1,120}$/.test(result.receiptId)||Array.isArray(result.receiptIds)&&result.receiptIds.some(x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,120}$/.test(x));
 if(knownStringId)return null;
 return {event:'komisio_siv24_receipt_contract',shape:shapeFields,unknownDocumentKeys:Math.min(unknownDocumentKeys,100)};
}
