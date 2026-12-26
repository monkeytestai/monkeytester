/**
 * Evidence-grounded advisory QA suggestions.
 *
 * Deterministic heuristics always run. An optional single LLM pass may
 * refine the list. Invalid JSON, a timeout, or a missing model falls back
 * to the deterministic list. Suggestions never become bugs.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { LLM } from '../llm/index.js';
import type { BugReport, FlowResult, RunResult, SiteMap, SiteMapFormInput, SiteMapPage, Suggestion } from '../types.js';
import { detectDomains } from './domains.js';
import { applicationContextBlock } from '../context.js';
import { looksLikeAuthUrl } from '../explorer/queue.js';
import { isPublicAuthScreen } from '../explorer/screens.js';
import { resolvePersona, resolvePersonaSelection } from './registry.js';
import type {
  DomainOverride,
  PersonaId,
  QaSuggestion,
  QaSuggestionCategory,
  QaSuggestionPriority,
  QaSuggestionSource,
} from './types.js';
import {
  MAX_QA_SUGGESTIONS,
  QA_SUGGESTION_CATEGORIES,
  QA_SUGGESTION_PRIORITIES,
} from './types.js';

const SECRET_VALUE = /\b(?:password|passwd|pwd|token|secret|otp|api[_-]?key)\s*[:=]\s*\S+/i;
const BEARER_VALUE = /\bBearer\s+[A-Za-z0-9._\-+=\/]+/i;
const SK_VALUE = /\bsk-[A-Za-z0-9]{8,}\b/i;
const ICON_ONLY = /^(?:[☰⋮⋯×✕✖+＋\-−–<>‹›«»★☆♥♡⚙🔍🔎🏠📁📂✏️📝✔✓✖.…]{1,4})$/;
const SHORT_ALNUM = /^[A-Za-z0-9]{1,3}$/;
const OAUTH_CONTINUE = /\bcontinue with (?:google|github|apple|microsoft|facebook|sso|email)\b/gi;
const WIZARD_EVIDENCE = /\b(?:step\s*1\s*of|step\s*[2-9]\b|next step|progress stepper)\b/i;
const IDENTITY_FIELD = /email|username|user(?:name)?|password/i;
const DESTRUCTIVE = /\b(delete|remove|destroy|discard|reset|clear all|unsubscribe)\b/i;
const EMPTY_STATE = /\b(no (?:results|items|records|data|matches)|nothing (?:here|found)|empty|0 items|no products)\b/i;
const SEARCHY = /\b(search|filter|query)\b/i;
const QTY_FIELD = /\b(qty|quantity)\b/i;
const PLUS_CONTROL = /^(?:\+|＋|plus|increment|increase)$/i;
const MINUS_CONTROL = /^(?:-|−|–|minus|decrement|decrease)$/i;

export interface SuggestionRunInput {
  run: RunResult;
  siteMap?: SiteMap;
  persona?: PersonaId | string;
  domain?: DomainOverride | string;
  llm?: LLM;
  timeoutMs?: number;
  /** Optional application charter. Additive. */
  context?: string;
}

export interface SuggestionSynthesis {
  suggestions: QaSuggestion[];
  source: QaSuggestionSource;
}

interface ObservedPage {
  url: string;
  title: string;
  summary: string;
  text: string;
  forms: SiteMapPage['forms'];
  inputs: SiteMapFormInput[];
  controls: NonNullable<SiteMapPage['controls']>;
}

const LooseLlmSchema = z.unknown();

export function suggestionId(parts: { pageUrl: string; title: string; category: string }): string {
  return createHash('sha1')
    .update(`${normaliseUrl(parts.pageUrl)}|${parts.category}|${parts.title.toLowerCase()}`)
    .digest('hex')
    .slice(0, 12);
}

