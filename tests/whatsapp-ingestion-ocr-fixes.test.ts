import test from 'node:test';
import assert from 'node:assert/strict';
import { frenchBirthDistrict, parisBirthDistrict } from '../lib/paris-arrondissement';
import { mrzCheckDigit, mrzIdentities } from '../lib/document-mrz';
import { registrationOpticalZones } from '../lib/registration-mrz';
import { extractDocumentFields } from '../lib/document-extraction';
import { combinePhotoReadings } from '../lib/server/document-ocr';
import { mergeProviderSources } from '../lib/provider-sources';
import { rebuildOcrSuggestions } from '../lib/document-prefill';
import { preparePresidentSiv, splitPresidentSivFrenchAddress } from '../lib/presidentsiv';
import { differentBuyer, matchesSaleBuyerFullName } from '../lib/buyer-evidence';
import { saleGivenNames } from '../lib/sale-given-names';
import { parseWhatsAppIntake } from '../lib/whatsapp-intake';
import { parseMediaCaptionCommand, canAutoSwitchDraftProcedure } from '../lib/whatsapp';

const cgFields = [
  { key: 'registration', type: 'text', label: 'Plaque' },
  { key: 'vin', type: 'text', label: 'VIN' },
  { key: 'formulaNumber', type: 'text', label: 'Numéro de formule' },
  { key: 'holderIdentity', type: 'text', label: 'Titulaire' },
  { key: 'buyerLastName', type: 'text', label: 'Nom' },
  { key: 'buyerFirstName', type: 'text', label: 'Prénom' },
  { key: 'buyerBirthDate', type: 'date', label: 'Date de naissance' },
  { key: 'buyerBirthPlace', type: 'text', label: 'Lieu de naissance' },
  { key: 'deliveryAddress', type: 'text', label: 'Adresse de livraison' },
];

// ---------------------------------------------------------------------------
// 1. Media captions (#86) & procedure keyword burst (#85)
// ---------------------------------------------------------------------------
test('parseWhatsAppIntake extracts unlabelled address from media caption even with allowPromptedValue=false', () => {
  const res1 = parseWhatsAppIntake(
    '14 rue des Lilas 75014 Paris',
    cgFields,
    { deliveryAddress: '1 ancien chemin 75001 Paris' },
    { allowPromptedValue: false },
  );
  assert.equal(res1.fields.deliveryAddress, '14 rue des Lilas 75014 Paris');

  const res2 = parseWhatsAppIntake(
    '24B avenue Victor Hugo 69003 Lyon',
    cgFields,
    {},
    { allowPromptedValue: false },
  );
  assert.equal(res2.fields.deliveryAddress, '24 B avenue Victor Hugo 69003 Lyon');

  const res3 = parseWhatsAppIntake(
    'Résidence Les Pins 13008 Marseille',
    cgFields,
    {},
    { allowPromptedValue: false },
  );
  assert.equal(res3.fields.deliveryAddress, 'Résidence Les Pins 13008 Marseille');
});

test('parseMediaCaptionCommand strips start commands cleanly across exact, multi-line, and single-line captions', () => {
  const exact = parseMediaCaptionCommand('ecra');
  assert.equal(exact.command?.command, 'start');
  assert.equal(exact.command && 'serviceId' in exact.command ? exact.command.serviceId : null, 'ecrasement-carte-grise');
  assert.equal(exact.remainingCaption, '');

  const multi = parseMediaCaptionCommand('ecra\n14 rue des Lilas 75014 Paris');
  assert.equal(multi.command?.command, 'start');
  assert.equal(multi.command && 'serviceId' in multi.command ? multi.command.serviceId : null, 'ecrasement-carte-grise');
  assert.equal(multi.remainingCaption, '14 rue des Lilas 75014 Paris');

  const single = parseMediaCaptionCommand('ecra 14 rue des Lilas 75014 Paris');
  assert.equal(single.command?.command, 'start');
  assert.equal(single.command && 'serviceId' in single.command ? single.command.serviceId : null, 'ecrasement-carte-grise');
  assert.equal(single.remainingCaption, '14 rue des Lilas 75014 Paris');

  const plain = parseMediaCaptionCommand('14 rue des Lilas 75014 Paris');
  assert.equal(plain.command, null);
  assert.equal(plain.remainingCaption, '14 rue des Lilas 75014 Paris');
});

