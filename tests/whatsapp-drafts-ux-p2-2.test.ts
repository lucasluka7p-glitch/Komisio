import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDER_REJECTION_HELP_THRESHOLD,
  clearProviderRejectionState,
  enrichProviderRejectionReply,
  extractProviderFieldKey,
  normalizeProviderPendingKey,
  parseQuickSummaryCorrection,
  providerFieldContextualHelp,
  readProviderRejectionState,
  recordProviderRejectionState,
  resolveEditableDraftField,
  shouldResetProviderRejectionState,
  type EditableDraftField,
} from '../lib/whatsapp-draft-ux';
import {
  isSupportingDocumentSource,
  mergeOcrSuggestions,
  rebuildOcrSuggestions,
  type OcrState,
} from '../lib/document-prefill';
import { mergeProviderSources } from '../lib/provider-sources';

// ============================================================================
// 1. Aide contextuelle sur les blocages provider:* (70 % des annulations)
// ============================================================================

test('legacy ocrState without providerRejections defaults safely and tracks consecutive rejections', () => {
  assert.equal(readProviderRejectionState(null), null);
  assert.equal(readProviderRejectionState(undefined), null);
  assert.equal(readProviderRejectionState({ automatic: { registration: 'AA-123-AA' } }), null);
  assert.equal(normalizeProviderPendingKey('provider:immatriculation'), 'provider:immatriculation');
  assert.equal(normalizeProviderPendingKey('edit:provider:immatriculation'), 'provider:immatriculation');
  assert.equal(normalizeProviderPendingKey('registration'), null);
  assert.equal(extractProviderFieldKey('edit:provider:dateNaissance'), 'dateNaissance');

  const plateField = { key: 'immatriculation', label: 'Immatriculation', type: 'text', required: true };
  const legacyState: OcrState = { automatic: { registration: 'AA-123-AA' }, providerAnswers: { civilite: 'M' } };

  // 1st rejection: count = 1, no contextual help appended yet
  const r1 = recordProviderRejectionState(legacyState, 'provider:immatriculation');
  assert.equal(r1.count, 1);
  assert.equal(r1.fieldKey, 'provider:immatriculation');
  const msg1 = enrichProviderRejectionReply('❌ Immatriculation invalide.', plateField, r1.count);
  assert.equal(msg1, '❌ Immatriculation invalide.');

  // 2nd consecutive rejection (even via edit:provider:*): count = 2, contextual help appended!
  const r2 = recordProviderRejectionState(r1.nextOcrState, 'edit:provider:immatriculation');
  assert.equal(r2.count, PROVIDER_REJECTION_HELP_THRESHOLD);
  const msg2 = enrichProviderRejectionReply('❌ Immatriculation invalide.', plateField, r2.count);
  assert.ok(msg2.includes('💡 Aide (Immatriculation)'));
  assert.match(msg2, /AA-123-AA/);
  assert.match(msg2, /modifier/);

  // Switching to another field resets counter to 1 and triggers shouldResetProviderRejectionState
  assert.equal(shouldResetProviderRejectionState(r2.nextOcrState, 'provider:immatriculation'), false);
  assert.equal(shouldResetProviderRejectionState(r2.nextOcrState, 'provider:dateNaissance'), true);
  assert.equal(shouldResetProviderRejectionState(r2.nextOcrState, null), true);

  const r3 = recordProviderRejectionState(r2.nextOcrState, 'provider:dateNaissance');
  assert.equal(r3.count, 1);
  assert.equal(r3.fieldKey, 'provider:dateNaissance');

  // Clearing preserves all other ocrState keys
  const cleared = clearProviderRejectionState(r3.nextOcrState);
  assert.equal(readProviderRejectionState(cleared), null);
  assert.deepEqual(cleared.automatic, { registration: 'AA-123-AA' });
  assert.deepEqual(cleared.providerAnswers, { civilite: 'M' });

  // Non-provider field never records providerRejections
  const nonProvider = recordProviderRejectionState(legacyState, 'registration');
  assert.equal(nonProvider.count, 0);
  assert.equal(readProviderRejectionState(nonProvider.nextOcrState), null);
});