export function normaliseUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    parsed.search = '';
    return `${parsed.origin}${parsed.pathname}`.replace(/\/$/, '') || parsed.origin;
  } catch {
    return url.replace(/[?#].*$/, '').replace(/\/$/, '');
  }
}

function tokens(text: string): Set<string> {
  return new Set(
    text.toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .split(/[^a-z0-9]+/)
      .filter(token => token.length >= 4),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const token of a) if (b.has(token)) n++;
  return n;
}

export function suggestionRestatesBug(suggestion: Pick<QaSuggestion, 'pageUrl' | 'title' | 'evidence' | 'recommendation'>, bug: BugReport): boolean {
  const suggestionUrl = normaliseUrl(suggestion.pageUrl);
  const bugUrl = normaliseUrl(bug.page_url || bug.evidence.networkFailures?.[0]?.url || '');
  const sameRoute = Boolean(bugUrl) && (suggestionUrl === bugUrl || suggestionUrl.endsWith(bugUrl) || bugUrl.endsWith(suggestionUrl));
  const suggestionTokens = tokens(`${suggestion.title} ${suggestion.evidence} ${suggestion.recommendation}`);
  const bugTokens = tokens(`${bug.title} ${bug.observed} ${bug.expected} ${bug.element?.selector || ''}`);
  const shared = overlap(suggestionTokens, bugTokens);
  if (sameRoute && shared >= 2) return true;
  if (shared >= 4) return true;
  const bugTitle = bug.title.toLowerCase();
  const suggestionTitle = suggestion.title.toLowerCase();
  if (bugTitle && suggestionTitle && (bugTitle.includes(suggestionTitle) || suggestionTitle.includes(bugTitle))) return true;
  return false;
}

export function hasConcreteEvidence(suggestion: Pick<QaSuggestion, 'pageUrl' | 'evidence'>): boolean {
  const url = suggestion.pageUrl.trim();
  const evidence = suggestion.evidence.trim();
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (evidence.length < 16) return false;
  if (/^(consider|ensure|improve|review|check)\b/i.test(evidence)) return false;
  return true;
}

export function redactSecrets(text: string): string {
  return text
    .replace(new RegExp(SECRET_VALUE.source, 'gi'), match => `${match.split(/[:=]/)[0]}=[redacted]`)
    .replace(new RegExp(BEARER_VALUE.source, 'gi'), 'Bearer [redacted]')
    .replace(new RegExp(SK_VALUE.source, 'gi'), '[redacted]');
}

function redact(text: string): string {
  return redactSecrets(text);
}

export function isIconOnlyLabel(label: string): boolean {
  const value = label.trim();
  if (!value) return true;
  if (SHORT_ALNUM.test(value)) return false;
  return ICON_ONLY.test(value) || /^[^A-Za-z0-9]+$/.test(value);
}

function identityInputs(page: ObservedPage): SiteMapFormInput[] {
  return page.inputs.filter(input => IDENTITY_FIELD.test(`${input.type || ''} ${input.name || ''} ${input.label || ''}`));
}

function missingAutocomplete(input: SiteMapFormInput): boolean {
  return !(input.autocomplete || '').trim();
}

function dedupeByKey<T>(items: T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Real captured document title, or undefined.
 * A URL path segment such as "1" from `/product/1` is not a document title.
 */
export function capturedDocumentTitle(url: string, title?: string, documentTitle?: string): string | undefined {
  const candidates = [documentTitle, title].map(value => (value || '').trim()).filter(Boolean);
  for (const value of candidates) {
    if (isPathSlugTitle(url, value)) continue;
    return value;
  }
  return undefined;
}

export function isPathSlugTitle(url: string, title: string): boolean {
  const value = title.trim();
  if (!value) return true;
  let path = '';
  try {
    path = new URL(url).pathname || '/';
  } catch {
    path = url;
  }
  const last = path.split('/').filter(Boolean).pop() || '';
  const slug = last.replace(/[-_]+/g, ' ').trim();
  if (last && value.toLowerCase() === last.toLowerCase()) return true;
  if (slug && value.toLowerCase() === slug.toLowerCase()) return true;
  if (value === path || value === url) return true;
  return false;
}

function observedPages(run: RunResult, siteMap?: SiteMap): ObservedPage[] {
  const byUrl = new Map<string, ObservedPage>();
  for (const page of siteMap?.pages ?? []) {
    const documentTitle = capturedDocumentTitle(page.url, page.title, page.documentTitle);
    byUrl.set(normaliseUrl(page.url), {
      url: page.url,
      title: documentTitle || '',
      summary: page.summary,
      text: [documentTitle || '', page.summary, ...(page.headings ?? []), ...(page.controls ?? []).map(c => c.label), ...(page.forms ?? []).flatMap(f => f.fields)].join(' '),
      forms: page.forms,
      inputs: [...(page.inputs ?? []), ...(page.forms ?? []).flatMap(form => form.inputs ?? [])],
      controls: page.controls ?? [],
    });
  }
  for (const flow of run.flows) {
    const key = normaliseUrl(flow.startUrl);
    if (!byUrl.has(key)) {
      byUrl.set(key, {
        url: flow.startUrl,
        title: '',
        summary: flow.description,
        text: [flow.name, flow.description, ...flow.steps.map(step => `${step.action} ${step.observation}`)].join(' '),
        forms: [],
        inputs: [],
        controls: [],
      });
    } else {
      const page = byUrl.get(key)!;
      page.text += ` ${flow.steps.map(step => `${step.action} ${step.observation}`).join(' ')}`;
    }
  }
  if (byUrl.size === 0 && run.startUrl) {
    byUrl.set(normaliseUrl(run.startUrl), {
      url: run.startUrl,
      title: '',
      summary: run.outcome_detail || '',
      text: run.outcome_detail || run.startUrl,
      forms: [],
      inputs: [],
      controls: [],
    });
  }
  return [...byUrl.values()];
}

function visitedUrls(run: RunResult, siteMap?: SiteMap): Set<string> {
  const urls = new Set<string>();
  urls.add(normaliseUrl(run.startUrl));
  for (const page of siteMap?.pages ?? []) urls.add(normaliseUrl(page.url));
  for (const flow of run.flows) {
    urls.add(normaliseUrl(flow.startUrl));
    for (const step of flow.steps) {
      for (const failure of step.networkFailures ?? []) urls.add(normaliseUrl(failure.url));
    }
  }
  return urls;
}

function styleNotes(run: RunResult): Suggestion[] {
  const out: Suggestion[] = [...(run.suggestions ?? [])];
  for (const flow of run.flows) {
    out.push(...(flow.suggestions ?? []));
    for (const step of flow.steps) out.push(...(step.suggestions ?? []));
  }
  return out;
}

function makeSuggestion(partial: Omit<QaSuggestion, 'id'>): QaSuggestion {
  return {
    ...partial,
    id: suggestionId(partial),
    evidence: sanitizeEvidence(redact(partial.evidence)).slice(0, 400),
    recommendation: redact(partial.recommendation).slice(0, 400),
    whyItMatters: redact(partial.whyItMatters).slice(0, 280),
    title: redact(partial.title).slice(0, 120),
    ...(partial.ruleId ? { ruleId: partial.ruleId } : {}),
  };
}

function inputLabel(input: SiteMapFormInput): string {
  return (input.label || input.name || input.placeholder || input.id || input.type || 'field').trim();
}

function inputHasAccessibleName(input: SiteMapFormInput): boolean {
  return Boolean((input.label || '').trim() || (input.preceding || '').trim());
}

function inputLooksLikeQuantity(input: SiteMapFormInput): boolean {
  const type = (input.type || '').toLowerCase();
  const blob = `${input.name || ''} ${input.label || ''} ${input.id || ''} ${input.placeholder || ''}`;
  return type === 'number' || QTY_FIELD.test(blob);
}

/**
 * True only when the crawl recorded a real quantity or stepper control.
 * Bare hyphens in body copy, product slugs, or "sign-in" do not count.
 */
export function hasQuantityControl(page: Pick<ObservedPage, 'inputs' | 'controls' | 'forms'>): boolean {
  if (page.inputs.some(inputLooksLikeQuantity)) return true;
  for (const form of page.forms ?? []) {
    if ((form.inputs ?? []).some(inputLooksLikeQuantity)) return true;
    if ((form.fields ?? []).some(field => QTY_FIELD.test(field))) return true;
  }
  const labels = page.controls.map(control => (control.label || '').trim());
  const hasPlus = labels.some(label => PLUS_CONTROL.test(label));
  const hasMinus = labels.some(label => MINUS_CONTROL.test(label));
  return hasPlus && hasMinus;
}

function themeKey(item: QaSuggestion): string {
  if (item.ruleId) return item.ruleId;
  return item.title
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/"[^"]*"/g, ' ')
    .replace(/\bon\s+[a-z0-9/_-]+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Deterministic suggestions from observed crawl and run telemetry.
 * Emits a note only when the run actually saw the supporting evidence.
 */
export function deterministicSuggestions(input: SuggestionRunInput): QaSuggestion[] {
  const { run, siteMap } = input;
  const domains = detectDomains(siteMap ?? emptySite(run), (input.domain as DomainOverride) || 'auto', input.context);
  const domain = domains[0] || 'general';
  const pages = observedPages(run, siteMap);
  const notes = styleNotes(run);
  const out: QaSuggestion[] = [];

  for (const page of pages) {
    for (const form of page.forms ?? []) {
      const inputs = form.inputs ?? [];
      const unlabeled = inputs.filter(item => !inputHasAccessibleName(item) && !(item.placeholder || '').trim());
      if (unlabeled.length > 0) {
        const names = unlabeled.slice(0, 3).map(inputLabel).join(', ');
        out.push(makeSuggestion({
          title: 'Form fields lack accessible names',
          category: 'accessibility',
          priority: 'high',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} recorded form ${form.action || '(no action)'} with unlabeled fields: ${names}.`,
          recommendation: 'Give each field a visible label or aria-label that matches the control a keyboard user tabs to.',
          whyItMatters: 'Unlabelled fields block screen-reader users and make validation errors hard to attach to the right input.',
          ruleId: 'form-unlabeled-fields',
        }));
      }
      const missingIdentity = identityInputs({ ...page, inputs }).filter(missingAutocomplete);
      if (missingIdentity.length > 0) {
        const names = missingIdentity.slice(0, 3).map(inputLabel).join(', ');
        out.push(makeSuggestion({
          title: 'Login or identity fields are missing autocomplete',
          category: 'ux-clarity',
          priority: 'medium',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} recorded identity inputs without an autocomplete attribute: ${names}.`,
          recommendation: 'Set autocomplete="username" or autocomplete="email" on the identity field the crawl recorded.',
          whyItMatters: 'Password managers and mobile keyboards skip fields without autocomplete, which raises drop-off on sign-in.',
          ruleId: 'missing-autocomplete',
        }));
      }
      if ((form.method || 'get').toLowerCase() === 'post' && inputs.length > 0) {
        const observedSubmit = run.flows.some(flow =>
          flow.steps.some(step => /empty|invalid|required|validation/i.test(`${step.action} ${step.observation}`)),
        );
        if (observedSubmit || inputs.some(item => /required/i.test(`${item.label || ''} ${item.name || ''}`))) {
          out.push(makeSuggestion({
            title: 'POST form needs an inline error path',
            category: 'error-handling',
            priority: 'medium',
            domain,
            pageUrl: page.url,
            evidence: `Crawl of ${page.url} recorded POST ${form.action || form.submitLabel || 'form'} with fields [${(form.fields || []).slice(0, 6).join(', ')}].`,
            recommendation: 'Show an inline error next to the invalid field after empty or malformed submit, and keep the typed values.',
            whyItMatters: 'A silent or page-level-only failure leaves the visitor guessing which field to fix.',
            ruleId: 'post-form-inline-error',
          }));
        }
      }
    }

    for (const input of page.inputs) {
      if (!inputHasAccessibleName(input) && !(input.placeholder || '').trim() && input.type !== 'hidden') {
        out.push(makeSuggestion({
          title: 'Input has no accessible name',
          category: 'accessibility',
          priority: 'high',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} listed input type=${input.type || 'text'} name=${input.name || '(none)'} with no label, aria-label, or preceding text.`,
          recommendation: 'Associate a label with this input, or set aria-label to the visible purpose of the field.',
          whyItMatters: 'Placeholder-only or nameless inputs disappear for assistive tech and fail WCAG name requirements.',
          ruleId: 'input-unlabeled',
        }));
      }
    }

    for (const control of page.controls) {
      const label = (control.label || '').trim();
      if (isIconOnlyLabel(label)) {
        out.push(makeSuggestion({
          title: 'Icon-only control has no accessible name',
          category: 'accessibility',
          priority: 'high',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} recorded a ${control.kind} whose visible label is "${label || '(empty)'}".`,
          recommendation: 'Give the icon button an aria-label or visible text that names the action.',
          whyItMatters: 'Icon-only controls are invisible to screen readers and ambiguous on mobile.',
          ruleId: 'icon-only-control',
        }));
      }
      if (DESTRUCTIVE.test(label) && !/confirm|cancel|are you sure/i.test(page.text)) {
        out.push(makeSuggestion({
          title: 'Destructive control has no observed confirm step',
          category: 'state-resilience',
          priority: 'high',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} listed "${label}" and the page text did not show a confirm, cancel, or "are you sure" guard.`,
          recommendation: 'Require an explicit confirm step, and keep the destructive action reversible when the product allows it.',
          whyItMatters: 'A single click that deletes or clears state is a common source of irreversible user error.',
          ruleId: 'destructive-no-confirm',
        }));
      }
    }

    if (EMPTY_STATE.test(page.text) && !/\b(try|create|add|clear|reset|browse|get started)\b/i.test(page.text)) {
      out.push(makeSuggestion({
        title: 'Empty state has no next-step guidance',
        category: 'ux-clarity',
        priority: 'medium',
        domain,
        pageUrl: page.url,
        evidence: `Observed empty-state copy on ${page.url}: "${truncateMatch(page.text, EMPTY_STATE)}".`,
        recommendation: 'Pair the empty state with one primary action or a sentence that tells the visitor how to populate the view.',
        whyItMatters: 'An empty list with no next step looks like a failed load and stalls conversion.',
        ruleId: 'empty-state-guidance',
      }));
    }

    if (SEARCHY.test(page.text) && EMPTY_STATE.test(page.text) && !/\b(clear|reset|try another|no results for)\b/i.test(page.text)) {
      out.push(makeSuggestion({
        title: 'Search or filter empty result lacks a recovery action',
        category: 'error-handling',
        priority: 'medium',
        domain,
        pageUrl: page.url,
        evidence: `Page ${page.url} showed search/filter language together with empty-result copy and no Clear, Reset, or retry hint.`,
        recommendation: 'When a query returns nothing, say so and offer Clear or a suggested alternative.',
        whyItMatters: 'A blank result with no recovery path looks like a broken search.',
        ruleId: 'search-empty-recovery',
      }));
    }

    if (hasQuantityControl(page) && !/\b(min|max|only \d+ left|out of stock)\b/i.test(page.text)) {
      out.push(makeSuggestion({
        title: 'Quantity control has no observed min/max guardrail',
        category: 'state-resilience',
        priority: 'medium',
        domain: domains.includes('ecommerce') ? 'ecommerce' : domain,
        pageUrl: page.url,
        evidence: `Crawl of ${page.url} recorded a quantity field or paired increment/decrement controls and no min, max, or stock guard in the observed text.`,
        recommendation: 'Clamp quantity at 0 or 1, disable decrement at the floor, and say when stock is exhausted. Do not submit checkout.',
        whyItMatters: 'Unbounded quantity is a classic cart bug and a pricing surprise.',
        ruleId: 'quantity-guardrail',
      }));
    }

    const wizardText = page.text.replace(OAUTH_CONTINUE, ' ');
    if (WIZARD_EVIDENCE.test(wizardText) && domains.includes('forms-onboarding') && !/\b(back|previous)\b/i.test(wizardText)) {
      out.push(makeSuggestion({
        title: 'Multi-step form has no observed Back control',
        category: 'state-resilience',
        priority: 'medium',
        domain: 'forms-onboarding',
        pageUrl: page.url,
        evidence: `Crawl of ${page.url} showed multi-step wizard language and no Back or Previous control in the observed labels.`,
        recommendation: 'Expose Back on each step after the first, and keep entered values when the visitor returns.',
        whyItMatters: 'A wizard that cannot go back forces a full restart after a typo.',
        ruleId: 'wizard-missing-back',
      }));
    }
  }

  for (const note of notes) {
    if (note.kind === 'viewport') {
      out.push(makeSuggestion({
        title: 'Page is missing a viewport meta tag',
        category: 'accessibility',
        priority: 'medium',
        domain,
        pageUrl: note.pageUrl,
        evidence: note.detail,
        recommendation: 'Add a viewport meta tag so phones do not render a desktop layout.',
        whyItMatters: 'Without a viewport, tap targets shrink and horizontal overflow hides primary actions.',
        ruleId: 'missing-viewport',
      }));
    }
    if (note.kind === 'overflow') {
      out.push(makeSuggestion({
        title: 'Mobile layout overflows horizontally',
        category: 'accessibility',
        priority: 'medium',
        domain,
        pageUrl: note.pageUrl,
        evidence: note.detail,
        recommendation: 'Fix the overflowing container so the page fits a 375px viewport without sideways scroll.',
        whyItMatters: 'Horizontal overflow hides controls and fails mobile ergonomics.',
        ruleId: 'mobile-overflow',
      }));
    }
  }

  const consoleHits = run.flows.flatMap(flow =>
    flow.steps.flatMap(step => (step.consoleErrors ?? []).map(error => ({ url: flow.startUrl, error, flow }))),
  ).filter(hit => !isExpectedAuthConsole(hit.error.message, hit.flow, run, hit.url));
  for (const hit of consoleHits.slice(0, 3)) {
    if (SECRET_VALUE.test(hit.error.message) || BEARER_VALUE.test(hit.error.message) || SK_VALUE.test(hit.error.message)) continue;
    out.push(makeSuggestion({
      title: 'Page logged a console error during the run',
      category: 'testability',
      priority: 'low',
      domain,
      pageUrl: hit.url,
      evidence: `Console ${hit.error.level} on ${hit.url}: ${hit.error.message.slice(0, 180)}`,
      recommendation: 'Reproduce the console error on this route and decide whether it is a first-party defect or third-party noise.',
      whyItMatters: 'Console errors often precede a silent UI failure that a happy-path script never asserts.',
      ruleId: 'console-error',
    }));
  }

  const slowOrFailed = run.flows.flatMap(flow =>
    flow.steps.flatMap(step => (step.networkFailures ?? []).map(failure => ({ url: flow.startUrl, failure, flow }))),
  ).filter(hit => !isExpectedAuthNetwork(hit.failure.status, hit.flow, run, hit.failure.url));
  for (const hit of slowOrFailed.slice(0, 2)) {
    out.push(makeSuggestion({
      title: 'A same-run network request failed',
      category: 'state-resilience',
      priority: 'medium',
      domain,
      pageUrl: hit.url,
      evidence: `${hit.failure.method} ${hit.failure.url} ${hit.failure.status ?? ''} ${hit.failure.failureText ?? ''}`.trim(),
      recommendation: 'Handle the failed request in the UI with a retry or an error state instead of a silent stall.',
      whyItMatters: 'A failed XHR with no feedback looks like a frozen page.',
      ruleId: 'network-request-failed',
    }));
  }

  const authWall = observedAuthWallPage(siteMap, run);
  if (authWall) {
    out.push(makeSuggestion({
      title: 'Auth wall was observed; confirm session expiry is explained',
      category: 'security-hygiene',
      priority: 'medium',
      domain: domains.includes('saas-app') ? 'saas-app' : domain,
      pageUrl: authWall.url,
      evidence: `Crawl observed an auth wall at ${authWall.url}${authWall.detail ? `: ${authWall.detail}` : ''}.`,
      recommendation: 'When a session expires, send the visitor to sign-in with a clear reason and return them to the original path. Never log credentials.',
      whyItMatters: 'A silent bounce to login looks like data loss and hides session bugs.',
      ruleId: 'auth-session-expiry',
    }));
  }

  const persona = resolvePersona(input.persona);
  if (persona.id === 'security-hygiene') {
    for (const page of pages) {
      const passwordInput = page.inputs.find(item => /password/i.test(`${item.type || ''} ${item.name || ''} ${item.label || ''}`));
      if (passwordInput) {
        out.push(makeSuggestion({
          title: 'Password field was observed on a crawled page',
          category: 'security-hygiene',
          priority: 'medium',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} listed a password-type field named ${passwordInput.name || passwordInput.label || 'password'}. Values were not recorded.`,
          recommendation: 'Confirm the password field uses type=password, autocomplete=current-password or new-password, and is never echoed in the URL or page text.',
          whyItMatters: 'Password fields that leak into query strings or logs are a common client-side exposure.',
          ruleId: 'password-field-hygiene',
        }));
      }
    }
  }

  return selectDiverse(filterSuggestions(out, run, siteMap, input.context), persona.preferredCategories);
}