test('canAutoSwitchDraftProcedure allows switching brand-new unsubmitted drafts (#85) and protects established drafts', () => {
  const now = Date.now();
  const brandNew = {
    status: 'OPEN',
    serviceId: 'carte-grise',
    replacesOrderId: null,
    reviewedVersion: null,
    customerName: null,
    createdAt: new Date(now - 30_000),
    fields: { registration: 'AB-123-CD', vin: 'VF1RFA00060123456' },
    ocrState: { automatic: { registration: 'AB-123-CD', vin: 'VF1RFA00060123456' }, providerAnswers: {} },
  };
  assert.equal(canAutoSwitchDraftProcedure(brandNew, 'ecrasement-carte-grise', now), true);
  assert.equal(canAutoSwitchDraftProcedure(brandNew, 'carte-grise', now), false);

  // Manually edited field -> do NOT hijack
  assert.equal(
    canAutoSwitchDraftProcedure(
      { ...brandNew, fields: { ...brandNew.fields, buyerLastName: 'MARTIN' } },
      'ecrasement-carte-grise',
      now,
    ),
    false,
  );
  // Already reviewed -> do NOT hijack
  assert.equal(canAutoSwitchDraftProcedure({ ...brandNew, reviewedVersion: 2 }, 'ecrasement-carte-grise', now), false);
  // Older than 15 minutes -> do NOT hijack
  assert.equal(
    canAutoSwitchDraftProcedure({ ...brandNew, createdAt: new Date(now - 20 * 60_000) }, 'ecrasement-carte-grise', now),
    false,
  );
  // Manual provider answers entered -> do NOT hijack
  assert.equal(
    canAutoSwitchDraftProcedure(
      { ...brandNew, ocrState: { ...brandNew.ocrState, providerAnswers: { civilite: 'M' } } },
      'ecrasement-carte-grise',
      now,
    ),
    false,
  );
});

// ---------------------------------------------------------------------------
// 2. Former holder C.1 on carte grise (#87)
// ---------------------------------------------------------------------------
test('extractDocumentFields reads C.1 with M. prefix on next line, C1 variant, C.4a boundary, and coupon deduplication', () => {
  const cgText = [
    'CERTIFICAT D IMMATRICULATION',
    'A. AB-123-CD',
    'B. 12/05/2020',
    'C.1',
    'M. DUPONT JEAN C.4a est le propriétaire du véhicule',
    'C.3 10 RUE DES FLEURS 75014 PARIS',
    'E. VF1RFA00060123456',
    'COUPON DETACHABLE',
    'C1 DUPONT',
  ].join('\n');
  const res = extractDocumentFields(cgText, 'registration', 88);
  assert.equal(res.fields.holderIdentity, 'DUPONT JEAN');
  assert.equal(res.providerFields?.holderPersonType, 'PHYSIQUE');
  assert.equal(res.conflicts?.includes('holderIdentity') ?? false, false);
});

test('extractDocumentFields deduces holderPersonType=PHYSIQUE for single-line C.1 at >=65% and MORALE for company', () => {
  const personCg = [
    'CERTIFICAT D IMMATRICULATION',
    'A. CD-456-EF',
    'C.1 MARTIN SOPHIE',
    'C.3 5 AVENUE PASTEUR 69003 LYON',
    'E. VF1RFA00060123457',
  ].join('\n');
  const personRes = extractDocumentFields(personCg, 'registration', 72);
  assert.equal(personRes.fields.holderIdentity, 'MARTIN SOPHIE');
  assert.equal(personRes.providerFields?.holderPersonType, 'PHYSIQUE');

  const companyCg = [
    'CERTIFICAT D IMMATRICULATION',
    'A. EF-789-GH',
    'C.1 GARAGE DU NORD SAS',
    'C.3 12 ROUTE DE LILLE 59000 LILLE',
    'E. VF1RFA00060123458',
  ].join('\n');
  const companyRes = extractDocumentFields(companyCg, 'registration', 82);
  assert.equal(companyRes.fields.holderIdentity, 'GARAGE DU NORD SAS');
  assert.equal(companyRes.providerFields?.holderPersonType, 'MORALE');
});

