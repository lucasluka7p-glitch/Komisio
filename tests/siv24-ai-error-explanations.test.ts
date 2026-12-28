import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deterministicSiv24Explanation,
  matchSiv24Family,
  siv24ExplanationViolation,
} from '../lib/siv24-error-catalog';
import { explainSiv24Return } from '../lib/server/siv24-error-explanation';
import { compareResubmissionIdentity, extractSubmissionIdentity } from '../lib/siv24-guardrails';

// Données entièrement fictives.
const F1 = "IDENTITE_TITULAIRE_INVALIDE : Aucun dossier n'a été trouvé pour les critères choisis";
const F2 = "DOSSIER_INTROUVABLE : Aucun dossier n'a été trouvé pour les critères choisis.";
const F3 = "IDENTITE_TITULAIRE_INVALIDE : L'opération est impossible sur ce dossier.";
const BUYER = "Le nouveau titulaire n'est pas identique à l'acquéreur spécifié dans la déclaration de cession";
const F4 = 'ACQUEREUR_REFUSE : ' + BUYER;
const F5 = 'D1_ACQUEREUR_REFUSE : ' + BUYER;
const CT = 'CT_DETECTE : Contrôle technique exigé par le SIV. Le dossier reste en attente tant que le SIV exige un contrôle technique valide.';

const enabledEnv = { OCR_VISION_AI_ENABLED: 'true', OCR_VISION_AI_PROVIDER: 'gemini-api', OCR_VISION_AI_API_KEY: 'test-key', OCR_VISION_AI_MODEL: 'gemini-3.5-flash-lite' };
const geminiReply = (text: string): typeof fetch => (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ text }) }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
const silent = () => {};

test('mapping sur le couple (code, libellé) : les 5 couples observés donnent la bonne fiche', () => {
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: F1, externalStatus: 'FAILED' }).family, 'F1');
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: F2, externalStatus: 'FAILED' }).family, 'F2');
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: F3, externalStatus: 'FAILED' }).family, 'F3');
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: F4, externalStatus: 'REFUSED' }).family, 'F4');
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: F5, externalStatus: 'FAILED' }).family, 'F5');
  // Même code, sens différent ; même libellé, codes différents ; accents et ponctuation ignorés.
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: "identite_titulaire_invalide - L’OPERATION EST IMPOSSIBLE SUR CE DOSSIER", externalStatus: 'FAILED' }).family, 'F3');
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: "IDENTITE_TITULAIRE_INVALIDE: Aucun dossier n’a été trouvé pour les critères choisis.", externalStatus: 'FAILED' }).family, 'F1');
  // Code seul ambigu : pas de cause devinée.
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: 'IDENTITE_TITULAIRE_INVALIDE', externalStatus: 'FAILED' }).family, 'UNKNOWN');
  // Libellé seul « aucun dossier » : fiche commune F1/F2.
  assert.equal(matchSiv24Family({ orderNumber: 1, externalError: "Aucun dossier n'a été trouvé pour les critères choisis.", externalStatus: 'FAILED' }).family, 'G_NOT_FOUND');
});

test('F3 ne se confond pas avec F1 et impose une vérification par l’équipe sans écrasement', () => {
  for (const channel of ['whatsapp', 'web'] as const) {
    const f3 = deterministicSiv24Explanation({ orderNumber: 12, externalError: F3, externalStatus: 'FAILED' }, channel);
    assert.equal(f3.family, 'F3');
    assert.equal(f3.escalate, true);
    assert.match(f3.text, /équipe/);
    assert.doesNotMatch(f3.text, /écras|ECRA/i);
    assert.doesNotMatch(f3.text, /aucun dossier n’a été trouvé/);
    const f1 = deterministicSiv24Explanation({ orderNumber: 12, externalError: F1, externalStatus: 'FAILED' }, channel);
    assert.match(f1.text, /aucun dossier n’a été trouvé/);
  }
});

