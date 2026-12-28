import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { fileMime, MAX_FILE_BYTES } from "./storage";
import { HttpError } from "./http";
import { extractDocumentFields, mergeDocumentExtractions, type DocumentExtraction, type DocumentRole } from "../document-extraction";
import { visionAvailable, readVisionImage, VisionReadError } from './vision-ocr';
import {checkOcrPreprocessing,measureTilt,prepareOcrImage} from './ocr-image';
import {measureMemoryOperation} from './memory-telemetry';
import { visionTextLayout, type VisionLine } from '../vision-layout';
import { applyVisionAiFallback, geminiFirstIdentityRole, isGeminiFirstEligible, mergeGeminiFirstWithLocal, resolveVisionAiConfig, getDraftVisionAiCallCount, writeVisionAiLog, type VisionAiFallbackLog, type VisionAiFallbackResult } from './vision-ai-fallback';
import { geminiFirstFallbackReason, SPECIAL_DOCUMENT_TYPES, type GeminiFirstFallbackReason } from './gemini-first';

const MAX_PIXELS = 20_000_000;
const MAX_SIDE = 7000;
const MAX_PAGES = 8;
const TOTAL_MS = 45_000;
const PROCESS_MS = 12_000;
const IMAGE_MS = 30_000;
const MAX_OUTPUT = 2 * 1024 * 1024;
const commandEnvironment = (command: string): NodeJS.ProcessEnv => {
  // The private Debian libraries belong to Tesseract. Poppler uses its host's
  // matching libraries, which may be newer than the bundled OCR distribution.
  const root = command === "tesseract" ? process.env.KOMISIO_OCR_ROOT : undefined;
  return { NODE_ENV: process.env.NODE_ENV ?? "production", PATH: `${root && isAbsolute(root) ? join(root, "usr/bin") + ":" : ""}/usr/local/bin:/usr/bin:/bin`, LANG: "C.UTF-8", OMP_THREAD_LIMIT: "1", ...(root && isAbsolute(root) ? { LD_LIBRARY_PATH: [join(root, "usr/lib/x86_64-linux-gnu"), join(root, "lib/x86_64-linux-gnu")].join(":"), TESSDATA_PREFIX: join(root, "usr/share/tesseract-ocr/5/tessdata") } : {}) };
};

/** Direct executable invocation only. Error messages deliberately exclude stderr and document text. */
function execute(command: string, args: string[], timeout: number, cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // Linux child limits bound native parser memory, CPU and temporary files.
    const node = command === process.execPath;
    let monitor: NodeJS.Timeout | undefined;
    // Windows fixtures use an explicit local toolchain. Production always requires Linux limits.
    const windowsBin = process.env.KOMISIO_TEST_OCR_BIN;
    const local = process.platform === "win32" && process.env.NODE_ENV !== "production"
      && !!windowsBin && isAbsolute(windowsBin)
      && ["tesseract", "pdfinfo", "pdftotext", "pdftoppm"].includes(command);
    const executable = local ? join(windowsBin, command + ".exe") : "prlimit";
    const argv = local ? args : [...(node ? [] : ["--as=536870912"]), "--cpu=12", "--fsize=33554432", "--nofile=64", "--", command, ...args];
    const env = local ? { NODE_ENV: process.env.NODE_ENV, PATH: windowsBin, SystemRoot: process.env.SystemRoot, TESSDATA_PREFIX: process.env.TESSDATA_PREFIX, OMP_THREAD_LIMIT: "1" } : commandEnvironment(command);
    const child = execFile(executable, argv, { cwd, timeout, maxBuffer: MAX_OUTPUT, encoding: "utf8", windowsHide: true, env }, (error, stdout) => {
      if (monitor) clearInterval(monitor);
      if (error) reject(new HttpError(503, "La lecture automatique locale a échoué ou dépassé sa limite. Complétez le dossier manuellement."));
      else resolve(stdout);
    });
    // V8 reserves virtual address space. Bound its heap and native image RSS separately.
    if (node && child.pid) monitor = setInterval(() => {
      void readFile(`/proc/${child.pid}/status`, "utf8").then(status => {
        if (Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] || 0) > 192 * 1024) child.kill("SIGKILL");
      }).catch(() => {});
    }, 100);
  });
}

type Availability = { enabled: boolean; available: boolean; pdf: boolean; preprocessing: boolean; vision?: boolean; languages: string[]; reason: "ready" | "disabled" | "unavailable" };
let cachedAvailability: { expiresAt: number; value: Availability } | null = null;
export async function documentOcrAvailability(): Promise<Availability> {
  if (process.env.WHATSAPP_OCR_ENABLED !== "true") return { enabled: false, available: false, pdf: false, preprocessing: false, languages: [], reason: "disabled" };
  if (cachedAvailability && cachedAvailability.expiresAt > Date.now()) return cachedAvailability.value;
  let value: Availability;
  try {
    const languagesOutput = await execute("tesseract", ["--list-langs"], 3000);
    const languages = languagesOutput.split(/\r?\n/).map(value => value.trim()).filter(value => /^(?:fra|eng)$/.test(value));
    if (!languages.length) throw new Error("No OCR language");
    let pdf = true;
    try { await execute("pdfinfo", ["-v"], 3000); await execute("pdftotext", ["-v"], 3000); await execute("pdftoppm", ["-v"], 3000); } catch { pdf = false; }
    let preprocessing = true;
    try { preprocessing = await checkOcrPreprocessing(); } catch { preprocessing = false; }
    value = { enabled: true, available: true, pdf, preprocessing, vision: await visionAvailable(), languages, reason: "ready" };
  } catch { value = { enabled: true, available: false, pdf: false, preprocessing: false, languages: [], reason: "unavailable" }; }
  cachedAvailability = { expiresAt: Date.now() + 60_000, value };
  return value;
}

