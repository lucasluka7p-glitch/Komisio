import assert from 'node:assert/strict';
import test from 'node:test';
import { extractDocumentFields } from '../lib/document-extraction';
import { classifyPersonType } from '../lib/person-type';
import { preparePresidentSiv } from '../lib/presidentsiv';
import { mergeProviderSources } from '../lib/provider-sources';
import { applyVisionAiFallback, resetVisionAiStateForTests } from '../lib/server/vision-ai-fallback';
import {
  clearSirenResolutionCache,
  resolveSirenToHeadquartersSiret,
  resolveStrictSiretFields,
} from '../lib/server/siren-resolution';

const cg = (holder: string, extra: string[] = []) => [
  'CERTIFICAT D IMMATRICULATION',
  'A. AB-123-CD',
  `C.1 ${holder}`,
  'C.3 5 AVENUE DES FLEURS 69003 LYON',
  'E. VF1RFA00060123456',
  ...extra,
].join('\n');

function gemini(payload: Record<string, unknown>): typeof fetch {
  return async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
}

const IMAGE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

test('établissement commercial de 4 mots sans SAS/SARL => MORALE, jamais PHYSIQUE', () => {
  for (const name of ['CAMPING SOLEIL DES PINS', 'CLUB NAUTIQUE DES DUNES']) {
    const res = extractDocumentFields(cg(name), 'registration', 92);
    assert.equal(res.providerFields?.holderPersonType, 'MORALE', name);
    const prepared = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: { holderIdentity: name, holderPersonType: res.providerFields?.holderPersonType } });
    assert.equal(prepared.fields.find(f => f.key === 'ancienType')?.value, 'MORALE', name);
  }
});

test('nom commercial de 4 mots sans mot-clé, tampon SIRET + CEDEX => MORALE et SIRET du tampon extrait', () => {
  const res = extractDocumentFields(cg('ALPHA BETA GAMMA DELTA', ['SARL EXEMPLE', 'SIRET 123 456 789 00012', '12 RUE DU PORT 33000 BORDEAUX CEDEX']), 'registration', 92);
  assert.equal(res.providerFields?.holderPersonType, 'MORALE');
  assert.equal(res.providerFields?.holderSiret, '12345678900012');
  const merged = mergeProviderSources({}, [{ fieldKey: 'registration_certificate', extraction: res }]);
  assert.equal(merged.holderSiret, '12345678900012');
  const prepared = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: merged });
  assert.equal(prepared.fields.find(f => f.key === 'ancienType')?.value, 'MORALE');
  assert.equal(prepared.fields.find(f => f.key === 'ancienSiret')?.value, '12345678900012');
});

test('nom C.1 ambigu de 4 mots sans civilité ni indice entreprise => non forcé en PHYSIQUE', () => {
  const res = extractDocumentFields(cg('ALPHA BETA GAMMA DELTA'), 'registration', 92);
  assert.notEqual(res.providerFields?.holderPersonType, 'PHYSIQUE');
  assert.equal(res.providerFields?.holderPersonType, undefined);
  const prepared = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: { holderIdentity: 'ALPHA BETA GAMMA DELTA' } });
  assert.notEqual(prepared.fields.find(f => f.key === 'ancienType')?.value, 'PHYSIQUE');
});

test('particulier normal => toujours PHYSIQUE', () => {
  for (const name of ['M. DUPONT JEAN', 'MME MARTIN SOPHIE', 'MARTIN SOPHIE', 'DUPONT JEAN', 'MARTIN JEAN PIERRE']) {
    const res = extractDocumentFields(cg(name), 'registration', 92);
    assert.equal(res.providerFields?.holderPersonType, 'PHYSIQUE', name);
  }
  assert.equal(classifyPersonType('LE GALL YANN'), null);
  assert.equal(classifyPersonType('DUPONT JEAN', { documentText: 'CEDEX' }), 'MORALE');
  assert.equal(classifyPersonType('M. DUPONT JEAN', { documentText: 'SIRET 12345678900012' }), 'PHYSIQUE');
});