test('CT_DETECTE en QUEUED est un message d’attente, pas un refus', () => {
  const waiting = deterministicSiv24Explanation({ orderNumber: 20, externalError: CT, externalStatus: 'QUEUED' }, 'whatsapp');
  assert.equal(waiting.family, 'A1');
  assert.equal(waiting.kind, 'waiting');
  assert.match(waiting.text, /en attente/);
  assert.match(waiting.text, /pas un refus/);
  assert.doesNotMatch(waiting.text, /modifier #/);
});

test('erreurs techniques internes : message neutre sans détail technique', () => {
  const unknown = deterministicSiv24Explanation({ orderNumber: 21, submissionStatus: 'UNKNOWN', submissionError: 'Le dépôt ne dispose pas d’une référence fournisseur confirmée.', externalStatus: null }, 'web');
  assert.equal(unknown.family, 'T_TECHNICAL');
  const accounting = deterministicSiv24Explanation({ orderNumber: 22, submissionStatus: 'NEEDS_REVIEW', responseCode: 'ACCOUNTING_CUSTOMER_REQUIRED', submissionError: 'HTTP 409' }, 'whatsapp');
  assert.equal(accounting.family, 'T_TECHNICAL');
  const review = deterministicSiv24Explanation({ orderNumber: 23, submissionStatus: 'NEEDS_REVIEW', submittedAt: null, externalStatus: null }, 'web');
  assert.equal(review.family, 'T_TECHNICAL');
  for (const item of [unknown, accounting, review]) {
    assert.match(item.text, /raison technique/);
    assert.match(item.text, /Aucune correction/);
    assert.equal(item.escalate, true);
    assert.doesNotMatch(item.text, /409|UNKNOWN|ACCOUNTING|NEEDS_REVIEW|KOMISIO/);
    assert.doesNotMatch(item.text, /modifier #/);
  }
});

test('resoumission identique bloquée : message distinct T5', () => {
  const blocked = deterministicSiv24Explanation({ orderNumber: 24, submissionStatus: 'NEEDS_REVIEW', submissionError: 'Resoumission identique détectée : les données clés sont inchangées.', submittedAt: null }, 'whatsapp');
  assert.equal(blocked.family, 'T_IDENTICAL');
  assert.match(blocked.text, /identiques à celles du dossier refusé précédent/);
});

test('motifs prévus mais jamais observés et motif inconnu : fiche générique sans cause inventée', () => {
  const formula = deterministicSiv24Explanation({ orderNumber: 25, externalError: 'NUMERO_FORMULE_INVALIDE : numéro de formule incorrect', externalStatus: 'FAILED' }, 'web');
  assert.equal(formula.family, 'G_KNOWN_MOTIF');
  const unknown = deterministicSiv24Explanation({ orderNumber: 26, externalError: 'MOTIF_INEDIT : texte fournisseur quelconque', externalStatus: 'FAILED' }, 'whatsapp');
  assert.equal(unknown.family, 'UNKNOWN');
  assert.match(unknown.text, /n’est pas reconnu/);
  assert.doesNotMatch(unknown.text, /texte fournisseur quelconque/);
});

test('escalade humaine : F3, D1_ACQUEREUR_REFUSE, technique, et 2 refus consécutifs', () => {
  assert.equal(deterministicSiv24Explanation({ orderNumber: 30, externalError: F3 }, 'web').escalate, true);
  const f5 = deterministicSiv24Explanation({ orderNumber: 31, externalError: F5 }, 'web');
  assert.equal(f5.escalate, true);
  assert.match(f5.text, /équipe vérifie/);
  assert.doesNotMatch(f5.text, /écrasement (permet|résout)/i);
  assert.equal(deterministicSiv24Explanation({ orderNumber: 32, submissionStatus: 'UNKNOWN' }, 'web').escalate, true);
  const once = deterministicSiv24Explanation({ orderNumber: 33, externalError: F2, consecutiveRefusals: 1 }, 'whatsapp');
  assert.equal(once.escalate, false);
  const twice = deterministicSiv24Explanation({ orderNumber: 33, externalError: F2, consecutiveRefusals: 2 }, 'whatsapp');
  assert.equal(twice.escalate, true);
  assert.match(twice.text, /plusieurs fois de suite/);
});

test('signaux OCR non personnels ajoutés comme piste à vérifier', () => {
  const explained = deterministicSiv24Explanation({ orderNumber: 34, externalError: F2, ocrConflictFields: ['vin'] }, 'whatsapp');
  assert.match(explained.text, /plusieurs valeurs possibles pour : VIN/);
});

test('adaptation au canal : WhatsApp concis, web plus structuré', () => {
  const wa = deterministicSiv24Explanation({ orderNumber: 35, externalError: F4 }, 'whatsapp');
  const web = deterministicSiv24Explanation({ orderNumber: 35, externalError: F4 }, 'web');
  assert.match(web.text, /Prochaine étape :/);
  assert.match(web.text, /Points à vérifier :/);
  assert.doesNotMatch(wa.text, /Prochaine étape/);
  assert.ok(web.text.length >= wa.text.length - 40);
  assert.match(wa.text, /acquéreur/);
});

test('toutes les fiches déterministes respectent les garde-fous de sortie', () => {
  const cases = [F1, F2, F3, F4, F5, CT, 'MOTIF_INEDIT', 'VIN_INVALIDE : vin incorrect'];
  for (const externalError of cases) for (const channel of ['whatsapp', 'web'] as const) {
    const out = deterministicSiv24Explanation({ orderNumber: 36, externalError, externalStatus: externalError === CT ? 'QUEUED' : 'FAILED', consecutiveRefusals: 2 }, channel);
    assert.equal(siv24ExplanationViolation(out.text, { family: out.family, escalate: out.escalate, channel }), null, out.family + ' ' + channel);
    assert.equal(out.autoSubmit, false);
    assert.doesNotMatch(out.text, /garanti|sera accepté/i);
  }
});

test('Gemini désactivé : fallback déterministe', async () => {
  const out = await explainSiv24Return({ orderNumber: 40, externalError: F1 }, 'whatsapp', { env: {}, logger: silent });
  assert.equal(out.source, 'deterministic');
  assert.equal(out.outcome, 'fallback_disabled');
  assert.equal(out.text, deterministicSiv24Explanation({ orderNumber: 40, externalError: F1 }, 'whatsapp').text);
});

test('Gemini en erreur ou en délai dépassé : fallback déterministe', async () => {
  const failing = (async () => new Response('nope', { status: 503 })) as typeof fetch;
  const failed = await explainSiv24Return({ orderNumber: 41, externalError: F2 }, 'web', { env: enabledEnv, fetchImpl: failing, logger: silent });
  assert.equal(failed.outcome, 'fallback_error');
  const hanging = ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); })) as typeof fetch;
  const timed = await explainSiv24Return({ orderNumber: 41, externalError: F2 }, 'web', { env: enabledEnv, fetchImpl: hanging, timeoutMs: 1000, logger: silent });
  assert.equal(timed.outcome, 'fallback_timeout');
  assert.equal(timed.source, 'deterministic');
});