export function documentImageDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } | null {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === "image/png") {
    if (data.length < 24 || data.toString("ascii", 12, 16) !== "IHDR") return null;
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 4 <= data.length) {
      if (data[offset++] !== 0xff) return null;
      while (offset < data.length && data[offset] === 0xff) offset++;
      if (offset >= data.length) return null;
      const marker = data[offset++];
      if (marker === 0xda || marker === 0xd9) return null;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > data.length) return null;
      const length = data.readUInt16BE(offset);
      if (length < 2 || offset + length > data.length) return null;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        if (length < 8) return null;
        return { width: data.readUInt16BE(offset + 5), height: data.readUInt16BE(offset + 3) };
      }
      offset += length;
    }
  }
  return null;
}

function checkedImage(bytes: Uint8Array, mime: string) {
  const size = documentImageDimensions(bytes, mime);
  if (!size || size.width <= 0 || size.height <= 0) throw new HttpError(400, "L’image reçue est illisible. Envoyez une nouvelle photo JPEG ou PNG.");
  if (size.width > MAX_SIDE || size.height > MAX_SIDE || size.width * size.height > MAX_PIXELS) throw new HttpError(413, "Photo trop grande pour la lecture automatique : maximum 20 mégapixels et 7 000 pixels par côté.");
}

/** Tesseract TSV offers per-word confidence without persisting its output. */
export function parseOcrTsv(tsv: string): { text: string; confidence: number } {
  const lines = new Map<string, { words: string[]; right: number; height: number }>();
  let confidenceTotal = 0, words = 0;
  for (const row of tsv.slice(0, MAX_OUTPUT).split(/\r?\n/).slice(1)) {
    const columns = row.split("\t");
    if (columns.length < 12 || columns[0] !== "5") continue;
    const confidence = Number(columns[10]);
    const text = columns.slice(11).join(" ").trim();
    if (!text || !Number.isFinite(confidence) || confidence < 0) continue;
    const key = columns.slice(1, 5).join(":");
    const left = Number(columns[6]), width = Number(columns[8]), height = Number(columns[9]);
    const line = lines.get(key) || { words: [], right: left, height };
    const gap = line.words.length && left - line.right > Math.max(12, Math.max(height, line.height) * 2) ? "\t" : line.words.length ? " " : "";
    line.words.push(gap + text); line.right = left + width; line.height = Math.max(line.height, height); lines.set(key, line);
    confidenceTotal += confidence; words++;
  }
  return { text: [...lines.values()].map(line => line.words.join("")).join("\n"), confidence: words ? Math.round(confidenceTotal / words) : 0 };
}

