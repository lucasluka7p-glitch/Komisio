import test from 'node:test';
import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { differentBuyer, compatibleGivenNames, previousHolderIdentityDocuments } from '../lib/buyer-evidence';
import { mergeProviderSources } from '../lib/provider-sources';
import { formerOwnerTypeDecision, criticalReadingIssues, criticalReadingMessage } from '../lib/provider-arbitration';
import { rebuildOcrSuggestions } from '../lib/document-prefill';
import { prepareWhatsAppProvider } from '../lib/server/whatsapp-provider';

// Fixtures entièrement synthétiques, sans donnée personnelle réelle.
type File = { fieldKey: string; extraction: Record<string, unknown> };

const registration = (provider: Record<string, string>, confidence: Record<string, number> = {}, extra: Record<string, unknown> = {}): File => ({
  fieldKey: 'registration_certificate',
  extraction: {
    documents: [{ type: 'registration' }],
    fields: { ...(provider.holderIdentity ? { holderIdentity: provider.holderIdentity } : {}), ...(provider.vin ? { vin: provider.vin } : {}) },
    providerFields: provider,
    providerConfidence: Object.fromEntries(Object.keys(provider).map(k => [k, confidence[k] ?? 95])),
    ...extra,
  },
});
const sale = (provider: Record<string, string>, fields: Record<string, string> = {}, confidence = 92): File => ({
  fieldKey: 'sale_certificate',
  extraction: {
    documents: [{ type: 'sale' }],
    fields,
    providerFields: provider,
    providerConfidence: Object.fromEntries(Object.keys(provider).map(k => [k, confidence])),
  },
});
const identity = (fields: Record<string, string>, confidence = 95): File => ({
  fieldKey: 'buyer_identity',
  extraction: {
    documents: [{ type: 'identity' }],
    fields,
    providerFields: fields,
    providerConfidence: Object.fromEntries(Object.keys(fields).map(k => [k, confidence])),
    fieldConfidence: Object.fromEntries(Object.keys(fields).map(k => [k, confidence])),
  },
});

async function prepare(files: File[], options: { fields?: Record<string, string>; ocrState?: Record<string, unknown>; version?: number } = {}) {
  const tx = {
    workflowSettings: { findUnique: async () => ({ processingDestination: 'PRESIDENTSIV' }) },
    whatsAppFile: { findMany: async () => files },
    service: { findUnique: async () => ({ name: 'Carte grise' }) },
  } as unknown as Prisma.TransactionClient;
  const result = await prepareWhatsAppProvider(tx, {
    id: 'test', number: 1, serviceId: 'carte-grise', customerName: 'Test',
    fields: options.fields || {}, ocrState: options.ocrState || {}, version: options.version ?? 3,
  });
  assert.ok(result);
  return result;
}
const value = (prepared: { fields: { key: string; value: string }[] }, key: string) => prepared.fields.find(f => f.key === key)?.value || '';

// ---------------------------------------------------------------- P1 n°1
test('P1 acquéreur : un second prénom sur la CNI ne bloque plus la fusion', () => {
  assert.equal(compatibleGivenNames('Jean', 'Jean-Marc'), true);
  assert.equal(compatibleGivenNames('JEAN MARC', 'jean'), true);
  assert.equal(compatibleGivenNames('Léa', 'LEA MARIE'), true);
  assert.equal(differentBuyer(
    { buyerLastName: 'DUPONT', buyerFirstName: 'Jean' },
    { buyerLastName: 'DUPONT', buyerFirstName: 'Jean Marc', buyerBirthDate: '1990-01-02' },
  ), false);
  assert.equal(differentBuyer(
    { buyerLastName: 'dupont', buyerFirstName: 'Jean-Marc' },
    { buyerLastName: 'DUPONT', buyerFirstName: 'JEAN' },
  ), false);
  // Nom complet de la cession avec un seul prénom face à une CNI multi-prénoms.
  assert.equal(differentBuyer(
    { buyerLastName: 'DUPONT', buyerFirstName: 'Jean Marc' },
    { saleBuyerFullName: 'DUPONT Jean', buyerLastName: 'DUPONT', buyerFirstName: 'Jean' },
  ), false);

  const merged = mergeProviderSources(
    { buyerLastName: 'DUPONT', buyerFirstName: 'Jean' },
    [
      sale({ holderIdentity: 'MARTIN PAUL', buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }, { buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }),
      identity({ buyerLastName: 'DUPONT', buyerFirstName: 'Jean Marc', buyerBirthDate: '1990-01-02', buyerBirthPlace: 'LYON' }),
    ],
  );
  assert.equal(merged.buyerBirthDate, '1990-01-02');
  assert.equal(merged.buyerBirthPlace, 'LYON');
});