for (const mode of ['fallback', 'always'] as const) {
  test(`Gemini MORALE n'est jamais écrasé par un PHYSIQUE heuristique local (mode ${mode})`, async () => {
    resetVisionAiStateForTests();
    const local = extractDocumentFields(cg('MARTIN SOPHIE'), 'registration', 92);
    // Simule l'ancien comportement : PHYSIQUE heuristique à confiance 90.
    local.providerFields = { ...(local.providerFields || {}), holderIdentity: 'ALPHA BETA GAMMA DELTA', holderPersonType: 'PHYSIQUE' };
    local.providerConfidence = { ...(local.providerConfidence || {}), holderIdentity: 92, holderPersonType: 90 };
    local.fields.holderIdentity = 'ALPHA BETA GAMMA DELTA';
    const res = await applyVisionAiFallback({
      bytes: IMAGE,
      mimeType: 'image/jpeg',
      localResult: local,
      role: 'registration',
      ocrStatus: 'DONE',
      env: { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_API_KEY: 'test-key', OCR_VISION_AI_MODE: mode },
      fetchImpl: gemini({ documentType: 'registration', holderIdentity: 'ALPHA BETA GAMMA DELTA', holderPersonType: 'MORALE', holderSiret: '123 456 789' }),
    });
    assert.equal(res.extraction.providerFields?.holderPersonType, 'MORALE');
    assert.equal(res.extraction.providerFields?.holderSiret, '123456789');
    const merged = mergeProviderSources({}, [{ fieldKey: 'registration_certificate', extraction: res.extraction }]);
    assert.equal(merged.holderPersonType, 'MORALE');
    const prepared = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: merged });
    assert.equal(prepared.fields.find(f => f.key === 'ancienType')?.value, 'MORALE');
  });
}

test('Gemini : SIRET du tampon => holderSiret et MORALE ; SIRET invalide rejeté', async () => {
  resetVisionAiStateForTests();
  const local = extractDocumentFields(cg('ALPHA BETA GAMMA DELTA'), 'registration', 70);
  const res = await applyVisionAiFallback({
    bytes: IMAGE, mimeType: 'image/jpeg', localResult: local, role: 'registration', ocrStatus: 'DONE',
    env: { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_API_KEY: 'test-key', OCR_VISION_AI_MODE: 'always' },
    fetchImpl: gemini({ documentType: 'registration', holderIdentity: 'ALPHA BETA GAMMA DELTA', holderPersonType: null, holderSiret: '12345678900012' }),
  });
  assert.equal(res.extraction.providerFields?.holderSiret, '12345678900012');
  assert.equal(res.extraction.providerFields?.holderPersonType, 'MORALE');
  resetVisionAiStateForTests();
  const bad = await applyVisionAiFallback({
    bytes: IMAGE, mimeType: 'image/jpeg', localResult: local, role: 'registration', ocrStatus: 'DONE',
    env: { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_API_KEY: 'test-key', OCR_VISION_AI_MODE: 'always' },
    fetchImpl: gemini({ documentType: 'registration', holderIdentity: 'MARTIN SOPHIE', holderSiret: '12345' }),
  });
  assert.equal(bad.extraction.providerFields?.holderSiret, undefined);
});

