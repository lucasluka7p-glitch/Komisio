import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lookupPlate, normalizeSivPlate, parsePlateResponse, rapidApiPlateEnabled, validVin, RAPIDAPI_PLATE_HOST,
} from '../lib/server/rapidapi-plate';
import { enrichDraftFromPlate, draftPlateVinNotice, plateVinMismatchMessage, type PlateDb } from '../lib/server/plate-enrichment';
import { lookupPlateForWebForm, enforceWebPlateVinConfirmation } from '../lib/server/web-plate-lookup';

// Données entièrement synthétiques.
const PLATE = 'AB-123-CD';
const VIN_A = 'VF1TESTAA00000001';
const VIN_B = 'VF1TESTBB00000002';
const KEY = 'test-key-not-real';
const serviceFields = [{ key: 'registration', label: 'Immatriculation', type: 'text', required: true }, { key: 'vin', label: 'VIN', type: 'text', required: false }];

function apiBody(extra: Record<string, unknown> = {}) {
  return { error: false, code: 200, message: 'ok', query: PLATE, country: 'FR', data: {
    VIN: VIN_A, marque: 'MARQUEFICTIVE', modele: 'MODELEFICTIF', nom_commercial: 'MODELE FICTIF', date_mise_en_circulation: '12/03/2019',
    puissance_fiscale: '5', energie: 'ESSENCE', genre: 'VP', couleur: 'GRIS', prix: '1000', numero_de_siren: '000000000', ...extra } };
}
type Call = { url: string; headers: Record<string, string> };
function fakeFetch(handler: (call: Call) => Promise<{ status: number; body?: unknown }> | { status: number; body?: unknown }) {
  const calls: Call[] = [];
  const impl = async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    const r = await handler({ url, headers: init.headers });
    return { status: r.status, json: async () => { if (r.body === undefined) throw new Error('no json'); return r.body; } };
  };
  return { calls, impl };
}

// ---- Base simulée en mémoire (brouillons WhatsApp/web et AuditLog) ----
function memoryDb() {
  const drafts = new Map<string, any>();
  const files = new Map<string, any[]>();
  const audits: any[] = [];
  let seq = 0;
  const client: any = {
    whatsAppDraft: {
      findUnique: async ({ where }: any) => { const d = drafts.get(where.id); return d ? { ...structuredClone(d), service: { fields: d.serviceFields } } : null; },
      update: async ({ where, data }: any) => {
        const d = drafts.get(where.id);
        for (const [k, v] of Object.entries<any>(data)) {
          if (v && typeof v === 'object' && 'increment' in v) d[k] += v.increment; else d[k] = structuredClone(v);
        }
        return d;
      },
    },
    whatsAppFile: { findMany: async ({ where }: any) => structuredClone(files.get(where.draftId) || []) },
    auditLog: {
      create: async ({ data }: any) => { const row = { id: 'a' + (++seq), createdAt: new Date(), ...structuredClone(data) }; audits.push(row); return row; },
      findMany: async ({ where }: any) => audits.filter(a => a.actorId === where.actorId && a.action === where.action && a.targetId === where.targetId).map(a => structuredClone(a)),
      update: async ({ where, data }: any) => { const row = audits.find(a => a.id === where.id); Object.assign(row, structuredClone(data)); return row; },
    },
  };
  const store = { db: client, serializable: async (fn: any) => fn(client) } as unknown as PlateDb;
  const addDraft = (id: string, data: Partial<any> = {}) => drafts.set(id, { id, userId: 'user-1', serviceId: 'carte-grise', status: 'OPEN', version: 1, fields: { registration: PLATE }, ocrState: {}, serviceFields, ...data });
  return { store, drafts, files, audits, addDraft };
}

test('désactivé sans clé : aucune requête, variable RAPIDAPI_PLATE_KEY', async () => {
  assert.equal(rapidApiPlateEnabled({}), false);
  assert.equal(rapidApiPlateEnabled({ RAPIDAPI_PLATE_KEY: '  ' }), false);
  assert.equal(rapidApiPlateEnabled({ RAPIDAPI_PLATE_KEY: 'x' }), true);
  const mem = memoryDb(); mem.addDraft('d1');
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  assert.equal(await enrichDraftFromPlate('d1', { key: null, fetchImpl: f.impl, store: mem.store }), false);
  const web = await lookupPlateForWebForm('user-1', { formKey: 'k', plate: PLATE }, { key: null, fetchImpl: f.impl, store: mem.store });
  assert.equal(web.enabled, false);
  assert.equal(f.calls.length, 0);
  assert.equal(mem.audits.length, 0);
});