test('sortie Gemini conforme : utilisée telle quelle', async () => {
  const text = '❌ Dossier #42 · Dossier introuvable\nSIV24 n’a pas trouvé de dossier avec les critères transmis.\nÀ vérifier :\n• le VIN (case E)\nCorrigez puis validez vous-même.';
  const out = await explainSiv24Return({ orderNumber: 42, externalError: F2 }, 'whatsapp', { env: enabledEnv, fetchImpl: geminiReply(text), logger: silent });
  assert.equal(out.outcome, 'gemini');
  assert.equal(out.text, text);
  assert.equal(out.family, 'F2');
});

test('sorties Gemini contraires aux garde-fous : fallback déterministe', async () => {
  const base3 = deterministicSiv24Explanation({ orderNumber: 43, externalError: F3 }, 'whatsapp').text;
  const violations: [string, string][] = [
    [F3, 'Dossier #43 : l’opération est impossible. Un écrasement de carte grise réglera le problème, vérification par l’équipe.'],
    [F2, 'Dossier #43 : après correction, votre dossier sera accepté par SIV24 sans difficulté.'],
    [F2, 'Dossier #43 : refus légitime classé LEGITIMATE_SIV24_REFUSAL, vérifiez le VIN de la carte grise.'],
    [F2, 'Dossier #43 : nous allons renvoyer automatiquement le dossier après votre lecture du message.'],
    [F1, 'Dossier #43 : refus dû à une erreur du revendeur, vérifiez le titulaire C.1 de la carte grise.'],
  ];
  for (const [error, text] of violations) {
    const out = await explainSiv24Return({ orderNumber: 43, externalError: error }, 'whatsapp', { env: enabledEnv, fetchImpl: geminiReply(text), logger: silent });
    assert.equal(out.outcome, 'fallback_guardrail', text);
    assert.equal(out.source, 'deterministic');
  }
  const f3 = await explainSiv24Return({ orderNumber: 43, externalError: F3 }, 'whatsapp', { env: enabledEnv, fetchImpl: geminiReply(violations[0][1]), logger: silent });
  assert.equal(f3.text, base3);
  // Escalade obligatoire omise par Gemini.
  const noEscalation = await explainSiv24Return({ orderNumber: 43, externalError: F5 }, 'web', { env: enabledEnv, fetchImpl: geminiReply('Dossier #43 : le nouveau titulaire diffère de l’acquéreur de la cession. Corrigez le nom puis validez.'), logger: silent });
  assert.equal(noEscalation.outcome, 'fallback_guardrail');
});

