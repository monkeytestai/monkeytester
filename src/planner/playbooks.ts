/**
 * Site-agnostic QA mutation playbooks.
 *
 * These heuristics are the same ones a human exploratory tester uses on any
 * web app: empty and malformed form submits, date-range boundaries, quantity
 * counters, empty-state primary actions, on-page sample codes, login email
 * case, Back/Forward, reload persistence, and search/filter Clear round-trips.
 * Every label, URL, and field comes from the crawl. Nothing is invented, and
 * deny-list actions (logout, credential changes, payment, checkout) stay out.
 */

import type { SiteMap, SiteMapForm, SiteMapFormInput, SiteMapPage, TestFlow, TestStep } from '../types.js';
import { looksLikeAuthUrl } from '../explorer/queue.js';
import { isUnsafeSignedInAction, isUnsafeSignedInControl, isUnsafeSignedInPath } from './signedInSafety.js';
import { isSearchBox } from './forms.js';
import { contactActionPath, isContactSubmit } from '../runner/sensitive.js';

export const PLAYBOOK_PREFIX = 'playbook-';

export type HintKind = 'promo' | 'sample-code' | 'quick-prompt' | 'demo-credential';

export interface OnPageHint {
  kind: HintKind;
  /** Visible token or chip label. Demo passwords are never stored here. */
  value: string;
  label?: string;
}

export interface PlaybookOptions {
  signedIn?: boolean;
  /** True when the run already has test/demo credentials. The planner never sees the secret. */
  credentialsAvailable?: boolean;
  depth?: string;
}

const DATE_START = /\b(start|from|depart(?:ure)?|check[- ]?in|begin|pickup|pick[- ]?up)\b/i;
const DATE_END = /\b(end|to|return|check[- ]?out|until|drop[- ]?off|dropoff)\b/i;
const QTY = /\b(qty|quantity|count|amount)\b/i;
const INCREMENT = /^(?:\+|＋|plus|increment|increase|add)$/i;
const DECREMENT = /^(?:-|−|–|minus|decrement|decrease|subtract)$/i;
const CLEAR = /\b(clear|reset|clear all|reset filters?|clear filters?|clear search)\b/i;
const SEARCH = /\b(search|filter|query|find)\b/i;
const NEXT_STEP = /\b(next|continue|proceed|step\s*\d+)\b/i;
const BACK_STEP = /\b(back|previous|prev|step back)\b/i;
const REMOVE = /\b(remove|delete|clear cart|empty)\b/i;
const CARTISH = /\b(cart|basket|bag|list|items?|todo)\b/i;
const CHATISH = /\b(chat|message|prompt|ask|assistant|send)\b/i;
const EMAIL_FIELD = /\b(e-?mail|username|user name|login)\b/i;
const WIZARD = /\b(step\s*\d+|wizard|checkout step|next step)\b/i;

export function isPlaybookFlowId(id: string): boolean {
  return id.startsWith(PLAYBOOK_PREFIX);
}

export function playbookFlowCap(depth?: string): number {
  const id = (depth || '').toLowerCase();
  if (id === 'deep') return 16;
  if (id === 'standard') return 12;
  return 0;
}

/**
 * Pull explicitly displayed sample codes, promo codes, and quick-prompt chips
 * out of visible page text or control labels. Demo passwords are not returned.
 */
