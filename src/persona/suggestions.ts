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
import type { BugReport, RunResult, SiteMap, SiteMapFormInput, SiteMapPage, Suggestion } from '../types.js';
import { detectDomains } from './domains.js';
import { resolvePersona, resolvePersonaSelection } from './registry.js';
import type {
  DomainOverride,
  PersonaId,
  QaSuggestion,
  QaSuggestionCategory,
  QaSuggestionPriority,
} from './types.js';
import {
  MAX_QA_SUGGESTIONS,
  QA_SUGGESTION_CATEGORIES,
  QA_SUGGESTION_PRIORITIES,
} from './types.js';

const SECRETISH = /password|passwd|secret|token|otp|credential|authorization/i;
const ICON_ONLY = /^(?:[☰⋮⋯×✕✖+＋\-−–<>‹›«»★☆♥♡⚙🔍🔎🏠📁📂✏️📝✔✓✖]|[a-z])$/i;
const DESTRUCTIVE = /\b(delete|remove|destroy|discard|reset|clear all|unsubscribe)\b/i;
const EMPTY_STATE = /\b(no (?:results|items|records|data|matches)|nothing (?:here|found)|empty|0 items|no products)\b/i;
const SEARCHY = /\b(search|filter|query)\b/i;
const QTY = /\b(qty|quantity|increment|decrement|\+|−|-)\b/i;

