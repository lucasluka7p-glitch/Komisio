import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { preparePresidentSiv } from '../lib/presidentsiv';
import { expandProviderShortReply, parseProviderMessage, providerFieldPrompt, providerReplyValue } from '../lib/server/whatsapp-provider';
import { birthDepartmentFromCommune, localBirthDepartment } from '../lib/server/french-geography';

// Fixtures entièrement synthétiques (aucune donnée personnelle réelle).
const ECRA_LABEL = 'Ancien acquéreur à écraser : particulier ou société';
const ecraOrder = { number: 1, serviceId: 'ecrasement-carte-grise', customerName: 'dossier test' };
const cgOrder = { number: 2, serviceId: 'carte-grise', customerName: 'dossier test' };
const person = { type: 'select', options: [{ value: 'PHYSIQUE', label: 'Personne physique' }, { value: 'MORALE', label: 'Personne morale' }] };

test('ecraType : libellé clair partout où le bot le demande', () => {
  const prepared = preparePresidentSiv({ ...ecraOrder, fields: {} });
  const field = prepared.fields.find(f => f.key === 'ecraType');
  assert.ok(field, 'ecraType présent');
  assert.equal(field!.label, ECRA_LABEL);
  assert.ok(prepared.missing.includes('ecraType'));
  assert.ok(providerFieldPrompt(field!).includes(ECRA_LABEL));
  for (const file of ['lib/presidentsiv.ts', 'lib/server/whatsapp-provider.ts', 'lib/whatsapp-draft-ux.ts', 'lib/whatsapp-review.ts']) {
    assert.ok(!readFileSync(file, 'utf8').includes('Type de la cession à écraser'), file + ' ne doit plus afficher l’ancien libellé');
  }
});

test('ecraType : réponses naturelles WhatsApp reconnues', () => {
  const physique = ['particulier', 'un particulier', 'personne physique', 'physique', 'Particulier.', 'PERSONNE PHYSIQUE'];
  const morale = ['société', 'societe', 'une société', 'entreprise', 'une entreprise', 'pro', 'professionnel', 'personne morale', 'morale', 'Société'];
  const prepared = preparePresidentSiv({ ...ecraOrder, fields: {} });
  for (const [inputs, expected] of [[physique, 'PHYSIQUE'], [morale, 'MORALE']] as const) {
    for (const input of inputs) {
      assert.equal(providerReplyValue(person, input), expected, input);
      const direct = parseProviderMessage(ecraOrder, {}, {}, input, {}, 'ecraType', true);
      assert.equal(direct.ecraType, expected, 'direct: ' + input);
      const onlyEcra = { ...prepared, missing: ['ecraType'] };
      assert.match(expandProviderShortReply(input, onlyEcra, null), new RegExp('ecraType : ' + expected), 'short: ' + input);
    }
  }
  assert.equal(providerReplyValue(person, 'part'), null);
});

test('ecraType : corrections libellées (nouveau et ancien libellé)', () => {
  for (const label of [ECRA_LABEL, 'Type de la cession à écraser', 'ecraType']) {
    assert.equal(parseProviderMessage(ecraOrder, {}, {}, label + ' : société', {}, null, false).ecraType, 'MORALE', label);
    assert.equal(parseProviderMessage(ecraOrder, {}, {}, label + ' : particulier', {}, null, false).ecraType, 'PHYSIQUE', label);
  }
});

type Row = { nom: string; code: string; codeDepartement: string; codesPostaux: string[] };
const row = (nom: string, code: string, codeDepartement: string): Row => ({ nom, code, codeDepartement, codesPostaux: [] });
const realFetch = globalThis.fetch;
function mockFetch(handler: (url: string) => Promise<Response> | Response) {
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => { calls++; return handler(String(input)); }) as typeof fetch;
  return { calls: () => calls, restore: () => { globalThis.fetch = realFetch; } };
}
const json = (rows: unknown, status = 200) => new Response(JSON.stringify(rows), { status, headers: { 'content-type': 'application/json' } });

test('France + Mulhouse : département 68 déduit, donc non redemandé', async () => {
  const mock = mockFetch(() => json([row('Mulhouse', '68224', '68')]));
  try {
    const before = preparePresidentSiv({ ...cgOrder, fields: { buyerPersonType: 'PHYSIQUE' } }, { neEtranger: 'false', lieuNaissancePays: 'France', lieuNaissanceCommune: 'Mulhouse' });
    assert.ok(before.missing.includes('lieuNaissanceDepartement'));
    const dept = await birthDepartmentFromCommune('Mulhouse');
    assert.equal(dept, '68');
    const after = preparePresidentSiv({ ...cgOrder, fields: { buyerPersonType: 'PHYSIQUE' } }, { neEtranger: 'false', lieuNaissancePays: 'France', lieuNaissanceCommune: 'Mulhouse', lieuNaissanceDepartement: dept! });
    assert.ok(!after.missing.includes('lieuNaissanceDepartement'));
    assert.equal(localBirthDepartment('Saint-Étienne'), '42');
    assert.equal(localBirthDepartment('saint etienne'), '42');
  } finally { mock.restore(); }
});

