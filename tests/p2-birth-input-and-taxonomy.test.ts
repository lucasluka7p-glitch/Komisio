import test from 'node:test';
import assert from 'node:assert/strict';
import { textDate, birthDateProblem, birthDateRejectionHint } from '../lib/labelled-text';
import { canonicalBirthCommuneInput } from '../lib/birth-commune';
import { birthReference, birthDepartmentFromCommune, suggestBirthCommunes } from '../lib/server/french-geography';
import { parseProviderMessage } from '../lib/server/whatsapp-provider';
import { classifyOrdersBatch, classifySingleOrder, type OrderClassificationInput } from '../lib/order-error-cause';

// Fixtures entièrement synthétiques (aucune donnée personnelle réelle).
const noCni = (message: string) => assert.doesNotMatch(message, /CNI|carte (?:nationale )?d.identit|pi[eè]ce d.identit|passeport/i);

test('Date de naissance : formats usuels acceptés', () => {
  for (const entry of ['14/07/1990', '14.07.1990', '14-07-1990', '14 07 1990', '14071990', '4/7/1990', '4.7.1990', '14 juillet 1990', '14 juil. 1990', '1er mai 1988', '1990-07-14', 'né le 14/07/1990', 'née le 14.07.1990', 'naissance : 14/07/1990', 'Date de naissance : 14071990', '14/07/1990.']) {
    const expected = /mai/.test(entry) ? '1988-05-01' : entry.startsWith('4/') || entry.startsWith('4.') ? '1990-07-04' : '1990-07-14';
    assert.equal(textDate(entry), expected, entry);
  }
  assert.equal(textDate('29/02/2000'), '2000-02-29');
});

test('Date de naissance : dates impossibles ou futures refusées avec motif', () => {
  for (const entry of ['31/02/1990', '31.02.1990', '31021990', '31 février 1990', '29/02/1999', '00/01/1990']) {
    assert.equal(textDate(entry), null, entry);
    assert.equal(birthDateProblem(entry), 'impossible', entry);
  }
  assert.equal(birthDateProblem('01/01/2099'), 'future');
  assert.equal(birthDateProblem('14/7'), 'format');
  assert.equal(birthDateProblem('juillet'), 'format');
});

test('Date de naissance : suggestion claire dès le 1er rejet, sans demande de CNI', () => {
  const impossible = birthDateRejectionHint('31/02/1990');
  assert.match(impossible, /n’existe pas dans le calendrier/);
  assert.match(impossible, /JJ\/MM\/AAAA, par exemple 14\/07\/1990/);
  assert.match(birthDateRejectionHint('01/01/2099'), /futur/);
  assert.match(birthDateRejectionHint('abc'), /pas été reconnue/);
  for (const m of [impossible, birthDateRejectionHint('abc'), birthDateRejectionHint(null)]) noCni(m);
});

type Row = { nom: string; code: string; codeDepartement: string; codesPostaux: string[] };
const row = (nom: string, code: string, codeDepartement: string): Row => ({ nom, code, codeDepartement, codesPostaux: [] });
const realFetch = globalThis.fetch;
function mockFetch(handler: (url: string) => Promise<Response> | Response) {
  globalThis.fetch = (async (input: RequestInfo | URL) => handler(String(input))) as typeof fetch;
  return () => { globalThis.fetch = realFetch; };
}
const json = (rows: unknown, status = 200) => new Response(JSON.stringify(rows), { status, headers: { 'content-type': 'application/json' } });