test('combinePhotoReadings recovers missing C.1 and holderPersonType from native pass at >=65%', () => {
  const visual = extractDocumentFields(
    'CERTIFICAT D IMMATRICULATION\nA. AB-123-CD\nE. VF1RFA00060123456\nFormule : 2024AB12345',
    'registration',
    93,
  );
  const native = extractDocumentFields(
    'CERTIFICAT D IMMATRICULATION\nA. AB-123-CD\nE. VF1RFA00060123456\nFormule : 2024AB12345\nC.1 DURAND PAUL',
    'registration',
    70,
  );
  const combined = combinePhotoReadings(visual, native);
  assert.equal(combined.fields.holderIdentity, 'DURAND PAUL');
  assert.equal(combined.providerFields?.holderPersonType, 'PHYSIQUE');
});

// ---------------------------------------------------------------------------
// 3. Missed registration plate despite MRZ / multi-doc (#86)
// ---------------------------------------------------------------------------
test('registrationOpticalZones recovers SIV plate with OCR confusions (0->D, 1->L, 4->A) proven by MRZ check digit', () => {
  const realPlate = 'DA123BL';
  const plateCheck = mrzCheckDigit(realPlate);
  const vin = 'VF1RFA00060123456';
  const vinCheck = mrzCheckDigit(vin);
  const date = '240512';
  const dateCheck = mrzCheckDigit(date);
  // OCR misread D as 0, A as 4, L as 1
  const noisyMrz = `CRFRA04123B1${plateCheck}${vin}${vinCheck}${date}${dateCheck}X<<<<`;
  const zones = registrationOpticalZones(noisyMrz);
  assert.equal(zones.length, 1);
  assert.equal(zones[0].registration, 'DA-123-BL');
  assert.equal(zones[0].vin, vin);
});

test('extractDocumentFields lets check-digit-verified MRZ win over unlabelled OCR false positive', () => {
  const plate = 'GH456JK';
  const vin = 'VF1RFA00060123459';
  const date = '230115';
  const mrz = `CRFRA${plate}${mrzCheckDigit(plate)}${vin}${mrzCheckDigit(vin)}${date}${mrzCheckDigit(date)}X<<<<`;
  const noisyText = [
    'CERTIFICAT D IMMATRICULATION',
    'NOTE DE 200 GR PAR KM',
    'E. ' + vin,
    mrz,
  ].join('\n');
  const res = extractDocumentFields(noisyText, 'registration', 85);
  assert.equal(res.fields.registration, 'GH-456-JK');
  assert.equal(res.conflicts?.includes('registration') ?? false, false);
});

// ---------------------------------------------------------------------------
// 4. Glued French commune / arrondissement -> France + department (#86)
// ---------------------------------------------------------------------------
test('frenchBirthDistrict and preparePresidentSiv normalize PARIS14EARRONDISSEMENT, Lyon, and Marseille to France + dept', () => {
  const p14 = frenchBirthDistrict('PARIS14EARRONDISSEMENT');
  assert.deepEqual(p14, { nom: 'Paris 14e Arrondissement', code: '75114', codeDepartement: '75', codesPostaux: [] });
  assert.deepEqual(parisBirthDistrict('PARIS14EARRONDISSEMENT'), p14);

  const l3 = frenchBirthDistrict('LYON3EARRONDISSEMENT');
  assert.equal(l3?.nom, 'Lyon 3e Arrondissement');
  assert.equal(l3?.codeDepartement, '69');
  assert.equal(l3?.code, '69383');

  const m8 = frenchBirthDistrict('MARSEILLE 8E');
  assert.equal(m8?.nom, 'Marseille 8e Arrondissement');
  assert.equal(m8?.codeDepartement, '13');
  assert.equal(m8?.code, '13208');

  const prepared = preparePresidentSiv({
    number: 86,
    serviceId: 'carte-grise',
    customerName: 'TEST',
    fields: {
      registration: 'AB-123-CD',
      vin: 'VF1RFA00060123456',
      formulaNumber: '2024AB12345',
      holderIdentity: 'DUPONT JEAN',
      buyerLastName: 'MARTIN',
      buyerFirstName: 'CLAIRE',
      buyerBirthDate: '1990-04-12',
      buyerBirthPlace: 'PARIS14EARRONDISSEMENT',
      buyerSex: 'F',
      deliveryAddress: '14 rue des Lilas 75014 Paris',
    },
  });
  const byKey = Object.fromEntries(prepared.fields.map(f => [f.key, f.value]));
  assert.equal(byKey.lieuNaissanceCommune, 'Paris 14e Arrondissement');
  assert.equal(byKey.lieuNaissanceDepartement, '75');
  assert.equal(byKey.neEtranger, 'false');
  assert.equal(byKey.civilite, 'MME');
  assert.equal(byKey.nouveauType, 'PHYSIQUE');
  assert.equal(byKey.ancienType, 'PHYSIQUE');
});