test('contrat API : GET /?plaque=, en-têtes RapidAPI, seule la plaque transmise', async () => {
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  const r = await lookupPlate(PLATE, { key: KEY, fetchImpl: f.impl });
  assert.equal(r.status, 'found');
  assert.equal(f.calls[0].url, `https://${RAPIDAPI_PLATE_HOST}/?plaque=AB-123-CD`);
  assert.equal(f.calls[0].headers['x-rapidapi-host'], RAPIDAPI_PLATE_HOST);
  assert.equal(f.calls[0].headers['x-rapidapi-key'], KEY);
  assert.equal(f.calls[0].headers.plaque, PLATE);
});

test('parsing tolérant : data imbriqué, racine, VIN invalide écarté, champs inutiles ignorés', () => {
  const nested = parsePlateResponse(apiBody());
  assert.deepEqual(nested.facts, { vin: VIN_A, marque: 'MARQUEFICTIVE', nomCommercial: 'MODELE FICTIF', firstRegistration: '2019-03-12', fiscalPower: '5', energie: 'ESSENCE', genreNational: 'VP' });
  const flat = parsePlateResponse({ VIN: VIN_A.toLowerCase(), marque: 'Marquefictive' });
  assert.equal(flat.facts.vin, VIN_A);
  const bad = parsePlateResponse(apiBody({ VIN: 'VF1TESTAA0000000I' }));
  assert.equal(bad.facts.vin, undefined);
  assert.equal(bad.vinInvalid, true);
  assert.equal(validVin('VF1TESTAA0000000O'), null);
  assert.equal(validVin('SHORT'), null);
  assert.equal(parsePlateResponse({ error: true, code: 404 }).status, 'not_found');
  assert.equal(parsePlateResponse({ error: false, data: {} }).status, 'not_found');
  assert.equal(parsePlateResponse('oops').status, 'invalid_response');
  assert.equal(normalizeSivPlate('ab 123 cd'), PLATE);
  assert.equal(normalizeSivPlate('123 ABC 75'), null);
});

test('brouillon : VIN manquant rempli, autres champs utiles complétés sans écraser', async () => {
  const mem = memoryDb();
  mem.addDraft('d1', { serviceId: 'ww', fields: { registration: PLATE, marque: 'MARQUESAISIE' } });
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  assert.equal(await enrichDraftFromPlate('d1', { key: KEY, fetchImpl: f.impl, store: mem.store }), true);
  const d = mem.drafts.get('d1');
  assert.equal(d.fields.vin, VIN_A);
  assert.equal(d.fields.marque, 'MARQUESAISIE');
  assert.equal(d.ocrState.providerAnswers.puissanceFiscale, '5');
  assert.equal(d.ocrState.providerAnswers.nomCommercial, 'MODELE FICTIF');
  assert.equal(d.ocrState.providerAnswers.energie, 'ESSENCE');
  assert.equal(d.ocrState.providerAnswers.genreNational, 'VP');
  assert.equal(f.calls.length, 1);
});

test('brouillon : valeur manuelle préservée et écart de VIN signalé puis confirmé au récapitulatif', async () => {
  const mem = memoryDb();
  mem.addDraft('d2', { fields: { registration: PLATE, vin: VIN_B } });
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  await enrichDraftFromPlate('d2', { key: KEY, fetchImpl: f.impl, store: mem.store });
  const d = mem.drafts.get('d2');
  assert.equal(d.fields.vin, VIN_B);
  const notice = await draftPlateVinNotice({ ...d, service: { fields: serviceFields } }, mem.store);
  assert.ok(notice);
  assert.equal(notice!.existing, VIN_B);
  assert.equal(notice!.api, VIN_A);
  assert.equal(notice!.confirmed, false);
  assert.match(plateVinMismatchMessage(notice!), /diffère/);
  // Confirmation explicite « valider » après le récapitulatif (mécanisme criticalConflictsConfirmedVersion).
  const confirmed = await draftPlateVinNotice({ ...d, service: { fields: serviceFields }, ocrState: { ...d.ocrState, criticalConflictsConfirmedVersion: d.version } }, mem.store);
  assert.equal(confirmed!.confirmed, true);
  // Le client corrige le VIN vers celui de la plaque : écart résolu.
  const resolved = await draftPlateVinNotice({ ...d, fields: { ...d.fields, vin: VIN_A }, service: { fields: serviceFields } }, mem.store);
  assert.equal(resolved, null);
});