test('Commune de naissance : abréviations, accents, tirets, département final', async () => {
  assert.equal(canonicalBirthCommuneInput('St Denis').stored, 'Saint Denis');
  assert.equal(canonicalBirthCommuneInput('St-Etienne').stored, 'Saint-Etienne');
  assert.equal(canonicalBirthCommuneInput('Ste-Genevieve').stored, 'Sainte-Genevieve');
  assert.equal(canonicalBirthCommuneInput('St. Denis').stored, 'Saint Denis');
  assert.equal(canonicalBirthCommuneInput('L Isle').stored, "L'Isle");
  assert.equal(canonicalBirthCommuneInput('né à Mulhouse').stored, 'Mulhouse');
  assert.deepEqual(canonicalBirthCommuneInput('Mulhouse (68)'), { commune: 'Mulhouse', department: '68', stored: 'Mulhouse (68)' });
  assert.deepEqual(canonicalBirthCommuneInput('Saint-Denis 93'), { commune: 'Saint-Denis', department: '93', stored: 'Saint-Denis (93)' });
  assert.deepEqual(canonicalBirthCommuneInput('Mulhouse 68100'), { commune: 'Mulhouse', department: '68', stored: 'Mulhouse (68)' });
  assert.equal(canonicalBirthCommuneInput('Lyon 3e').department, null);
  assert.equal(canonicalBirthCommuneInput('Paris 12').department, null);

  const restore = mockFetch(url => {
    const nom = new URL(url).searchParams.get('nom') || '';
    if (/^sainte?[\s-]/i.test(nom) || /^saint/i.test(nom)) {
      if (/etienne/i.test(nom)) return json([row('Saint-Étienne', '42218', '42')]);
      if (/genevieve/i.test(nom)) return json([row('Sainte-Geneviève', '95527', '95')]);
      return json([row('Saint-Denis', '93066', '93')]);
    }
    if (/aix/i.test(nom)) return json([row('Aix-en-Provence', '13001', '13')]);
    if (/mulhouse/i.test(nom)) return json([row('Mulhouse', '68224', '68')]);
    return json([]);
  });
  try {
    for (const entry of ['St Denis', 'St-Denis', 'Saint Denis', 'saint-denis']) {
      const ref = await birthReference(entry);
      assert.equal(ref.candidates.length, 1, entry);
      assert.equal(ref.candidates[0].nom, 'Saint-Denis', entry);
    }
    assert.equal((await birthReference('St-Etienne')).candidates[0]?.codeDepartement, '42');
    assert.equal((await birthReference('Ste-Genevieve')).candidates[0]?.codeDepartement, '95');
    assert.equal((await birthReference('Aix en Provence')).candidates[0]?.nom, 'Aix-en-Provence');
    assert.equal((await birthReference('Mulhouse (68)')).candidates[0]?.nom, 'Mulhouse');
    assert.equal(await birthDepartmentFromCommune('St-Etienne'), '42');
  } finally { restore(); }
});

test('Commune de naissance : réponse WhatsApp « Saint-Denis 93 » enregistre commune et département', () => {
  const order = { number: 3, serviceId: 'carte-grise', customerName: 'dossier test' };
  const values = parseProviderMessage(order, {}, {}, 'Saint-Denis 93', { buyerBirthPlace: 'Saint-Denis 93' }, 'lieuNaissanceCommune', true);
  assert.equal(values.lieuNaissanceCommune, 'Saint-Denis (93)');
  assert.equal(values.lieuNaissanceDepartement, '93');
  const abbr = parseProviderMessage(order, {}, {}, 'St-Etienne', { buyerBirthPlace: 'St-Etienne' }, 'lieuNaissanceCommune', true);
  assert.equal(abbr.lieuNaissanceCommune, 'Saint-Etienne');
});

test('Commune mal orthographiée : communes proches proposées via la référence officielle', async () => {
  const restore = mockFetch(() => json([row('Mulhouse', '68224', '68'), row('Mullhausen', '00000'.replace('00000', '68001'), '68')]));
  try {
    const close = await suggestBirthCommunes('Mulhous');
    assert.ok(close.length >= 1 && close.length <= 5);
    assert.equal(close[0].nom, 'Mulhouse');
    assert.equal(close[0].codeDepartement, '68');
  } finally { restore(); }
});

test('Commune mal orthographiée : table locale si la référence officielle échoue (fail-safe)', async () => {
  let restore = mockFetch(() => { throw new Error('network'); });
  try {
    const close = await suggestBirthCommunes('Strasbour');
    assert.equal(close[0]?.nom, 'Strasbourg');
    assert.equal(close[0]?.codeDepartement, '67');
  } finally { restore(); }
  restore = mockFetch(() => json({ error: 'x' }, 500));
  try { assert.deepEqual(await suggestBirthCommunes('Zzqxwv'), []); }
  finally { restore(); }
  restore = mockFetch(() => new Promise<Response>((_resolve, reject) => { setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), 5); }));
  try { assert.equal((await suggestBirthCommunes('Bordaux'))[0]?.nom, 'Bordeaux'); }
  finally { restore(); }
});