test('providerFieldContextualHelp provides concrete French examples for every major field type', () => {
  assert.match(providerFieldContextualHelp({ key: 'immatriculation', label: 'Plaque', type: 'text' }), /AA-123-AA/);
  assert.match(providerFieldContextualHelp({ key: 'vin', label: 'VIN', type: 'text' }), /17 caractères/);
  assert.match(providerFieldContextualHelp({ key: 'numeroFormule', label: 'Numéro de formule', type: 'text' }), /11 caractères/);
  assert.match(providerFieldContextualHelp({ key: 'dateNaissance', label: 'Date de naissance', type: 'date' }), /JJ\/MM\/AAAA/);
  assert.match(providerFieldContextualHelp({ key: 'adresseCodePostal', label: 'Code postal', type: 'text' }), /75011/);
  assert.match(providerFieldContextualHelp({ key: 'adresseLigne1', label: 'Adresse', type: 'text' }), /12 rue de la République/);
  assert.match(providerFieldContextualHelp({ key: 'email', label: 'E-mail', type: 'text' }), /contact@exemple.fr/);
  assert.match(providerFieldContextualHelp({ key: 'phone', label: 'Téléphone', type: 'text' }), /06 12 34 56 78/);
  assert.match(providerFieldContextualHelp({ key: 'raisonSociale', label: 'Raison sociale', type: 'text' }), /GARAGE DUPONT SAS/);
  assert.match(providerFieldContextualHelp({ key: 'lieuNaissanceDepartement', label: 'Département de naissance', type: 'text' }), /63/);
  assert.match(
    providerFieldContextualHelp({
      key: 'nouveauType',
      label: 'Type du nouveau titulaire',
      type: 'select',
      options: [
        { value: 'PHYSIQUE', label: 'Personne physique' },
        { value: 'MORALE', label: 'Personne morale' },
      ],
    }),
    /Particulier.*Société/,
  );
  // Optional field mentions "effacer"
  assert.match(
    providerFieldContextualHelp({ key: 'nomUsage', label: 'Nom d’usage', type: 'text', required: false }),
    /effacer/,
  );
});

// ============================================================================
// 2. Protection contre la pollution OCR des justificatifs (supporting_document)
// ============================================================================

test('supporting_document OCR never overwrites, clears, or conflicts already-extracted primary identity/vehicle fields', () => {
  assert.equal(isSupportingDocumentSource('supporting_document'), true);
  assert.equal(isSupportingDocumentSource('registration_certificate'), false);
  assert.equal(isSupportingDocumentSource(null), false);

  // Step 1: Primary registration + identity docs establish authoritative fields
  const primary = mergeOcrSuggestions(
    {},
    {},
    {
      registration: 'AB-123-CD',
      vin: 'VF1RFB00156789012',
      holderIdentity: 'GARAGE ALPHA SAS',
      buyerLastName: 'DUPONT',
      buyerFirstName: 'ALICE',
      buyerBirthDate: '1990-05-12',
    },
    [],
    {
      registration: 2,
      vin: 2,
      holderIdentity: 1,
      buyerLastName: 1,
      buyerFirstName: 1,
      buyerBirthDate: 2,
    },
    { sourceFieldKey: 'registration_certificate' },
  );

  // Step 2: A noisy supporting_document (e.g. CT, facture, justificatif de domicile)
  // arrives with HIGHER priorities, conflicting vehicle/identity values, and disputed keys
  const afterSupporting = mergeOcrSuggestions(
    primary.fields,
    primary.state,
    {
      registration: 'ZZ-999-ZZ',
      vin: 'WVWZZZ1KZ6W123456',
      holderIdentity: 'AUTRE SOCIETE SARL',
      buyerLastName: 'MARTIN',
      buyerFirstName: 'BOB',
      buyerBirthDate: '1980-01-01',
      deliveryAddress: '12 rue de la Paix, 75002 Paris', // genuinely missing!
    },
    ['holderIdentity', 'buyerLastName', 'registration'],
    {
      registration: 3,
      vin: 3,
      holderIdentity: 3,
      buyerLastName: 3,
      buyerFirstName: 3,
      buyerBirthDate: 3,
      deliveryAddress: 2,
    },
    { sourceFieldKey: 'supporting_document' },
  );

  // Every already-extracted primary field is strictly preserved
  assert.equal(afterSupporting.fields.registration, 'AB-123-CD');
  assert.equal(afterSupporting.fields.vin, 'VF1RFB00156789012');
  assert.equal(afterSupporting.fields.holderIdentity, 'GARAGE ALPHA SAS');
  assert.equal(afterSupporting.fields.buyerLastName, 'DUPONT');
  assert.equal(afterSupporting.fields.buyerFirstName, 'ALICE');
  assert.equal(afterSupporting.fields.buyerBirthDate, '1990-05-12');
  assert.deepEqual(afterSupporting.state.conflicts, []);

  // Genuinely missing field IS filled, with priority capped at 0 so a primary doc can later upgrade it
  assert.equal(afterSupporting.fields.deliveryAddress, '12 rue de la Paix, 75002 Paris');
  assert.equal(afterSupporting.state.priorities?.deliveryAddress, 0);

  // A subsequent primary doc cleanly upgrades the field filled by supporting_document
  const afterPrimaryAddress = mergeOcrSuggestions(
    afterSupporting.fields,
    afterSupporting.state,
    { deliveryAddress: '24 avenue Victor Hugo, 69002 Lyon' },
    [],
    { deliveryAddress: 12 },
    { sourceFieldKey: 'buyer_identity' },
  );
  assert.equal(afterPrimaryAddress.fields.deliveryAddress, '24 avenue Victor Hugo, 69002 Lyon');

  // Explicit override (allowSupportingOverride: true) still allows replacement when explicitly requested
  const forcedOverride = mergeOcrSuggestions(
    primary.fields,
    primary.state,
    { holderIdentity: 'NOUVEAU TITULAIRE SAS' },
    [],
    { holderIdentity: 3 },
    { sourceFieldKey: 'supporting_document', allowSupportingOverride: true },
  );
  assert.equal(forcedOverride.fields.holderIdentity, 'NOUVEAU TITULAIRE SAS');
});

