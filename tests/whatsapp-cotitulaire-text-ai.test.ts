import test from 'node:test';
import assert from 'node:assert/strict';
import {
  coHolderTextSignal,
  explicitCoHolderPresentAnswer,
  defaultCoHolderValue,
  nextCoHolderDoubtFlag,
} from '../lib/whatsapp-cotitulaire';
import { compactProviderReview } from '../lib/whatsapp-review';
import { preparePresidentSiv } from '../lib/presidentsiv';
import {
  extractWhatsAppTextWithAi,
  validateTextAiPayload,
  shouldAskTextAi,
  isTextAiCandidate,
  resetTextAiStateForTests,
  type TextAiLog,
} from '../lib/server/whatsapp-text-ai';

// Synthetic fixtures only (no real personal data).
const order = { number: 1, serviceId: 'carte-grise', customerName: 'dossier test' };
const coField = (value = '') => [{ key: 'cotitulaireKind', value }];

// ---------------------------------------------------------------------------
// 1. Cotitulaire automatique
// ---------------------------------------------------------------------------
test('cotitulaire: single buyer without co-holder clue is prefilled « absent »', () => {
  const prepared = preparePresidentSiv({ ...order, fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' } });
  assert.ok(prepared.fields.some(f => f.key === 'cotitulaireKind'), 'procedure has cotitulaireKind');
  const files = [{ fieldKey: 'buyer_identity', extraction: { fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' } } }];
  assert.equal(defaultCoHolderValue(prepared.fields, { files, values: {}, answers: {}, ocrState: {} }), 'absent');
  const filled = preparePresidentSiv({ ...order, fields: {} }, { cotitulaireKind: 'absent' });
  assert.ok(!filled.missing.includes('cotitulaireKind'), 'question is not asked');
});

test('cotitulaire: « Sans cotitulaire » is visible in the compact summary', () => {
  const prepared = preparePresidentSiv({ ...order, fields: {} }, { cotitulaireKind: 'absent' });
  const lines = compactProviderReview(prepared.fields);
  assert.ok(lines.includes('Cotitulaire : Sans cotitulaire'), lines.join('\n'));
});

test('cotitulaire: procedures without cotitulaire field are untouched', () => {
  const prepared = preparePresidentSiv({ number: 1, serviceId: 'cession', customerName: 'x', fields: {} });
  assert.equal(defaultCoHolderValue(prepared.fields, { files: [], values: {}, answers: {}, ocrState: {} }), null);
});

test('cotitulaire: two distinct buyer identity documents create a real doubt', () => {
  const files = [
    { fieldKey: 'buyer_identity', extraction: { fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' } } },
    { fieldKey: 'buyer_identity', extraction: { fields: { buyerLastName: 'MODELE', buyerFirstName: 'Sacha' } } },
  ];
  assert.equal(defaultCoHolderValue(coField(), { files, values: {}, answers: {}, ocrState: {} }), null);
});

test('cotitulaire: front and back of the same buyer ID is not a doubt', () => {
  const files = [
    { fieldKey: 'buyer_identity', extraction: { fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' } } },
    { fieldKey: 'buyer_identity', extraction: { fields: { buyerLastName: 'exemple', buyerFirstName: 'CAMILLE' } } },
    { fieldKey: 'buyer_identity', extraction: { fields: {} } },
  ];
  assert.equal(defaultCoHolderValue(coField(), { files, values: {}, answers: {}, ocrState: {} }), 'absent');
});

test('cotitulaire: two distinct buyer names on the cession create a real doubt', () => {
  const conflict = [{ fieldKey: 'sale_certificate', extraction: { documents: [{ type: 'sale' }], providerConflicts: ['saleBuyerFullName'] } }];
  assert.equal(defaultCoHolderValue(coField(), { files: conflict, values: {}, answers: {}, ocrState: {} }), null);
  const joined = [{ fieldKey: 'sale_certificate', extraction: { providerFields: { saleBuyerFullName: 'EXEMPLE Camille et MODELE Sacha' } } }];
  assert.equal(defaultCoHolderValue(coField(), { files: joined, values: {}, answers: {}, ocrState: {} }), null);
  const twoDocs = [
    { fieldKey: 'sale_certificate', extraction: { fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' } } },
    { fieldKey: 'sale_certificate', extraction: { fields: { buyerLastName: 'MODELE', buyerFirstName: 'Sacha' } } },
  ];
  assert.equal(defaultCoHolderValue(coField(), { files: twoDocs, values: {}, answers: {}, ocrState: {} }), null);
});

test('cotitulaire: excluded documents are ignored', () => {
  const files = [
    { fieldKey: 'excluded_document', extraction: { fields: { buyerLastName: 'EXEMPLE', buyerFirstName: 'Camille' } } },
    { fieldKey: 'buyer_identity', extraction: { fields: { buyerLastName: 'MODELE', buyerFirstName: 'Sacha' } } },
  ];
  const withSecond = [...files, { fieldKey: 'excluded_document', extraction: { fields: { buyerLastName: 'AUTRE', buyerFirstName: 'Lou' } } }];
  assert.equal(defaultCoHolderValue(coField(), { files: withSecond, values: {}, answers: {}, ocrState: {} }), 'absent');
});

test('cotitulaire: text mentions are classified', () => {
  assert.equal(coHolderTextSignal('Sans cotitulaire'), 'absent');
  assert.equal(coHolderTextSignal('pas de co-titulaire'), 'absent');
  assert.equal(coHolderTextSignal('bonjour'), 'none');
  assert.equal(coHolderTextSignal('Madame EXEMPLE et Mme MODELE'), 'present');
  assert.equal(coHolderTextSignal('pour elle et M. MODELE'), 'present');
  assert.equal(coHolderTextSignal('deux titulaires'), 'present');
  assert.equal(coHolderTextSignal('carte grise à deux noms'), 'present');
  assert.equal(coHolderTextSignal('avec ou sans cotitulaire'), 'doubt');
  assert.equal(explicitCoHolderPresentAnswer('avec cotitulaire'), true);
  assert.equal(explicitCoHolderPresentAnswer('avec'), true);
  assert.equal(explicitCoHolderPresentAnswer('sans cotitulaire'), false);
});

test('cotitulaire: persisted text doubt blocks the default, explicit « sans » clears it', () => {
  assert.equal(nextCoHolderDoubtFlag({}, 'present'), true);
  assert.equal(nextCoHolderDoubtFlag({}, 'doubt'), true);
  assert.equal(nextCoHolderDoubtFlag({}, 'absent'), null);
  assert.equal(nextCoHolderDoubtFlag({ coHolderDoubt: true }, 'absent'), false);
  assert.equal(defaultCoHolderValue(coField(), { files: [], values: {}, answers: {}, ocrState: { coHolderDoubt: true } }), null);
  assert.equal(defaultCoHolderValue(coField(), { files: [], values: {}, answers: {}, ocrState: { coHolderDoubt: false } }), 'absent');
});

test('cotitulaire: explicit answers are respected', () => {
  // Stored explicit « avec » (PHYSIQUE) or « sans » (absent) keeps its value: no default is applied.
  assert.equal(defaultCoHolderValue(coField('PHYSIQUE'), { files: [], values: {}, answers: { cotitulaireKind: 'PHYSIQUE' }, ocrState: {} }), null);
  assert.equal(defaultCoHolderValue(coField('absent'), { files: [], values: {}, answers: { cotitulaireKind: 'absent' }, ocrState: { coHolderDoubt: true } }), null);
  const avec = preparePresidentSiv({ ...order, fields: {} }, { cotitulaireKind: 'PHYSIQUE' });
  assert.equal(avec.fields.find(f => f.key === 'cotitulaireKind')?.value, 'PHYSIQUE');
  assert.ok(avec.missing.includes('cotiNomNaissance'), 'co-holder identity is then requested');
});

test('cotitulaire: co-holder identity already read blocks the default', () => {
  assert.equal(defaultCoHolderValue(coField(), { files: [], values: { cotiNomNaissance: 'MODELE' }, answers: {}, ocrState: {} }), null);
});

// ---------------------------------------------------------------------------
// 2. Gemini free-text & caption parser
// ---------------------------------------------------------------------------
const geminiEnv = { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_API_KEY: 'test-key' };
const natural = "c'est pour Mme EXEMPLE Camille née le 12/04/1988 à Lyon 3e elle habite au 14 rue Pasteur 69007 Lyon c'est un particulier sans cotitulaire plaque AB-123-CD";

function geminiResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }), { status, headers: { 'content-type': 'application/json' } });
}

const fullPayload = {
  procedure: null,
  registrationNumber: 'AB-123-CD',
  buyerPersonType: 'PHYSIQUE',
  civilite: 'Madame',
  lastName: 'EXEMPLE',
  firstName: 'Camille',
  usageName: null,
  birthDate: '12/04/1988',
  birthPlace: 'Lyon 3e',
  birthCountry: null,
  companyName: null,
  siret: null,
  address: '14 rue Pasteur 69007 Lyon',
  postalCode: null,
  city: null,
  email: null,
  phone: null,
  cotitulaire: 'SANS',
  coHolderName: null,
};

test('text AI: disabled by default, never calls fetch', async () => {
  resetTextAiStateForTests();
  let calls = 0;
  const fetchImpl = (async () => { calls++; return geminiResponse(fullPayload); }) as typeof fetch;
  for (const env of [{}, { OCR_VISION_AI_ENABLED: 'false', OCR_VISION_AI_API_KEY: 'k' }]) {
    const logs: TextAiLog[] = [];
    const res = await extractWhatsAppTextWithAi({ text: natural, source: 'text', serviceId: 'carte-grise', deterministicCount: 0, env, fetchImpl, logger: e => logs.push(e) });
    assert.equal(res.outcome, 'skipped_disabled');
    assert.equal(logs[0]?.event, 'whatsapp_text_ai_fallback');
  }
  assert.equal(calls, 0);
});

test('text AI: enabled without credentials never calls fetch', async () => {
  let calls = 0;
  const fetchImpl = (async () => { calls++; return geminiResponse(fullPayload); }) as typeof fetch;
  const res = await extractWhatsAppTextWithAi({ text: natural, source: 'text', serviceId: 'carte-grise', deterministicCount: 0, env: { OCR_VISION_AI_ENABLED: 'true' }, fetchImpl, logger: () => {} });
  assert.equal(res.outcome, 'error');
  assert.equal(calls, 0);
});

test('text AI: non-EU Vertex location is refused', async () => {
  let calls = 0;
  const fetchImpl = (async () => { calls++; return geminiResponse(fullPayload); }) as typeof fetch;
  const res = await extractWhatsAppTextWithAi({
    text: natural, source: 'text', serviceId: 'carte-grise', deterministicCount: 0, fetchImpl, logger: () => {},
    env: { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_PROVIDER: 'vertex-eu', OCR_VISION_AI_VERTEX_PROJECT_ID: 'p', OCR_VISION_AI_VERTEX_ACCESS_TOKEN: 't', OCR_VISION_AI_VERTEX_LOCATION: 'us-central1' },
  });
  assert.equal(res.outcome, 'error');
  assert.equal(calls, 0);
});

test('text AI: confirmations and commands are never candidates', () => {
  for (const t of ['oui', 'ok', 'valider', 'annuler', 'non', 'envoyer', '/voir', 'merci']) assert.equal(isTextAiCandidate(t), false, t);
  assert.equal(isTextAiCandidate(natural), true);
  assert.equal(shouldAskTextAi(natural, 0), true);
  assert.equal(shouldAskTextAi('AB-123-CD', 1), false);
});

test('text AI: natural-language message is parsed and deterministically validated', async () => {
  resetTextAiStateForTests();
  let body: Record<string, unknown> | null = null;
  let headers: Record<string, string> = {};
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    headers = init?.headers as Record<string, string>;
    return geminiResponse(fullPayload);
  }) as typeof fetch;
  const logs: TextAiLog[] = [];
  const res = await extractWhatsAppTextWithAi({ text: natural, source: 'text', serviceId: 'carte-grise', draftId: 'draft-a', deterministicCount: 0, env: geminiEnv, fetchImpl, logger: e => logs.push(e) });
  assert.equal(res.outcome, 'filled');
  assert.equal(headers['x-goog-api-key'], 'test-key');
  const generation = (body as unknown as { generationConfig: { temperature: number; responseMimeType: string } }).generationConfig;
  // Défaut gemini-3.5-flash-lite : temperature omise (dépréciée sur Gemini 3.x).
  assert.equal('temperature' in generation, false);
  assert.equal(generation.responseMimeType, 'application/json');
  assert.deepEqual(res.fields, {
    registration: 'AB-123-CD',
    buyerPersonType: 'PHYSIQUE',
    civilite: 'MME',
    buyerLastName: 'EXEMPLE',
    buyerFirstName: 'Camille',
    buyerBirthDate: '1988-04-12',
    buyerBirthPlace: 'Lyon 3e Arrondissement',
    buyerBirthDepartment: '69',
    buyerBirthCountry: 'France',
    deliveryAddress: '14 rue Pasteur 69007 LYON',
    adresseLigne1: '14 rue Pasteur',
    adresseCodePostal: '69007',
    adresseVille: 'LYON',
    cotitulaire: 'SANS',
  });
  assert.equal(logs[0].outcome, 'filled');
  assert.equal(logs[0].source, 'text');
});

test('text AI: media caption source is logged as caption', async () => {
  resetTextAiStateForTests();
  const fetchImpl = (async () => geminiResponse({ ...fullPayload, cotitulaire: null })) as typeof fetch;
  const logs: TextAiLog[] = [];
  const res = await extractWhatsAppTextWithAi({ text: 'Nouveau titulaire : Mme EXEMPLE Camille, 14 rue Pasteur 69007 Lyon', source: 'caption', serviceId: 'carte-grise', deterministicCount: 1, env: geminiEnv, fetchImpl, logger: e => logs.push(e) });
  assert.equal(res.outcome, 'filled');
  assert.equal(logs[0].source, 'caption');
  assert.equal(res.fields.buyerLastName, 'EXEMPLE');
});

test('text AI: invalid or hallucinated values are rejected', () => {
  const source = 'pour M. MODELE Sacha né le 02/03/1990 plaque AB-123-CD';
  const fields = validateTextAiPayload({
    registrationNumber: 'ZZ-999-ZZ',
    lastName: 'INVENTE',
    firstName: 'X',
    birthDate: '31/02/1990',
    address: '1 rue A 1 B',
    civilite: 'Madame',
    siret: '123',
    buyerPersonType: 'AUTRE',
    cotitulaire: 'SANS',
  }, source);
  assert.equal(fields.registration, undefined);
  assert.equal(fields.buyerLastName, undefined);
  assert.equal(fields.buyerFirstName, undefined);
  assert.equal(fields.buyerBirthDate, undefined);
  assert.equal(fields.deliveryAddress, undefined);
  assert.equal(fields.siret, undefined);
  assert.equal(fields.buyerPersonType, undefined);
  assert.equal(fields.cotitulaire, undefined, 'SANS not written in the message is dropped');
  assert.equal(fields.civilite, undefined, 'Madame not written in the message is dropped');
});

test('text AI: ambiguous co-holder mention becomes a doubt, not a default', () => {
  const fields = validateTextAiPayload({ cotitulaire: 'AMBIGUOUS' }, 'dossier pour EXEMPLE et Mme MODELE');
  assert.equal(fields.coHolderDoubt, true);
  assert.equal(fields.cotitulaire, undefined);
});

test('text AI: timeout, HTTP 500 and malformed JSON fail gracefully', async () => {
  resetTextAiStateForTests();
  const timeoutFetch = ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  })) as typeof fetch;
  const t = await extractWhatsAppTextWithAi({ text: natural, source: 'text', serviceId: 'carte-grise', deterministicCount: 0, env: { ...geminiEnv, OCR_VISION_AI_TIMEOUT_MS: '1000' }, fetchImpl: timeoutFetch, logger: () => {} });
  assert.equal(t.outcome, 'timeout');

  const http500 = (async () => new Response('nope', { status: 500 })) as typeof fetch;
  const e = await extractWhatsAppTextWithAi({ text: natural, source: 'caption', serviceId: 'carte-grise', deterministicCount: 0, env: geminiEnv, fetchImpl: http500, logger: () => {} });
  assert.equal(e.outcome, 'error');

  const malformed = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{not json' }] } }] }), { status: 200 })) as typeof fetch;
  const m = await extractWhatsAppTextWithAi({ text: natural, source: 'text', serviceId: 'carte-grise', deterministicCount: 0, env: geminiEnv, fetchImpl: malformed, logger: () => {} });
  assert.equal(m.outcome, 'error');

  const network = (async () => { throw new Error('ECONNRESET'); }) as typeof fetch;
  const n = await extractWhatsAppTextWithAi({ text: natural, source: 'text', serviceId: 'carte-grise', deterministicCount: 0, env: geminiEnv, fetchImpl: network, logger: () => {} });
  assert.equal(n.outcome, 'error');
});

test('text AI: per-draft call guard caps repeated calls', async () => {
  resetTextAiStateForTests();
  let calls = 0;
  const fetchImpl = (async () => { calls++; return geminiResponse({}); }) as typeof fetch;
  const env = { ...geminiEnv, OCR_VISION_AI_TEXT_MAX_CALLS_PER_DRAFT: '2' };
  const outcomes: string[] = [];
  for (let i = 0; i < 3; i++) {
    outcomes.push((await extractWhatsAppTextWithAi({ text: natural, source: 'text', serviceId: 'carte-grise', draftId: 'draft-cap', deterministicCount: 0, env, fetchImpl, logger: () => {} })).outcome);
  }
  assert.deepEqual(outcomes, ['no_gain', 'no_gain', 'skipped_cap']);
  assert.equal(calls, 2);
});

test('text AI: structured log contains strictly zero PII', async () => {
  resetTextAiStateForTests();
  const fetchImpl = (async () => geminiResponse(fullPayload)) as typeof fetch;
  const logs: TextAiLog[] = [];
  await extractWhatsAppTextWithAi({ text: natural, source: 'text', serviceId: 'carte-grise', draftId: 'draft-log', deterministicCount: 0, env: geminiEnv, fetchImpl, logger: e => logs.push(e) });
  assert.equal(logs.length, 1);
  const serialized = JSON.stringify(logs[0]);
  for (const pii of ['EXEMPLE', 'Camille', 'Pasteur', '69007', 'AB-123', 'AB123', '1988', 'Lyon', 'draft-log']) assert.ok(!serialized.includes(pii), 'log leak: ' + pii);
  assert.deepEqual(Object.keys(logs[0]).sort(), ['event', 'filledKeys', 'filledKeysCount', 'latencyMs', 'model', 'outcome', 'provider', 'source']);
  for (const key of logs[0].filledKeys) assert.match(key, /^[A-Za-z]+[0-9]?$/);
});