test('Commune : suggestions de rejet présentes dès le 1er rejet, sans demande de CNI', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('lib/server/whatsapp-geography.ts', 'utf8');
  assert.ok(src.includes('Vouliez-vous dire'));
  assert.ok(src.includes('plusieurs communes s’appellent'));
  assert.ok(src.includes('BIRTH_COMMUNE_EXAMPLE'));
  noCni(src.slice(src.indexOf('Commune de naissance : «'), src.indexOf('Commune de naissance : «') + 900));
  const wa = readFileSync('lib/server/whatsapp.ts', 'utf8');
  assert.ok(wa.includes('birthDateRejectionHint(rejectedText)'));
});

function order(overrides: Partial<OrderClassificationInput> & { number: number }): OrderClassificationInput {
  const n = overrides.number;
  return {
    id: overrides.id ?? `ord_${n}`,
    number: n,
    userId: 'user_synth',
    serviceId: 'carte-grise',
    status: overrides.status ?? 'ACTION_REQUIRED',
    fields: overrides.fields ?? { registration: 'AA-100-BB', vin: 'VF1SYNTH000000001', holderIdentity: 'SOCIETE SYNTHETIQUE' },
    createdAt: overrides.createdAt ?? new Date(Date.UTC(2026, 11, 1, 10, n % 60)),
    events: overrides.events ?? [{ status: 'ACTION_REQUIRED', createdAt: new Date(Date.UTC(2026, 11, 1, 11, n % 60)) }],
    submission: overrides.submission,
    draft: overrides.draft,
    documents: [{ fieldKey: 'registration_certificate', kind: 'ATTACHMENT' }],
    auditLogs: [],
    errorCauseLockedByHuman: false,
  };
}

const failed = (id: string, code: string, sourceFields: Record<string, string>, overrides?: Record<string, string>) => ({
  id, status: 'SUBMITTED', externalStatus: 'FAILED', externalReference: 'EXT-' + id, externalError: code, sourceFields, ...(overrides ? { overrides } : {}),
});

test('R11 : correction d’une erreur OCR du VIN entre deux tentatives -> OCR_ERROR', () => {
  const first = order({
    number: 901,
    draft: { orderId: 'ord_901', ocrState: { automatic: { vin: 'VF1SYNTH000000001' } }, files: [{ fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { vin: 'VF1SYNTH000000001' } } }] },
    submission: failed('s901', 'DOSSIER_INTROUVABLE', { vin: 'VF1SYNTH000000001' }),
  });
  const second = order({
    number: 902,
    draft: { orderId: 'ord_902', replacesOrderId: 'ord_901', ocrState: { automatic: { vin: 'VF1SYNTH000000001' } }, files: [{ fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { vin: 'VF1SYNTH000000001' } } }] },
    submission: failed('s902', 'DOSSIER_INTROUVABLE', { vin: 'VF1SYNTH000000001' }, { vin: 'VF1SYNTH000000002' }),
  });
  const decision = classifyOrdersBatch([first, second]).get('ord_902')!;
  assert.equal(decision.errorCauseRule, 'R11');
  assert.equal(decision.errorCause, 'OCR_ERROR');
  assert.notEqual(decision.errorCause, 'RESELLER_HUMAN_ERROR');
  assert.deepEqual(decision.errorCauseSignals.ocrCorrectionFields, ['vin']);
});

test('R11 : correction d’une erreur OCR de C.1 entre deux tentatives -> OCR_ERROR', () => {
  const first = order({
    number: 903,
    draft: { orderId: 'ord_903', files: [{ fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { holderIdentity: 'TITULAIRE SYNTHETIQUE UN' } } }] },
    submission: failed('s903', 'IDENTITE_TITULAIRE_INVALIDE', { holderIdentity: 'TITULAIRE SYNTHETIQUE UN' }),
  });
  const second = order({
    number: 904,
    draft: { orderId: 'ord_904', replacesOrderId: 'ord_903', ocrState: { automatic: { holderIdentity: 'TITULAIRE SYNTHETIQUE UN' } }, files: [{ fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { holderIdentity: 'TITULAIRE SYNTHETIQUE UN' } } }] },
    submission: failed('s904', 'IDENTITE_TITULAIRE_INVALIDE', { holderIdentity: 'TITULAIRE SYNTHETIQUE UN' }, { ancienNom: 'TITULAIRE SYNTHETIQUE DEUX' }),
  });
  const decision = classifyOrdersBatch([first, second]).get('ord_904')!;
  assert.equal(decision.errorCause, 'OCR_ERROR');
  assert.ok(['R11', 'R12'].includes(decision.errorCauseRule));
  assert.notEqual(decision.errorCause, 'RESELLER_HUMAN_ERROR');
});

