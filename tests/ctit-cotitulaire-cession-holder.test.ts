import test from 'node:test';
import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { extractDocumentFields, type DocumentExtraction } from '../lib/document-extraction';
import { applyVisionAiFallback, resetVisionAiStateForTests } from '../lib/server/vision-ai-fallback';
import { prepareWhatsAppProvider, providerCompletionPrompt } from '../lib/server/whatsapp-provider';
import { mergeProviderSources } from '../lib/provider-sources';
import { mergeOcrSuggestions, ocrFieldPriorities, rebuildOcrSuggestions, type OcrState } from '../lib/document-prefill';
import { coHolderDoubtFromEvidence, coHolderTextSignal, nextCoHolderDoubtFlag } from '../lib/whatsapp-cotitulaire';
import { compactProviderReview } from '../lib/whatsapp-review';
import { clearSirenResolutionCache } from '../lib/server/siren-resolution';

// Synthetic fixtures only.
type File = { fieldKey: string; detectedKeys?: string[]; extraction: Record<string, unknown> };

const cerfa = [
  'CERTIFICAT DE CESSION D’UN VÉHICULE D’OCCASION',
  'cerfa N° 15776*02',
  'Ancien propriétaire',
  '☐ Personne physique ou entreprise individuelle — Sexe : M ☐ F ☐',
  '☒ Personne morale',
  'Je soussigné(e),',
  'ALPHA BETA GAMMA DELTA',
  'NOM, NOM D’USAGE le cas échéant et PRÉNOM ou RAISON SOCIALE    N° SIRET, (le cas échéant)',
  'SIRET : 123 456 789 00012',
  'Adresse complète :',
  '1 RUE DU TEST 75001 PARIS',
  'Certifie (veuillez cocher la case correspondante) : ☒ céder',
  'Signature de l’ancien propriétaire,',
  'Nouveau propriétaire',
  '☒ Personne physique ou entreprise individuelle — Sexe : M ☐ F ☐',
  '☐ Personne morale',
  'Je soussigné(e),',
  'Nom : EXEMPLE',
  'Prénom : Camille',
  'M. / Mme',
  'Cotitulaire éventuel :',
  'SIRET : 98765432100019',
].join('\n');

const salePayload = {
  documentType: 'sale',
  registration: 'AB-123-CD',
  vin: 'VF1TEST0000000001',
  saleDate: '2026-11-03',
  saleBuyerFullName: 'EXEMPLE Camille',
  buyerLastName: 'EXEMPLE',
  buyerFirstName: 'Camille',
  sellerIdentity: 'ALPHA BETA GAMMA DELTA',
  sellerPersonType: 'MORALE',
  sellerSiret: '123 456 789 00012',
  saleMultipleBuyers: false,
};

function local(documentType: DocumentExtraction['documentType'] = 'sale'): DocumentExtraction {
  return { fields: {}, confidence: 0, fieldConfidence: {}, warnings: [], reviewRequired: true, documentType, conflicts: [] };
}

async function vision(payload: Record<string, unknown>, documentType: DocumentExtraction['documentType'] = 'sale', mode: 'always' | 'fallback' = 'always') {
  resetVisionAiStateForTests();
  const logs: unknown[] = [];
  const result = await applyVisionAiFallback({
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    mimeType: 'image/jpeg',
    localResult: local(documentType),
    sourceFieldKey: documentType === 'sale' ? 'sale_certificate' : null,
    env: { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_API_KEY: 'test-key', OCR_VISION_AI_MODE: mode },
    logger: entry => { logs.push(entry); },
    fetchImpl: async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }), { status: 200 }),
  });
  return { result, logs };
}

async function saleFile(overrides: Record<string, unknown> = {}, mode: 'always' | 'fallback' = 'always'): Promise<File> {
  const { result } = await vision({ ...salePayload, ...overrides }, 'sale', mode);
  const e = result.extraction;
  return {
    fieldKey: 'sale_certificate',
    detectedKeys: ['sale_certificate'],
    extraction: {
      ...e,
      documents: [{ type: e.documentType, page: 1 }],
      saleIdentityEvidence: [{
        registration: e.fields.registration || '',
        vin: e.fields.vin || '',
        buyerFirstName: e.fields.buyerFirstName || '',
        buyerLastName: e.fields.buyerLastName || '',
        buyerBirthDate: '',
        fullName: e.providerFields?.saleBuyerFullName || '',
      }],
    },
  };
}

function registrationFile(overrides: Record<string, string> = {}, confidence = 95): File {
  const providerFields = { holderIdentity: 'MODELE Sacha', holderPersonType: 'PHYSIQUE', ...overrides };
  return {
    fieldKey: 'registration_certificate',
    extraction: {
      documents: [{ type: 'registration' }],
      fields: { holderIdentity: providerFields.holderIdentity },
      fieldConfidence: { holderIdentity: confidence },
      providerFields,
      providerConfidence: Object.fromEntries(Object.keys(providerFields).map(k => [k, confidence])),
    },
  };
}

