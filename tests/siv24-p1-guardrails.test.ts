import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareResubmissionIdentity,
  extractSubmissionIdentity,
  hasExtractedOcrFields,
  identicalResubmissionMessage,
  legalEntityNameIssue,
  registrationOcrGuard,
} from '../lib/siv24-guardrails';
import { preparePresidentSiv } from '../lib/presidentsiv';
import {
  accountingCustomerRequiredAlert,
  assessCachedProviderBilling,
  assessLiveProviderBilling,
  rejectedBeforeCreation,
} from '../lib/provider-billing';
import { signalData } from '../lib/server/operations-signals';
import { findReferencesInHistoryHtml } from '../lib/server/presidentsiv-history-shadow';

// ---------------------------------------------------------------------------
// 1. Garde-fou OCR pré-soumission SIV24 (#16, #38, #69)
// ---------------------------------------------------------------------------

test('OCR guard bloque une carte grise MANUAL_REQUIRED sans champs extraits sauf confirmation explicite', () => {
  const emptyCg = {
    fieldKey: 'registration_certificate',
    ocrStatus: 'MANUAL_REQUIRED',
    extraction: { fields: {}, providerFields: { registration: '   ' } },
  };
  assert.equal(hasExtractedOcrFields(emptyCg.extraction), false);

  const blocked = registrationOcrGuard([emptyCg], false);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.requiresConfirmation, true);
  assert.match(blocked.message || '', /MANUAL_REQUIRED/);

  const confirmed = registrationOcrGuard([emptyCg], true);
  assert.equal(confirmed.blocked, false);
  assert.equal(confirmed.requiresConfirmation, false);
  assert.equal(confirmed.message, null);
});

test('OCR guard détecte aussi via detectedKeys, ignore les pièces exclues, et laisse passer si une autre carte grise est lue', () => {
  const detectedCg = {
    fieldKey: 'supporting_document',
    detectedKeys: ['registration_certificate'],
    ocrStatus: 'MANUAL_REQUIRED',
    extraction: {},
  };
  assert.equal(registrationOcrGuard([detectedCg]).blocked, true);

  const excludedCg = { ...detectedCg, fieldKey: 'excluded_document' };
  assert.equal(registrationOcrGuard([excludedCg]).blocked, false);

  const readableCg = {
    fieldKey: 'registration_certificate',
    ocrStatus: 'DONE',
    extraction: { fields: { registration: 'AA-123-BB' } },
  };
  assert.equal(registrationOcrGuard([detectedCg, readableCg]).blocked, false);
});

test('Personne morale avec raison sociale < 3 caractères (trimmed) est bloquée avant soumission SIV24', () => {
  assert.match(legalEntityNameIssue('Raison sociale', '  AB  ') || '', /3 caractères minimum/);
  assert.equal(legalEntityNameIssue('Raison sociale', 'ABC'), null);
  assert.equal(legalEntityNameIssue('Raison sociale', '   '), null);

  const baseOrder = {
    number: 69,
    serviceId: 'carte-grise',
    customerName: 'Test Client',
    fields: {
      registration: 'AA-123-BB',
      vin: 'VF1AA000123456789',
      formulaNumber: '2024AA12345',
    },
  };

  // Ancien titulaire MORALE de 2 caractères -> bloqué
  const badOld = preparePresidentSiv(baseOrder, {
    ancienType: 'MORALE',
    ancienNom: '  SA ',
    nouveauType: 'MORALE',
    raisonSociale: 'GARAGE VALIDE',
    siret: '12345678901234',
    adresseLigne1: '10 RUE DE LA PAIX',
    adresseCodePostal: '75001',
    adresseVille: 'PARIS',
    cotitulaireKind: 'absent',
  });
  assert.ok(badOld.issues.some(i => i.includes('3 caractères minimum')));
  assert.deepEqual(badOld.payload, {});

  // Nouveau titulaire MORALE de 2 caractères -> bloqué
  const badNew = preparePresidentSiv(baseOrder, {
    ancienType: 'PHYSIQUE',
    ancienNom: 'LI',
    nouveauType: 'MORALE',
    raisonSociale: 'XY',
    siret: '12345678901234',
    adresseLigne1: '10 RUE DE LA PAIX',
    adresseCodePostal: '75001',
    adresseVille: 'PARIS',
    cotitulaireKind: 'absent',
  });
  assert.ok(badNew.issues.some(i => i.includes('Raison sociale du nouveau titulaire') && i.includes('3 caractères minimum')));
  assert.deepEqual(badNew.payload, {});

  // Ancien titulaire PHYSIQUE de 2 caractères + nouveau MORALE >= 3 caractères -> accepté
  const ok = preparePresidentSiv(baseOrder, {
    ancienType: 'PHYSIQUE',
    ancienNom: 'LI',
    nouveauType: 'MORALE',
    raisonSociale: 'SAS',
    siret: '12345678901234',
    adresseLigne1: '10 RUE DE LA PAIX',
    adresseCodePostal: '75001',
    adresseVille: 'PARIS',
    cotitulaireKind: 'absent',
  });
  assert.equal(ok.issues.length, 0);
  assert.equal(ok.missing.length, 0);
  assert.equal(ok.demarcheType, 'CTVO_SIV_PRO');
});