export interface SuggestionRunInput {
  run: RunResult;
  siteMap?: SiteMap;
  persona?: PersonaId | string;
  domain?: DomainOverride | string;
  llm?: LLM;
  timeoutMs?: number;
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

const LlmSuggestionSchema = z.object({
  suggestions: z.array(z.object({
    title: z.string(),
    category: z.string(),
    priority: z.string(),
    domain: z.string().optional(),
    pageUrl: z.string(),
    evidence: z.string(),
    recommendation: z.string(),
    whyItMatters: z.string(),
  }).passthrough()).optional(),
}).passthrough();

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

function redact(text: string): string {
  return text.replace(SECRETISH, '[redacted]');
}

function observedPages(run: RunResult, siteMap?: SiteMap): ObservedPage[] {
  const byUrl = new Map<string, ObservedPage>();
  for (const page of siteMap?.pages ?? []) {
    byUrl.set(normaliseUrl(page.url), {
      url: page.url,
      title: page.title,
      summary: page.summary,
      text: [page.title, page.summary, ...(page.controls ?? []).map(c => c.label), ...(page.forms ?? []).flatMap(f => f.fields)].join(' '),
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
        title: flow.name,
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
      title: 'Start',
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
    evidence: redact(partial.evidence).slice(0, 400),
    recommendation: redact(partial.recommendation).slice(0, 400),
    whyItMatters: redact(partial.whyItMatters).slice(0, 280),
    title: redact(partial.title).slice(0, 120),
  };
}

function inputLabel(input: SiteMapFormInput): string {
  return (input.label || input.name || input.placeholder || input.id || input.type || 'field').trim();
}

function inputHasAccessibleName(input: SiteMapFormInput): boolean {
  return Boolean((input.label || '').trim() || (input.preceding || '').trim());
}

/**
 * Deterministic suggestions from observed crawl and run telemetry.
 * Emits a note only when the run actually saw the supporting evidence.
 */
export function deterministicSuggestions(input: SuggestionRunInput): QaSuggestion[] {
  const { run, siteMap } = input;
  const domains = detectDomains(siteMap ?? emptySite(run), (input.domain as DomainOverride) || 'auto');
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
          title: `Form fields on ${page.title || 'this page'} lack accessible names`,
          category: 'accessibility',
          priority: 'high',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} recorded form ${form.action || '(no action)'} with unlabeled fields: ${names}.`,
          recommendation: 'Give each field a visible label or aria-label that matches the control a keyboard user tabs to.',
          whyItMatters: 'Unlabelled fields block screen-reader users and make validation errors hard to attach to the right input.',
        }));
      }
      const emailish = inputs.filter(item => /email|username|user/i.test(`${item.type || ''} ${item.name || ''} ${item.label || ''}`));
      if (emailish.length > 0 && notes.some(note => note.kind === 'autocomplete' && normaliseUrl(note.pageUrl) === normaliseUrl(page.url))) {
        const note = notes.find(item => item.kind === 'autocomplete' && normaliseUrl(item.pageUrl) === normaliseUrl(page.url))!;
        out.push(makeSuggestion({
          title: 'Login or identity fields are missing autocomplete',
          category: 'ux-clarity',
          priority: 'medium',
          domain,
          pageUrl: page.url,
          evidence: note.detail,
          recommendation: 'Set autocomplete="username" or autocomplete="email" on the identity field the crawl recorded.',
          whyItMatters: 'Password managers and mobile keyboards skip fields without autocomplete, which raises drop-off on sign-in.',
        }));
      }
      if ((form.method || 'get').toLowerCase() === 'post' && inputs.length > 0) {
        const observedSubmit = run.flows.some(flow =>
          flow.steps.some(step => /empty|invalid|required|validation/i.test(`${step.action} ${step.observation}`)),
        );
        if (observedSubmit || inputs.some(item => /required/i.test(`${item.label || ''} ${item.name || ''}`))) {
          out.push(makeSuggestion({
            title: `POST form on ${page.title || 'this page'} needs an inline error path`,
            category: 'error-handling',
            priority: 'medium',
            domain,
            pageUrl: page.url,
            evidence: `Crawl of ${page.url} recorded POST ${form.action || form.submitLabel || 'form'} with fields [${(form.fields || []).slice(0, 6).join(', ')}].`,
            recommendation: 'Show an inline error next to the invalid field after empty or malformed submit, and keep the typed values.',
            whyItMatters: 'A silent or page-level-only failure leaves the visitor guessing which field to fix.',
          }));
        }
      }
    }

    for (const input of page.inputs) {
      if (!inputHasAccessibleName(input) && !(input.placeholder || '').trim() && input.type !== 'hidden') {
        out.push(makeSuggestion({
          title: `Input "${inputLabel(input)}" has no accessible name`,
          category: 'accessibility',
          priority: 'high',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} listed input type=${input.type || 'text'} name=${input.name || '(none)'} with no label, aria-label, or preceding text.`,
          recommendation: 'Associate a label with this input, or set aria-label to the visible purpose of the field.',
          whyItMatters: 'Placeholder-only or nameless inputs disappear for assistive tech and fail WCAG name requirements.',
        }));
      }
    }

    for (const control of page.controls) {
      const label = (control.label || '').trim();
      if (!label || ICON_ONLY.test(label) || label.length === 1) {
        out.push(makeSuggestion({
          title: 'Icon-only control has no accessible name',
          category: 'accessibility',
          priority: 'high',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} recorded a ${control.kind} whose visible label is "${label || '(empty)'}".`,
          recommendation: 'Give the icon button an aria-label or visible text that names the action.',
          whyItMatters: 'Icon-only controls are invisible to screen readers and ambiguous on mobile.',
        }));
      }
      if (DESTRUCTIVE.test(label) && !/confirm|cancel|are you sure/i.test(page.text)) {
        out.push(makeSuggestion({
          title: `Destructive control "${label}" has no observed confirm step`,
          category: 'state-resilience',
          priority: 'high',
          domain,
          pageUrl: page.url,
          evidence: `Crawl of ${page.url} listed "${label}" and the page text did not show a confirm, cancel, or "are you sure" guard.`,
          recommendation: 'Require an explicit confirm step, and keep the destructive action reversible when the product allows it.',
          whyItMatters: 'A single click that deletes or clears state is a common source of irreversible user error.',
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
      }));
    }

    if (QTY.test(page.text) && domains.includes('ecommerce') && !/\b(min|max|only \d+ left|out of stock)\b/i.test(page.text)) {
      out.push(makeSuggestion({
        title: 'Quantity control has no observed min/max guardrail',
        category: 'state-resilience',
        priority: 'medium',
        domain: 'ecommerce',
        pageUrl: page.url,
        evidence: `Crawl of ${page.url} showed quantity or increment/decrement language and no min, max, or stock guard in the observed text.`,
        recommendation: 'Clamp quantity at 0 or 1, disable decrement at the floor, and say when stock is exhausted. Do not submit checkout.',
        whyItMatters: 'Unbounded quantity is a classic cart bug and a pricing surprise.',
      }));
    }

    if (/\b(step\s*\d|wizard|continue|next)\b/i.test(page.text) && domains.includes('forms-onboarding') && !/\b(back|previous)\b/i.test(page.text)) {
      out.push(makeSuggestion({
        title: 'Multi-step form has no observed Back control',
        category: 'state-resilience',
        priority: 'medium',
        domain: 'forms-onboarding',
        pageUrl: page.url,
        evidence: `Crawl of ${page.url} showed step/continue language and no Back or Previous control in the observed labels.`,
        recommendation: 'Expose Back on each step after the first, and keep entered values when the visitor returns.',
        whyItMatters: 'A wizard that cannot go back forces a full restart after a typo.',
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
      }));
    }
  }

  const consoleHits = run.flows.flatMap(flow =>
    flow.steps.flatMap(step => (step.consoleErrors ?? []).map(error => ({ url: flow.startUrl, error }))),
  );
  for (const hit of consoleHits.slice(0, 3)) {
    if (SECRETISH.test(hit.error.message)) continue;
    out.push(makeSuggestion({
      title: 'Page logged a console error during the run',
      category: 'testability',
      priority: 'low',
      domain,
      pageUrl: hit.url,
      evidence: `Console ${hit.error.level} on ${hit.url}: ${hit.error.message.slice(0, 180)}`,
      recommendation: 'Reproduce the console error on this route and decide whether it is a first-party defect or third-party noise.',
      whyItMatters: 'Console errors often precede a silent UI failure that a happy-path script never asserts.',
    }));
  }

  const slowOrFailed = run.flows.flatMap(flow =>
    flow.steps.flatMap(step => (step.networkFailures ?? []).map(failure => ({ url: flow.startUrl, failure }))),
  );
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
    }));
  }

  if (siteMap?.pages.some(page => page.authGated) || (siteMap?.authSurfaces || []).length > 0) {
    const authPage = siteMap?.pages.find(page => page.authGated) || siteMap?.pages[0];
    if (authPage) {
      out.push(makeSuggestion({
        title: 'Auth wall was observed; confirm session expiry is explained',
        category: 'security-hygiene',
        priority: 'medium',
        domain: domains.includes('saas-app') ? 'saas-app' : domain,
        pageUrl: authPage.url,
        evidence: `Crawl marked ${authPage.url} as auth-gated${(siteMap?.authSurfaces || []).length ? ` and noted surfaces: ${(siteMap?.authSurfaces || []).slice(0, 3).join(', ')}` : ''}.`,
        recommendation: 'When a session expires, send the visitor to sign-in with a clear reason and return them to the original path. Never log credentials.',
        whyItMatters: 'A silent bounce to login looks like data loss and hides session bugs.',
      }));
    }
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
        }));
      }
    }
  }

  return rankAndCap(filterSuggestions(out, run, siteMap), persona.preferredCategories);
}

export function filterSuggestions(
  suggestions: QaSuggestion[],
  run: RunResult,
  siteMap?: SiteMap,
): QaSuggestion[] {
  const visited = visitedUrls(run, siteMap);
  const seen = new Set<string>();
  const kept: QaSuggestion[] = [];
  for (const item of suggestions) {
    if (!hasConcreteEvidence(item)) continue;
    if (!visited.has(normaliseUrl(item.pageUrl)) && ![...visited].some(url => normaliseUrl(item.pageUrl).startsWith(url) || url.startsWith(normaliseUrl(item.pageUrl)))) {
      continue;
    }
    if (run.bugs.some(bug => suggestionRestatesBug(item, bug))) continue;
    const key = `${normaliseUrl(item.pageUrl)}|${item.category}|${item.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    if (item.category === 'accessibility' && /has no accessible name/i.test(item.title)
      && kept.some(prev => normaliseUrl(prev.pageUrl) === normaliseUrl(item.pageUrl) && /lack accessible names/i.test(prev.title))) {
      continue;
    }
    seen.add(key);
    kept.push(item);
  }
  return kept;
}

const PRIORITY_RANK: Record<QaSuggestionPriority, number> = { high: 0, medium: 1, low: 2 };

export function rankAndCap(
  suggestions: QaSuggestion[],
  preferred: readonly QaSuggestionCategory[] = [],
): QaSuggestion[] {
  const pref = new Map(preferred.map((category, index) => [category, index]));
  return [...suggestions]
    .sort((a, b) => {
      const priority = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (priority !== 0) return priority;
      const category = (pref.get(a.category) ?? 99) - (pref.get(b.category) ?? 99);
      if (category !== 0) return category;
      return b.evidence.length - a.evidence.length;
    })
    .slice(0, MAX_QA_SUGGESTIONS);
}

export function parseLlmSuggestions(
  raw: unknown,
  run: RunResult,
  siteMap: SiteMap | undefined,
  domain: string,
): QaSuggestion[] {
  const parsed = LlmSuggestionSchema.safeParse(raw);
  if (!parsed.success) return [];
  const rows = parsed.data.suggestions ?? [];
  const mapped: QaSuggestion[] = [];
  for (const row of rows) {
    if (!isCategory(row.category) || !isPriority(row.priority)) continue;
    mapped.push(makeSuggestion({
      title: row.title,
      category: row.category,
      priority: row.priority,
      domain: row.domain || domain,
      pageUrl: row.pageUrl,
      evidence: row.evidence,
      recommendation: row.recommendation,
      whyItMatters: row.whyItMatters,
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

export async function synthesiseSuggestions(input: SuggestionRunInput): Promise<QaSuggestion[]> {
  const deterministic = deterministicSuggestions(input);
  if (!input.llm) return deterministic;
  const domains = detectDomains(input.siteMap ?? emptySite(input.run), (input.domain as DomainOverride) || 'auto');
  const persona = resolvePersona(input.persona);
  const timeoutMs = input.timeoutMs ?? 12_000;
  try {
    const telemetry = compactTelemetry(input.run, input.siteMap, domains);
    const raw = await withTimeout(input.llm.generateJSON({
      label: 'persona.suggestions',
      system: `You are ${persona.name}, a senior exploratory QA engineer. Distill at most 5 advisory suggestions from the observed run. Every suggestion MUST cite a pageUrl from the telemetry and a concrete evidence string observed on that page. Do not restate a verified bug. Do not invent a route or control. Suggestions are non-blocking advice, not bugs. Never include passwords or secrets.`,
      prompt: `${telemetry}\n\nReply with JSON: {"suggestions":[{"title":"...","category":"ux-clarity|error-handling|state-resilience|accessibility|security-hygiene|testability|conversion-friction","priority":"high|medium|low","domain":"${domains[0] || 'general'}","pageUrl":"https://...","evidence":"...","recommendation":"...","whyItMatters":"..."}]}`,
      schema: LlmSuggestionSchema,
    }), timeoutMs);
    const llmSuggestions = parseLlmSuggestions(raw, input.run, input.siteMap, domains[0] || 'general');
    if (llmSuggestions.length === 0) return deterministic;
    return rankAndCap(
      filterSuggestions([...llmSuggestions, ...deterministic], input.run, input.siteMap),
      persona.preferredCategories,
    );
  } catch {
    return deterministic;
  }
}

function compactTelemetry(run: RunResult, siteMap: SiteMap | undefined, domains: string[]): string {
  const pages = (siteMap?.pages ?? []).slice(0, 12).map(page => ({
    url: page.url,
    title: page.title,
    summary: page.summary.slice(0, 180),
    forms: (page.forms ?? []).map(form => ({ action: form.action, fields: form.fields.slice(0, 8), submit: form.submitLabel })),
    controls: (page.controls ?? []).slice(0, 10).map(control => control.label),
    inputs: (page.inputs ?? []).slice(0, 8).map(input => ({ type: input.type, label: input.label, name: input.name })),
  }));
  const bugs = run.bugs.map(bug => ({ title: bug.title, page: bug.page_url, observed: bug.observed.slice(0, 120) }));
  const notes = styleNotes(run).slice(0, 12).map(note => ({ kind: note.kind, pageUrl: note.pageUrl, detail: note.detail.slice(0, 120) }));
  return JSON.stringify({
    startUrl: run.startUrl,
    domains,
    pages,
    verifiedBugs: bugs,
    styleNotes: notes,
    outcome: run.outcome,
  });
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

export async function buildAdvisorySuggestions(input: SuggestionRunInput): Promise<QaSuggestion[]> {
  const selection = resolvePersonaSelection({
    persona: input.persona,
    domain: input.domain,
    suggestions: true,
  });
  return synthesiseSuggestions({ ...input, persona: selection.persona.id, domain: selection.domainOverride });
}
