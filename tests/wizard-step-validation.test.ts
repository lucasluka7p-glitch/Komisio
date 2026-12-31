import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePresidentSiv } from '../lib/presidentsiv';
import {
  validateWizardStep, nativeControlIssue, attachIssueToField, wizardErrorSummary, serverErrorIssue, WIZARD_KEYS,
  type WizardControl,
} from '../lib/wizard-validation';

// Données entièrement synthétiques.
const cgAnswers: Record<string,string> = {
  immatriculation: 'AB-123-CD', vin: 'VF1AAAAA000000001', numeroFormule: '2024AB12345',
  ancienType: 'PHYSIQUE', ancienNom: 'MARTIN PAUL',
  nouveauType: 'PHYSIQUE', civilite: 'M', nomNaissance: 'DURAND', prenoms: 'LUC', dateNaissance: '1990-04-09',
  neEtranger: 'false', lieuNaissanceCommune: 'LYON', lieuNaissanceDepartement: '69',
  adresseLigne1: '1 RUE DES TESTS', adresseCodePostal: '69001', adresseVille: 'LYON', cotitulaireKind: 'absent',
};
function providerStep(answers: Record<string,string>, problems: string[] = []) {
  const prepared = preparePresidentSiv({ number: 1, serviceId: 'carte-grise', serviceName: 'Carte grise', customerName: '', fields: {} }, answers);
  const fields = Array.from(new Map(prepared.fields.map(f => [f.key, f])).values());
  const controls: WizardControl[] = fields.map(f => ({ key: f.key, label: f.label, value: f.value, required: f.required, type: f.type, dateInput: f.type === 'date', field: f }));
  const knownFields = fields.map(f => ({ key: f.key, label: f.label }));
  return { prepared, issues: validateWizardStep({ step: 0, controls, missing: prepared.missing, problems: [...problems, ...prepared.issues], knownFields }), knownFields };
}

test('champ requis manquant : erreur rattachée au champ, sans doublon avec le champ obligatoire fournisseur', () => {
  const { issues } = providerStep({ ...cgAnswers, nomNaissance: '' });
  const named = issues.filter(issue => issue.key === 'nomNaissance');
  assert.equal(named.length, 1);
  assert.equal(named[0].message, 'Ce champ est obligatoire.');
  const demo = validateWizardStep({ step: 0, controls: [
    { key: 'buyerLastName', label: 'Nom de l’acquéreur', value: '', required: true },
    { key: 'buyerFirstName', label: 'Prénom de l’acquéreur', value: 'Luc', required: true },
  ], knownFields: [] });
  assert.deepEqual(demo.map(issue => issue.key), ['buyerLastName']);
  assert.equal(wizardErrorSummary(demo), '1 champ à corriger');
});

test('date de naissance invalide : même refus que la validation native du champ date', () => {
  const control: WizardControl = { key: 'buyerBirthDate', label: 'Date de naissance', value: '31/02/1990', required: true, type: 'date', dateInput: true, field: { key: 'buyerBirthDate', type: 'date' } };
  assert.equal(nativeControlIssue(control), 'Vérifiez la date (JJ/MM/AAAA).');
  assert.equal(nativeControlIssue({ ...control, value: '09/04/1990' }), null);
  const future = providerStep({ ...cgAnswers, dateNaissance: '2999-01-01' });
  assert.ok(future.prepared.issues.some(issue => /future/.test(issue)));
  assert.ok(future.issues.some(issue => issue.key === 'dateNaissance'));
  const invalid = providerStep({ ...cgAnswers, dateNaissance: '1990-02-31' });
  assert.ok(invalid.issues.some(issue => issue.key === 'dateNaissance'));
});

test('format de numéro de formule invalide : erreur sous le champ numéro de formule', () => {
  const { prepared, issues } = providerStep({ ...cgAnswers, numeroFormule: '12345' });
  assert.ok(prepared.issues.some(issue => issue.startsWith('Numéro de formule')));
  const issue = issues.find(issue => /formule/i.test(issue.message));
  assert.ok(issue);
  assert.equal(issue!.key, 'numeroFormule');
});

test('SIRET invalide pour une société : erreur sous le champ SIREN/SIRET', () => {
  const { prepared, issues } = providerStep({ ...cgAnswers, nouveauType: 'MORALE', raisonSociale: 'SOCIETE FICTIVE TEST', siret: '12345' });
  assert.ok(prepared.issues.some(issue => /SIRET/.test(issue)), prepared.issues.join(' | '));
  const issue = issues.find(issue => /9 ou 14 chiffres/.test(issue.message));
  assert.ok(issue);
  assert.equal(issue!.key, 'siret');
});