// ---------------------------------------------------------------------------
// 5. Automatic Personne physique & MRZ buyerSex -> civilite (#86, #87)
// ---------------------------------------------------------------------------
test('mrzIdentities extracts sex from CNIe TD1 MRZ and extractDocumentFields sets buyerSex + buyerPersonType', () => {
  // Synthetic valid TD1 (3x30) CNIe MRZ
  const docNum = '12AB34567';
  const docCheck = mrzCheckDigit(docNum);
  const line1 = ('IDFRA' + docNum + docCheck).padEnd(30, '<');
  const birth = '900412';
  const birthCheck = mrzCheckDigit(birth);
  const exp = '320412';
  const expCheck = mrzCheckDigit(exp);
  const line2Base = birth + birthCheck + 'F' + exp + expCheck + 'FRA' + '<'.repeat(11);
  const compositeCheck = mrzCheckDigit(line1.slice(5) + line2Base.slice(0, 7) + line2Base.slice(8, 15) + line2Base.slice(18, 29));
  const line2 = line2Base + compositeCheck;
  const line3 = 'MARTIN<<CLAIRE<<<<<<<<<<<<<<<<';
  const identities = mrzIdentities([line1, line2, line3].join('\n'));
  assert.equal(identities.length, 1);
  assert.equal(identities[0].sex, 'F');

  const extracted = extractDocumentFields(
    ['CARTE NATIONALE D IDENTITE', 'NOM : MARTIN', 'PRENOM : CLAIRE', line1, line2, line3].join('\n'),
    'buyer_identity',
    85,
  );
  assert.equal(extracted.providerFields?.buyerSex, 'F');
  assert.equal(extracted.providerFields?.buyerPersonType, 'PHYSIQUE');
});

test('preparePresidentSiv deduces PHYSIQUE on cession without birthDate and MORALE when company/SIRET present', () => {
  const cession = preparePresidentSiv({
    number: 99,
    serviceId: 'cession',
    customerName: 'TEST',
    fields: {
      registration: 'AB-123-CD',
      vin: 'VF1RFA00060123456',
      formulaNumber: '2024AB12345',
      holderIdentity: 'DUPONT JEAN',
      buyerLastName: 'MARTIN',
      buyerFirstName: 'LUC',
    },
  });
  const byKey = Object.fromEntries(cession.fields.map(f => [f.key, f.value]));
  assert.equal(byKey.acquereurType, 'PHYSIQUE');
});

// ---------------------------------------------------------------------------
// 6. P0: providerConflicts & low-confidence (<50% / 1-char) filtering (#86, #83)
// ---------------------------------------------------------------------------
test('mergeProviderSources keeps 93% carte grise plate and holder despite weaker secondary conflict or 38% photo', () => {
  const files = [
    {
      fieldKey: 'registration_certificate',
      extraction: {
        confidence: 93,
        documents: [{ type: 'registration' }],
        providerFields: { registration: 'AB-123-CD', holderIdentity: 'DUPONT JEAN', holderPersonType: 'PHYSIQUE' },
        providerConfidence: { registration: 93, holderIdentity: 93, holderPersonType: 90 },
      },
    },
    {
      fieldKey: 'sale_certificate',
      extraction: {
        confidence: 70,
        documents: [{ type: 'sale' }],
        providerFields: { registration: 'AB-128-CD' },
        providerConflicts: ['registration', 'holderIdentity'],
        providerConfidence: { registration: 70, holderIdentity: 70 },
      },
    },
    {
      fieldKey: 'buyer_identity',
      extraction: {
        confidence: 38,
        documents: [{ type: 'identity' }],
        providerFields: { buyerLastName: 'X', buyerFirstName: 'Y', buyerSex: 'F' },
        providerConflicts: ['buyerLastName'],
        providerConfidence: { buyerLastName: 38, buyerFirstName: 38, buyerSex: 38 },
      },
    },
    {
      fieldKey: 'buyer_identity',
      extraction: {
        confidence: 91,
        documents: [{ type: 'identity' }],
        providerFields: { buyerLastName: 'MARTIN', buyerFirstName: 'CLAIRE', buyerSex: 'F' },
        providerConfidence: { buyerLastName: 91, buyerFirstName: 91, buyerSex: 99 },
      },
    },
  ];
  const merged = mergeProviderSources({}, files);
  assert.equal(merged.registration, 'AB-123-CD');
  assert.equal(merged.holderIdentity, 'DUPONT JEAN');
  assert.equal(merged.holderPersonType, 'PHYSIQUE');
  assert.equal(merged.buyerLastName, 'MARTIN');
  assert.equal(merged.buyerFirstName, 'CLAIRE');
  assert.equal(merged.buyerSex, 'F');
});