export function extractOnPageHints(text: string, controlLabels: string[] = []): OnPageHint[] {
  const blob = `${text || ''}\n${controlLabels.join('\n')}`;
  const hints: OnPageHint[] = [];
  const seen = new Set<string>();
  const push = (kind: HintKind, value: string, label?: string) => {
    const token = value.trim();
    if (!token || token.length > 40) return;
    const key = `${kind}:${token.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    hints.push({ kind, value: token, ...(label ? { label } : {}) });
  };

  const codePatterns = [
    /\b(?:use|apply|enter|try)\s+(?:code|coupon|promo(?:\s*code)?|voucher)\s*[:\-]?\s*([A-Z0-9][A-Z0-9_-]{2,20})\b/gi,
    /\b(?:promo(?:tion)?|coupon|voucher|discount)\s*(?:code)?\s*[:\-]\s*([A-Z0-9][A-Z0-9_-]{2,20})\b/gi,
    /\b(?:sample|demo|test)\s+code\s*[:\-]?\s*([A-Z0-9][A-Z0-9_-]{2,20})\b/gi,
  ];
  for (const pattern of codePatterns) {
    for (const match of blob.matchAll(pattern)) {
      if (match[1] && !/^(code|promo|coupon|the|this|that)$/i.test(match[1])) {
        push('promo', match[1].toUpperCase());
      }
    }
  }

  for (const label of controlLabels) {
    const trimmed = label.replace(/\s+/g, ' ').trim();
    if (!trimmed || trimmed.length > 48) continue;
    if (/^(use|try|ask)\b/i.test(trimmed) || /\?$/.test(trimmed)) {
      push('quick-prompt', trimmed, trimmed);
    }
  }

  if (/\bdemo\s+(?:account|login|credentials?|user)\b/i.test(blob)) {
    const email = blob.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    if (email) push('demo-credential', email[0], 'demo account');
  }

  return hints.slice(0, 12);
}

export function isHighInteractionPage(page: SiteMapPage): boolean {
  if (page.authGated && looksLikeAuthUrl(page.url)) return false;
  const forms = page.forms ?? [];
  const inputs = pageInputs(page);
  const controls = page.controls ?? [];
  if (forms.some(form => !isSearchBox(page.url, form) && (form.fields.length > 0 || (form.inputs?.length ?? 0) > 0))) {
    return true;
  }
  if (inputs.length >= 2) return true;
  const labels = controlLabels(page);
  if (labels.some(label => INCREMENT.test(label) || DECREMENT.test(label) || QTY.test(label))) return true;
  if (labels.some(label => CLEAR.test(label) || SEARCH.test(label) || NEXT_STEP.test(label) || BACK_STEP.test(label))) {
    return true;
  }
  if (labels.some(label => CARTISH.test(label) || CHATISH.test(label) || REMOVE.test(label))) return true;
  if (labels.some(label => /\b(create|add|delete|edit|new|dashboard)\b/i.test(label))) return true;
  if (WIZARD.test(`${page.title} ${page.summary} ${page.url}`)) return true;
  if (/\b(dashboard|account|admin)\b/i.test(`${page.title} ${page.url}`)) return true;
  if (controls.filter(control => control.kind === 'button' && !control.disabled).length >= 2) return true;
  return false;
}

export function playbookPromptRules(): string {
  return [
    'When the budget allows, include site-agnostic QA mutations on crawled controls only:',
    'empty submit and malformed input (invalid email) on a crawled form;',
    'date-range boundary when paired start/end or departure/return dates are listed (equal dates, or end before start);',
    'quantity decrement to 0 and below 0 when increment/decrement or a quantity field is listed;',
    'empty-state primary action after removing listed items, unless that action is payment or checkout;',
    'exercise a visible sample or promo code the crawl text actually showed;',
    'click a visible quick-prompt chip on a chat or assistant page;',
    'after a multi-step Next/Continue, use Back and check the prior step;',
    'after creating state (message, item, record), reload and check the state is still there;',
    'after search or filter, click Clear/Reset and check results restore.',
    'Do not invent a control the crawl did not show. Do not violate the deny-list.',
  ].join(' ');
}

export function buildPlaybookFlows(siteMap: SiteMap, opts: PlaybookOptions = {}): TestFlow[] {
  const cap = playbookFlowCap(opts.depth);
  if (cap < 1) return [];
  const signedIn = opts.signedIn === true;
  const pages = siteMap.pages.filter(page => signedIn || (!page.authGated && !looksLikeAuthUrl(page.url)));
  const flows: TestFlow[] = [];
  const used = new Set<string>();

  const add = (flow: TestFlow | undefined) => {
    if (!flow || flows.length >= cap) return;
    if (used.has(flow.id)) return;
    if (flowIsDenied(flow, signedIn)) return;
    used.add(flow.id);
    flows.push(flow);
  };

  for (const page of pages) {
    add(emptySubmitFlow(page));
    add(malformedEmailFlow(page));
    add(reloadPersistFlow(page));
    add(dateRangeFlow(page));
    add(quantityFlow(page));
    add(hintCodeFlow(page));
    add(quickPromptFlow(page));
    add(searchClearFlow(page));
    add(wizardBackFlow(page));
    add(emptyStateFlow(page));
  }

  if (opts.credentialsAvailable && !signedIn) {
    const login = siteMap.pages.find(page => pageHasPassword(page) || looksLikeAuthUrl(page.url));
    if (login) add(loginCaseFlow(login));
  }

  return flows.slice(0, cap);
}

function emptySubmitFlow(page: SiteMapPage): TestFlow | undefined {
  const form = firstMutableForm(page);
  if (!form?.submitLabel) return undefined;
  return flow({
    id: `${PLAYBOOK_PREFIX}empty-submit-${slug(page.url)}`,
    name: `Empty submit on ${shortUrl(page.url)}`,
    description: 'Submit a crawled form with required fields left empty and expect validation, not a silent success.',
    kind: 'edge_case',
    startUrl: page.url,
    steps: [
      { action: `Leave the form fields empty` },
      { action: `Click "${form.submitLabel}"` },
    ],
    expectation: 'The form shows a validation message or stays on the same page.',
    outcomeCheck: { kind: 'validation_visible' },
    severityIfFails: 'major',
  });
}

function malformedEmailFlow(page: SiteMapPage): TestFlow | undefined {
  const email = pageInputs(page).find(input => isEmailInput(input));
  const form = firstMutableForm(page);
  if (!email || !form?.submitLabel) return undefined;
  const label = fieldLabel(email);
  if (!label) return undefined;
  const steps: TestStep[] = fillRequiredFields(page, { except: label });
  steps.push({ action: `Fill the "${label}" field`, value: 'not-an-email' });
  steps.push({ action: `Click "${form.submitLabel}"` });
  return flow({
    id: `${PLAYBOOK_PREFIX}invalid-email-${slug(page.url)}`,
    name: `Invalid email on ${shortUrl(page.url)}`,
    description: 'Fill required crawled fields, type a malformed email, and submit. A silent accept is a bug; a clear validation error is not.',
    kind: 'edge_case',
    startUrl: page.url,
    steps,
    expectation: 'The page rejects the malformed email with a validation message.',
    outcomeCheck: { kind: 'validation_visible' },
    severityIfFails: 'major',
  });
}

function dateRangeFlow(page: SiteMapPage): TestFlow | undefined {
  const inputs = pageInputs(page);
  const start = inputs.find(input => isDateInput(input) && DATE_START.test(fieldBlob(input)));
  const end = inputs.find(input => isDateInput(input) && DATE_END.test(fieldBlob(input)) && input !== start);
  if (!start || !end) return undefined;
  const startLabel = fieldLabel(start);
  const endLabel = fieldLabel(end);
  const submit = firstMutableForm(page)?.submitLabel;
  if (!startLabel || !endLabel) return undefined;
  const steps: TestStep[] = fillRequiredFields(page, { except: `${startLabel} ${endLabel}` });
  steps.push({ action: `Fill the "${startLabel}" field`, value: '2026-06-10' });
  steps.push({ action: `Fill the "${endLabel}" field`, value: '2026-06-10' });
  if (submit) steps.push({ action: `Click "${submit}"` });
  return flow({
    id: `${PLAYBOOK_PREFIX}date-range-${slug(page.url)}`,
    name: `Date-range boundary on ${shortUrl(page.url)}`,
    description: 'Set equal start and end dates on paired crawled date fields and submit.',
    kind: 'edge_case',
    startUrl: page.url,
    steps,
    expectation: 'Equal dates are rejected, or the total stays a positive numeric amount rather than 0 nights, $0, or NaN.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  });
}

function quantityFlow(page: SiteMapPage): TestFlow | undefined {
  const labels = controlLabels(page);
  const minus = labels.find(label => DECREMENT.test(label.trim()) || /\b(decrement|decrease|qty.?minus|quantity.?minus)\b/i.test(label));
  const qty = pageInputs(page).find(input => QTY.test(fieldBlob(input)) || (input.type || '') === 'number');
  if (!minus && !qty) return undefined;
  const steps: TestStep[] = [];
  if (minus) {
    steps.push({ action: `Click "${minus}"` });
    steps.push({ action: `Click "${minus}"` });
    steps.push({ action: `Click "${minus}"` });
  } else if (qty) {
    const label = fieldLabel(qty);
    if (!label) return undefined;
    steps.push({ action: `Fill the "${label}" field`, value: '0' });
    steps.push({ action: `Fill the "${label}" field`, value: '-1' });
  }
  return flow({
    id: `${PLAYBOOK_PREFIX}quantity-${slug(page.url)}`,
    name: `Quantity boundary on ${shortUrl(page.url)}`,
    description: 'Drive a crawled quantity or counter to 0 and below 0 to catch negative quantities or broken totals.',
    kind: 'edge_case',
    startUrl: page.url,
    steps,
    expectation: 'Quantity and totals stay non-negative and never become NaN or Infinity.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'critical',
  });
}

function hintCodeFlow(page: SiteMapPage): TestFlow | undefined {
  const hints = extractOnPageHints(`${page.title} ${page.summary}`, controlLabels(page))
    .filter(hint => hint.kind === 'promo' || hint.kind === 'sample-code');
  if (hints.length === 0) return undefined;
  const codeField = pageInputs(page).find(input => /\b(promo|coupon|voucher|discount|code)\b/i.test(fieldBlob(input)));
  if (!codeField) return undefined;
  const label = fieldLabel(codeField);
  if (!label) return undefined;
  const apply = controlLabels(page).find(item => /\b(apply|redeem|use code)\b/i.test(item));
  const steps: TestStep[] = [{ action: `Fill the "${label}" field`, value: hints[0].value }];
  if (apply) steps.push({ action: `Click "${apply}"` });
  return flow({
    id: `${PLAYBOOK_PREFIX}hint-code-${slug(page.url)}`,
    name: `Apply visible code on ${shortUrl(page.url)}`,
    description: 'Exercise a sample or promo code that the crawled page itself displayed.',
    kind: 'happy_path',
    startUrl: page.url,
    steps,
    expectation: 'The displayed code is accepted or rejected with a clear message. Totals stay numeric.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  });
}

function quickPromptFlow(page: SiteMapPage): TestFlow | undefined {
  const chip = extractOnPageHints(`${page.title} ${page.summary}`, controlLabels(page))
    .find(hint => hint.kind === 'quick-prompt');
  if (!chip) return undefined;
  return flow({
    id: `${PLAYBOOK_PREFIX}quick-prompt-${slug(page.url)}`,
    name: `Quick prompt on ${shortUrl(page.url)}`,
    description: 'Click a visible quick-prompt or sample chip the crawl listed.',
    kind: 'happy_path',
    startUrl: page.url,
    steps: [{ action: `Click "${chip.value}"` }],
    expectation: 'The prompt produces a visible response without a page error.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  });
}

function searchClearFlow(page: SiteMapPage): TestFlow | undefined {
  const search = pageInputs(page).find(input => SEARCH.test(fieldBlob(input)) || (input.type || '') === 'search')
    || ((page.forms ?? []).some(form => isSearchBox(page.url, form))
      ? pageInputs(page)[0]
      : undefined);
  const clear = controlLabels(page).find(label => CLEAR.test(label));
  if (!search || !clear) return undefined;
  const label = fieldLabel(search);
  if (!label) return undefined;
  return flow({
    id: `${PLAYBOOK_PREFIX}search-clear-${slug(page.url)}`,
    name: `Search then Clear on ${shortUrl(page.url)}`,
    description: 'Apply a crawled search or filter, then Clear/Reset, and expect the list to restore.',
    kind: 'edge_case',
    startUrl: page.url,
    steps: [
      { action: `Fill the "${label}" field`, value: 'zzzz-no-match-qa' },
      { action: 'Press Enter' },
      { action: `Click "${clear}"` },
    ],
    expectation: 'Clear restores the previous list instead of leaving the page empty or broken.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  });
}

function wizardBackFlow(page: SiteMapPage): TestFlow | undefined {
  const labels = controlLabels(page);
  const next = labels.find(label => NEXT_STEP.test(label) && !BACK_STEP.test(label));
  const back = labels.find(label => BACK_STEP.test(label));
  if (!next || !back) return undefined;
  if (!WIZARD.test(`${page.title} ${page.summary} ${labels.join(' ')}`) && !NEXT_STEP.test(next)) {
    return undefined;
  }
  const steps: TestStep[] = fillRequiredFields(page);
  steps.push({ action: `Click "${next}"` });
  steps.push({ action: `Click "${next}"` });
  steps.push({ action: `Click "${back}"` });
  return flow({
    id: `${PLAYBOOK_PREFIX}wizard-back-${slug(page.url)}`,
    name: `Multi-step Back on ${shortUrl(page.url)}`,
    description: 'Fill crawled wizard fields, advance through visible Continue steps, then click the wizard Back button.',
    kind: 'edge_case',
    startUrl: page.url,
    steps,
    expectation: 'The wizard Back button returns to the prior step without crashing or wiping entered data.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  });
}

function reloadPersistFlow(page: SiteMapPage): TestFlow | undefined {
  const labels = controlLabels(page);
  const send = labels.find(label => CHATISH.test(label) && /\b(send|submit|post|save|add)\b/i.test(label));
  const add = labels.find(label => /\b(add to (?:cart|bag|basket|list)|save|create|submit)\b/i.test(label));
  const chip = extractOnPageHints(`${page.title} ${page.summary}`, labels).find(hint => hint.kind === 'quick-prompt');
  const action = send || add;
  if (!action && !chip) return undefined;
  if (action && isUnsafeSignedInControl(action)) return undefined;
  const input = pageInputs(page).find(item => CHATISH.test(fieldBlob(item)) || (item.type || '') === 'text' || (item.type || '') === 'textarea');
  const steps: TestStep[] = [];
  if (input) {
    const label = fieldLabel(input);
    if (label) steps.push({ action: `Fill the "${label}" field`, value: 'monkeytester persistence probe' });
  }
  if (chip) steps.push({ action: `Click "${chip.value}"` });
  if (action) steps.push({ action: `Click "${action}"` });
  steps.push({ action: 'Wait for the response' });
  steps.push({ action: 'Reload the page' });
  return flow({
    id: `${PLAYBOOK_PREFIX}reload-${slug(page.url)}`,
    name: `Reload persistence on ${shortUrl(page.url)}`,
    description: 'Create user state on a crawled stateful page, reload, and check the state did not silently vanish.',
    kind: 'happy_path',
    startUrl: page.url,
    steps,
    expectation: 'After reload, the created state is still present or the page reports a clear error.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  });
}

function emptyStateFlow(page: SiteMapPage): TestFlow | undefined {
  if (pageHasPaymentFields(page)) return undefined;
  const labels = controlLabels(page);
  const remove = labels.find(label => REMOVE.test(label) && !isUnsafeSignedInControl(label));
  const primary = labels.find(label =>
    /\b(checkout|continue|submit|place order|buy|confirm|save|order)\b/i.test(label)
    && !/\b(pay now|submit payment|add card)\b/i.test(label),
  );
  if (!remove || !primary) return undefined;
  return flow({
    id: `${PLAYBOOK_PREFIX}empty-state-${slug(page.url)}`,
    name: `Empty-state action on ${shortUrl(page.url)}`,
    description: 'Remove listed items, then try the primary action when the page has no payment card fields.',
    kind: 'edge_case',
    startUrl: page.url,
    steps: [
      { action: `Click "${remove}"` },
      { action: `Click "${remove}"` },
      { action: `Click "${remove}"` },
      { action: `Click "${primary}"` },
    ],
    expectation: 'The empty state is handled with a clear message rather than a crash, 5xx, or accepted empty order.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  });
}

function loginCaseFlow(page: SiteMapPage): TestFlow | undefined {
  const email = pageInputs(page).find(input => isEmailInput(input) || EMAIL_FIELD.test(fieldBlob(input)));
  if (!email) return undefined;
  return flow({
    id: `${PLAYBOOK_PREFIX}login-case-${slug(page.url)}`,
    name: 'Login email case-insensitivity',
    description: 'When test credentials are available, also sign in with the same email uppercased. The engine types the secret; the plan does not store it.',
    kind: 'edge_case',
    startUrl: page.url,
    steps: [
      { action: 'Sign in with the provided test email uppercased' },
    ],
    expectation: 'Uppercased email signs in the same account when the original credentials work.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  });
}

function flow(input: TestFlow): TestFlow {
  return input;
}

function flowIsDenied(flow: TestFlow, signedIn: boolean): boolean {
  if (isUnsafeSignedInPath(flow.startUrl)) return true;
  const blob = [flow.name, flow.description, ...flow.steps.map(step => step.action)].join('\n');
  if (/\b(log[\s-]*out|sign[\s-]*out|pay now|change password|delete account)\b/i.test(blob)) {
    return true;
  }
  if (!flow.id.includes('empty-state') && /\b(checkout|place order)\b/i.test(blob)) return true;
  if (signedIn && isUnsafeSignedInAction(blob) && !flow.id.includes('empty-state')) return true;
  return false;
}

function fillRequiredFields(page: SiteMapPage, opts: { except?: string } = {}): TestStep[] {
  const skip = (opts.except || '').toLowerCase();
  const steps: TestStep[] = [];
  for (const input of pageInputs(page)) {
    const label = fieldLabel(input);
    if (!label || skip.includes(label.toLowerCase())) continue;
    if ((input.type || '').toLowerCase() === 'password') continue;
    if (isEmailInput(input) || isDateInput(input)) continue;
    if (/\b(promo|coupon|code)\b/i.test(fieldBlob(input))) continue;
    steps.push({ action: `Fill the "${label}" field`, value: sampleValue(input) });
  }
  return steps.slice(0, 4);
}

function sampleValue(input: SiteMapFormInput): string {
  const type = (input.type || '').toLowerCase();
  if (type === 'number' || QTY.test(fieldBlob(input))) return '1';
  if (type === 'tel') return '5550100';
  return 'QA sample';
}

function pageHasPaymentFields(page: SiteMapPage): boolean {
  return pageInputs(page).some(input => /\b(card|cvv|cvc|expiry|payment)\b/i.test(fieldBlob(input)));
}

function firstMutableForm(page: SiteMapPage): SiteMapForm | undefined {
  return (page.forms ?? []).find(form => !isSearchBox(page.url, form) && Boolean(form.submitLabel));
}

function pageLooksLikeContact(page: SiteMapPage): boolean {
  if (contactActionPath(page.url)) return true;
  return (page.forms ?? []).some(form => isContactSubmit({
    actionUrl: form.action,
    pageUrl: page.url,
    button: form.submitLabel,
    fields: form.fields.join(' '),
    method: form.method,
    inForm: true,
  }));
}

function pageInputs(page: SiteMapPage): SiteMapFormInput[] {
  if (page.inputs?.length) return page.inputs;
  return (page.forms ?? []).flatMap(form => form.inputs ?? []);
}

function controlLabels(page: SiteMapPage): string[] {
  const fromControls = (page.controls ?? []).filter(control => !control.disabled).map(control => control.label);
  const fromInteractive = (page.interactive ?? []).map(item => item.label);
  return [...fromControls, ...fromInteractive].map(label => label.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function fieldBlob(input: SiteMapFormInput): string {
  return [input.name, input.id, input.label, input.placeholder, input.type, input.preceding, input.heading]
    .filter(Boolean)
    .join(' ');
}

function fieldLabel(input: SiteMapFormInput): string {
  return (input.label || input.placeholder || input.name || input.id || '').trim();
}

function isEmailInput(input: SiteMapFormInput): boolean {
  return (input.type || '').toLowerCase() === 'email' || EMAIL_FIELD.test(fieldBlob(input));
}

function isDateInput(input: SiteMapFormInput): boolean {
  const type = (input.type || '').toLowerCase();
  return type === 'date' || type === 'datetime-local' || /\bdate\b/i.test(fieldBlob(input));
}

function pageHasPassword(page: SiteMapPage): boolean {
  return pageInputs(page).some(input => (input.type || '').toLowerCase() === 'password');
}

function slug(url: string): string {
  try {
    const path = new URL(url).pathname.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
    return (path || 'home').slice(0, 40);
  } catch {
    return 'page';
  }
}

function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname || '/';
  } catch {
    return url;
  }
}