test('le prompt Gemini ne reçoit ni texte brut fournisseur ni classification interne', async () => {
  let prompt = '';
  const capture = (async (_url: unknown, init?: RequestInit) => {
    prompt = String(init?.body || '');
    return new Response(JSON.stringify({ candidates: [] }), { status: 200 });
  }) as typeof fetch;
  await explainSiv24Return({ orderNumber: 44, externalError: F1 + ' PLAQUE-FICTIVE', externalStatus: 'FAILED' }, 'web', { env: enabledEnv, fetchImpl: capture, logger: silent });
  assert.ok(prompt.length > 0);
  assert.doesNotMatch(prompt, /PLAQUE-FICTIVE/);
  assert.doesNotMatch(prompt, /errorCause/);
});

const company = (identifier: string) => ({
  vehicule: { immatriculation: 'AA-123-BB', vin: 'VF1AA000123456789' },
  ancienTitulaire: { typePersonne: 'MORALE', nomOuRaisonSociale: 'SOCIETE EXEMPLE', numeroFormule: '2024AA12345', siret: identifier },
});

test('SIRET 14 chiffres vers SIREN 9 chiffres (mêmes 9 premiers chiffres) : vraie modification, non bloquée', () => {
  const previous = extractSubmissionIdentity({ payload: company('12345678900012') });
  const candidate = extractSubmissionIdentity({ payload: company('123456789') });
  assert.equal(previous.holderIdentifier, '12345678900012');
  assert.equal(candidate.holderIdentifier, '123456789');
  assert.equal(compareResubmissionIdentity(candidate, previous).identical, false);
  assert.equal(compareResubmissionIdentity(previous, candidate).identical, false);
  const spaced = extractSubmissionIdentity({ payload: company('123 456 789') });
  assert.equal(compareResubmissionIdentity(spaced, previous).identical, false);
  const fromSource = extractSubmissionIdentity({ payload: { ...company(''), ancienTitulaire: { ...company('').ancienTitulaire, siret: null } }, sourceFields: { holderSiret: '123456789' } });
  assert.equal(compareResubmissionIdentity(fromSource, previous).identical, false);
});