test('P1 acquéreur : une autre personne reste un acquéreur différent', () => {
  assert.equal(differentBuyer({ buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }, { buyerLastName: 'DUPONT', buyerFirstName: 'Paul' }), true);
  assert.equal(differentBuyer({ buyerLastName: 'DUPONT', buyerFirstName: 'Jean Marc' }, { buyerLastName: 'DUPONT', buyerFirstName: 'Jean Paul' }), true);
  assert.equal(differentBuyer({ buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }, { buyerLastName: 'MARTIN', buyerFirstName: 'Jean Marc' }), true);
  assert.equal(differentBuyer({ buyerLastName: 'DUPONT', buyerFirstName: 'Marc' }, { buyerLastName: 'DUPONT', buyerFirstName: 'Jean Marc' }), true);
  const merged = mergeProviderSources(
    { buyerLastName: 'DUPONT', buyerFirstName: 'Jean' },
    [identity({ buyerLastName: 'DUPONT', buyerFirstName: 'Paul', buyerBirthDate: '1985-05-05' })],
  );
  assert.equal(merged.buyerBirthDate, undefined);
});

test('P1 acquéreur : la CNI de l’ancien titulaire ne pollue pas les champs acquéreur', async () => {
  const files = [
    registration({ registration: 'AB-123-CD', vin: 'VF1TEST0000000001', holderIdentity: 'MARTIN PAUL' }),
    sale({ holderIdentity: 'MARTIN PAUL', buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }, { buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }),
    identity({ buyerLastName: 'MARTIN', buyerFirstName: 'Paul', buyerBirthDate: '1970-03-04', buyerBirthPlace: 'LILLE', buyerSex: 'M' }),
  ];
  assert.equal(previousHolderIdentityDocuments(files).size, 1);
  // La CNI de l'ancien titulaire est arrivée en premier : ses champs sont dans le brouillon.
  const polluted = { buyerLastName: 'MARTIN', buyerFirstName: 'Paul', buyerBirthDate: '1970-03-04', buyerBirthPlace: 'LILLE', buyerSex: 'M' };
  const merged = mergeProviderSources(polluted, files, { automatic: polluted });
  assert.equal(merged.buyerLastName, 'DUPONT');
  assert.equal(merged.buyerFirstName, 'Jean');
  assert.equal(merged.buyerBirthDate, undefined);
  assert.equal(merged.buyerBirthPlace, undefined);

  const rebuilt = rebuildOcrSuggestions(polluted, { automatic: polluted }, files);
  assert.notEqual(rebuilt.fields.buyerBirthDate, '1970-03-04');
  assert.equal(rebuilt.fields.buyerLastName, 'DUPONT');

  const prepared = await prepare(files, { fields: polluted, ocrState: { automatic: polluted } });
  assert.equal(value(prepared, 'nomNaissance'), 'DUPONT');
  assert.notEqual(value(prepared, 'dateNaissance'), '04/03/1970');
  assert.equal(value(prepared, 'dateNaissance'), '');
});