export function filterSuggestions(
  suggestions: QaSuggestion[],
  run: RunResult,
  siteMap?: SiteMap,
  context?: string,
): QaSuggestion[] {
  const visited = visitedUrls(run, siteMap);
  const seen = new Set<string>();
  const kept: QaSuggestion[] = [];
  for (const item of suggestions) {
    const resolved = { ...item, pageUrl: resolvePageUrl(item.pageUrl, run.startUrl) };
    if (!hasConcreteEvidence(resolved)) continue;
    if (!visited.has(normaliseUrl(resolved.pageUrl)) && ![...visited].some(url => normaliseUrl(resolved.pageUrl).startsWith(url) || url.startsWith(normaliseUrl(resolved.pageUrl)))) {
      continue;
    }
    if (run.bugs.some(bug => suggestionRestatesBug(resolved, bug))) continue;
    if (inventsUngroundedTitleClaim(resolved, siteMap)) continue;
    if (isExpectedAuthNoiseSuggestion(resolved, run)) continue;
    if (isFalseAuthWallSuggestion(resolved, siteMap, run)) continue;
    if (isEngineInternalMissSuggestion(resolved, run, siteMap)) continue;
    if (contradictsCharterScope(resolved, context)) continue;
    const key = `${themeKey(resolved)}|${normaliseUrl(resolved.pageUrl)}`;
    if (seen.has(key)) continue;
    if (resolved.category === 'accessibility' && /has no accessible name/i.test(resolved.title)
      && kept.some(prev => normaliseUrl(prev.pageUrl) === normaliseUrl(resolved.pageUrl) && /lack accessible names/i.test(prev.title))) {
      continue;
    }
    seen.add(key);
    kept.push(resolved);
  }
  return collapseThemes(kept);
}