// ---------------------------------------------------------------------------
// 2. Détection de resoumission identique (#78→#79→#80, #56→#57)
// ---------------------------------------------------------------------------

test('Détecte une resoumission identique malgré les différences de casse, tirets et accents', () => {
  const refusedPayload = {
    vehicule: { immatriculation: 'AA-123-BB', vin: 'VF1AA000123456789' },
    ancienTitulaire: {
      typePersonne: 'MORALE',
      nomOuRaisonSociale: 'ÉTABLISSEMENT MARTIN',
      numeroFormule: '2024-AA-12345',
    },
  };
  const retryPayload = {
    vehicule: { immatriculation: 'aa 123 bb', vin: 'vf1aa000123456789' },
    ancienTitulaire: {
      typePersonne: 'MORALE',
      nomOuRaisonSociale: 'etablissement   martin',
      numeroFormule: '2024AA12345',
    },
  };

  const prev = extractSubmissionIdentity({ payload: refusedPayload });
  const cand = extractSubmissionIdentity({ payload: retryPayload });
  const cmp = compareResubmissionIdentity(cand, prev);
  assert.equal(cmp.identical, true);
  assert.equal(cmp.matched.plate, 'AA123BB');
  assert.equal(cmp.matched.vin, 'VF1AA000123456789');
  assert.equal(cmp.matched.formula, '2024AA12345');

  const msg = identicalResubmissionMessage(78, cmp.matched);
  assert.match(msg, /#78/);
  assert.match(msg, /AA123BB/);
});

test('Autorise la resoumission dès qu’au moins un champ clé (plaque, VIN, titulaire ou formule) est corrigé', () => {
  const prev = extractSubmissionIdentity({
    payload: {
      vehicule: { immatriculation: 'AA-123-BB', vin: 'VF1AA000123456789' },
      ancienTitulaire: { nomOuRaisonSociale: 'DUPONT JEAN', numeroFormule: '2024AA12345' },
    },
  });

  const changedFormula = extractSubmissionIdentity({
    payload: {
      vehicule: { immatriculation: 'AA-123-BB', vin: 'VF1AA000123456789' },
      ancienTitulaire: { nomOuRaisonSociale: 'DUPONT JEAN', numeroFormule: '2024AA99999' },
    },
  });
  assert.equal(compareResubmissionIdentity(changedFormula, prev).identical, false);

  const changedHolder = extractSubmissionIdentity({
    payload: {
      vehicule: { immatriculation: 'AA-123-BB', vin: 'VF1AA000123456789' },
      ancienTitulaire: { nomOuRaisonSociale: 'DUPONT PAUL', numeroFormule: '2024AA12345' },
    },
  });
  assert.equal(compareResubmissionIdentity(changedHolder, prev).identical, false);

  // Deux identités vides ne doivent jamais déclencher de faux positif
  const empty = extractSubmissionIdentity({});
  assert.equal(compareResubmissionIdentity(empty, empty).identical, false);
});

// ---------------------------------------------------------------------------
// 3. Contrôle pré-dépôt facturation (#24, #25, #26)
// ---------------------------------------------------------------------------

test('Contrôle pré-dépôt facturation (cache + live) bloque si client manquant ou archivé', () => {
  assert.equal(assessCachedProviderBilling({ billingEnabled: false, accountingCustomerId: null, billingCustomers: [] }).ready, true);

  const noCust = assessCachedProviderBilling({ billingEnabled: true, accountingCustomerId: null, billingCustomers: [] });
  assert.equal(noCust.ready, false);
  assert.equal(noCust.reason, 'no_customers');
  assert.match(noCust.message || '', /ACCOUNTING_CUSTOMER_REQUIRED/);

  const multi = assessCachedProviderBilling({
    billingEnabled: true,
    accountingCustomerId: null,
    billingCustomers: [{ id: 'cust_1', name: 'Client A' }, { id: 'cust_2', name: 'Client B' }],
  });
  assert.equal(multi.ready, false);
  assert.equal(multi.reason, 'selection_required');

  const configured = assessCachedProviderBilling({
    billingEnabled: true,
    accountingCustomerId: 'cust_2',
    billingCustomers: [{ id: 'cust_1', name: 'Client A' }, { id: 'cust_2', name: 'Client B' }],
  });
  assert.equal(configured.ready, true);
  assert.equal(configured.accountingCustomerId, 'cust_2');

  const liveArchived = assessLiveProviderBilling(
    { enabled: true, customers: [{ id: 'cust_old', name: 'Ancien', archivedAt: '2026-11-01T00:00:00Z' }] },
    'cust_old',
  );
  assert.equal(liveArchived.ready, false);
  assert.equal(liveArchived.reason, 'no_customers');

  assert.equal(rejectedBeforeCreation(409, 'ACCOUNTING_CUSTOMER_REQUIRED'), true);
  assert.equal(rejectedBeforeCreation(500, 'ACCOUNTING_CUSTOMER_REQUIRED'), false);
  assert.match(accountingCustomerRequiredAlert(24, null), /ACCOUNTING_CUSTOMER_REQUIRED/);
  assert.match(accountingCustomerRequiredAlert(24, null), /#24/);

  const sig = signalData({ kind: 'provider_billing_required', ref: 'order:24', status: 409 }, 'test-secret-key-for-unit-tests-only');
  assert.equal(sig?.kind, 'provider_billing_required');
  assert.equal(sig?.status, 409);
});

// ---------------------------------------------------------------------------
// 4. Rapprochement des soumissions UNKNOWN (dossier #20 du 23/11)
// ---------------------------------------------------------------------------

test('Rapprochement HTML SIV24 trouve la référence exacte de KOMISIO-20 sans faux positif sur KOMISIO-200', () => {
  const token = 'abcdefghijklmnopqrstuvwx123456';
  const origin = 'https://presidentsiv.com';
  const html = `<!doctype html><html><body><table>
    <tr><td>KOMISIO-200 · AUTRE CLIENT</td><td><a href="/f/${token}/saisies/SIV24-OTHER200">Voir</a></td></tr>
    <tr><td>KOMISIO-20 · CLIENT DOSSIER 20</td><td><a href="/f/${token}/saisies/SIV24-EXACT020">Voir</a></td></tr>
    <tr style="display:none"><td>KOMISIO-20 · CACHE</td><td><a href="/f/${token}/saisies/SIV24-HIDDEN20">Voir</a></td></tr>
  </table></body></html>`;

  const res = findReferencesInHistoryHtml(html, token, 20, origin);
  assert.equal(res.outcome, 'found');
  assert.deepEqual(res.references, ['SIV24-EXACT020']);

  const missing = findReferencesInHistoryHtml(html, token, 21, origin);
  assert.equal(missing.outcome, 'not_found');
  assert.deepEqual(missing.references, []);
});

test('Rapprochement HTML SIV24 signale une ambiguïté si plusieurs références existent pour le même dossier', () => {
  const token = 'abcdefghijklmnopqrstuvwx123456';
  const origin = 'https://presidentsiv.com';
  const html = `<!doctype html><html><body><table>
    <tr><td>KOMISIO-20 · ESSAI 1</td><td><a href="/f/${token}/saisies/SIV24-FIRST020">Voir</a></td></tr>
    <tr><td>KOMISIO-20 · ESSAI 2</td><td><a href="/f/${token}/saisies/SIV24-SECND020">Voir</a></td></tr>
  </table></body></html>`;

  const res = findReferencesInHistoryHtml(html, token, 20, origin);
  assert.equal(res.outcome, 'ambiguous');
  assert.deepEqual(res.references, ['SIV24-FIRST020', 'SIV24-SECND020']);
});