test('P1 acquéreur : la CNI de l’acquéreur reste utilisée, valeur saisie conservée', () => {
  const files = [
    registration({ registration: 'AB-123-CD', holderIdentity: 'MARTIN PAUL' }),
    sale({ holderIdentity: 'MARTIN PAUL', buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }, { buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }),
    identity({ buyerLastName: 'DUPONT', buyerFirstName: 'Jean Marc', buyerBirthDate: '1990-01-02' }),
  ];
  assert.equal(previousHolderIdentityDocuments(files).size, 0);
  const merged = mergeProviderSources({ buyerLastName: 'DUPONT', buyerFirstName: 'Jean' }, files);
  assert.equal(merged.buyerBirthDate, '1990-01-02');

  const sellerId = [
    registration({ holderIdentity: 'MARTIN PAUL' }),
    identity({ buyerLastName: 'MARTIN', buyerFirstName: 'Paul', buyerBirthDate: '1970-03-04' }),
  ];
  // Valeur saisie par le revendeur (absente de automatic) : jamais effacée.
  const typed = mergeProviderSources({ buyerBirthDate: '1970-03-04' }, sellerId, { automatic: {} });
  assert.equal(typed.buyerBirthDate, '1970-03-04');
});

// ---------------------------------------------------------------- P1 n°2
test('P1 ancien titulaire : MORALE + SIRET de la cession l’emporte sur un PHYSIQUE heuristique de la carte grise', async () => {
  const cg = registration({ registration: 'AB-123-CD', vin: 'VF1TEST0000000001', holderIdentity: 'AUTO SOLUTIONS NORD', holderPersonType: 'PHYSIQUE' }, { holderPersonType: 85 });
  const cession = sale({ holderIdentity: 'AUTO SOLUTIONS NORD', holderPersonType: 'MORALE', holderSiret: '12345678900012' });
  for (const files of [[cg, cession], [cession, cg]]) {
    const merged = mergeProviderSources({}, files);
    assert.equal(merged.holderPersonType, 'MORALE');
    assert.equal(merged.holderSiret, '12345678900012');
    assert.equal(merged.holderIdentity, 'AUTO SOLUTIONS NORD');
    const prepared = await prepare(files);
    assert.equal(value(prepared, 'ancienType'), 'MORALE');
    assert.equal(value(prepared, 'ancienSiret'), '12345678900012');
    assert.equal(value(prepared, 'ancienNom'), 'AUTO SOLUTIONS NORD');
    assert.equal(prepared.manualReview, undefined);
  }
  // Correction explicite du revendeur conservée.
  const manual = await prepare([cg, cession], { ocrState: { providerAnswers: { ancienType: 'PHYSIQUE' } } });
  assert.equal(value(manual, 'ancienType'), 'PHYSIQUE');
});

test('P1 ancien titulaire : deux signaux forts contradictoires sont signalés sans forcer PHYSIQUE', async () => {
  const cg = registration({ registration: 'AB-123-CD', holderIdentity: 'AUTO SOLUTIONS NORD', holderPersonType: 'PHYSIQUE' }, { holderPersonType: 95 });
  const cession = sale({ holderIdentity: 'AUTO SOLUTIONS NORD', holderPersonType: 'MORALE', holderSiret: '12345678900012' });
  const decision = formerOwnerTypeDecision([cg, cession]);
  assert.equal(decision?.kind, 'conflict');
  const merged = mergeProviderSources({}, [cg, cession]);
  assert.notEqual(merged.holderPersonType, 'PHYSIQUE');
  const prepared = await prepare([cg, cession]);
  assert.notEqual(value(prepared, 'ancienType'), 'PHYSIQUE');
  assert.match(prepared.manualReview || '', /personne morale/);
  assert.match(prepared.manualReview || '', /12345678900012/);
  const answered = await prepare([cg, cession], { ocrState: { providerAnswers: { ancienType: 'MORALE', ancienSiret: '12345678900012' } } });
  assert.equal(value(answered, 'ancienType'), 'MORALE');
  assert.equal(answered.manualReview, undefined);
});

