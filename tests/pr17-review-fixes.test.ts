import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blockingSourceSirenFailures,
  persistResolvedSirenFields,
  resolvedSirenUpdateWhere,
} from '../lib/server/siren-resolution';
import { geminiGenerationConfig } from '../lib/server/gemini-generation-config';
import {
  applyVisionAiFallback,
  resetVisionAiStateForTests,
  VISION_AI_DEFAULT_MODEL,
} from '../lib/server/vision-ai-fallback';
import {
  extractWhatsAppTextWithAi,
  resetTextAiStateForTests,
  TEXT_AI_DEFAULT_MODEL,
} from '../lib/server/whatsapp-text-ai';
import type { DocumentExtraction } from '../lib/document-extraction';

test('verrouillage optimiste : updateMany conditionné par version + statut, count 0 => abandon sans écrasement', async () => {
  const calls: { where: unknown; data: Record<string, unknown> }[] = [];
  const conflict = async (args: { where: ReturnType<typeof resolvedSirenUpdateWhere>; data: Record<string, unknown> }) => {
    calls.push(args);
    return { count: 0 };
  };
  const saved = await persistResolvedSirenFields(conflict, { id: 'sub-1', version: 7 }, { overrides: { ancienSiret: '12345678900012' } });
  assert.equal(saved, false);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].where, { id: 'sub-1', version: 7, status: { in: ['PENDING', 'WAITING_AUTH', 'WAITING_BILLING', 'REJECTED'] } });
  assert.deepEqual(calls[0].data.version, { increment: 1 });

  const ok = await persistResolvedSirenFields(async () => ({ count: 1 }), { id: 'sub-1', version: 7 }, {});
  assert.equal(ok, true);
});

test('SIREN source non résoluble ignoré si overrides fournit déjà le SIRET correspondant', () => {
  const failures = [{ key: 'holderSiret', reason: 'not_found' as const }];
  assert.deepEqual(blockingSourceSirenFailures(failures, { ancienSiret: '12345678900012' }, 'CTVO_SIV_PRO'), []);
  assert.deepEqual(blockingSourceSirenFailures(failures, { titulaireSiret: '12345678900012' }, 'ADR'), []);
  assert.equal(blockingSourceSirenFailures(failures, {}, 'CTVO_SIV_PRO').length, 1);
  assert.equal(blockingSourceSirenFailures(failures, { ancienSiret: '   ' }, 'CTVO_SIV_PRO').length, 1);
  assert.equal(blockingSourceSirenFailures(failures, { titulaireSiret: '12345678900012' }, 'CTVO_SIV_PRO').length, 1);
  assert.deepEqual(blockingSourceSirenFailures([{ key: 'siret', reason: 'unavailable' }], { siret: '12345678900012' }), []);
  assert.equal(blockingSourceSirenFailures([{ key: 'siret', reason: 'unavailable' }], {}).length, 1);
});

test('generationConfig Gemini : temperature seulement hors 3.x, thinkingLevel low pour gemini-3.8-flash', () => {
  assert.equal(VISION_AI_DEFAULT_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(TEXT_AI_DEFAULT_MODEL, 'gemini-3.5-flash-lite');
  const base = { responseMimeType: 'application/json' };
  assert.deepEqual(geminiGenerationConfig('gemini-3.5-flash-lite', base), base);
  assert.deepEqual(geminiGenerationConfig('gemini-3.8-flash', base), { ...base, thinkingConfig: { thinkingLevel: 'low' } });
  assert.deepEqual(geminiGenerationConfig('models/gemini-3.8-flash-preview', base), { ...base, thinkingConfig: { thinkingLevel: 'low' } });
  assert.deepEqual(geminiGenerationConfig('gemini-2.5-flash', base), { ...base, temperature: 0 });
});

function geminiResponse(payload: Record<string, unknown>) {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
}

const local: DocumentExtraction = {
  fields: {}, confidence: 30, fieldConfidence: {}, warnings: [], reviewRequired: true, documentType: 'registration', conflicts: [],
};

for (const model of [undefined, 'gemini-3.8-flash'] as const) {
  const label = model ?? 'gemini-3.5-flash-lite (défaut)';
  test(`Vision AI ${label} : pas de temperature, thinkingLevel low seulement pour 3.8`, async () => {
    resetVisionAiStateForTests();
    let url = '';
    let body: { generationConfig?: Record<string, unknown> } = {};
    const fetchImpl: typeof fetch = async (input, init) => {
      url = String(input);
      body = JSON.parse(String(init?.body));
      return geminiResponse({ documentType: 'registration' });
    };
    await applyVisionAiFallback({
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      mimeType: 'image/jpeg',
      localResult: local,
      role: 'registration',
      env: { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_API_KEY: 'test-key', OCR_VISION_AI_MODE: 'always', ...(model ? { OCR_VISION_AI_MODEL: model } : {}) },
      fetchImpl,
      logger: () => {},
    });
    assert.ok(url.includes(`/models/${model ?? 'gemini-3.5-flash-lite'}:generateContent`), url);
    assert.ok(body.generationConfig);
    assert.equal('temperature' in body.generationConfig!, false);
    if (model === 'gemini-3.8-flash') assert.deepEqual(body.generationConfig!.thinkingConfig, { thinkingLevel: 'low' });
    else assert.equal('thinkingConfig' in body.generationConfig!, false);
  });

  test(`Text AI ${label} : pas de temperature, thinkingLevel low seulement pour 3.8`, async () => {
    resetTextAiStateForTests();
    let url = '';
    let body: { generationConfig?: Record<string, unknown> } = {};
    const fetchImpl: typeof fetch = async (input, init) => {
      url = String(input);
      body = JSON.parse(String(init?.body));
      return geminiResponse({});
    };
    await extractWhatsAppTextWithAi({
      text: "c'est pour Mme EXEMPLE Camille née le 12/04/1988 à Lyon 3e elle habite au 14 rue Pasteur 69007 Lyon c'est un particulier sans cotitulaire plaque AB-123-CD",
      source: 'text',
      serviceId: 'carte-grise',
      deterministicCount: 0,
      env: { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_API_KEY: 'test-key', ...(model ? { OCR_VISION_AI_MODEL: model } : {}) },
      fetchImpl,
      logger: () => {},
    });
    assert.ok(url.includes(`/models/${model ?? 'gemini-3.5-flash-lite'}:generateContent`), url);
    assert.ok(body.generationConfig, 'generationConfig absent : appel non effectué');
    assert.equal('temperature' in body.generationConfig!, false);
    if (model === 'gemini-3.8-flash') assert.deepEqual(body.generationConfig!.thinkingConfig, { thinkingLevel: 'low' });
    else assert.equal('thinkingConfig' in body.generationConfig!, false);
  });
}