test('Mulhouse : table locale si la référence officielle est indisponible', async () => {
  const mock = mockFetch(() => { throw new Error('network'); });
  try { assert.equal(await birthDepartmentFromCommune('MULHOUSE'), '68'); }
  finally { mock.restore(); }
});

test('Commune hors table résolue via geo.api.gouv.fr, résultat mis en cache', async () => {
  const mock = mockFetch(url => {
    assert.match(url, /\/communes\?/);
    return json([row('Commune Synthetique Alpha', '01001', '01'), row('Commune Synthetique Alpha Sud', '01002', '02')]);
  });
  try {
    assert.equal(localBirthDepartment('Commune Synthetique Alpha'), null);
    assert.equal(await birthDepartmentFromCommune('commune synthetique alpha'), '01');
    assert.equal(await birthDepartmentFromCommune('commune synthetique alpha'), '01');
    assert.equal(mock.calls(), 1, 'le second appel utilise le cache');
  } finally { mock.restore(); }
});

test('Plusieurs communes du même département : département déduit', async () => {
  const mock = mockFetch(() => json([row('Commune Synthetique Beta', '02001', '02'), row('Commune Synthetique Beta', '02002', '02')]));
  try { assert.equal(await birthDepartmentFromCommune('Commune Synthetique Beta'), '02'); }
  finally { mock.restore(); }
});

test('Homonymes multi-départements : pas de déduction', async () => {
  const mock = mockFetch(url => {
    const nom = new URL(url).searchParams.get('nom') || '';
    if (/valence/i.test(nom)) return json([row('Valence', '16392', '16'), row('Valence', '26362', '26'), row('Valence', '82186', '82'), row('Bourg-lès-Valence', '26058', '26')]);
    return json([row('Saint-Denis', '11001', '11'), row('Saint-Denis', '93066', '93'), row('Saint-Denis', '97411', '974')]);
  });
  try {
    assert.equal(await birthDepartmentFromCommune('Valence'), null);
    assert.equal(await birthDepartmentFromCommune('Saint-Denis'), null);
    for (const ambiguous of ['Valence', 'Saint-Denis', 'Saint-Paul', 'Beaumont', 'La Rochelle', 'Montreuil']) assert.equal(localBirthDepartment(ambiguous), null, ambiguous);
    const prepared = preparePresidentSiv({ ...cgOrder, fields: { buyerPersonType: 'PHYSIQUE' } }, { neEtranger: 'false', lieuNaissanceCommune: 'Valence' });
    assert.ok(prepared.missing.includes('lieuNaissanceDepartement'), 'le département reste demandé');
  } finally { mock.restore(); }
});

test('Panne API (HTTP 500 / timeout) : fail-safe sans exception', async () => {
  let mock = mockFetch(() => json({ error: 'x' }, 500));
  try { assert.equal(await birthDepartmentFromCommune('Commune Synthetique Gamma'), null); }
  finally { mock.restore(); }
  mock = mockFetch(() => new Promise<Response>((_resolve, reject) => { setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), 5); }));
  try { assert.equal(await birthDepartmentFromCommune('Commune Synthetique Delta'), null); }
  finally { mock.restore(); }
});

test('Département déjà saisi ou lu : jamais écrasé (garde dans l’enrichissement)', () => {
  const src = readFileSync('lib/server/whatsapp-geography.ts', 'utf8');
  assert.ok(src.includes('const knownDepartment=!!(manual.lieuNaissanceDepartement||initialSource['));
  assert.ok(src.includes('const deduced=!town&&!department&&!knownDepartment&&place?await birthDepartmentFromCommune(place):null;'));
  assert.ok(src.includes('const deduced=!town&&!department&&!knownDepartment?await birthDepartmentFromCommune(place):null;'));
  for (const dept of ['67', '974']) {
    const prepared = preparePresidentSiv({ ...cgOrder, fields: { buyerPersonType: 'PHYSIQUE' } }, { neEtranger: 'false', lieuNaissanceCommune: 'Mulhouse', lieuNaissanceDepartement: dept });
    assert.equal(prepared.fields.find(f => f.key === 'lieuNaissanceDepartement')?.value, dept);
  }
});

test('Enrichissement géographique appelé après les réponses WhatsApp interactives', () => {
  const src = readFileSync('lib/server/whatsapp.ts', 'utf8');
  assert.ok(src.includes('await enrichWhatsAppGeography(draft.id);'));
});