async function prepare(files: File[], options: { serviceId?: string; fields?: Record<string, string>; ocrState?: Record<string, unknown> } = {}) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Unexpected network request in synthetic test'); };
  try {
    const tx = {
      workflowSettings: { findUnique: async () => ({ processingDestination: 'PRESIDENTSIV' }) },
      whatsAppFile: { findMany: async () => files },
      service: { findUnique: async () => ({ name: 'Carte grise' }) },
    } as unknown as Prisma.TransactionClient;
    const result = await prepareWhatsAppProvider(tx, {
      id: 'test', number: 1, serviceId: options.serviceId || 'carte-grise', customerName: 'Test',
      fields: options.fields || {}, ocrState: options.ocrState || {},
    });
    assert.ok(result);
    return result;
  } finally {
    globalThis.fetch = original;
  }
}

const value = (prepared: Awaited<ReturnType<typeof prepare>>, key: string) => prepared.fields.find(f => f.key === key)?.value || '';

test('CTIT : une seule cession avec un acquéreur applique sans cotitulaire', async () => {
  const file = await saleFile();
  for (const serviceId of ['carte-grise', 'carte-grise-sans-ct']) {
    const prepared = await prepare([file], { serviceId });
    assert.equal(value(prepared, 'cotitulaireKind'), 'absent');
    assert.ok(!prepared.missing.includes('cotitulaireKind'));
    assert.ok(!providerCompletionPrompt(prepared).includes('avec ou sans cotitulaire'));
    assert.ok(compactProviderReview(prepared.fields).includes('Cotitulaire : Sans cotitulaire'));
  }
});

test('CTIT : variantes du même acquéreur et libellés imprimés ne créent pas de doute', () => {
  const variants = [
    { fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' }, providerFields: { saleBuyerFullName: 'Camille EXEMPLE' } },
    { fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' }, saleIdentityEvidence: [{ fullName: 'MME EXEMPLE Camille Marie' }] },
    { fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' }, providerFields: { saleBuyerFullName: 'M. / Mme' } },
    { fields: {}, providerFields: { saleBuyerFullName: "NOM, NOM D'USAGE le cas échéant et PRÉNOM ou RAISON SOCIALE" } },
  ];
  for (const extraction of variants) {
    assert.equal(coHolderDoubtFromEvidence({ files: [{ fieldKey: 'sale_certificate', extraction }], values: {}, answers: {}, ocrState: {} }), false);
  }
  const extracted = extractDocumentFields(cerfa, 'unknown', 85);
  assert.equal(coHolderDoubtFromEvidence({
    files: [{ fieldKey: 'sale_certificate', extraction: { ...extracted, documents: [{ type: 'sale' }] } }],
    values: {}, answers: {}, ocrState: {},
  }), false);
  assert.equal(coHolderTextSignal('M. / Mme'), 'none');
  assert.equal(coHolderTextSignal('Cotitulaire éventuel :'), 'none');
  assert.equal(coHolderTextSignal('Signature du ou des cotitulaires éventuels'), 'none');
});

test('CTIT : les vrais doutes sur un cotitulaire restent posés', async () => {
  const twoNames = await saleFile({ saleBuyerFullName: 'EXEMPLE Camille et MODELE Sacha' });
  const multiple = await saleFile({ saleMultipleBuyers: true });
  const symbol = await saleFile({ saleBuyerFullName: 'EXEMPLE Camille & MODELE Sacha' });
  const single = await saleFile();
  const ids: File[] = [
    { fieldKey: 'buyer_identity', extraction: { documents: [{ type: 'identity' }], fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' } } },
    { fieldKey: 'buyer_identity', extraction: { documents: [{ type: 'identity' }], fields: { buyerLastName: 'MODELE', buyerFirstName: 'Sacha' } } },
  ];
  const signal = coHolderTextSignal('avec cotitulaire');
  assert.equal(signal, 'present');
  const flag = nextCoHolderDoubtFlag({}, signal);
  const cases: { files: File[]; ocrState?: Record<string, unknown> }[] = [
    { files: [twoNames] },
    { files: [multiple] },
    { files: [symbol] },
    { files: [single, ...ids] },
    { files: [single], ocrState: { coHolderDoubt: flag } },
  ];
  for (const item of cases) {
    const prepared = await prepare(item.files, { ocrState: item.ocrState });
    assert.equal(value(prepared, 'cotitulaireKind'), '');
    assert.ok(prepared.missing.includes('cotitulaireKind'));
    assert.ok(providerCompletionPrompt(prepared).includes('avec ou sans cotitulaire'));
  }
  const explicit = await prepare([twoNames], { ocrState: { providerAnswers: { cotitulaireKind: 'absent' } } });
  assert.equal(value(explicit, 'cotitulaireKind'), 'absent');
});

test('CTIT : Gemini lit l’ancien propriétaire de la cession et préremplit le dossier', async () => {
  for (const mode of ['always', 'fallback'] as const) {
    const file = await saleFile({}, mode);
    const prepared = await prepare([file], { fields: { ...((file.extraction.fields || {}) as Record<string, string>) } });
    assert.equal(value(prepared, 'ancienType'), 'MORALE');
    assert.equal(value(prepared, 'ancienNom'), 'ALPHA BETA GAMMA DELTA');
    assert.equal(value(prepared, 'ancienSiret'), '12345678900012');
    assert.ok(!prepared.missing.includes('ancienType'));
    assert.ok(!prepared.missing.includes('ancienNom'));
    const prompt = providerCompletionPrompt(prepared);
    assert.ok(!prompt.includes('Type de l’ancien titulaire'));
    assert.ok(!prompt.includes('Identité de l’ancien titulaire'));
    assert.equal(value(prepared, 'nomNaissance'), 'EXEMPLE');
    assert.equal(value(prepared, 'civilite'), '');
  }
});

test('Cession : le schéma Gemini demande les champs de l’ancien propriétaire, y compris après reclassement', async () => {
  for (const type of ['sale', 'unknown'] as const) {
    resetVisionAiStateForTests();
    let body: any = null;
    const logs: unknown[] = [];
    const result = await applyVisionAiFallback({
      bytes: new Uint8Array([0xff, 0xd8]),
      mimeType: 'image/jpeg',
      localResult: local(type),
      env: { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_API_KEY: 'test-key', OCR_VISION_AI_MODE: 'always' },
      logger: entry => { logs.push(entry); },
      fetchImpl: async (_input, init) => {
        body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ ...salePayload, detectedDocumentKind: 'sale_certificate' }) }] } }] }), { status: 200 });
      },
    });
    const properties = body.generationConfig.responseSchema.properties;
    for (const key of ['sellerIdentity', 'sellerPersonType', 'sellerSiret']) assert.ok(properties[key], key);
    assert.ok(String(body.contents[0].parts[0].text).includes('Ancien propriétaire'));
    assert.equal(result.extraction.providerFields?.holderIdentity, 'ALPHA BETA GAMMA DELTA');
    assert.equal(result.extraction.providerFields?.holderPersonType, 'MORALE');
    const logged = JSON.stringify(logs);
    assert.ok(!logged.includes('ALPHA BETA GAMMA DELTA'));
    assert.ok(!logged.includes('12345678900012'));
  }
});

