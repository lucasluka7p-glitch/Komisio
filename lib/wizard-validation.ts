/**
 * Validation contrôlée de l’assistant web « Nouveau dossier ».
 * Module pur (aucun accès au DOM) : reproduit les contraintes natives que
 * `noValidate` désactive (required, type=email/number, min, max, step) et
 * rattache les erreurs métier de Komisio (formats, champs obligatoires
 * fournisseur, pièces) au champ concerné quand c’est possible.
 */
import { fieldDateValue, isDossierDate } from './dossier-date';

export type WizardControl = {
  /** Identifiant stable du champ dans l’assistant (clé de champ, ou clé réservée). */
  key: string;
  label: string;
  value: string;
  required?: boolean;
  /** Type HTML ou type de champ catalogue (text, email, number, date, select, textarea…). */
  type?: string;
  min?: number;
  max?: number | string;
  step?: number;
  /** Champ de date saisi en JJ/MM/AAAA (DossierDateInput). */
  dateInput?: boolean;
  /** Champ catalogue/fournisseur, pour la validation de date. */
  field?: { key: string; type?: string };
  disabled?: boolean;
  checked?: boolean;
};

export type WizardIssue = { key: string | null; label?: string; message: string };

export const WIZARD_KEYS = {
  customerName: '__customerName',
  customerEmail: '__customerEmail',
  consent: '__consent',
  route: '__route',
  document: (fieldKey: string) => '__doc:' + fieldKey,
} as const;

export const REQUIRED_MESSAGE = 'Ce champ est obligatoire.';

// Motif appliqué par les navigateurs aux <input type="email"> (spécification HTML).
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/** Contraintes natives d’un contrôle, telles que le navigateur les aurait vérifiées. */
export function nativeControlIssue(control: WizardControl): string | null {
  if (control.disabled) return null;
  if (control.type === 'checkbox') return control.required && !control.checked ? 'Cochez cette case pour continuer.' : null;
  const value = control.value ?? '';
  if (control.required && value === '' && control.type !== 'number') return control.type === 'select' ? 'Sélectionnez une option.' : REQUIRED_MESSAGE;
  if (control.required && control.type === 'number' && value.trim() === '') return REQUIRED_MESSAGE;
  if (value === '') return null;
  if (control.dateInput || (control.field && isDossierDate(control.field))) {
    const field = control.field ?? { key: control.key, type: control.type };
    return fieldDateValue(field, value) ? null : 'Vérifiez la date (JJ/MM/AAAA).';
  }
  if (control.type === 'email' && !EMAIL.test(value)) return 'Saisissez une adresse e-mail valide.';
  if (control.type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number)) return 'Saisissez un nombre.';
    if (control.min !== undefined && number < control.min) return `La valeur doit être supérieure ou égale à ${control.min}.`;
    if (control.max !== undefined && number > Number(control.max)) return `La valeur doit être inférieure ou égale à ${control.max}.`;
    if (control.step !== undefined && control.step > 0) {
      const base = control.min ?? 0;
      const ratio = (number - base) / control.step;
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) return control.step === 1 ? 'Saisissez un nombre entier.' : `La valeur doit être un multiple de ${control.step}.`;
    }
  }
  if (control.type === 'date') {
    if (typeof control.max === 'string' && value > control.max) return `La date doit être antérieure ou égale au ${control.max.split('-').reverse().join('/')}.`;
    if (control.min !== undefined && value < String(control.min)) return `La date doit être postérieure ou égale au ${String(control.min).split('-').reverse().join('/')}.`;
  }
  return null;
}

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Rattache un message métier « Libellé : détail » au champ dont le libellé
 * correspond. Les préfixes « Cotitulaire · » / « Cession à écraser · » font
 * partie des libellés fournisseur. Retourne null si aucun champ ne correspond.
 */
export function attachIssueToField(message: string, fields: { key: string; label: string }[]): string | null {
  const text = normalize(message);
  let best: { key: string; length: number } | null = null;
  for (const field of fields) {
    const label = normalize(field.label.replace(/\s*\(AAAA-MM-JJ\)/, '').replace('AAAA-MM-JJ', 'JJ/MM/AAAA'));
    if (!label) continue;
    const candidates = [label, label.replace(/^.*? · /, '')];
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (text.startsWith(candidate + ' :') || text.startsWith(candidate + ':')) {
        if (!best || candidate.length > best.length) best = { key: field.key, length: candidate.length };
      }
    }
  }
  if (best) return best.key;
  // Messages dont le libellé diffère légèrement du libellé affiché.
  const keywords: [RegExp, RegExp][] = [
    [/^confirmation du vin/, /^confirmerNumeroSerie$/],
    [/^numero vin/, /^(?:vin|numeroSerie)$/],
    [/^(?:identite|nom et prenom) du titulaire/, /^(?:nomPrenom|identiteProfessionnel|champIdentite)$/],
    [/^titulaire : renseignez/, /^(?:nomPrenom|raisonSociale)$/],
    [/^lieu de naissance/, /lieuNaissanceCommune$/],
    [/^pays de naissance/, /lieuNaissancePays$/],
    [/^numero de formule et date du ci/, /^(?:numeroFormule|numeroFormuleCI)$/],
    [/^la date d'achat ou de cession/, /^(?:dateAchat|dateCession)$/],
    [/^ville :/, /^adresseVille$/],
    [/^marque :/, /^marque$/],
    [/^code postal :/, /^adresseCodePostal$/],
  ];
  for (const [pattern, keyPattern] of keywords) {
    if (!pattern.test(text)) continue;
    const prefix = /^(cotitulaire|cession a ecraser) · /.exec(text)?.[1];
    const scoped = fields.filter(field => keyPattern.test(field.key) && (!prefix || normalize(field.label).startsWith(prefix)));
    if (scoped.length) return scoped[0].key;
  }
  return null;
}