test('brouillon : VIN identique, aucun écart', async () => {
  const mem = memoryDb();
  mem.addDraft('d3', { fields: { registration: PLATE, vin: VIN_A.toLowerCase() } });
  await enrichDraftFromPlate('d3', { key: KEY, fetchImpl: fakeFetch(() => ({ status: 200, body: apiBody() })).impl, store: mem.store });
  assert.equal(await draftPlateVinNotice({ ...mem.drafts.get('d3'), service: { fields: serviceFields } }, mem.store), null);
});

test('brouillon : VIN API invalide non utilisé', async () => {
  const mem = memoryDb(); mem.addDraft('d4');
  await enrichDraftFromPlate('d4', { key: KEY, fetchImpl: fakeFetch(() => ({ status: 200, body: apiBody({ VIN: 'INVALID' }) })).impl, store: mem.store });
  const d = mem.drafts.get('d4');
  assert.equal(d.fields.vin, undefined);
  const stored = Object.values<any>(d.ocrState.rapidApiPlateLookups)[0];
  assert.equal(stored.vinInvalid, true);
});

test('brouillon : un seul appel par plaque et par dossier, même après redémarrage, échec ou résultat vide ; nouvelle plaque = un appel', async () => {
  const mem = memoryDb(); mem.addDraft('d5');
  const f = fakeFetch(() => ({ status: 500 }));
  await enrichDraftFromPlate('d5', { key: KEY, fetchImpl: f.impl, store: mem.store });
  await enrichDraftFromPlate('d5', { key: KEY, fetchImpl: f.impl, store: mem.store });
  // « redémarrage » : nouvel état mémoire, même base
  await enrichDraftFromPlate('d5', { key: KEY, fetchImpl: f.impl, store: mem.store });
  assert.equal(f.calls.length, 1);
  assert.equal(Object.values<any>(mem.drafts.get('d5').ocrState.rapidApiPlateLookups)[0].status, 'error');
  mem.drafts.get('d5').fields.registration = 'EF-456-GH';
  await enrichDraftFromPlate('d5', { key: KEY, fetchImpl: f.impl, store: mem.store });
  assert.equal(f.calls.length, 2);
});

test('brouillon : appels concurrents en double évités', async () => {
  const mem = memoryDb(); mem.addDraft('d6');
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const f = fakeFetch(async () => { await gate; return { status: 200, body: apiBody() }; });
  const a = enrichDraftFromPlate('d6', { key: KEY, fetchImpl: f.impl, store: mem.store });
  const b = enrichDraftFromPlate('d6', { key: KEY, fetchImpl: f.impl, store: mem.store });
  release();
  await Promise.all([a, b]);
  assert.equal(f.calls.length, 1);
  assert.equal(mem.drafts.get('d6').fields.vin, VIN_A);
});

test('brouillon : timeout, quota, introuvable, erreur réseau : repli transparent, dossier inchangé', async () => {
  for (const [name, handler, expected] of [
    ['timeout', () => new Promise<never>(() => undefined), 'timeout'],
    ['quota', () => ({ status: 429 }), 'quota'],
    ['vide', () => ({ status: 404 }), 'not_found'],
    ['reseau', () => { throw new Error('network'); }, 'error'],
  ] as const) {
    const mem = memoryDb(); mem.addDraft('d-' + name);
    const f = fakeFetch(handler as any);
    assert.equal(await enrichDraftFromPlate('d-' + name, { key: KEY, fetchImpl: f.impl, timeoutMs: 30, store: mem.store }), false);
    const d = mem.drafts.get('d-' + name);
    assert.equal(d.fields.vin, undefined, name);
    assert.equal(d.version, 1, name);
    assert.equal(Object.values<any>(d.ocrState.rapidApiPlateLookups)[0].status, expected, name);
    await enrichDraftFromPlate('d-' + name, { key: KEY, fetchImpl: f.impl, store: mem.store });
    assert.equal(f.calls.length, 1, name);
  }
});