test('Cession : ancien propriétaire particulier, SIREN et valeurs invalides', async () => {
  const person = await saleFile({ sellerIdentity: 'MODELE Sacha', sellerPersonType: 'PHYSIQUE', sellerSiret: null });
  const p = await prepare([person]);
  assert.equal(value(p, 'ancienType'), 'PHYSIQUE');
  assert.equal(value(p, 'ancienNom'), 'MODELE Sacha');
  assert.equal(value(p, 'ancienSiret'), '');

  const invalid = await saleFile({ sellerIdentity: null, sellerPersonType: null, sellerSiret: '12345' });
  const inv = await prepare([invalid]);
  assert.equal(value(inv, 'ancienNom'), '');
  assert.equal(value(inv, 'ancienType'), '');
  assert.equal(value(inv, 'ancienSiret'), '');

  const siren = await saleFile({ sellerSiret: '123456789' });
  clearSirenResolutionCache();
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ results: [{ siren: '123456789', siege: { siret: '12345678900012' } }] }), { status: 200 });
  };
  try {
    const tx = {
      workflowSettings: { findUnique: async () => ({ processingDestination: 'PRESIDENTSIV' }) },
      whatsAppFile: { findMany: async () => [siren] },
      service: { findUnique: async () => ({ name: 'Carte grise' }) },
    } as unknown as Prisma.TransactionClient;
    const resolved = await prepareWhatsAppProvider(tx, { id: 'test', number: 1, serviceId: 'carte-grise', customerName: 'Test', fields: {}, ocrState: {} });
    assert.ok(resolved);
    assert.equal(value(resolved, 'ancienSiret'), '12345678900012');
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
    clearSirenResolutionCache();
  }
});