test('identifiant entreprise identique (SIRET→SIRET ou SIREN→SIREN) : toujours bloqué', () => {
  const siret = extractSubmissionIdentity({ payload: company('12345678900012') });
  assert.equal(compareResubmissionIdentity(extractSubmissionIdentity({ payload: company('123 456 789 00012') }), siret).identical, true);
  const siren = extractSubmissionIdentity({ payload: company('123456789') });
  assert.equal(compareResubmissionIdentity(extractSubmissionIdentity({ payload: company('123456789') }), siren).identical, true);
  const none = extractSubmissionIdentity({ payload: company('') });
  assert.equal(compareResubmissionIdentity(extractSubmissionIdentity({ payload: company('') }), none).identical, true);
  const otherSiret = extractSubmissionIdentity({ payload: company('12345678900013') });
  assert.equal(compareResubmissionIdentity(otherSiret, siret).identical, false);
});

import { attachDeterministicExplanations, customerSiv24Explanation, detectSupplementAfterRefusal, type ExplanationStore } from '../lib/server/siv24-error-context';

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 28, 10, minutes));
const refusalNote = '❌ Accusé négatif\nMotif : Aucun dossier trouvé avec les critères transmis.';

test('complément après refus : le complément crée un ACTION_REQUIRED plus récent, le refus reste la référence', () => {
  const events = [
    { status: 'PROCESSING', createdAt: at(0), note: 'Dossier déposé.' },
    { status: 'ACTION_REQUIRED', createdAt: at(5), note: refusalNote },
    { status: 'ACTION_REQUIRED', createdAt: at(9), note: 'Une pièce complémentaire a été ajoutée.' },
  ];
  assert.equal(detectSupplementAfterRefusal(events), true);
  const portal = [
    { status: 'ACTION_REQUIRED', createdAt: at(9), note: 'Komisio a reçu une pièce complémentaire. Elle reste à vérifier par l’équipe.' },
    { status: 'ACTION_REQUIRED', createdAt: at(5), note: refusalNote },
  ];
  assert.equal(detectSupplementAfterRefusal(portal), true);
});

test('refus seul, ou complément antérieur à un nouveau refus : pas de complément après refus', () => {
  assert.equal(detectSupplementAfterRefusal([{ status: 'ACTION_REQUIRED', createdAt: at(5), note: refusalNote }]), false);
  assert.equal(detectSupplementAfterRefusal([
    { status: 'ACTION_REQUIRED', createdAt: at(2), note: 'Une pièce complémentaire a été ajoutée.' },
    { status: 'ACTION_REQUIRED', createdAt: at(5), note: refusalNote },
  ]), false);
  assert.equal(detectSupplementAfterRefusal([]), false);
});

function fakeStore(rows: Record<string, unknown>[], drafts: Record<string, unknown>[] = [], predecessors: Record<string, unknown>[] = []) {
  const calls: string[] = [];
  const store = {
    order: {
      findMany: async (args: unknown) => {
        const where = (args as { where: { id: { in: string[] } } }).where;
        if (rows.some(row => where.id.in.includes(row.id as string))) { calls.push('order.findMany:orders'); return rows.filter(row => where.id.in.includes(row.id as string)); }
        calls.push('order.findMany:predecessors');
        return predecessors.filter(row => where.id.in.includes(row.id as string));
      },
      findUnique: async (args: unknown) => { calls.push('order.findUnique'); const id = (args as { where: { id: string } }).where.id; return rows.find(row => row.id === id) ?? null; },
    },
    whatsAppDraft: { findMany: async () => { calls.push('whatsAppDraft.findMany'); return drafts; } },
  } as unknown as ExplanationStore;
  return { store, calls };
}

const submission = (externalStatus: string | null, externalError: string | null, status = 'SUBMITTED') => ({ status, externalStatus, externalError, error: null, submittedAt: at(1), responseCode: null });

test('liste : dossiers terminés, annulés ou devis rejeté => 0 requête', async () => {
  const { store, calls } = fakeStore([]);
  const orders = [
    { id: 'a', status: 'COMPLETED' },
    { id: 'b', status: 'CANCELLED' },
    { id: 'c', status: 'QUOTE_REJECTED' },
    { id: 'd', status: 'AWAITING_PAYMENT' },
  ];
  const out = await attachDeterministicExplanations(orders, store);
  assert.equal(calls.length, 0);
  assert.deepEqual(out, orders);
});