test('rebuildOcrSuggestions ignores <50% and 1-char text extractions and prioritizes 93% registration', () => {
  const rebuilt = rebuildOcrSuggestions({}, {}, [
    {
      fieldKey: 'buyer_identity',
      extraction: {
        fields: { buyerLastName: 'Z', buyerFirstName: 'NOISE' },
        fieldConfidence: { buyerLastName: 38, buyerFirstName: 38 },
        documents: [{ type: 'identity' }],
      },
    },
    {
      fieldKey: 'registration_certificate',
      extraction: {
        fields: { registration: 'AB-123-CD', vin: 'VF1RFA00060123456' },
        fieldConfidence: { registration: 93, vin: 95 },
        documents: [{ type: 'registration' }],
      },
    },
    {
      fieldKey: 'sale_certificate',
      extraction: {
        fields: { registration: 'AB-128-CD' },
        fieldConfidence: { registration: 85 },
        documents: [{ type: 'sale' }],
      },
    },
  ]);
  assert.equal(rebuilt.fields.buyerLastName, undefined);
  assert.equal(rebuilt.fields.buyerFirstName, undefined);
  assert.equal(rebuilt.fields.registration, 'AB-123-CD');
});

// ---------------------------------------------------------------------------
// 7. P0: Address splitting (#86)
// ---------------------------------------------------------------------------
test('splitPresidentSivFrenchAddress rejects 1-char ligne1 and handles FRANCE without comma & arrondissements', () => {
  assert.equal(splitPresidentSivFrenchAddress('A 75014 PARIS'), null);
  assert.deepEqual(splitPresidentSivFrenchAddress('14 rue des Lilas 75014 PARIS FRANCE'), {
    ligne1: '14 rue des Lilas',
    codePostal: '75014',
    ville: 'PARIS',
  });
  assert.deepEqual(splitPresidentSivFrenchAddress('14 rue des Lilas 75014 PARIS 14'), {
    ligne1: '14 rue des Lilas',
    codePostal: '75014',
    ville: 'PARIS 14',
  });

  // Partial address (street + postcode, no city) still populates adresseLigne1 & adresseCodePostal
  const partial = preparePresidentSiv({
    number: 86,
    serviceId: 'carte-grise',
    customerName: 'TEST',
    fields: { deliveryAddress: '14 rue des Lilas 75014' },
  });
  const byKey = Object.fromEntries(partial.fields.map(f => [f.key, f.value]));
  assert.equal(byKey.adresseLigne1, '14 rue des Lilas');
  assert.equal(byKey.adresseCodePostal, '75014');
});

// ---------------------------------------------------------------------------
// 8. Cession matching on saleBuyerFullName + nomUsage (#86)
// ---------------------------------------------------------------------------
test('matchesSaleBuyerFullName, differentBuyer, and saleGivenNames support nomUsage and full name on cession', () => {
  const cniBuyer = {
    buyerLastName: 'MARTIN',
    nomUsage: 'MOREAU',
    buyerFirstName: 'CLAIRE',
    buyerBirthDate: '1990-04-12',
    registration: 'AB-123-CD',
    vin: 'VF1RFA00060123456',
  };
  assert.equal(matchesSaleBuyerFullName(cniBuyer, 'MOREAU CLAIRE MARIE'), true);
  assert.equal(differentBuyer(cniBuyer, { saleBuyerFullName: 'MOREAU CLAIRE', buyerLastName: 'MOREAU', buyerFirstName: 'CLAIRE' }), false);

  const extended = saleGivenNames(cniBuyer, [
    {
      fieldKey: 'sale_certificate',
      extraction: {
        providerFields: {
          saleBuyerFullName: 'MOREAU CLAIRE MARIE',
          registration: 'AB-123-CD',
          vin: 'VF1RFA00060123456',
        },
      },
    },
  ]);
  assert.equal(extended, 'CLAIRE MARIE');
});