/** Word groups with their position, so both engines share the same page layout rules. */
export function ocrTsvLines(tsv: string): VisionLine[] {
  const groups: { words: string[]; left: number; top: number; right: number; bottom: number; height: number; scores: number[]; key: string }[] = [];
  for (const row of tsv.slice(0, MAX_OUTPUT).split(/\r?\n/).slice(1)) {
    const columns = row.split("\t");
    if (columns.length < 12 || columns[0] !== "5") continue;
    const [left, top, width, height, confidence] = columns.slice(6, 11).map(Number), text = columns.slice(11).join(" ").trim();
    if (!text || ![left, top, width, height, confidence].every(Number.isFinite) || confidence < 0) continue;
    const key = columns.slice(1, 5).join(":"), last = groups.at(-1);
    if (last && last.key === key && left - last.right <= Math.max(6, Math.min(height, last.height) * 1.1) && left >= last.left) {
      last.words.push(text); last.right = Math.max(last.right, left + width); last.top = Math.min(last.top, top); last.bottom = Math.max(last.bottom, top + height); last.height = Math.max(last.height, height); last.scores.push(confidence);
    } else groups.push({ words: [text], left, top, right: left + width, bottom: top + height, height, scores: [confidence], key });
  }
  return groups.slice(0, 1000).map(group => ({ text: group.words.join(" "), confidence: Math.round(group.scores.reduce((sum, value) => sum + value, 0) / group.scores.length), box: [[group.left, group.top], [group.right, group.top], [group.right, group.bottom], [group.left, group.bottom]] }));
}
/** Printed spaces lost by the photo engine. A second reading only says where spaces are, and only where every letter and digit agrees. */
export function restorePrintedSpaces(value: string, text: string): string | null {
  const letters = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const source = value.normalize('NFC'), wanted = letters(source), breaks = new Set<number>();
  for (const line of text.split(/\r?\n/)) {
    const words = line.trim().split(/\s+/).map(letters).filter(Boolean);
    // A line may start with the code of its box, or continue into the next column.
    for (let i = 0; i < words.length; i++) for (let j = words.length; j > i + 1; j--) {
      const run = words.slice(i, j), joined = run.join(''), at = wanted.indexOf(joined);
      if (joined.length < 6 || at < 0 || wanted.indexOf(joined, at + 1) >= 0) continue;
      let offset = at;
      for (const word of run.slice(0, -1)) { offset += word.length; breaks.add(offset); }
      break;
    }
  }
  if (!breaks.size) return null;
  let result = '', count = 0;
  for (const character of source) {
    const size = letters(character).length;
    if (size && breaks.has(count) && result && /[\p{L}\p{N}]$/u.test(result)) result += ' ';
    result += character; count += size;
  }
  return result === source ? null : result;
}
export type OcrDocument = DocumentExtraction & { page: number };
export type OcrResult = DocumentExtraction & { engine: 'tesseract-local' | 'hybrid-local' | 'vision-ai-fallback'; pagesProcessed: number; documents: OcrDocument[]; completed: boolean };
export async function extractDocument(bytes: Uint8Array, mimeType: string, _filename?: string, options: { role?: DocumentRole; identityRole?: DocumentRole; fieldsComplete?: boolean; localOnly?: boolean; draftId?: string | null; draftVisionAiCalls?: number; sourceFieldKey?: string | null; preliminaryGeminiFirst?: boolean } = {}): Promise<OcrResult> {
  if (!bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) throw new HttpError(413, 'Pièce vide ou trop volumineuse : maximum 10 Mo.');
  const actualMime = fileMime(bytes);
  if (!actualMime || actualMime !== mimeType || !['image/jpeg', 'image/png', 'application/pdf'].includes(actualMime)) throw new HttpError(400, 'Lecture automatique : formats acceptés PDF, JPEG et PNG valides.');
  if (actualMime !== 'application/pdf') checkedImage(bytes, actualMime);
  const aiOptions = {
    bytes,
    mimeType: actualMime,
    role: options.role,
    identityRole: options.identityRole,
    draftId: options.draftId,
    draftVisionAiCalls: options.draftVisionAiCalls,
    sourceFieldKey: options.sourceFieldKey,
    localOnly: options.localOnly && !options.preliminaryGeminiFirst,
  };
  if (process.env.WHATSAPP_OCR_ENABLED !== 'true') throw new HttpError(503, 'La lecture automatique est désactivée.');
  const firstEligible = isGeminiFirstEligible(aiOptions);
  let availability!: Availability;
  let availabilityError: HttpError | null = null;
  const loadAvailability = async () => {
    if (availability) return;
    availability = await documentOcrAvailability();
    if (!availability.available || (actualMime === 'application/pdf' && !availability.pdf))
      availabilityError = new HttpError(503, availability.reason === 'disabled' ? 'La lecture automatique est désactivée.' : 'La lecture automatique locale est indisponible.');
  };
  if (!firstEligible) {
    await loadAvailability();
    if (availabilityError) throw availabilityError;
  }
  return measureMemoryOperation(
    'ocr_extract_document',
    { mimeCategory: actualMime === 'application/pdf' ? 'pdf' : 'image', inputBytes: bytes.byteLength },
    async () => {
  const directory = await mkdtemp(join(tmpdir(), 'komisio-ocr-'));
  const startedAt = Date.now();
  let deadline = Date.now() + TOTAL_MS;
  let localOcrRan = false;
  const warnings: string[] = [], documents: OcrDocument[] = [];
  let visionUsed = false, interrupted = false;
  const run = async (command: string, args: string[], budget = PROCESS_MS) => {
    const remaining = deadline - Date.now();
    if (remaining < 250) throw new HttpError(503, 'Temps de lecture dépassé.');
    return execute(command, args, Math.min(budget, remaining), directory);
  };
  const parse = (text: string, confidence: number): DocumentExtraction => {
    let value = extractDocumentFields(text, options.role || 'unknown', confidence);
    if (value.documentType === 'identity' && (options.role || 'unknown') === 'unknown' && options.identityRole) value = extractDocumentFields(text, options.identityRole, confidence);
    // The reverse side of an ID may contain an address without repeating its title.
    if (value.documentType === 'unknown' && options.identityRole && /(?:ADRESSE|DOMICILE)[\s\S]{0,400}\b\d{5}\b/i.test(text) && /DELIVR|D[ÉE]LIVR|IDENTIT[ÉE]|VALIDIT[ÉE]|D[ÉE]LIVRANCE/i.test(text)) value = extractDocumentFields(text, options.identityRole, confidence);
    return value;
  };
  const useful = (value: DocumentExtraction) => new Set([...Object.keys(value.fields),...Object.keys(value.providerFields||{})]).size;
  async function readImage(path: string, page: number, budget = IMAGE_MS) {
    localOcrRan = true;
    const imageDeadline = Math.min(deadline, Date.now() + budget);
    const imageRun = (command: string, args: string[], budget = PROCESS_MS) => {
      const remaining = imageDeadline - Date.now();
      if (remaining < 250) throw new HttpError(503, 'Temps de lecture photo atteint.');
      return run(command, args, Math.min(budget, remaining));
    };
    const prepare=(input:string,output:string,mode='0',extra='false')=>{
      if(imageDeadline-Date.now()<500)throw new HttpError(503,'Temps de lecture photo atteint.');
      return prepareOcrImage(input,output,mode,extra,Math.min(4,Math.ceil((imageDeadline-Date.now())/1000)));
    };
    let image = path;
    const language = availability.languages.includes('fra') ? 'fra' : 'eng';
    const candidates: DocumentExtraction[] = [];
    let visualResult: DocumentExtraction | undefined;
    if (!options.localOnly && availability.vision && imageDeadline - Date.now() > 9000) {
      try {
        // Neural OCR receives the original photo; monochrome contrast changes can erase fine registration text.
        let visual,visionInput=path;
        try { visual = await readVisionImage(path, Math.min(15000, imageDeadline - Date.now() - 8000)); }
        catch (error) {
          // One smaller colour view handles a memory-limited engine. Busy/timeouts
          // go straight to the native fallback instead of adding requests to its queue.
          if (!(error instanceof VisionReadError) || !error.capacityLimited || !availability.preprocessing || imageDeadline - Date.now() < 7000) throw error;
          const reduced = join(directory, 'vision-safe-' + page + '.png');
          await prepare(path,reduced,'vision-safe');
          visionInput=reduced;
          visual = await readVisionImage(reduced, Math.min(12000, imageDeadline - Date.now() - 3000));
        }
        let value = mergeDocumentExtractions([visual, ...visual.alternates].map(reading => parse(reading.text, reading.confidence)));
        // Neural OCR sometimes joins all given names on an acknowledgement.
        // A short native pass may restore printed spaces only when every letter
        // agrees; it never invents a different identity or another person's data.
        if(value.documentType==='sale'&&value.providerFields?.recordedBuyerFirstName&&!/\s/.test(value.providerFields.recordedBuyerFirstName)&&imageDeadline-Date.now()>6000){
          try{
            const native=parseOcrTsv(await imageRun('tesseract',[path,'stdout','-l',language,'--psm','11', '-c', 'tessedit_create_tsv=1'],4500));
            if(native.confidence>=65){
              const alternative=parse(native.text,native.confidence);
              for(const key of ['recordedBuyerFirstName','recordedBuyerLastName']){
                const before=value.providerFields?.[key],after=alternative.providerFields?.[key];
                if(before&&after&&/\s/.test(after)&&before.normalize('NFC').toUpperCase().replace(/\s/g,'')===after.normalize('NFC').toUpperCase().replace(/\s/g,''))value.providerFields![key]=after;
              }
            }
          }catch{/* Keep the first reading and the original private document. */}
        }
        // Small print also loses the space between two words. A joined holder name is
        // separated by the native engine or left to the person.
        const joinedName=value.documentType==='registration'&&value.fields.holderIdentity&&/^\p{L}{8,}$/u.test(value.fields.holderIdentity)?value.fields.holderIdentity:'';
        if(value.documentType==='registration'&&(value.fields.holderIdentity||value.fields.holderAddress)&&imageDeadline-Date.now()>6000){
          const bytes=await readFile(path),size=documentImageDimensions(bytes,bytes[0]===0x89?'image/png':'image/jpeg');
          const small=!!size&&Math.max(size.width,size.height)<1400,joined=/\p{L}{13,}|\d\p{L}{3,}/u.test((value.fields.holderIdentity||'')+' '+(value.fields.holderAddress||''));
          if(joinedName||joined||small)try{
            let nativeInput=path;
            if(availability.preprocessing){nativeInput=join(directory,'spaces-'+page+'.png');await prepare(path,nativeInput);}
            const native=parseOcrTsv(await imageRun('tesseract',[nativeInput,'stdout','-l',language,'--psm','11', '-c', 'tessedit_create_tsv=1'],6000));
            for(const key of ['holderIdentity','holderAddress'] as const){
              const before=value.fields[key],after=before&&restorePrintedSpaces(before,native.text);
              if(after){value.fields[key]=after;if(value.providerFields?.[key]===before)value.providerFields[key]=after;}
            }
          }catch{/* Keep the first reading and the original private document. */}
        }
        if(joinedName&&value.fields.holderIdentity===joinedName&&!/(?:SARL|SASU?|EURL|SCI|SNC|SOCIETE|ASSOCIATION|GARAGE|AUTO)/i.test(joinedName)){
          const score=value.fieldConfidence.holderIdentity;
          delete value.fields.holderIdentity;delete value.providerFields?.holderIdentity;delete value.providerFields?.holderPersonType;
          value.fieldConfidence.holderIdentity=score;
          value.warnings.push('Nom et prénom du titulaire collés à la lecture : identité à saisir.');
        }
        // Refine a small document surrounded by background. A single colour crop
        // restores readable text without sending a larger tensor to the engine.
        if(visionInput!==path&&value.documentType==='registration'&&!value.fields.holderIdentity&&visual.bounds&&availability.preprocessing&&imageDeadline-Date.now()>9000){
          const size=documentImageDimensions(await readFile(visionInput),'image/png'),bounds=visual.bounds;
          if(size){
            const left=Math.max(0,bounds.left/size.width-.025),top=Math.max(0,bounds.top/size.height-.025),right=Math.min(1,bounds.right/size.width+.025),bottom=Math.min(1,bounds.bottom/size.height+.025),area=(right-left)*(bottom-top);
            if(area>=.15&&area<.8&&right-left>=.2&&bottom-top>=.2){
              try{
                const cropped=join(directory,'vision-region-'+page+'.png');
                await prepare(path,cropped,'vision-region',JSON.stringify([left,top,right-left,bottom-top]));
                const refined=await readVisionImage(cropped,Math.min(12000,imageDeadline-Date.now()-3000));
                value=mergeDocumentExtractions([value,...[refined,...refined.alternates].map(reading=>parse(reading.text,reading.confidence))]);
              }catch{/* Keep the first reading; the stored original remains available. */}
            }
          }
        }
        // The detachable coupon repeats the formula in small print. Read that
        // region once at its own scale, without changing any other vehicle fact.
        if(value.documentType==='registration'&&value.fields.registration&&!value.fields.formulaNumber&&!value.conflicts?.includes('formulaNumber')&&availability.preprocessing&&imageDeadline-Date.now()>9000){
          try{
            const tail=join(directory,'registration-tail-'+page+'.png');await prepare(path,tail,'vision-registration-tail');
            const reading=await readVisionImage(tail,Math.min(14000,imageDeadline-Date.now()-3000));
            const coupon=mergeDocumentExtractions([reading,...reading.alternates].map(r=>extractDocumentFields(r.text,'registration',r.confidence)));
            if(coupon.fields.formulaNumber&&(!coupon.fields.registration||coupon.fields.registration===value.fields.registration)&&!coupon.conflicts?.includes('registration')){
              const formula=coupon.fields.formulaNumber,score=coupon.fieldConfidence.formulaNumber;
              value=mergeDocumentExtractions([value,{...coupon,warnings:[],fields:{formulaNumber:formula},fieldConfidence:{formulaNumber:score},conflicts:[],providerFields:{formulaNumber:formula},providerConfidence:{formulaNumber:score},providerConflicts:[]}]);
            }
          }catch{/* Keep the first reading and proceed to the native fallback. */}
        }
        if (useful(value)||value.documentType==='address'||value.documentType==='registration_request') visionUsed = true;
        if(['address','registration_request'].includes(value.documentType)&&visual.confidence>=65){
          if(!useful(value))value.warnings.push('Document identifié ; les données manuscrites non fiables restent à confirmer.');
          documents.push({...value,page});return;
        }
        const completeVehicle = value.documentType !== 'registration' || (value.fields.registration && value.fields.vin && value.fields.formulaNumber);
        if(options.fieldsComplete&&visual.confidence>=50&&useful(value)){documents.push({...value,page});return;}
        const completeIdentity = value.documentType !== 'identity' || (options.identityRole==='holder_identity'||options.role==='holder_identity' ? !!value.fields.holderIdentity : !!((value.fields.buyerLastName||value.fields.lastName)&&(value.fields.buyerFirstName||value.fields.firstName)&&(value.fields.buyerBirthDate||value.fields.birthDate)));
        const missingHolder = value.documentType === 'registration' &&
          (!value.fields.holderIdentity || !value.fields.holderAddress);
        if (useful(value) >= 2 && completeVehicle && completeIdentity && !missingHolder) {
          documents.push({ ...value, page }); return;
        }
        // A partial neural result must not disable the native lighting or rotation passes.
        if (useful(value) || value.conflicts?.length || value.providerConflicts?.length) visualResult = value;
      } catch { warnings.push('Lecture photo complémentaire indisponible ; poursuite avec le moteur local.'); }
    }
    if (availability.preprocessing) {
      const prepared = join(directory, 'prepared-' + page + '.png');
      try { await prepare(path,prepared); image = prepared; }
      catch { warnings.push('Préparation de la photo incomplète : lecture de l’original.'); }
      // The native engine splits the lines of a tilted page: straighten it before reading.
      try {
        const tilt = image === prepared ? await measureTilt(prepared) : 0;
        if (Math.abs(tilt) >= 1) { const straight = join(directory, 'straight-' + page + '.png'); await prepare(prepared,straight,'deskew',String(-tilt)); image = straight; }
      } catch { /* Keep the prepared page. */ }
    }
    let successfulPasses = 0;
    async function recognize(input: string, mode: string) {
      const tsv = await imageRun('tesseract', [input, 'stdout', '-l', language, '--psm', mode, '-c', 'tessedit_create_tsv=1']);
      successfulPasses++;
      const result = parseOcrTsv(tsv);
      const text = result.text, plain = parse(text, result.confidence);
      const layout = visionTextLayout(ocrTsvLines(tsv)), placed = layout.trim() ? parse(layout, result.confidence) : plain;
      // Even at low overall confidence the parser may recover check-digit validated zones.
      if (result.confidence < 35 && !useful(plain) && !useful(placed)) return;
      // Positions separate the columns of a certificate. Reading order alone may merge them.
      candidates.push(useful(placed) >= useful(plain) ? placed : plain);
    }
    try { await recognize(image, '11'); } catch { warnings.push('Une première lecture a atteint sa limite.'); }
    if(options.fieldsComplete && !visualResult && candidates.some(useful)){
      documents.push({...mergeDocumentExtractions(candidates),page});return;
    }
    if (availability.preprocessing && !candidates.some(c => useful(c) >= 3) && imageDeadline - Date.now() > 5000) {
      try {
        const balanced = join(directory, 'balanced-' + page + '.png');
        await prepare(image, balanced, 'lighting');
        const previous = candidates.length;
        await recognize(balanced, '6');
        if (candidates.length > previous && useful(candidates.at(-1)!)) image = balanced;
      } catch { /* Continue with the unmodified page. */ }
    }
    if (Math.max(0, ...candidates.map(useful)) < 3 && imageDeadline - Date.now() > 4000) {
      try {
        const osd = await imageRun('tesseract', [image, 'stdout', '-l', 'osd', '--psm', '0'], 3000);
        const rotate = osd.match(/^Rotate:\s*(90|180|270)$/m)?.[1];
        const confidence = Number(osd.match(/^Orientation confidence:\s*([\d.]+)/m)?.[1] || 0);
        if (rotate && confidence >= (candidates.some(useful) ? 8 : 1) && availability.preprocessing) {
          const oriented = join(directory, 'oriented-' + page + '.png');
          await prepare(image,oriented,rotate);
          image = oriented;
        }
      } catch { /* Short documents often do not contain enough orientation clues. */ }
      try { await recognize(image, '6'); } catch { warnings.push('Lecture complémentaire incomplète.'); }
    }
    for (const degrees of ['90', '270', '180']) {
      // Orientation clues are often too short. Try the remaining directions only while nothing was read.
      if (candidates.some(value => useful(value) >= 2) || !availability.preprocessing || imageDeadline - Date.now() < 6000) break;
      const turned = join(directory, 'turned-' + degrees + '-' + page + '.png'), before = candidates.length;
      try {
        await prepare(image, turned, degrees); await recognize(turned, '11');
        // Nothing useful came from the other directions: their noise must not contradict this one.
        if (candidates.length > before && useful(candidates.at(-1)!) >= 2) { candidates.splice(0, candidates.length - 1); image = turned; }
      } catch { /* Try the next direction. */ }
    }
    if (!candidates.some(useful) && availability.preprocessing && imageDeadline - Date.now() > 5000) {
      const contrast = join(directory, 'contrast-' + page + '.png');
      try { await prepare(image,contrast,'0','true'); await recognize(contrast, '6'); } catch {}
    }
    const native = mergeDocumentExtractions(candidates);
    const value = visualResult ? combinePhotoReadings(visualResult, native) : native;
    if (!useful(value)) {
      if (!successfulPasses) interrupted = true;
      value.warnings.push('Page ' + page + ' : photographiez la pièce entière, à plat, sans reflet, avec le texte bien net.');
    }
    documents.push({ ...value, page });
  }
  let pagesProcessed = 0;
  let first: VisionAiFallbackResult | undefined;
  let firstLog: VisionAiFallbackLog | undefined;
  let fallbackReason: GeminiFirstFallbackReason | null = null;
  let firstLogWritten = false;
  const flushFirstLog = () => {
    if (!firstLog || firstLogWritten) return;
    firstLogWritten = true;
    writeVisionAiLog({
      ...firstLog,
      strategy: 'gemini_first',
      localOcrSkipped: !localOcrRan,
      localOcrFallbackReason: fallbackReason,
      totalLatencyMs: Math.max(0, Date.now() - startedAt),
    });
  };
  const combineLocal = () => {
    const identityAddress = options.identityRole === 'holder_identity' && documents.some(d => d.documentType === 'identity' && d.fields.holderAddress);
    const selected = identityAddress ? documents.map(d => {
      if (d.documentType !== 'registration') return d;
      const fields = { ...d.fields }; delete fields.holderAddress;
      return { ...d, fields, conflicts: d.conflicts?.filter(key => key !== 'holderAddress') };
    }) : documents;
    const merged = mergeDocumentExtractions(selected);
    return { ...merged, warnings: [...new Set([...merged.warnings, ...warnings])], completed: !interrupted };
  };
  const finish = (extraction: DocumentExtraction, used: boolean): OcrResult => {
    const finalDocuments: OcrDocument[] = used
      ? (documents.length
          ? documents.map((doc, idx) => (idx === 0 ? { ...doc, ...extraction } : doc))
          : [{ ...extraction, page: 1 }])
      : documents;
    return {
      ...extraction,
      warnings: [...new Set([...extraction.warnings, ...warnings])],
      engine: used ? 'vision-ai-fallback' : visionUsed ? 'hybrid-local' : 'tesseract-local',
      pagesProcessed,
      documents: finalDocuments,
      completed: !interrupted || used,
    };
  };
  try {
    const input = join(directory, actualMime === 'application/pdf' ? 'document.pdf' : actualMime === 'image/png' ? 'document.png' : 'document.jpg');
    await writeFile(input, bytes, { mode: 0o600 });
    const scans: number[] = [];
    const processed = new Set<number>();
    let pdfError: unknown;
    let pdfPages = 0;
    if (actualMime === 'application/pdf') {
      try {
        const info = await run('pdfinfo', [input]);
        const totalPages = Number(info.match(/^Pages:\s+(\d+)\s*$/m)?.[1]);
        if (!Number.isSafeInteger(totalPages) || totalPages < 1) throw new HttpError(400, 'PDF illisible.');
        pdfPages = Math.min(totalPages, MAX_PAGES);
        if (totalPages > MAX_PAGES) warnings.push('Le PDF contient ' + totalPages + ' pages. Seules les ' + MAX_PAGES + ' premières ont été lues automatiquement.');
        // Read every text layer before spending the budget on expensive scans.
        // Keep direct observations even when rendering or OCR fails on the same page.
        for (let page = 1; page <= pdfPages; page++) {
          try {
            const text = await run('pdftotext', ['-f', String(page), '-l', String(page), '-layout', '-nopgbrk', input, '-'], 3000);
            const direct = parse(text, 90);
            if (useful(direct) || direct.conflicts?.length || direct.providerConflicts?.length) {
              documents.push({ ...direct, page });
              processed.add(page);
              if (text.trim().length >= 60 && useful(direct)) continue;
            }
          } catch { /* A missing or unreadable text layer can still be rendered. */ }
          scans.push(page);
        }
      } catch (error) {
        if (!firstEligible) throw error;
        pdfError = error;
      }
    }

    const nativeTypes = new Set(documents.map(d => d.documentType).filter(type => type !== 'unknown'));
    const nativeNeedsLocal = documents.some(d => SPECIAL_DOCUMENT_TYPES.includes(d.documentType)) || nativeTypes.size > 1;
    if (firstEligible && !nativeNeedsLocal) {
      const native = combineLocal();
      try {
        first = await applyVisionAiFallback({
          ...aiOptions,
          localResult: native,
          geminiFirst: true,
          logger: entry => { firstLog = entry; },
        });
      } catch {
        first = undefined;
        fallbackReason = 'error';
      }
      // Give the local safety net its own full time budget.
      deadline = Date.now() + TOTAL_MS;
      if (first) {
        if (first.outcome === 'timeout') fallbackReason = 'timeout';
        else if (first.outcome === 'skipped_cap') fallbackReason = 'skipped_cap';
        else if (first.outcome === 'error' || first.outcome === 'skipped_disabled') fallbackReason = 'error';
        else if (first.requiresLocalOcr === 'special_document' && first.used && geminiFirstFallbackReason(
          first.extraction,
          geminiFirstIdentityRole(options.role, options.identityRole, options.sourceFieldKey),
        ) === null) {
          // Gemini a signalé une pièce « spéciale » (ex. fiche / écran SIV) mais a déjà lu tous les champs
          // essentiels d'une pièce ordinaire : l'OCR local lent n'apporterait rien.
          fallbackReason = null;
        }
        else if (first.requiresLocalOcr) fallbackReason = first.requiresLocalOcr;
        else if (!first.used) fallbackReason = 'empty_result';
        else fallbackReason = geminiFirstFallbackReason(
          first.extraction,
          geminiFirstIdentityRole(options.role, options.identityRole, options.sourceFieldKey),
        );
      }
      const fullyNativePdf = actualMime === 'application/pdf' && !pdfError && scans.length === 0;
      if (!fallbackReason && first?.used) {
        pagesProcessed = actualMime === 'application/pdf' ? (pdfPages || 1) : 1;
        flushFirstLog();
        return finish(first.extraction, true);
      }
      if (fullyNativePdf) {
        // Native text is already the complete local reading; no image OCR is needed.
        pagesProcessed = processed.size;
        const merged = first ? mergeGeminiFirstWithLocal(native, first) : { extraction: native, used: false };
        flushFirstLog();
        return finish(merged.extraction, merged.used);
      }
      if (!first) {
        // An unexpected Gemini failure must still reach local OCR without another Gemini call.
        first = {
          extraction: native, used: false, outcome: 'error', triggeredReason: 'always_mode',
          filledKeys: [], provider: 'none', model: resolveVisionAiConfig().model, mode: 'always',
        };
      }
    }

    if (firstEligible) {
      try {
        if (pdfError) throw pdfError;
        await loadAvailability();
        if (availabilityError) throw availabilityError;
      } catch (error) {
        if (first?.used) {
          pagesProcessed = actualMime === 'application/pdf' ? processed.size : 1;
          return finish(first.extraction, true);
        }
        throw error;
      }
    }

    try {
      if (actualMime === 'application/pdf') {
        for (const [index, page] of scans.entries()) {
          if (deadline - Date.now() < 1500) {
            interrupted = true;
            warnings.push('Temps de lecture atteint. Pages à vérifier : ' + scans.slice(index).join(', ') + '.');
            break;
          }
          try {
            const prefix = join(directory, 'page-' + page);
            localOcrRan = true;
            await run('pdftoppm', ['-f', String(page), '-l', String(page), '-scale-to', '2000', '-r', '150', '-singlefile', '-png', input, prefix]);
            const png = await readFile(prefix + '.png'); checkedImage(png, 'image/png');
            const share = Math.floor((deadline - Date.now()) / (scans.length - index));
            await readImage(prefix + '.png', page, Math.min(IMAGE_MS, share));
            processed.add(page);
          } catch {
            interrupted = true;
            warnings.push('Page ' + page + ' : lecture incomplète. Les autres pages lisibles sont conservées.');
          }
        }
        documents.sort((a,b) => a.page - b.page);
        pagesProcessed = processed.size;
      } else { await readImage(input, 1); pagesProcessed = 1; }
    } catch (error) {
      if (first?.used) {
        pagesProcessed = actualMime === 'application/pdf' ? processed.size : 1;
        return finish(first.extraction, true);
      }
      throw error;
    }

    const localCombined = combineLocal();
    if (first) {
      const merged = mergeGeminiFirstWithLocal(localCombined, first);
      flushFirstLog();
      return finish(merged.extraction, merged.used);
    }

    const config = resolveVisionAiConfig();
    let initialFallbackReason: GeminiFirstFallbackReason | null = null;
    if (!aiOptions.localOnly && config.enabled && config.mode === 'always') {
      if (firstEligible && nativeNeedsLocal) initialFallbackReason = nativeTypes.size > 1 ? 'multiple_documents' : 'special_document';
      else if ('configError' in config) initialFallbackReason = 'error';
      else if (options.draftId && getDraftVisionAiCallCount(options.draftId, options.draftVisionAiCalls ?? 0) >= config.maxCallsPerDraft)
        initialFallbackReason = 'skipped_cap';
    }
    const visionFallback = await applyVisionAiFallback({
      ...aiOptions,
      localResult: localCombined,
      logger: entry => writeVisionAiLog({
        ...entry,
        strategy: 'local_first',
        localOcrSkipped: !localOcrRan,
        localOcrFallbackReason: initialFallbackReason,
        totalLatencyMs: Math.max(0, Date.now() - startedAt),
      }),
    });
    return finish(visionFallback.used ? visionFallback.extraction : localCombined, visionFallback.used);
  } finally {
    flushFirstLog();
    await rm(directory, { recursive: true, force: true });
  }
    },
    { extractResultMeta: (res) => ({ engine: res.engine, pagesProcessed: res.pagesProcessed, completed: res.completed }) },
  );
}