export type WizardValidationInput = {
  step: number;
  controls: WizardControl[];
  /** Champs fournisseur obligatoires encore vides (clés). */
  missing?: string[];
  /** Erreurs métier (formats) et pièces de plusieurs véhicules. */
  problems?: string[];
  /** Pièces obligatoires absentes (étape Documents). */
  missingDocuments?: { key: string; label: string }[];
  /** Champs connus pour rattacher les messages (clé + libellé). */
  knownFields: { key: string; label: string }[];
};

/** Erreurs de l’étape courante, dans l’ordre d’affichage des champs. */
export function validateWizardStep(input: WizardValidationInput): WizardIssue[] {
  const issues: WizardIssue[] = [];
  const seen = new Set<string>();
  const push = (issue: WizardIssue) => {
    const id = (issue.key ?? '') + '|' + issue.message;
    if (seen.has(id)) return;
    seen.add(id);
    issues.push(issue);
  };
  const order = new Map(input.controls.map((control, index) => [control.key, index]));
  const labels = new Map([...input.knownFields.map(f => [f.key, f.label] as const), ...input.controls.map(c => [c.key, c.label] as const)]);
  for (const control of input.controls) {
    const message = nativeControlIssue(control);
    if (message) push({ key: control.key, label: control.label, message });
  }
  if (input.step === 0) {
    for (const key of input.missing ?? []) {
      if (issues.some(issue => issue.key === key)) continue;
      push({ key, label: labels.get(key), message: REQUIRED_MESSAGE });
    }
    for (const problem of input.problems ?? []) {
      const key = attachIssueToField(problem, input.knownFields);
      push({ key, label: key ? labels.get(key) : undefined, message: problem });
    }
  }
  if (input.step === 1) {
    for (const doc of input.missingDocuments ?? []) push({ key: WIZARD_KEYS.document(doc.key), label: doc.label, message: 'Ajoutez cette pièce pour poursuivre.' });
  }
  return issues.sort((a, b) => {
    const ai = a.key !== null && order.has(a.key) ? order.get(a.key)! : Number.MAX_SAFE_INTEGER;
    const bi = b.key !== null && order.has(b.key) ? order.get(b.key)! : Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });
}

/** Texte du message persistant au-dessus des boutons. */
export function wizardErrorSummary(issues: WizardIssue[]): string {
  const fields = new Set(issues.filter(issue => issue.key !== null).map(issue => issue.key));
  if (fields.size === 0) return issues.length > 1 ? `${issues.length} points à corriger avant de continuer.` : 'Un point à corriger avant de continuer.';
  return fields.size === 1 ? '1 champ à corriger' : `${fields.size} champs à corriger`;
}

/** Erreur renvoyée par le serveur à l’envoi : rattachement éventuel à un champ. */
export function serverErrorIssue(message: string, knownFields: { key: string; label: string }[]): WizardIssue {
  const direct = /^(?:Champ requis|Adresse e-mail invalide|Nombre invalide|Date invalide|Option invalide) : (.+)$/.exec(message);
  if (direct) {
    const field = knownFields.find(f => f.label === direct[1]);
    if (field) return { key: field.key, label: field.label, message };
  }
  const piece = /^Pièce requise : (.+)$/.exec(message);
  if (piece) return { key: null, message };
  const key = attachIssueToField(message, knownFields);
  return { key, label: key ? knownFields.find(f => f.key === key)?.label : undefined, message };
}

export function wizardFieldDomId(key: string) {
  return 'wizard-field-' + key.replace(/[^A-Za-z0-9_-]/g, '_');
}
export function wizardErrorDomId(key: string) {
  return 'wizard-error-' + key.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * Amène un champ dans la zone visible du conteneur défilant de la modale
 * (la modale elle-même défile, pas la fenêtre), puis lui donne le focus sans
 * laisser le navigateur défiler à sa façon (peu fiable sur Safari iOS).
 */
export function revealWizardField(target: HTMLElement, options: { focus?: boolean } = {}) {
  const container = target.closest<HTMLElement>('.modal');
  const focusable = target.matches('input,select,textarea,button,[tabindex]') ? target : target.querySelector<HTMLElement>('input,select,textarea,button,[tabindex]');
  if (options.focus !== false) (focusable ?? target).focus({ preventScroll: true });
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const behavior: ScrollBehavior = reduce ? 'auto' : 'smooth';
  if (!container) {
    target.scrollIntoView({ block: 'center', behavior });
    return;
  }
  const box = target.getBoundingClientRect();
  const bounds = container.getBoundingClientRect();
  const header = container.querySelector<HTMLElement>('.modal-heading');
  const footer = container.querySelector<HTMLElement>('.modal-footer');
  const topInset = (header && getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().height : 0) + 12;
  const bottomInset = (footer ? footer.getBoundingClientRect().height : 0) + 12;
  const visibleTop = bounds.top + topInset;
  const visibleBottom = bounds.bottom - bottomInset;
  let delta = 0;
  if (box.top < visibleTop) delta = box.top - visibleTop;
  else if (box.bottom > visibleBottom) delta = Math.min(box.bottom - visibleBottom, box.top - visibleTop);
  if (delta !== 0) container.scrollTo({ top: container.scrollTop + delta, behavior });
}