test('R11 : faute de saisie revendeur non issue de l’OCR reste RESELLER_HUMAN_ERROR', () => {
  const decision = classifySingleOrder(order({
    number: 905,
    draft: { orderId: 'ord_905', ocrState: { automatic: { registration: 'AA-111-BB' } }, files: [{ fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { registration: 'AA-111-BB' } } }] },
    submission: failed('s905', 'DOSSIER_INTROUVABLE', { registration: 'AA-999-ZZ' }),
  }));
  assert.equal(decision.errorCauseRule, 'R11');
  assert.equal(decision.errorCause, 'RESELLER_HUMAN_ERROR');

  // VIN modifié par le revendeur alors que la lecture OCR était unique et sûre, sans tentative précédente : reste revendeur.
  const vinTypo = classifySingleOrder(order({
    number: 906,
    draft: { orderId: 'ord_906', ocrState: { automatic: { vin: 'VF1SYNTH000000001' } }, files: [{ fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { vin: 'VF1SYNTH000000001' }, fieldConfidence: { vin: 95 } } }] },
    submission: failed('s906', 'DOSSIER_INTROUVABLE', { vin: 'VF1SYNTH000000001' }, { vin: 'VF1SYNTH000000009' }),
  }));
  assert.equal(vinTypo.errorCauseRule, 'R11');
  assert.equal(vinTypo.errorCause, 'RESELLER_HUMAN_ERROR');
});

const conflictFiles = [
  { fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { vin: 'VF1SYNTH000000001', holderIdentity: 'TITULAIRE SYNTHETIQUE UN' }, fieldConfidence: { vin: 95, holderIdentity: 95 } } },
  { fieldKey: 'sale_certificate', ocrStatus: 'DONE', extraction: { fields: { vin: 'VF1SYNTH000000002', holderIdentity: 'TITULAIRE SYNTHETIQUE DEUX' }, fieldConfidence: { vin: 92, holderIdentity: 92 }, documents: [{ type: 'sale' }] } },
];

test('R12 : refus SIV24 précédé d’un conflit OCR VIN/C.1 -> OCR_ERROR', () => {
  for (const code of ['DOSSIER_INTROUVABLE', 'IDENTITE_TITULAIRE_INVALIDE']) {
    const decision = classifySingleOrder(order({
      number: 907,
      draft: { orderId: 'ord_907', files: conflictFiles },
      submission: failed('s907', code, { vin: 'VF1SYNTH000000001', holderIdentity: 'TITULAIRE SYNTHETIQUE UN' }),
    }));
    assert.equal(decision.errorCauseRule, 'R12', code);
    assert.equal(decision.errorCause, 'OCR_ERROR', code);
    assert.notEqual(decision.errorCause, 'LEGITIMATE_SIV24_REFUSAL');
    assert.ok(decision.errorCauseSignals.ocrConflictFields?.length);
  }
});

test('R12 : lecture peu sûre du VIN avant soumission -> pas LEGITIMATE_SIV24_REFUSAL', () => {
  const decision = classifySingleOrder(order({
    number: 908,
    draft: { orderId: 'ord_908', files: [{ fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { vin: 'VF1SYNTH000000001' }, fieldConfidence: { vin: 70 } } }] },
    submission: failed('s908', 'DOSSIER_INTROUVABLE', { vin: 'VF1SYNTH000000001' }),
  }));
  assert.equal(decision.errorCause, 'OCR_ERROR');
});

test('R12 : refus propre sans conflit OCR reste LEGITIMATE_SIV24_REFUSAL', () => {
  const decision = classifySingleOrder(order({
    number: 909,
    draft: { orderId: 'ord_909', files: [{ fieldKey: 'registration_certificate', ocrStatus: 'DONE', extraction: { fields: { vin: 'VF1SYNTH000000001', holderIdentity: 'TITULAIRE SYNTHETIQUE UN' }, fieldConfidence: { vin: 96, holderIdentity: 96 } } }] },
    submission: failed('s909', 'IDENTITE_TITULAIRE_INVALIDE', { vin: 'VF1SYNTH000000001', holderIdentity: 'TITULAIRE SYNTHETIQUE UN' }),
  }));
  assert.equal(decision.errorCauseRule, 'R12');
  assert.equal(decision.errorCause, 'LEGITIMATE_SIV24_REFUSAL');
});