test('rebuildOcrSuggestions prioritizes primary documents over supporting_document regardless of upload order', () => {
  const files = [
    {
      fieldKey: 'supporting_document',
      extraction: {
        fields: { registration: 'ZZ-999-ZZ', buyerLastName: 'POLLUEUR', deliveryAddress: '5 rue du Port, 44000 Nantes' },
        fieldConfidence: { registration: 95, buyerLastName: 95, deliveryAddress: 85 },
        documents: [{ type: 'unknown' }],
      },
    },
    {
      fieldKey: 'registration_certificate',
      extraction: {
        fields: { registration: 'AB-123-CD', buyerLastName: 'DUPONT' },
        fieldConfidence: { registration: 80, buyerLastName: 80 },
        documents: [{ type: 'registration' }],
      },
    },
  ];

  const rebuilt = rebuildOcrSuggestions({}, {}, files);
  assert.equal(rebuilt.fields.registration, 'AB-123-CD');
  assert.equal(rebuilt.fields.buyerLastName, 'DUPONT');
  assert.equal(rebuilt.fields.deliveryAddress, '5 rue du Port, 44000 Nantes');
  assert.deepEqual(rebuilt.state.conflicts, []);
});

test('mergeProviderSources prevents supporting_document providerFields/conflicts from polluting primary provider fields', () => {
  const files = [
    {
      fieldKey: 'buyer_identity',
      extraction: {
        providerFields: { buyerBirthPlace: 'LYON', buyerSex: 'M' },
        providerConflicts: [],
      },
    },
    {
      fieldKey: 'supporting_document',
      extraction: {
        providerFields: { buyerBirthPlace: 'PARIS', holderPersonType: 'MORALE' },
        providerConflicts: ['buyerBirthPlace', 'buyerSex'],
      },
    },
  ];

  const merged = mergeProviderSources({}, files);
  assert.equal(merged.buyerBirthPlace, 'LYON');
  assert.equal(merged.buyerSex, 'M');
  // Genuinely missing provider field from supporting_document is still filled
  assert.equal(merged.holderPersonType, 'MORALE');
});

// ============================================================================
// 3. Correction rapide au récapitulatif
// ============================================================================

const sampleProviderFields: EditableDraftField[] = [
  { key: 'registration', label: 'Immatriculation', type: 'text', supplierKey: 'immatriculation', required: true },
  { key: 'vin', label: 'VIN', type: 'text', supplierKey: 'vin', required: true },
  { key: 'holderIdentity', label: 'Nom / raison sociale ancien titulaire', type: 'text', supplierKey: 'ancienNom', required: true },
  { key: 'buyerLastName', label: 'Nom de naissance', type: 'text', supplierKey: 'nomNaissance', required: true },
  { key: 'buyerFirstName', label: 'Prénom(s)', type: 'text', supplierKey: 'prenoms', required: true },
  { key: 'buyerBirthDate', label: 'Date de naissance', type: 'date', supplierKey: 'dateNaissance', required: true },
  { key: 'provider:adresseLigne1', label: 'Adresse (voie)', type: 'text', supplierKey: 'adresseLigne1', required: true },
  { key: 'provider:adresseCodePostal', label: 'Code postal', type: 'text', supplierKey: 'adresseCodePostal', required: true },
  { key: 'provider:raisonSociale', label: 'Raison sociale', type: 'text', supplierKey: 'raisonSociale', required: false },
];