test('brouillon : plaque non SIV ou ambiguë, aucun appel', async () => {
  const mem = memoryDb(); mem.addDraft('d7', { fields: { registration: '123 ABC 75' } });
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  await enrichDraftFromPlate('d7', { key: KEY, fetchImpl: f.impl, store: mem.store });
  assert.equal(f.calls.length, 0);
});

test('brouillon web de correction : même mécanisme que WhatsApp (stockage ocrState partagé)', async () => {
  const mem = memoryDb();
  mem.addDraft('web1', { fields: { registration: 'ab123cd' }, ocrState: { correctionMode: true } });
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  await enrichDraftFromPlate('web1', { key: KEY, fetchImpl: f.impl, store: mem.store });
  assert.equal(mem.drafts.get('web1').fields.vin, VIN_A);
});

const FORM = '4f1c2a9e-3b7d-4c55-9a61-2d8e7f0b1c33';
test('web : remplissage VIN manquant, autres champs, valeur présente non proposée', async () => {
  const mem = memoryDb();
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  const r = await lookupPlateForWebForm('user-1', { formKey: FORM, plate: PLATE, vin: '', values: { marque: 'MARQUESAISIE' } }, { key: KEY, fetchImpl: f.impl, store: mem.store });
  assert.equal(r.status, 'found');
  assert.equal(r.suggestions.vin, VIN_A);
  assert.equal(r.suggestions.marque, undefined);
  assert.equal(r.suggestions.fiscalPower, '5');
  assert.equal(r.vinMismatch, null);
  assert.equal(f.calls.length, 1);
  // pas de plaque en clair dans le stockage
  assert.ok(!JSON.stringify(mem.audits).includes('AB-123-CD') && !JSON.stringify(mem.audits).includes('AB123CD'));
});

test('web : écart de VIN signalé, confirmation exigée à l’envoi, choix « api » appliqué, « keep » conservé', async () => {
  const mem = memoryDb();
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  const r = await lookupPlateForWebForm('user-1', { formKey: FORM, plate: PLATE, vin: VIN_B }, { key: KEY, fetchImpl: f.impl, store: mem.store });
  assert.deepEqual(r.vinMismatch, { existing: VIN_B, api: VIN_A });
  assert.equal(r.suggestions.vin, undefined);
  const body = { idempotencyKey: FORM, fields: { registration: PLATE, vin: VIN_B } };
  const saved = process.env.RAPIDAPI_PLATE_KEY;
  process.env.RAPIDAPI_PLATE_KEY = KEY;
  try {
    await assert.rejects(() => enforceWebPlateVinConfirmation('user-1', body, mem.store), /Confirmez le VIN/);
    const kept = await enforceWebPlateVinConfirmation('user-1', { ...body, plateVinConfirmation: 'keep' }, mem.store) as any;
    assert.equal(kept.fields.vin, VIN_B);
    assert.equal('plateVinConfirmation' in kept, false);
    const api = await enforceWebPlateVinConfirmation('user-1', { ...body, plateVinConfirmation: 'api' }, mem.store) as any;
    assert.equal(api.fields.vin, VIN_A);
    const site = await enforceWebPlateVinConfirmation('user-1', { idempotencyKey: FORM, siteAnswers: { immatriculation: PLATE, vin: VIN_B }, plateVinConfirmation: 'api' }, mem.store) as any;
    assert.equal(site.siteAnswers.vin, VIN_A);
    const same = await enforceWebPlateVinConfirmation('user-1', { idempotencyKey: FORM, fields: { registration: PLATE, vin: VIN_A } }, mem.store) as any;
    assert.equal(same.fields.vin, VIN_A);
  } finally { if (saved === undefined) delete process.env.RAPIDAPI_PLATE_KEY; else process.env.RAPIDAPI_PLATE_KEY = saved; }
});