test('liste : plusieurs dossiers éligibles résolus par des requêtes groupées (nombre constant)', async () => {
  const refused = (id: string, number: number) => ({ id, number, status: 'ACTION_REQUIRED', rootOrderId: null, presidentSivSubmissions: [submission('FAILED', "DOSSIER_INTROUVABLE : Aucun dossier n'a été trouvé pour les critères choisis.")], events: [{ status: 'ACTION_REQUIRED', createdAt: at(5), note: refusalNote }] });
  const rows = [refused('o1', 301), refused('o2', 302), refused('o3', 303), { id: 'o4', number: 304, status: 'PROCESSING', rootOrderId: null, presidentSivSubmissions: [submission('QUEUED', 'CT_DETECTE : Contrôle technique exigé par le SIV.')], events: [] }];
  const drafts = [{ orderId: 'o3', number: 303, replacesOrderId: 'prev3', files: [] }];
  const predecessors = [{ id: 'prev3', presidentSivSubmissions: [{ externalStatus: 'FAILED' }] }];
  const { store, calls } = fakeStore(rows, drafts, predecessors);
  const orders = [...rows.map(row => ({ id: row.id, status: row.status })), { id: 'done', status: 'COMPLETED' }];
  const out = await attachDeterministicExplanations(orders, store) as { id: string; customerErrorExplanation?: { family: string; escalate: boolean; text: string } }[];
  assert.ok(calls.length <= 3, calls.join(','));
  assert.equal(calls.filter(call => call === 'whatsAppDraft.findMany').length, 1);
  assert.equal(out.find(o => o.id === 'o1')?.customerErrorExplanation?.family, 'F2');
  assert.equal(out.find(o => o.id === 'o4')?.customerErrorExplanation?.family, 'A1');
  assert.equal(out.find(o => o.id === 'o3')?.customerErrorExplanation?.escalate, true);
  assert.equal(out.find(o => o.id === 'done')?.customerErrorExplanation, undefined);

  const many = Array.from({ length: 40 }, (_, i) => refused('m' + i, 400 + i));
  const second = fakeStore(many);
  await attachDeterministicExplanations(many.map(row => ({ id: row.id, status: row.status })), second.store);
  assert.equal(second.calls.length, calls.length - 1);
});

test('liste : complément après refus chargé avec les événements => escalade', async () => {
  const row = { id: 's1', number: 305, status: 'ACTION_REQUIRED', rootOrderId: null, presidentSivSubmissions: [submission('FAILED', "IDENTITE_TITULAIRE_INVALIDE : Aucun dossier n'a été trouvé pour les critères choisis")], events: [
    { status: 'ACTION_REQUIRED', createdAt: at(5), note: refusalNote },
    { status: 'ACTION_REQUIRED', createdAt: at(8), note: 'Une pièce complémentaire a été ajoutée.' },
  ] };
  const { store } = fakeStore([row]);
  const out = await attachDeterministicExplanations([{ id: 's1', status: 'ACTION_REQUIRED' }], store) as { customerErrorExplanation?: { family: string; escalate: boolean; text: string } }[];
  assert.equal(out[0].customerErrorExplanation?.family, 'F1');
  assert.equal(out[0].customerErrorExplanation?.escalate, true);
  assert.match(out[0].customerErrorExplanation!.text, /pièce complémentaire a déjà été ajoutée/);
});

test('dossier unique : statut non éligible => aucune requête supplémentaire', async () => {
  const { store, calls } = fakeStore([]);
  assert.equal(await customerSiv24Explanation('x', 'web', { orderStatus: 'COMPLETED', store, deterministicOnly: true }), null);
  assert.equal(calls.length, 0);
  const done = fakeStore([{ id: 'y', number: 306, status: 'CANCELLED', rootOrderId: null, presidentSivSubmissions: [submission('FAILED', 'DOSSIER_INTROUVABLE')], events: [] }]);
  assert.equal(await customerSiv24Explanation('y', 'web', { store: done.store, deterministicOnly: true }), null);
  assert.deepEqual(done.calls, ['order.findUnique']);
});