test('OCR local : lit uniquement la section ancien propriétaire du Cerfa', async () => {
  const e = extractDocumentFields(cerfa, 'unknown', 85);
  assert.equal(e.documentType, 'sale');
  assert.equal(e.providerFields?.holderIdentity, 'ALPHA BETA GAMMA DELTA');
  assert.equal(e.providerFields?.holderPersonType, 'MORALE');
  assert.equal(e.providerFields?.holderSiret, '12345678900012');
  assert.equal(e.fields.buyerLastName, 'EXEMPLE');
  const prepared = await prepare([{ fieldKey: 'sale_certificate', extraction: { ...e, documents: [{ type: 'sale' }] } }]);
  assert.equal(value(prepared, 'ancienType'), 'MORALE');

  const person = extractDocumentFields([
    'CERTIFICAT DE CESSION',
    'Ancien propriétaire',
    '☒ Personne physique ou entreprise individuelle — Sexe : M ☐ F ☐',
    '☐ Personne morale',
    'Je soussigné(e), MODELE Sacha',
    'Adresse complète :',
    'Nouveau propriétaire',
    '☒ Personne morale',
    'Raison sociale : SOCIETE FICTIVE',
    'SIRET : 98765432100019',
  ].join('\n'), 'unknown', 85);
  assert.equal(person.providerFields?.holderIdentity, 'MODELE Sacha');
  assert.equal(person.providerFields?.holderPersonType, 'PHYSIQUE');
  assert.equal(person.providerFields?.holderSiret, undefined);

  const blank = extractDocumentFields([
    'CERTIFICAT DE CESSION', 'Ancien propriétaire',
    '☐ Personne physique ou entreprise individuelle — Sexe : M ☐ F ☐',
    '☐ Personne morale', 'Je soussigné(e),',
    'NOM, NOM D’USAGE le cas échéant et PRÉNOM ou RAISON SOCIALE',
    'Adresse complète :', 'Nouveau propriétaire',
    'Je soussigné(e), EXEMPLE Camille', 'SIRET : 98765432100019',
  ].join('\n'), 'unknown', 85);
  assert.equal(blank.providerFields?.holderIdentity, undefined);
  assert.equal(blank.providerFields?.holderPersonType, undefined);
  assert.equal(blank.providerFields?.holderSiret, undefined);
});

test('CTIT : la carte grise fiable reste prioritaire sur la cession, quel que soit l’ordre', async () => {
  const sale = await saleFile();
  const registration = registrationFile();
  for (const files of [[sale, registration], [registration, sale]]) {
    const merged = mergeProviderSources({}, files);
    assert.equal(merged.holderIdentity, 'MODELE Sacha');
    assert.equal(merged.holderPersonType, 'PHYSIQUE');
    assert.equal(merged.holderSiret, undefined, 'ne pas mélanger deux titulaires différents');

    let draft: { fields: Record<string, string>; state: OcrState } = { fields: {}, state: {} };
    for (const file of files) {
      const e = file.extraction as unknown as DocumentExtraction & { documents: { type: string }[] };
      draft = mergeOcrSuggestions(draft.fields, draft.state, e.fields, e.conflicts || [],
        ocrFieldPriorities(e.fields, e.fieldConfidence, e.documents.map(d => d.type)), { sourceFieldKey: file.fieldKey });
    }
    assert.equal(draft.fields.holderIdentity, 'MODELE Sacha');
    assert.ok(!(draft.state.conflicts || []).includes('holderIdentity'));
    const rebuilt = rebuildOcrSuggestions({}, {}, files);
    assert.equal(rebuilt.fields.holderIdentity, 'MODELE Sacha');

    const prepared = await prepare(files, { fields: draft.fields });
    assert.equal(value(prepared, 'ancienNom'), 'MODELE Sacha');
    assert.equal(value(prepared, 'ancienType'), 'PHYSIQUE');
  }

  const same = registrationFile({ holderIdentity: 'ALPHA BETA GAMMA DELTA', holderPersonType: 'MORALE' });
  const completed = mergeProviderSources({}, [sale, same]);
  assert.equal(completed.holderIdentity, 'ALPHA BETA GAMMA DELTA');
  assert.equal(completed.holderSiret, '12345678900012');

  const missing: File = { fieldKey: 'registration_certificate', extraction: { documents: [{ type: 'registration' }], providerFields: { registration: 'AB-123-CD' } } };
  const fallback = mergeProviderSources({}, [missing, sale]);
  assert.equal(fallback.holderIdentity, 'ALPHA BETA GAMMA DELTA');
  assert.equal(fallback.holderPersonType, 'MORALE');
  assert.equal(fallback.holderSiret, '12345678900012');

  const manual = await prepare([sale, registration], { ocrState: { providerAnswers: { ancienNom: 'CORRECTION TEST', ancienType: 'PHYSIQUE' } } });
  assert.equal(value(manual, 'ancienNom'), 'CORRECTION TEST');
});