test('web : un seul appel par plaque et formulaire (répétitions, concurrence, redémarrage), échecs mémorisés', async () => {
  const mem = memoryDb();
  const f = fakeFetch(() => ({ status: 429 }));
  const opts = { key: KEY, fetchImpl: f.impl, store: mem.store };
  const results = await Promise.all([1, 2, 3].map(() => lookupPlateForWebForm('user-1', { formKey: FORM, plate: PLATE }, opts)));
  assert.ok(results.every(r => r.status === 'quota' || r.status === 'pending'));
  await lookupPlateForWebForm('user-1', { formKey: FORM, plate: 'ab123cd' }, opts);
  assert.equal(f.calls.length, 1);
  const again = await lookupPlateForWebForm('user-1', { formKey: FORM, plate: PLATE }, opts);
  assert.equal(again.status, 'quota');
  assert.deepEqual(again.suggestions, {});
  await lookupPlateForWebForm('user-1', { formKey: FORM, plate: 'EF-456-GH' }, opts);
  assert.equal(f.calls.length, 2);
  await lookupPlateForWebForm('user-2', { formKey: FORM, plate: PLATE }, opts);
  assert.equal(f.calls.length, 3);
});

test('web : timeout et erreur réseau, repli transparent', async () => {
  const mem = memoryDb();
  const slow = fakeFetch(() => new Promise<never>(() => undefined));
  const r = await lookupPlateForWebForm('user-1', { formKey: FORM, plate: PLATE }, { key: KEY, fetchImpl: slow.impl, timeoutMs: 30, store: mem.store });
  assert.equal(r.status, 'timeout');
  assert.deepEqual(r.suggestions, {});
  const net = fakeFetch(() => { throw new Error('network'); });
  const r2 = await lookupPlateForWebForm('user-1', { formKey: '5f1c2a9e-3b7d-4c55-9a61-2d8e7f0b1c33', plate: PLATE }, { key: KEY, fetchImpl: net.impl, store: mem.store });
  assert.equal(r2.status, 'error');
});

test('brouillon : écart recalculé si le VIN est modifié après une recherche concordante ou un remplissage', async () => {
  const mem = memoryDb();
  mem.addDraft('d8', { fields: { registration: PLATE, vin: VIN_A } });
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  await enrichDraftFromPlate('d8', { key: KEY, fetchImpl: f.impl, store: mem.store });
  const d = mem.drafts.get('d8');
  assert.equal(await draftPlateVinNotice({ ...d, service: { fields: serviceFields } }, mem.store), null);
  const later = await draftPlateVinNotice({ ...d, fields: { ...d.fields, vin: VIN_B }, service: { fields: serviceFields } }, mem.store);
  assert.ok(later);
  assert.equal(later!.api, VIN_A);
  assert.equal(later!.existing, VIN_B);
  // écart initial puis VIN remplacé par un troisième VIN toujours différent
  const mem2 = memoryDb(); mem2.addDraft('d9', { fields: { registration: PLATE, vin: VIN_B } });
  await enrichDraftFromPlate('d9', { key: KEY, fetchImpl: f.impl, store: mem2.store });
  const third = await draftPlateVinNotice({ ...mem2.drafts.get('d9'), fields: { registration: PLATE, vin: 'VF1TESTCC00000003' }, service: { fields: serviceFields } }, mem2.store);
  assert.ok(third);
  assert.equal(f.calls.length, 2);
});

test('web : le VIN de la recherche est renvoyé même si le VIN initial correspond, sans nouvel appel', async () => {
  const mem = memoryDb();
  const f = fakeFetch(() => ({ status: 200, body: apiBody() }));
  const opts = { key: KEY, fetchImpl: f.impl, store: mem.store };
  const first = await lookupPlateForWebForm('user-1', { formKey: FORM, plate: PLATE, vin: VIN_A }, opts);
  assert.equal(first.apiVin, VIN_A);
  assert.equal(first.vinMismatch, null);
  const cached = await lookupPlateForWebForm('user-1', { formKey: FORM, plate: PLATE, vin: VIN_B }, opts);
  assert.equal(cached.apiVin, VIN_A);
  assert.deepEqual(cached.vinMismatch, { existing: VIN_B, api: VIN_A });
  // retour à une plaque précédente : résultat mémorisé restitué
  await lookupPlateForWebForm('user-1', { formKey: FORM, plate: 'EF-456-GH' }, opts);
  const back = await lookupPlateForWebForm('user-1', { formKey: FORM, plate: PLATE, vin: VIN_B }, opts);
  assert.equal(back.apiVin, VIN_A);
  assert.equal(f.calls.length, 2);
});