const guardViolations: [string, string][] = [
  [F2, 'Dossier #501 : votre dossier sera bien accepté après vérification du VIN de la carte grise.'],
  [F2, 'Dossier #501 : après correction du VIN, le dossier pourra être accepté par SIV24.'],
  [F2, 'Dossier #501 : une fois le VIN corrigé, le dossier peut être accepté par SIV24.'],
  [F2, 'Dossier #501 : après votre correction, nous renverrons le dossier automatiquement à SIV24.'],
  [F2, 'Dossier #501 : le dossier sera redéposé automatiquement après correction du VIN saisi.'],
  [F1, 'Dossier #501 : le refus vient d’une erreur de saisie du revendeur sur le titulaire C.1.'],
  [F1, 'Dossier #501 : il s’agit de votre erreur de saisie sur le titulaire actuel C.1 du dossier.'],
  [F4, 'Dossier #501 : nous soumettrons le dossier dès que le nom sera corrigé par vos soins.'],
];

test('validateur : promesses, renvois annoncés et blâme explicite sont rejetés', () => {
  for (const [error, text] of guardViolations) {
    const base = deterministicSiv24Explanation({ orderNumber: 501, externalError: error }, 'whatsapp');
    assert.notEqual(siv24ExplanationViolation(text, { family: base.family, escalate: base.escalate, channel: 'whatsapp' }), null, text);
  }
});

test('Gemini : ces formulations basculent en fallback déterministe', async () => {
  for (const [error, text] of guardViolations) {
    const out = await explainSiv24Return({ orderNumber: 501, externalError: error }, 'whatsapp', { env: enabledEnv, fetchImpl: geminiReply(text), logger: silent });
    assert.equal(out.outcome, 'fallback_guardrail', text);
    assert.equal(out.text, deterministicSiv24Explanation({ orderNumber: 501, externalError: error }, 'whatsapp').text);
  }
});

test('validateur : aucun faux positif sur les messages déterministes du catalogue', () => {
  const errors = [F1, F2, F3, F4, F5, CT, 'MOTIF_INEDIT', 'VIN_INVALIDE : vin incorrect', 'Aucun dossier n’a été trouvé pour les critères choisis.', 'IDENTITE_TITULAIRE_INVALIDE'];
  const variants = [{}, { consecutiveRefusals: 2 }, { supplementAfterRefusal: true }, { ocrConflictFields: ['vin', 'holderIdentity'], registrationUnread: true }, { submissionStatus: 'UNKNOWN' }, { submissionStatus: 'NEEDS_REVIEW', submissionError: 'Resoumission identique détectée', submittedAt: null }];
  for (const externalError of errors) for (const extra of variants) for (const channel of ['whatsapp', 'web'] as const) {
    const out = deterministicSiv24Explanation({ orderNumber: 502, externalError, externalStatus: externalError === CT ? 'QUEUED' : 'FAILED', ...extra }, channel);
    assert.equal(siv24ExplanationViolation(out.text, { family: out.family, escalate: out.escalate, channel }), null, out.family + ' ' + channel + ' ' + JSON.stringify(extra));
  }
});

test('complément après refus : nextStep cohérent avec l’escalade, sans invitation à redéposer', () => {
  for (const externalError of [F1, F2]) for (const channel of ['whatsapp', 'web'] as const) {
    const out = deterministicSiv24Explanation({ orderNumber: 503, externalError, externalStatus: 'FAILED', supplementAfterRefusal: true, consecutiveRefusals: 1 }, channel);
    assert.equal(out.escalate, true);
    assert.match(out.nextStep, /Attendez la vérification par l’équipe/);
    assert.doesNotMatch(out.nextStep, /modifier #/);
    assert.doesNotMatch(out.text, /Ne redéposez qu’après/);
    assert.doesNotMatch(out.text, /modifier #503/);
  }
  const plain = deterministicSiv24Explanation({ orderNumber: 503, externalError: F1, externalStatus: 'FAILED', consecutiveRefusals: 1 }, 'whatsapp');
  assert.match(plain.text, /modifier #503/);
});