test('parseQuickSummaryCorrection supports inline edits with modifier/corriger/changer and multi-word fields', () => {
  const m1 = parseQuickSummaryCorrection('modifier plaque : AB-123-CD', sampleProviderFields);
  assert.equal(m1?.kind, 'inline_update');
  if (m1?.kind === 'inline_update') {
    assert.equal(m1.field.supplierKey, 'immatriculation');
    assert.equal(m1.value, 'AB-123-CD');
  }

  const m2 = parseQuickSummaryCorrection('corriger plaque EF-456-GH', sampleProviderFields);
  assert.equal(m2?.kind, 'inline_update');
  if (m2?.kind === 'inline_update') {
    assert.equal(m2.field.supplierKey, 'immatriculation');
    assert.equal(m2.value, 'EF-456-GH');
  }

  const m3 = parseQuickSummaryCorrection('changer titulaire GARAGE DUPONT SAS', sampleProviderFields);
  assert.equal(m3?.kind, 'inline_update');
  if (m3?.kind === 'inline_update') {
    assert.equal(m3.field.supplierKey, 'ancienNom');
    assert.equal(m3.value, 'GARAGE DUPONT SAS');
  }

  const m4 = parseQuickSummaryCorrection('modifier date de naissance 15/06/1988', sampleProviderFields);
  assert.equal(m4?.kind, 'inline_update');
  if (m4?.kind === 'inline_update') {
    assert.equal(m4.field.supplierKey, 'dateNaissance');
    assert.equal(m4.value, '15/06/1988');
  }

  const m5 = parseQuickSummaryCorrection('/modifier 1 ZZ-999-ZZ', sampleProviderFields);
  assert.equal(m5?.kind, 'inline_update');
  if (m5?.kind === 'inline_update') {
    assert.equal(m5.field.supplierKey, 'immatriculation');
    assert.equal(m5.value, 'ZZ-999-ZZ');
  }

  const m6 = parseQuickSummaryCorrection('corriger la plaque en JK-789-LM', sampleProviderFields);
  assert.equal(m6?.kind, 'inline_update');
  if (m6?.kind === 'inline_update') {
    assert.equal(m6.field.supplierKey, 'immatriculation');
    assert.equal(m6.value, 'JK-789-LM');
  }

  const m7 = parseQuickSummaryCorrection('changer code postal 75011', sampleProviderFields);
  assert.equal(m7?.kind, 'inline_update');
  if (m7?.kind === 'inline_update') {
    assert.equal(m7.field.supplierKey, 'adresseCodePostal');
    assert.equal(m7.value, '75011');
  }
});

test('parseQuickSummaryCorrection supports targeted field jump at summary without hijacking order corrections or normal intake', () => {
  // Explicit verb without value -> select_field
  const s1 = parseQuickSummaryCorrection('modifier plaque', sampleProviderFields);
  assert.equal(s1?.kind, 'select_field');
  if (s1?.kind === 'select_field') assert.equal(s1.field.supplierKey, 'immatriculation');

  const s2 = parseQuickSummaryCorrection('corriger raison sociale', sampleProviderFields);
  assert.equal(s2?.kind, 'select_field');
  if (s2?.kind === 'select_field') assert.equal(s2.field.supplierKey, 'raisonSociale');

  // Bare field name ONLY allowed when atSummary (allowBareFieldJump: true)
  const s3 = parseQuickSummaryCorrection('plaque', sampleProviderFields, { allowBareFieldJump: true });
  assert.equal(s3?.kind, 'select_field');
  if (s3?.kind === 'select_field') assert.equal(s3.field.supplierKey, 'immatriculation');

  const s4 = parseQuickSummaryCorrection('date de naissance', sampleProviderFields, { allowBareFieldJump: true });
  assert.equal(s4?.kind, 'select_field');
  if (s4?.kind === 'select_field') assert.equal(s4.field.supplierKey, 'dateNaissance');

  // Not at summary -> bare field name is NOT intercepted
  assert.equal(parseQuickSummaryCorrection('plaque', sampleProviderFields, { allowBareFieldJump: false }), null);

  // Order correction command ("modifier #123 ...") is never hijacked
  assert.equal(parseQuickSummaryCorrection('modifier #123', sampleProviderFields), null);
  assert.equal(parseQuickSummaryCorrection('modifier #123 plaque AB-123-CD', sampleProviderFields), null);

  // Non-provider fields resolve cleanly too
  const simpleFields: EditableDraftField[] = [
    { key: 'registration', label: 'Immatriculation', type: 'text' },
    { key: 'deliveryAddress', label: 'Adresse de livraison', type: 'text' },
  ];
  assert.equal(resolveEditableDraftField('adresse', simpleFields)?.key, 'deliveryAddress');
});