test('SIREN 9 chiffres => SIRET 14 chiffres du siège (succès, introuvable, erreur, timeout)', async () => {
  clearSirenResolutionCache();
  let calls = 0;
  const ok: typeof fetch = async (input) => {
    calls++;
    assert.match(String(input), /^https:\/\/recherche-entreprises\.api\.gouv\.fr\/search\?q=123456789/);
    return new Response(JSON.stringify({ results: [{ siren: '123456789', siege: { siret: '12345678900012' } }] }), { status: 200 });
  };
  assert.deepEqual(await resolveSirenToHeadquartersSiret('123 456 789', ok), { ok: true, siret: '12345678900012' });
  assert.deepEqual(await resolveSirenToHeadquartersSiret('123456789', ok), { ok: true, siret: '12345678900012' });
  assert.equal(calls, 1, 'cache');

  clearSirenResolutionCache();
  const mismatch: typeof fetch = async () => new Response(JSON.stringify({ results: [{ siren: '987654321', siege: { siret: '98765432100011' } }] }), { status: 200 });
  assert.deepEqual(await resolveSirenToHeadquartersSiret('123456789', mismatch), { ok: false, reason: 'not_found' });
  const empty: typeof fetch = async () => new Response(JSON.stringify({ results: [] }), { status: 200 });
  assert.deepEqual(await resolveSirenToHeadquartersSiret('123456789', empty), { ok: false, reason: 'not_found' });
  const badSiege: typeof fetch = async () => new Response(JSON.stringify({ results: [{ siren: '123456789', siege: { siret: '1234567890' } }] }), { status: 200 });
  assert.deepEqual(await resolveSirenToHeadquartersSiret('123456789', badSiege), { ok: false, reason: 'not_found' });
  const error: typeof fetch = async () => new Response('{}', { status: 503 });
  assert.deepEqual(await resolveSirenToHeadquartersSiret('123456789', error), { ok: false, reason: 'unavailable' });
  const timeout: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });
  assert.deepEqual(await resolveSirenToHeadquartersSiret('123456789', timeout, 20), { ok: false, reason: 'unavailable' });

  clearSirenResolutionCache();
  const fields = await resolveStrictSiretFields({ ancienSiret: '123456789', siren: '123456789', siretProfessionnel: '123456789', siret: '12345678900012' }, ok);
  assert.equal(fields.values.ancienSiret, '12345678900012');
  assert.equal(fields.values.siren, '123456789');
  assert.equal(fields.values.siretProfessionnel, '123456789');
  assert.equal(fields.values.siret, '12345678900012');
  assert.deepEqual(fields.failures, []);
});

test('champs SIRET acceptent 9 ou 14 chiffres à la saisie, libellé SIREN ou SIRET', () => {
  const base = { immatriculation: 'AB-123-CD', vin: 'VF1RFA00060123456', numeroFormule: '2024AB12345', ancienType: 'MORALE', ancienNom: 'SOCIETE EXEMPLE', nouveauType: 'MORALE', raisonSociale: 'SOCIETE EXEMPLE', adresseLigne1: '1 RUE EXEMPLE', adresseCodePostal: '75001', adresseVille: 'PARIS', cotitulaireKind: 'absent' };
  for (const value of ['123456789', '12345678900012', '123 456 789']) {
    const prepared = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: {} }, { ...base, ancienSiret: value, siret: value });
    assert.equal(prepared.issues.filter(i => /chiffres attendus/.test(i)).length, 0, value);
  }
  const invalid = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: {} }, { ...base, ancienSiret: '12345' });
  assert.ok(invalid.issues.some(i => /9 ou 14 chiffres attendus/.test(i)));
  const labels = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: {} }, { ...base, ancienSiret: '12345678900012' }).fields;
  assert.match(labels.find(f => f.key === 'ancienSiret')!.label, /^SIREN ou SIRET/);
  for (const value of ['123456789', '12345678900012']) {
    const da = preparePresidentSiv({ number: 1, serviceId: 'achat', customerName: '', fields: {} }, { siretProfessionnel: value });
    assert.equal(da.issues.filter(i => /SIREN\/SIRET du professionnel/.test(i)).length, 0);
  }
});

test('plaque FNI sans formule ni date : seule la date d’émission du CI est requise, formule manuelle acceptée', () => {
  const fni = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: { registration: '1234 AB 75' } });
  assert.ok(fni.missing.includes('dateEmissionCertificat'));
  assert.ok(!fni.missing.includes('numeroFormule'));
  const manual = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: { registration: '1234 AB 75' } }, { numeroFormule: '2024AB12345' });
  assert.equal(manual.fields.find(f => f.key === 'numeroFormule')?.value, '2024AB12345');
  assert.ok(!manual.missing.includes('numeroFormule'));
  assert.ok(!manual.missing.includes('dateEmissionCertificat'));
  assert.equal(manual.issues.filter(i => /formule/.test(i)).length, 0);
  const dated = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', customerName: '', fields: { registration: '1234 AB 75', certificateIssueDate: '2005-06-01' } });
  assert.ok(!dated.missing.includes('dateEmissionCertificat'));
  assert.ok(!dated.missing.includes('numeroFormule'));
});