export function collapseThemes(suggestions: QaSuggestion[]): QaSuggestion[] {
  const groups = new Map<string, QaSuggestion[]>();
  for (const item of suggestions) {
    const key = themeKey(item);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const collapsed: QaSuggestion[] = [];
  for (const group of groups.values()) {
    const ranked = [...group].sort((a, b) => b.evidence.length - a.evidence.length);
    const best = ranked[0];
    const extra = ranked.length - 1;
    collapsed.push(extra > 0
      ? { ...best, evidence: `${best.evidence} (also seen on ${extra} other page${extra === 1 ? '' : 's'})`.slice(0, 400) }
      : best);
  }
  return collapsed;
}

const PRIORITY_RANK: Record<QaSuggestionPriority, number> = { high: 0, medium: 1, low: 2 };

export function rankAndCap(
  suggestions: QaSuggestion[],
  preferred: readonly QaSuggestionCategory[] = [],
): QaSuggestion[] {
  return selectDiverse(suggestions, preferred);
}

export function selectDiverse(
  suggestions: QaSuggestion[],
  preferred: readonly QaSuggestionCategory[] = [],
): QaSuggestion[] {
  const pref = new Map(preferred.map((category, index) => [category, index]));
  const ranked = [...suggestions].sort((a, b) => {
    const priority = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (priority !== 0) return priority;
    const category = (pref.get(a.category) ?? 99) - (pref.get(b.category) ?? 99);
    if (category !== 0) return category;
    return b.evidence.length - a.evidence.length;
  });
  const picked: QaSuggestion[] = [];
  const usedCategories = new Set<string>();
  for (const item of ranked) {
    if (picked.length >= MAX_QA_SUGGESTIONS) break;
    if (usedCategories.has(item.category)) continue;
    picked.push(item);
    usedCategories.add(item.category);
  }
  for (const item of ranked) {
    if (picked.length >= MAX_QA_SUGGESTIONS) break;
    if (picked.includes(item)) continue;
    picked.push(item);
  }
  return picked;
}

export function unwrapLlmPayload(raw: unknown): unknown {
  if (typeof raw === 'string') return parseJsonish(raw);
  if (!raw || typeof raw !== 'object') return raw;
  const record = raw as Record<string, unknown>;
  if (Array.isArray(record.suggestions) || Array.isArray(record.qaSuggestions)) return record;
  const choice = Array.isArray(record.choices) ? record.choices[0] : undefined;
  if (choice && typeof choice === 'object') {
    const message = (choice as { message?: { content?: unknown }; text?: unknown }).message;
    const content = message?.content ?? (choice as { text?: unknown }).text;
    if (typeof content === 'string') return parseJsonish(content);
    if (content && typeof content === 'object') return unwrapLlmPayload(content);
  }
  for (const key of ['data', 'result', 'output', 'json', 'response', 'payload']) {
    if (record[key] != null) return unwrapLlmPayload(record[key]);
  }
  return raw;
}

function parseJsonish(raw: string): unknown {
  const trimmed = raw.trim();
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const body = fence ? fence[1] : trimmed;
  try {
    return JSON.parse(body);
  } catch {
    const match = body.match(/[\{\[][\s\S]*[\}\]]/);
    if (!match) return raw;
    try {
      return JSON.parse(match[0]);
    } catch {
      return raw;
    }
  }
}

function readField(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function normaliseCategory(value: string): QaSuggestionCategory | undefined {
  const key = value.trim().toLowerCase().replace(/[_\s]+/g, '-');
  if (isCategory(key)) return key;
  if (key === 'a11y' || key === 'a11y-keyboard') return 'accessibility';
  if (key === 'ux' || key === 'clarity') return 'ux-clarity';
  if (key === 'security' || key === 'hygiene') return 'security-hygiene';
  if (key === 'errors' || key === 'error') return 'error-handling';
  if (key === 'state' || key === 'resilience') return 'state-resilience';
  if (key === 'conversion' || key === 'friction') return 'conversion-friction';
  return undefined;
}

function normalisePriority(value: string): QaSuggestionPriority | undefined {
  const key = value.trim().toLowerCase();
  if (isPriority(key)) return key;
  if (key === 'p0' || key === 'critical') return 'high';
  if (key === 'p1') return 'medium';
  if (key === 'p2') return 'low';
  return undefined;
}

function resolvePageUrl(pageUrl: string, startUrl: string): string {
  const trimmed = pageUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  try {
    return new URL(trimmed, startUrl).toString();
  } catch {
    return trimmed;
  }
}

export function parseLlmSuggestions(
  raw: unknown,
  run: RunResult,
  siteMap: SiteMap | undefined,
  domain: string,
): QaSuggestion[] {
  const unwrapped = unwrapLlmPayload(raw);
  const rows = Array.isArray(unwrapped)
    ? unwrapped
    : unwrapped && typeof unwrapped === 'object'
      ? ((unwrapped as { suggestions?: unknown; qaSuggestions?: unknown }).suggestions
        ?? (unwrapped as { qaSuggestions?: unknown }).qaSuggestions
        ?? [])
      : [];
  if (!Array.isArray(rows)) return [];
  const mapped: QaSuggestion[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    const category = normaliseCategory(readField(record, ['category', 'kind', 'type']));
    const priority = normalisePriority(readField(record, ['priority', 'severity', 'rank'])) ?? 'medium';
    const title = readField(record, ['title', 'name', 'headline']);
    const pageUrl = resolvePageUrl(readField(record, ['pageUrl', 'page_url', 'url', 'page']), run.startUrl);
    const evidence = readField(record, ['evidence', 'observed', 'detail', 'details']);
    const recommendation = readField(record, ['recommendation', 'advice', 'fix', 'suggestion']);
    const whyItMatters = readField(record, ['whyItMatters', 'why_it_matters', 'why', 'impact', 'rationale']);
    if (!category || !title || !pageUrl || !evidence || !recommendation || !whyItMatters) continue;
    mapped.push(makeSuggestion({
      title,
      category,
      priority,
      domain: readField(record, ['domain']) || domain,
      pageUrl,
      evidence,
      recommendation,
      whyItMatters,
      ruleId: readField(record, ['ruleId', 'rule_id', 'id']) || undefined,
    }));
  }
  return filterSuggestions(mapped, run, siteMap);
}

function isCategory(value: string): value is QaSuggestionCategory {
  return (QA_SUGGESTION_CATEGORIES as readonly string[]).includes(value);
}

function isPriority(value: string): value is QaSuggestionPriority {
  return (QA_SUGGESTION_PRIORITIES as readonly string[]).includes(value);
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`suggestion LLM timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function fallbackReason(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/timed out/i.test(message)) return 'timeout';
  if (/not valid JSON|did not match schema/i.test(message)) return 'invalid-json';
  if (/API key|not configured/i.test(message)) return 'no-llm';
  return 'llm-error';
}

function debugSuggestionSource(source: QaSuggestionSource): void {
  if (!process.env.MONKEYTEST_DEBUG) return;
  const reason = source.reason ? ` (${source.reason})` : '';
  console.error(`[monkeytester] qa suggestions: ${source.source}${reason}`);
}

export async function synthesiseSuggestionsDetailed(input: SuggestionRunInput): Promise<SuggestionSynthesis> {
  const deterministic = deterministicSuggestions(input);
  if (!input.llm) {
    const source = { source: 'deterministic' as const, reason: 'no-llm' };
    debugSuggestionSource(source);
    return { suggestions: deterministic, source };
  }
  const domains = detectDomains(input.siteMap ?? emptySite(input.run), (input.domain as DomainOverride) || 'auto', input.context);
  const persona = resolvePersona(input.persona);
  const timeoutMs = input.timeoutMs ?? 25_000;
  try {
    const telemetry = compactTelemetry(input.run, input.siteMap, domains, input.context);
    const charter = applicationContextBlock(input.context);
    const raw = await withTimeout(input.llm.generateJSON({
      label: 'persona.suggestions',
      system: `You are ${persona.name}, a senior exploratory QA engineer. Return 3 to 5 distinct, high-value, non-bug advisory suggestions across different categories: ux-clarity, error-handling, state-resilience, accessibility, security-hygiene, conversion-friction. At most one suggestion per theme. Every suggestion MUST cite a pageUrl from the telemetry and a concrete evidence string that appears in that telemetry. evidence must be a concise plain-English sentence a developer can read directly. Never put raw JSON, object literals, or internal field names such as styleNotes, kind, or pageUrl in evidence. Do not restate a verified issue. Do not invent a route, control, missing label, or missing <title>. NEVER claim a link, section, or control is missing from the page solely because it is absent from this truncated summary. Only comment on what WAS explicitly observed in the telemetry. A URL path segment such as "1" is not a document title. If documentTitle is omitted, do not claim the title is missing or equal to the path. Suggestions are non-blocking advice, not bugs. Never include passwords or secrets. Do not treat an expected HTTP 401 or 403 from a negative sign-in probe as a defect when the UI already showed an error and the flow passed. Do not turn an inconclusive, skipped, or skeleton-miss engine observation into site-blaming advice.${charter ? ` Align suggestions with the application charter. Do not contradict explicit scope or non-goals.\n${charter}` : ''}`,
      prompt: `${telemetry}\n\nReply with JSON only: {"suggestions":[{"title":"...","category":"ux-clarity|error-handling|state-resilience|accessibility|security-hygiene|testability|conversion-friction","priority":"high|medium|low","domain":"${domains[0] || 'general'}","pageUrl":"https://...","evidence":"...","recommendation":"...","whyItMatters":"..."}]}`,
      schema: LooseLlmSchema,
    }), timeoutMs);
    const llmSuggestions = filterSuggestions(
      parseLlmSuggestions(raw, input.run, input.siteMap, domains[0] || 'general'),
      input.run,
      input.siteMap,
      input.context,
    );
    if (llmSuggestions.length === 0) {
      const source = { source: 'deterministic-fallback' as const, reason: 'empty-after-filter' };
      debugSuggestionSource(source);
      return { suggestions: deterministic, source };
    }
    const source = { source: 'llm+deterministic' as const };
    debugSuggestionSource(source);
    return {
      suggestions: selectDiverse(
        filterSuggestions([...llmSuggestions, ...deterministic], input.run, input.siteMap, input.context),
        persona.preferredCategories,
      ),
      source,
    };
  } catch (err) {
    const source = { source: 'deterministic-fallback' as const, reason: fallbackReason(err) };
    debugSuggestionSource(source);
    return { suggestions: deterministic, source };
  }
}

export async function synthesiseSuggestions(input: SuggestionRunInput): Promise<QaSuggestion[]> {
  return (await synthesiseSuggestionsDetailed(input)).suggestions;
}

export function buildSuggestionTelemetry(run: RunResult, siteMap: SiteMap | undefined, domains: string[]): Record<string, unknown> {
  const pages = (siteMap?.pages ?? []).slice(0, 12).map(page => {
    const documentTitle = capturedDocumentTitle(page.url, page.title, page.documentTitle);
    const inputs = dedupeByKey(
      [...(page.inputs ?? []), ...(page.forms ?? []).flatMap(form => form.inputs ?? [])],
      input => `${input.type || ''}|${input.name || ''}|${input.label || ''}|${input.id || ''}`,
    )
      .slice(0, 8)
      .map(input => ({
        type: input.type,
        name: input.name,
        label: input.label,
        ...(input.required ? { required: true } : {}),
        ...(input.autocomplete ? { autocomplete: input.autocomplete } : {}),
      }));
    return {
      url: page.url,
      ...(documentTitle ? { documentTitle } : {}),
      summary: page.summary.slice(0, 180),
      ...(page.headings?.length ? { headings: page.headings.slice(0, 6) } : {}),
      ...(page.landmarks?.length ? { landmarks: page.landmarks.slice(0, 6) } : {}),
      forms: (page.forms ?? []).slice(0, 4).map(form => ({
        action: form.action,
        method: form.method,
        submit: form.submitLabel,
        fields: (form.inputs ?? []).slice(0, 8).map(input => ({
          type: input.type,
          name: input.name,
          label: input.label,
          ...(input.required ? { required: true } : {}),
          ...(input.autocomplete ? { autocomplete: input.autocomplete } : {}),
        })),
      })),
      controls: dedupeByKey(page.controls ?? [], control => `${control.kind}|${control.label}|${control.href || ''}`)
        .slice(0, 10)
        .map(control => ({
          kind: control.kind,
          label: control.label,
          ...(control.disabled ? { disabled: true } : {}),
        })),
      inputs,
    };
  });
  const issues = run.bugs.map(bug => ({
    title: bug.title,
    page: bug.page_url,
    observed: bug.observed.slice(0, 120),
  }));
  const flows = run.flows.filter(flow => !isEngineInternalFlow(flow)).slice(0, 10).map(flow => ({
    name: flow.name,
    status: flow.status,
    startUrl: flow.startUrl,
    observations: flow.steps
      .filter(step => !isEngineInternalObservation(step.observation, step.error))
      .slice(0, 4)
      .map(step => step.observation.slice(0, 100)),
  }));
  const network = run.flows.flatMap(flow =>
    flow.steps.flatMap(step => (step.networkFailures ?? [])
      .filter(failure => !isExpectedAuthNetwork(failure.status, flow, run, failure.url))
      .slice(0, 2)
      .map(failure => ({
        pageUrl: flow.startUrl,
        url: failure.url,
        status: failure.status,
        method: failure.method,
      }))),
  ).slice(0, 8);
  const notes = styleNotes(run).slice(0, 12).map(note => ({ kind: note.kind, pageUrl: note.pageUrl, detail: note.detail.slice(0, 120) }));
  return {
    startUrl: run.startUrl,
    domains,
    pages,
    testedFlows: flows,
    verifiedIssues: issues,
    networkAnomalies: network,
    styleNotes: notes,
    outcome: run.outcome,
  };
}

function compactTelemetry(run: RunResult, siteMap: SiteMap | undefined, domains: string[], context?: string): string {
  const telemetry = buildSuggestionTelemetry(run, siteMap, domains);
  const formatted = formatSuggestionTelemetry(telemetry);
  const block = applicationContextBlock(context);
  return block ? `${formatted}\n${block}` : formatted;
}

function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || '/';
  } catch {
    return url;
  }
}

function fieldLine(input: { type?: string; name?: string; label?: string; required?: boolean; autocomplete?: string }): string {
  const name = input.label || input.name || input.type || 'field';
  const bits = [input.type, name].filter(Boolean).join(' ');
  const flags = [
    input.required ? 'required' : '',
    input.autocomplete ? `autocomplete ${input.autocomplete}` : '',
  ].filter(Boolean);
  return flags.length ? `${bits} (${flags.join(', ')})` : bits;
}

export function formatSuggestionTelemetry(telemetry: Record<string, unknown>): string {
  const lines: string[] = [];
  lines.push(`Start URL: ${String(telemetry.startUrl || '')}`);
  const domains = Array.isArray(telemetry.domains) ? telemetry.domains.join(', ') : '';
  if (domains) lines.push(`Detected domains: ${domains}`);
  if (telemetry.outcome) lines.push(`Run outcome: ${String(telemetry.outcome)}`);

  const pages = Array.isArray(telemetry.pages) ? telemetry.pages as Array<Record<string, unknown>> : [];
  lines.push('Visited pages:');
  for (const page of pages) {
    const url = String(page.url || '');
    const title = typeof page.documentTitle === 'string' && page.documentTitle.trim()
      ? ` Document title: "${page.documentTitle.trim()}".`
      : '';
    lines.push(`- ${pathOf(url)}.${title} ${String(page.summary || '').trim()}`.trim());
    const headings = Array.isArray(page.headings) ? page.headings.filter(Boolean).join('; ') : '';
    if (headings) lines.push(`  Headings: ${headings}`);
    const landmarks = Array.isArray(page.landmarks) ? page.landmarks.filter(Boolean).join(', ') : '';
    if (landmarks) lines.push(`  Landmarks: ${landmarks}`);
    const forms = Array.isArray(page.forms) ? page.forms as Array<Record<string, unknown>> : [];
    for (const form of forms) {
      const fields = Array.isArray(form.fields) ? (form.fields as Array<Record<string, unknown>>).map(field => fieldLine(field as never)).join('; ') : '';
      lines.push(`  Form ${String(form.method || 'get').toUpperCase()} ${pathOf(String(form.action || ''))}${form.submit ? `, submit "${form.submit}"` : ''}${fields ? `. Fields: ${fields}` : ''}.`);
    }
    const controls = Array.isArray(page.controls) ? page.controls as Array<Record<string, unknown>> : [];
    if (controls.length) {
      lines.push(`  Controls: ${controls.map(control => `${control.kind || 'control'} "${control.label || '(no label)'}"${control.disabled ? ' (disabled)' : ''}`).join('; ')}`);
    }
    const inputs = Array.isArray(page.inputs) ? page.inputs as Array<Record<string, unknown>> : [];
    if (inputs.length) {
      lines.push(`  Inputs: ${inputs.map(input => fieldLine(input as never)).join('; ')}`);
    }
  }

  const flows = Array.isArray(telemetry.testedFlows) ? telemetry.testedFlows as Array<Record<string, unknown>> : [];
  lines.push('Tested flows:');
  if (flows.length === 0) lines.push('- none');
  for (const flow of flows) {
    const observations = Array.isArray(flow.observations) ? flow.observations.filter(Boolean).join(' ') : '';
    lines.push(`- ${flow.name || 'Flow'} on ${pathOf(String(flow.startUrl || ''))}: ${flow.status || 'unknown'}${observations ? `. ${observations}` : ''}`);
  }

  const issues = Array.isArray(telemetry.verifiedIssues) ? telemetry.verifiedIssues as Array<Record<string, unknown>> : [];
  lines.push('Verified issues (do not restate these):');
  if (issues.length === 0) lines.push('- none');
  for (const issue of issues) {
    lines.push(`- ${issue.title || 'Issue'}${issue.page ? ` on ${pathOf(String(issue.page))}` : ''}${issue.observed ? `. ${issue.observed}` : ''}`);
  }

  const notes = Array.isArray(telemetry.styleNotes) ? telemetry.styleNotes as Array<Record<string, unknown>> : [];
  lines.push('Style notes:');
  if (notes.length === 0) lines.push('- none');
  for (const note of notes) {
    const detail = String(note.detail || note.kind || 'Style note').replace(/\.$/, '');
    lines.push(`- ${detail} on ${pathOf(String(note.pageUrl || ''))}`);
  }

  const network = Array.isArray(telemetry.networkAnomalies) ? telemetry.networkAnomalies as Array<Record<string, unknown>> : [];
  lines.push('Network anomalies:');
  if (network.length === 0) lines.push('- none');
  for (const item of network) {
    lines.push(`- ${item.method || 'GET'} ${pathOf(String(item.url || ''))}${item.status ? ` returned ${item.status}` : ''} on ${pathOf(String(item.pageUrl || ''))}`);
  }
  return lines.join('\n');
}

export function sanitizeEvidence(text: string): string {
  let out = text.trim();
  out = out.replace(/\b(?:styleNotes|verifiedIssues|testedFlows|networkAnomalies)\s*:\s*/gi, '');
  out = out.replace(/\{[^{}]*\}/g, snippet => readableJsonSnippet(snippet) || snippet);
  out = out.replace(/\b(?:kind|pageUrl|page_url|documentTitle|styleNotes)\b\s*[:=]\s*/gi, '');
  out = out.replace(/["{}]/g, ' ').replace(/\s+/g, ' ').trim();
  return out;
}

function readableJsonSnippet(snippet: string): string | undefined {
  try {
    const parsed = JSON.parse(snippet) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const detail = typeof parsed.detail === 'string' ? parsed.detail.trim()
      : typeof parsed.evidence === 'string' ? parsed.evidence.trim()
      : typeof parsed.title === 'string' ? parsed.title.trim()
      : '';
    const page = typeof parsed.pageUrl === 'string' ? parsed.pageUrl
      : typeof parsed.page_url === 'string' ? parsed.page_url
      : typeof parsed.url === 'string' ? parsed.url
      : '';
    if (detail && page) return `${detail.replace(/\.$/, '')} on ${pathOf(page)}`;
    if (detail) return detail;
    const values = Object.values(parsed).filter(value => typeof value === 'string' && value.trim()) as string[];
    return values.length ? values.join(' ') : undefined;
  } catch {
    return undefined;
  }
}

function inventsUngroundedTitleClaim(suggestion: QaSuggestion, siteMap?: SiteMap): boolean {
  const blob = `${suggestion.title} ${suggestion.evidence}`;
  if (!/\b(page title|document title|<title>)\b/i.test(blob)) return false;
  const page = siteMap?.pages.find(item => normaliseUrl(item.url) === normaliseUrl(suggestion.pageUrl));
  const captured = page ? capturedDocumentTitle(page.url, page.title, page.documentTitle) : undefined;
  let last = '';
  try {
    last = new URL(suggestion.pageUrl).pathname.split('/').filter(Boolean).pop() || '';
  } catch {
    last = '';
  }
  if (last && new RegExp(`(?:title|document title)[^.]{0,40}['"]?${escapeRegExp(last)}['"]?`, 'i').test(blob)) {
    return !captured || captured.toLowerCase() !== last.toLowerCase();
  }
  if (!captured && /\b(missing|empty|blank|no) (?:page |document )?title\b/i.test(blob)) return true;
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function emptySite(run: RunResult): SiteMap {
  return {
    startUrl: run.startUrl,
    siteType: 'unknown',
    summary: '',
    pages: [],
    pendingUrls: [],
    failedUrls: [],
  };
}

function truncateMatch(text: string, pattern: RegExp): string {
  const match = text.match(pattern);
  return (match?.[0] || text).slice(0, 80);
}

export async function buildAdvisorySuggestions(input: SuggestionRunInput): Promise<SuggestionSynthesis> {
  const selection = resolvePersonaSelection({
    persona: input.persona,
    domain: input.domain,
    suggestions: true,
  });
  return synthesiseSuggestionsDetailed({ ...input, persona: selection.persona.id, domain: selection.domainOverride });
}

const AUTH_REJECT_STATUS = new Set([401, 403]);
const CONSOLE_AUTH_STATUS = /(?:status of |HTTP[/ ]|status[=: ]+)(401|403)\b|\b(401|403)\b.*(?:unauthorized|forbidden)|failed to load resource.*\b(401|403)\b/i;
const UI_AUTH_ERROR = /\b(please enter the correct login details|incorrect|invalid|wrong password|login details|sign[- ]?in failed|authentication failed|unauthori[sz]ed|could not sign|couldn't sign|in-page error(?: was shown)?|auth request was rejected|rejected with HTTP\s*(?:401|403)|validation was shown)\b/i;
const AUTH_ENDPOINT = /\/(?:api\/)?(?:auth|login|signin|sign-in|session|oauth)(?:\/|$|\?)|\/(?:login|signin|sign-in)(?:\/|$|\?)/i;
const AUTH_PAGE = /\/(?:login|signin|sign-in|auth)(?:\/|$|\?)/i;
const ENGINE_MISS = /visible skeleton|locator-unresolved|No element matched|Could not interpret this step automatically|appears in the visible skeleton|No ['"][^'"]+['"] (?:link|button|control) appears/i;
const MISSING_HOOK = /\b(data-testid|test id|testid|stable (?:hook|selector|locator)|labelled hook|labeled hook)\b/i;

export function isNegativeAuthFlow(flow: Pick<FlowResult, 'flowId' | 'name' | 'description' | 'steps' | 'startUrl'>): boolean {
  if ((flow.flowId || '').startsWith('auth-neg-')) return true;
  const blob = `${flow.name || ''} ${flow.description || ''} ${(flow.steps || []).map(step => `${step.action} ${step.observation || ''}`).join(' ')}`;
  if (/\b(wrong password|invalid password|invalid login|incorrect password|negative (?:login|sign[- ]?in)|auth[- ]neg|wrong sign-in password)\b/i.test(blob)) {
    return true;
  }
  return AUTH_PAGE.test(flow.startUrl || '') && /\b(sign[- ]?in|log[- ]?in|password)\b/i.test(blob) && /\b(wrong|invalid|incorrect|synthetic)\b/i.test(blob);
}

export function flowUiSurfacedAuthError(flow: Pick<FlowResult, 'steps'>): boolean {
  const text = (flow.steps || []).map(step => step.observation || '').join(' ');
  return UI_AUTH_ERROR.test(text);
}

export function passedNegativeAuthWithUiError(run: RunResult): boolean {
  return run.flows.some(flow => flow.status === 'passed' && isNegativeAuthFlow(flow) && flowUiSurfacedAuthError(flow));
}

function looksLikeAuthTarget(url?: string): boolean {
  return Boolean(url && (AUTH_ENDPOINT.test(url) || AUTH_PAGE.test(url)));
}

export function isExpectedAuthNetwork(
  status: number | undefined,
  flow: FlowResult,
  run: RunResult,
  failureUrl?: string,
): boolean {
  if (!status || !AUTH_REJECT_STATUS.has(status)) return false;
  if (!passedNegativeAuthWithUiError(run)) return false;
  if (flow.status === 'passed' && isNegativeAuthFlow(flow) && flowUiSurfacedAuthError(flow)) return true;
  return looksLikeAuthTarget(failureUrl) || looksLikeAuthTarget(flow.startUrl);
}

export function isExpectedAuthConsole(message: string, flow: FlowResult, run: RunResult, pageUrl?: string): boolean {
  if (!CONSOLE_AUTH_STATUS.test(message) && !(/\b(401|403)\b/.test(message) && /failed to load resource|unauthorized|forbidden/i.test(message))) {
    return false;
  }
  if (!passedNegativeAuthWithUiError(run)) return false;
  if (flow.status === 'passed' && isNegativeAuthFlow(flow) && flowUiSurfacedAuthError(flow)) return true;
  return looksLikeAuthTarget(pageUrl) || looksLikeAuthTarget(flow.startUrl) || /failed to load resource/i.test(message);
}

const AUTH_NAV_LABEL = /\b(log[\s-]*in|sign[\s-]*in|sign[\s-]*up|register|create(?:\s+an?)?\s+account)\b/i;
const LOGIN_GATE_COPY = /\b(sign[\s-]*in|log[\s-]*in|login|password|otp|one[- ]time)\b/i;
const PUBLIC_CONTENT_PATH = /\/(?:about|shop|products?|collections?|cart|blog|docs|help|pricing|catalog)(?:\/|$|\?)/i;

function pagePasswordFields(page: SiteMapPage): boolean {
  const inputs = [...(page.inputs ?? []), ...(page.forms ?? []).flatMap(form => form.inputs ?? [])];
  if (inputs.some(input => (input.type || '').toLowerCase() === 'password')) return true;
  return (page.forms ?? []).some(form => (form.fields ?? []).some(field => /password/i.test(field)));
}

function pageLabels(page: SiteMapPage): string[] {
  return [
    ...(page.controls ?? []).map(control => control.label || ''),
    ...page.interactive.map(item => item.label || ''),
    ...(page.forms ?? []).map(form => form.submitLabel || ''),
  ].map(label => label.trim()).filter(Boolean);
}

function isLoginSignInGate(page: SiteMapPage): boolean {
  if (!looksLikeAuthUrl(page.url) && !isPublicAuthScreen(page.url)) return false;
  if (pagePasswordFields(page)) return true;
  return LOGIN_GATE_COPY.test(`${page.title} ${page.summary} ${(page.headings ?? []).join(' ')}`);
}

function looksLikePublicContentPage(page: SiteMapPage): boolean {
  if (looksLikeAuthUrl(page.url) || isPublicAuthScreen(page.url)) return false;
  if (pagePasswordFields(page)) return false;
  let path = page.url;
  try { path = new URL(page.url).pathname || '/'; } catch { /* keep raw */ }
  if (path === '/' || path === '') return true;
  if (PUBLIC_CONTENT_PATH.test(path) || PUBLIC_CONTENT_PATH.test(page.url)) return true;
  const labels = pageLabels(page);
  const publicLabels = labels.filter(label => !AUTH_NAV_LABEL.test(label));
  return publicLabels.length > 0;
}

/**
 * A public page with ordinary Log in / Sign up nav is not an auth wall.
 * A wall is a login/sign-in gate, or a page whose primary content is gated.
 */
export function isGenuineAuthWallPage(page: SiteMapPage): boolean {
  if (isLoginSignInGate(page)) return true;
  if (!page.authGated) return false;
  if (looksLikePublicContentPage(page)) return false;
  return true;
}

export function observedAuthWallPage(
  siteMap: SiteMap | undefined,
  run?: RunResult,
): { url: string; detail: string } | undefined {
  const wall = siteMap?.pages.find(isGenuineAuthWallPage);
  if (wall) {
    return {
      url: wall.url,
      detail: isLoginSignInGate(wall)
        ? 'the page is a sign-in gate'
        : 'primary content is gated behind authentication',
    };
  }
  const gated = run?.flows.find(flow =>
    flow.steps.some(step =>
      /redirect(?:ed)? to (?:the )?(?:sign[- ]?in|log[- ]?in|login)/i.test(step.observation || '')
      || (step.networkFailures ?? []).some(failure =>
        (failure.status === 401 || failure.status === 403)
        && /document/i.test(failure.resourceType || 'document')
        && !/\/api\//i.test(failure.url),
      ),
    ),
  );
  if (gated) {
    return { url: gated.startUrl, detail: 'the run was redirected to sign-in or the view returned HTTP 401/403' };
  }
  return undefined;
}

export function isFalseAuthWallSuggestion(
  suggestion: Pick<QaSuggestion, 'title' | 'evidence' | 'recommendation' | 'ruleId'>,
  siteMap: SiteMap | undefined,
  run: RunResult,
): boolean {
  const blob = `${suggestion.ruleId || ''} ${suggestion.title} ${suggestion.evidence} ${suggestion.recommendation}`;
  if (!/auth-session-expiry|auth wall was observed|session expiry/i.test(blob)) return false;
  return !observedAuthWallPage(siteMap, run);
}

export function isEngineInternalObservation(observation?: string, error?: string): boolean {
  if (error === 'locator-unresolved') return true;
  return ENGINE_MISS.test(observation || '');
}

export function isEngineInternalFlow(flow: FlowResult): boolean {
  if (flow.status === 'inconclusive') return true;
  const planned = flow.steps.filter(step => step.index > 0);
  const body = planned.length > 0 ? planned : flow.steps;
  if (body.length > 0 && body.every(step => step.status === 'skipped')) return true;
  return flow.steps.some(step => step.status === 'skipped' && isEngineInternalObservation(step.observation, step.error));
}

function suggestionBlob(suggestion: Pick<QaSuggestion, 'title' | 'evidence' | 'recommendation' | 'whyItMatters'>): string {
  return `${suggestion.title} ${suggestion.evidence} ${suggestion.recommendation} ${suggestion.whyItMatters}`;
}

export function isExpectedAuthNoiseSuggestion(
  suggestion: Pick<QaSuggestion, 'title' | 'evidence' | 'recommendation' | 'whyItMatters' | 'pageUrl'>,
  run: RunResult,
): boolean {
  if (!passedNegativeAuthWithUiError(run)) return false;
  const blob = suggestionBlob(suggestion);
  const mentionsAuthStatus = /\b(401|403)\b/.test(blob) || /failed to load resource/i.test(blob);
  const mentionsSignInFailure = /\b(sign[- ]?in|login|auth)\b/i.test(blob)
    && /\b(fail|failure|failed|401|403|unauthori[sz]ed|forbidden|non-revealing|error message)\b/i.test(blob);
  if (!mentionsAuthStatus && !mentionsSignInFailure) return false;
  return true;
}

export function isEngineInternalMissSuggestion(
  suggestion: Pick<QaSuggestion, 'title' | 'evidence' | 'recommendation' | 'whyItMatters' | 'pageUrl'>,
  run: RunResult,
  siteMap?: SiteMap,
): boolean {
  const blob = suggestionBlob(suggestion);
  if (ENGINE_MISS.test(blob)) return true;
  const engineFlows = run.flows.filter(isEngineInternalFlow);
  for (const flow of engineFlows) {
    for (const step of flow.steps) {
      const snippet = (step.observation || '').trim();
      if (snippet.length >= 16 && blob.toLowerCase().includes(snippet.slice(0, 40).toLowerCase())) return true;
    }
  }
  if (!MISSING_HOOK.test(blob)) return false;
  if (engineFlows.length === 0) return false;
  const labels = (siteMap?.pages ?? []).flatMap(page => [
    ...(page.controls ?? []).map(control => control.label),
    ...page.interactive.map(item => item.label),
  ]).map(label => (label || '').trim()).filter(label => label.length >= 3);
  if (labels.some(label => blob.toLowerCase().includes(label.toLowerCase()))) return true;
  return engineFlows.some(flow => normaliseUrl(flow.startUrl) === normaliseUrl(suggestion.pageUrl) || blob.toLowerCase().includes((flow.name || '').toLowerCase()));
}

export function contradictsCharterScope(
  suggestion: Pick<QaSuggestion, 'title' | 'evidence' | 'recommendation' | 'whyItMatters'>,
  context?: string,
): boolean {
  const charter = context?.trim();
  if (!charter) return false;
  const scopeLines = charter.split(/\n+/).filter(line => /\b(out of scope|non-goal|non goal|do not test|don't test|not in scope)\b/i.test(line));
  if (scopeLines.length === 0) return false;
  const blocked = charterTokensFromScope(scopeLines.join(' '));
  if (blocked.size === 0) return false;
  const blob = suggestionBlob(suggestion).toLowerCase();
  let hits = 0;
  for (const token of blocked) if (blob.includes(token)) hits += 1;
  return hits >= 1;
}

function charterTokensFromScope(text: string): Set<string> {
  return new Set(
    text.toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(token => token.length >= 4 && !/^(scope|goal|goals|test|tests|testing|this|that|with|from|have)$/.test(token)),
  );
}