/** When the vehicle is already identified, the extra pass is for missing C.1/C.3 only. */
export function combinePhotoReadings(visual: DocumentExtraction, native: DocumentExtraction) {
  const identifiers = ['registration', 'vin', 'formulaNumber'];
  if (visual.documentType === 'registration' && identifiers.every(key => visual.fields[key])) {
    const matches = identifiers.filter(key => visual.fields[key] === native.fields[key]);
    if (native.documentType !== 'registration' || matches.length < 2 ||
        identifiers.some(key => native.conflicts?.includes(key) ||
          (native.fields[key] && native.fields[key] !== visual.fields[key]))) return visual;
    const additions: Record<string,string> = {};
    for (const key of ['holderIdentity', 'holderAddress']) {
      if (!visual.fields[key] && !visual.conflicts?.includes(key) && native.fields[key] &&
          native.fieldConfidence[key] >= 65) additions[key] = native.fields[key];
    }
    if (!Object.keys(additions).length) return visual;
    const scores = Object.fromEntries(Object.keys(additions).map(key => [key, native.fieldConfidence[key]]));
    const providerFields: Record<string, string> = Object.fromEntries(Object.entries(additions)
      .filter(([key, text]) => native.providerFields?.[key] === text && !visual.providerFields?.[key]));
    if (additions.holderIdentity && native.providerFields?.holderPersonType && !visual.providerFields?.holderPersonType) {
      providerFields.holderPersonType = native.providerFields.holderPersonType;
      scores.holderPersonType = native.providerConfidence?.holderPersonType || native.fieldConfidence.holderIdentity;
    }
    return mergeDocumentExtractions([visual, {
      ...native, fields: additions, fieldConfidence: scores, conflicts: [], warnings: [],
      providerFields, providerConfidence: scores, providerConflicts: [],
    }]);
  }
  return mergeDocumentExtractions([visual, native]);
}