test('P1 ancien titulaire : titulaires différents, la carte grise fiable reste prioritaire', () => {
  const cg = registration({ holderIdentity: 'MODELE SACHA', holderPersonType: 'PHYSIQUE' }, { holderPersonType: 85 });
  const cession = sale({ holderIdentity: 'AUTO SOLUTIONS NORD', holderPersonType: 'MORALE', holderSiret: '12345678900012' });
  assert.equal(formerOwnerTypeDecision([cg, cession]), null);
  const merged = mergeProviderSources({}, [cg, cession]);
  assert.equal(merged.holderIdentity, 'MODELE SACHA');
  assert.equal(merged.holderPersonType, 'PHYSIQUE');
  assert.equal(merged.holderSiret, undefined);
});

// ---------------------------------------------------------------- P1 n°3
test('P1 SIV24 : VIN divergents entre pièces => confirmation demandée avec les valeurs concurrentes', async () => {
  const files = [
    registration({ registration: 'AB-123-CD', vin: 'VF1TEST0000000001', holderIdentity: 'MARTIN PAUL', holderPersonType: 'PHYSIQUE' }),
    sale({ vin: 'VF1TEST0000000002', holderIdentity: 'MARTIN PAUL' }, { vin: 'VF1TEST0000000002' }),
  ];
  const issues = criticalReadingIssues(files);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].key, 'vin');
  const message = criticalReadingMessage(issues);
  assert.match(message, /VF1TEST0000000001/);
  assert.match(message, /VF1TEST0000000002/);
  const prepared = await prepare(files);
  assert.match(prepared.manualReview || '', /VF1TEST0000000002/);
  assert.equal((prepared as { criticalReadingConfirmationRequired?: boolean }).criticalReadingConfirmationRequired, true);

  // Correction explicite du VIN par le revendeur : plus de blocage.
  const corrected = await prepare(files, { ocrState: { providerAnswers: { vin: 'VF1TEST0000000002' } } });
  assert.equal(corrected.manualReview, undefined);
  // Confirmation explicite « valider » sur cette version : plus de blocage, pas de boucle.
  const confirmed = await prepare(files, { ocrState: { criticalConflictsConfirmedVersion: 3 }, version: 3 });
  assert.equal(confirmed.manualReview, undefined);
  // Une modification ultérieure (nouvelle version) redemande la vérification.
  const changed = await prepare(files, { ocrState: { criticalConflictsConfirmedVersion: 3 }, version: 4 });
  assert.ok(changed.manualReview);
});

test('P1 SIV24 : ancien titulaire C.1 divergent => confirmation demandée', async () => {
  const files = [
    registration({ registration: 'AB-123-CD', vin: 'VF1TEST0000000001', holderIdentity: 'MARTIN PAUL', holderPersonType: 'PHYSIQUE' }),
    sale({ vin: 'VF1TEST0000000001', holderIdentity: 'DURAND LUC' }),
  ];
  const prepared = await prepare(files);
  assert.match(prepared.manualReview || '', /MARTIN PAUL/);
  assert.match(prepared.manualReview || '', /DURAND LUC/);
  const corrected = await prepare(files, { ocrState: { providerAnswers: { ancienNom: 'MARTIN PAUL' } } });
  assert.equal(corrected.manualReview, undefined);
});

test('P1 SIV24 : confiance limite sur le VIN signalée, lectures fiables non bloquées', async () => {
  const low = [registration({ registration: 'AB-123-CD', vin: 'VF1TEST0000000001', holderIdentity: 'MARTIN PAUL' }, { vin: 72 })];
  const prepared = await prepare(low);
  assert.match(prepared.manualReview || '', /peu sûre/);
  assert.match(prepared.manualReview || '', /VF1TEST0000000001/);

  const geminiAlways = [
    registration({ registration: 'AB-123-CD', vin: 'VF1TEST0000000001', holderIdentity: 'MARTIN PAUL', holderPersonType: 'PHYSIQUE' }, { vin: 92, holderIdentity: 92 }),
    sale({ vin: 'VF1TEST0000000001', holderIdentity: 'PAUL MARTIN' }, {}, 88),
  ];
  assert.deepEqual(criticalReadingIssues(geminiAlways), []);
  const clean = await prepare(geminiAlways);
  assert.equal(clean.manualReview, undefined);
});