test('cas valide : aucune erreur, passage à l’étape suivante', () => {
  const { prepared, issues } = providerStep(cgAnswers);
  assert.deepEqual(prepared.missing, []);
  assert.deepEqual(prepared.issues, []);
  assert.deepEqual(issues, []);
});

test('contraintes natives conservées avec noValidate : e-mail, nombre (min, step), case à cocher', () => {
  assert.equal(nativeControlIssue({ key: 'e', label: 'E-mail', value: 'pas-un-email', type: 'email' }), 'Saisissez une adresse e-mail valide.');
  assert.equal(nativeControlIssue({ key: 'e', label: 'E-mail', value: 'client@exemple.fr', type: 'email' }), null);
  assert.equal(nativeControlIssue({ key: 'e', label: 'E-mail', value: '', type: 'email' }), null);
  assert.equal(nativeControlIssue({ key: 'm', label: 'Kilométrage', value: '-1', type: 'number', min: 0, step: 1 })?.includes('supérieure'), true);
  assert.equal(nativeControlIssue({ key: 'm', label: 'Kilométrage', value: '1.5', type: 'number', min: 0, step: 1 }), 'Saisissez un nombre entier.');
  assert.equal(nativeControlIssue({ key: 'm', label: 'Kilométrage', value: '12000', type: 'number', min: 0, step: 1 }), null);
  assert.equal(nativeControlIssue({ key: 'm', label: 'Kilométrage', value: '', type: 'number', required: true, min: 0 }), 'Ce champ est obligatoire.');
  assert.equal(nativeControlIssue({ key: 'c', label: 'Confirmation', value: '', type: 'checkbox', required: true, checked: false }), 'Cochez cette case pour continuer.');
  assert.equal(nativeControlIssue({ key: 's', label: 'Choix', value: '', type: 'select', required: true }), 'Sélectionnez une option.');
  assert.equal(nativeControlIssue({ key: 'n', label: 'Nom', value: '   ', required: true }), null); // comme la validation native : les espaces ne sont pas « vides »
});

test('pièces de plusieurs véhicules : erreur non rattachée, conservée dans le message global', () => {
  const problem = 'Pièces de plusieurs véhicules : AB-123-CD (pièce 1) · EF-456-GH (pièce 2).';
  const { issues } = providerStep(cgAnswers, [problem]);
  assert.deepEqual(issues, [{ key: null, label: undefined, message: problem }]);
  assert.equal(wizardErrorSummary(issues), 'Un point à corriger avant de continuer.');
});

test('rattachement des messages métier aux champs fournisseur, y compris cotitulaire', () => {
  const { knownFields } = providerStep({ ...cgAnswers, cotitulaireKind: 'PHYSIQUE' });
  assert.equal(attachIssueToField('Immatriculation : format SIV, FNI ou cyclomoteur invalide.', knownFields), 'immatriculation');
  assert.equal(attachIssueToField('Numéro VIN : les caractères I, O et Q doivent être vérifiés sur le document.', knownFields), 'vin');
  assert.equal(attachIssueToField('Département de naissance : code invalide.', knownFields), 'lieuNaissanceDepartement');
  assert.equal(attachIssueToField('Cotitulaire · Département de naissance : code invalide.', knownFields), 'cotiLieuNaissanceDepartement');
  assert.equal(attachIssueToField('Champ fournisseur inconnu : xyz.', knownFields), null);
});

test('étape Documents : chaque pièce obligatoire absente est signalée sur sa zone de dépôt', () => {
  const issues = validateWizardStep({ step: 1, controls: [], missingDocuments: [{ key: 'carteGrise', label: 'Carte grise' }], knownFields: [] });
  assert.equal(issues[0].key, WIZARD_KEYS.document('carteGrise'));
});

test('erreur serveur à l’envoi : rattachée au champ quand le message le permet', () => {
  const known = [{ key: 'mileage', label: 'Kilométrage du véhicule' }, { key: 'numeroFormule', label: 'Numéro de formule du CI' }];
  assert.equal(serverErrorIssue('Champ requis : Kilométrage du véhicule', known).key, 'mileage');
  assert.equal(serverErrorIssue('Numéro de formule du CI : format 2024AB12345 attendu.', known).key, 'numeroFormule');
  assert.equal(serverErrorIssue('Le tarif ou les conditions de cette prestation ont changé.', known).key, null);
});

test('ordre des erreurs : suit l’ordre d’affichage des champs', () => {
  const { issues } = providerStep({ ...cgAnswers, immatriculation: '', adresseVille: '' });
  const keys = issues.map(issue => issue.key);
  assert.ok(keys.indexOf('immatriculation') < keys.indexOf('adresseVille'));
  assert.equal(wizardErrorSummary(issues), '2 champs à corriger');
});
