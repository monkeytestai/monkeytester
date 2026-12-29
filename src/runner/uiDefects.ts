/**
 * State-aware UI defect oracles.
 *
 * These checks run after an action settles. They look for a clearly broken
 * page state: a loading indicator that appeared for this action and never
 * finished, raw markup painted as prose, NaN / Infinity / negative quantity
 * in visible totals, or a same-origin XHR/fetch 4xx with no user-facing
 * error. Decorative widgets that were already on the page are ignored.
 * A 4xx that paints rejection text in a status region is handled, not a bug.
 */

import type { Page } from 'playwright';
import { isSameCrawlSite } from '../explorer/queue.js';
import { isBackgroundPrefetchOrTelemetry, isThirdPartyClientNoise } from '../checks/party.js';
import type { NetworkFailureEvidence } from '../types.js';
import type { ActionOutcome } from './actions.js';
import { flushStepEvents } from './evidence.js';

/** Bounded wait after an action before a still-visible spinner is a defect. */
export const LOADING_SETTLE_MS = 2_500;

const SKIP_CLIENT_STATUS = new Set([401, 429]);

export interface LoadingSnap {
  keys: string[];
  textLen: number;
}

export interface FeedbackSnap {
  regions: string;
  body: string;
}

export interface UiDefect {
  error: string;
  observation: string;
}

export interface UiDefectContext {
  pageUrl: string;
  before?: LoadingSnap;
  beforeFeedback?: FeedbackSnap;
  network?: NetworkFailureEvidence[];
  /** Happy-path flows fail on an unhandled same-origin 4xx. Auth-negative flows do not. */
  happyPath?: boolean;
  /** Edge-case / validation flows expect 400/422 when the page shows feedback. */
  edgeCase?: boolean;
  settleMs?: number;
}

export async function snapshotLoading(page: Page): Promise<LoadingSnap> {
  return page.evaluate(readLoadingSnap).catch(() => ({ keys: [], textLen: 0 }));
}

export async function snapshotFeedback(page: Page): Promise<FeedbackSnap> {
  return page.evaluate(readFeedbackSnap).catch(() => ({ regions: '', body: '' }));
}

/**
 * After the action, wait for a spinner that this action started.
 * A spinner that was already visible is not attributed to the action.
 * Text growth does not cancel the wait: a typing indicator that stays
 * after a reply arrives is still stuck.
 */
export async function waitForActionLoading(
  page: Page,
  before: LoadingSnap,
  settleMs = LOADING_SETTLE_MS,
): Promise<LoadingSnap> {
  await page.waitForLoadState('networkidle', { timeout: Math.min(settleMs, 1_200) }).catch(() => {});
  const started = Date.now();
  const appearGraceMs = Math.min(450, settleMs);
  let saw = false;
  let now = await snapshotLoading(page);
  while (Date.now() - started < settleMs) {
    const appeared = now.keys.filter(key => !before.keys.includes(key));
    if (appeared.length > 0) saw = true;
    if (saw && appeared.length === 0) return now;
    if (!saw && Date.now() - started >= appearGraceMs) return now;
    await new Promise(resolve => setTimeout(resolve, 150));
    now = await snapshotLoading(page);
  }
  return now;
}

export async function inspectUiDefects(page: Page, ctx: UiDefectContext): Promise<UiDefect | undefined> {
  const loading = await stuckLoadingDefect(page, ctx);
  if (loading) return loading;
  const markup = await rawMarkupDefect(page);
  if (markup) return markup;
  const numeric = await numericCorruptionDefect(page);
  if (numeric) return numeric;
  if (ctx.happyPath !== false) {
    const http = await unhandledClientErrorDefect(page, ctx);
    if (http) return http;
  }
  return undefined;
}

export async function applyUiDefects(
  page: Page,
  outcome: ActionOutcome,
  ctx: UiDefectContext,
): Promise<ActionOutcome> {
  if (outcome.status !== 'passed' && outcome.status !== 'skipped') return outcome;
  if (outcome.status === 'skipped' && (
    outcome.error === 'locator-unresolved'
    || outcome.error === 'sensitive-submit'
    || outcome.error === 'oauth-navigation'
    || /contact_submit_blocked|request_blocked|inconclusive/i.test(outcome.observation || '')
  )) {
    return outcome;
  }
  await flushStepEvents(page);
  const before = ctx.before ?? { keys: [], textLen: 0 };
  await waitForActionLoading(page, before, ctx.settleMs ?? LOADING_SETTLE_MS);
  const found = await inspectUiDefects(page, { ...ctx, before });
  if (!found) return outcome;
  return {
    ...outcome,
    status: 'failed',
    observation: `${outcome.observation} ${found.observation}`.trim(),
    error: found.error,
  };
}

function stuckFromSnaps(before: LoadingSnap, after: LoadingSnap): UiDefect | undefined {
  const appeared = after.keys.filter(key => !before.keys.includes(key));
  if (appeared.length === 0) return undefined;
  return {
    error: 'stuck-loading',
    observation: `A loading indicator stayed visible after the action (${appeared[0]}).`,
  };
}

async function stuckLoadingDefect(page: Page, ctx: UiDefectContext): Promise<UiDefect | undefined> {
  if (!ctx.before) return undefined;
  const after = await snapshotLoading(page);
  const first = stuckFromSnaps(ctx.before, after);
  if (!first) return undefined;
  await new Promise(resolve => setTimeout(resolve, 500));
  const settled = await snapshotLoading(page);
  return stuckFromSnaps(ctx.before, settled);
}

async function rawMarkupDefect(page: Page): Promise<UiDefect | undefined> {
  const hit = await page.evaluate(readRawMarkup).catch(() => '');
  if (!hit) return undefined;
  return {
    error: 'raw-markup',
    observation: `Visible text includes unrendered markup (${hit}).`,
  };
}

async function numericCorruptionDefect(page: Page): Promise<UiDefect | undefined> {
  const hit = await page.evaluate(readNumericCorruption).catch(() => '');
  if (!hit) return undefined;
  return {
    error: 'numeric-corruption',
    observation: `Visible price, total, or quantity is corrupted (${hit}).`,
  };
}

async function unhandledClientErrorDefect(page: Page, ctx: UiDefectContext): Promise<UiDefect | undefined> {
  const pageUrl = ctx.pageUrl || safeUrl(page);
  const hit = (ctx.network || []).find(item => isUnhandledActionClientError(item, pageUrl));
  if (!hit?.status) return undefined;
  const after = await snapshotFeedback(page);
  if (feedbackHandledClientError(ctx.beforeFeedback, after)) return undefined;
  return {
    error: `http-${hit.status}`,
    observation: `${hit.method || 'GET'} ${hit.url} returned HTTP ${hit.status} and the page showed no error.`,
  };
}

export function isUnhandledActionClientError(item: NetworkFailureEvidence, pageUrl: string): boolean {
  if (!item.url || !pageUrl) return false;
  if (!isSameCrawlSite(item.url, pageUrl)) return false;
  if (isThirdPartyClientNoise(item.url, pageUrl, item.status)) return false;
  if (isBackgroundPrefetchOrTelemetry(item.url, pageUrl)) return false;
  const type = (item.resourceType || '').toLowerCase();
  if (type && type !== 'xhr' && type !== 'fetch' && type !== 'document') return false;
  const status = item.status ?? 0;
  if (status < 400 || status >= 500) return false;
  if (SKIP_CLIENT_STATUS.has(status)) return false;
  if (status === 403 && type !== 'document') return false;
  if (/favicon\.ico|apple-touch-icon/i.test(item.url)) return false;
  return true;
}

export { isBackgroundPrefetchOrTelemetry };

const REJECTION = /\b(not valid|invalid|incorrect|required|cannot|can't|failed|error|expired|not found|doesn't exist|does not exist|must be|please enter|try again|unable to|could not|couldn't|went wrong|rejected|denied)\b/i;

export function feedbackHandledClientError(before: FeedbackSnap | undefined, after: FeedbackSnap): boolean {
  const beforeRegions = normalise(before?.regions || '');
  const afterRegions = normalise(after.regions || '');
  if (afterRegions && afterRegions !== beforeRegions) return true;
  if (afterRegions && REJECTION.test(afterRegions)) return true;
  const beforeBody = normalise(before?.body || '');
  const afterBody = normalise(after.body || '');
  if (afterBody && afterBody !== beforeBody && REJECTION.test(afterBody)) {
    const added = afterBody.replace(beforeBody, ' ');
    if (REJECTION.test(added) || REJECTION.test(afterBody)) return true;
  }
  if (afterBody && REJECTION.test(afterBody) && beforeBody && REJECTION.test(beforeBody)) return true;
  if (!before && REJECTION.test(afterBody)) return true;
  return false;
}

function normalise(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

function safeUrl(page: Page): string {
  try { return page.url(); } catch { return ''; }
}

/** Runs in the page. Kept as a function declaration so Playwright can serialize it. */
function readLoadingSnap(): LoadingSnap {
  function shown(el: Element): boolean {
    const html = el as HTMLElement;
    if (html.hidden) return false;
    if (typeof html.checkVisibility === 'function') {
      if (!html.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    } else {
      let node: HTMLElement | null = html;
      while (node) {
        const style = window.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        node = node.parentElement;
      }
    }
    const rect = html.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  }

  function keyFor(el: Element, reason: string): string {
    const id = el.id ? `#${el.id}` : '';
    const role = el.getAttribute('role') || '';
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/).slice(0, 2).join('.');
    return `${reason}:${el.tagName.toLowerCase()}${id}${role ? `[role=${role}]` : ''}${cls ? `.${cls}` : ''}`;
  }

  const keys: string[] = [];
  const seen = new Set<Element>();
  const candidates = Array.from(document.querySelectorAll([
    '[role="progressbar"]',
    '[aria-busy="true"]',
    '[aria-live="polite"]',
    '[aria-label*="loading" i]',
    '[aria-label*="typing" i]',
    '[data-loading="true"]',
    '[data-testid*="typing" i]',
    '.spinner',
    '.loading',
    '.loader',
    '[class*="spinner"]',
    '[class*="loading"]',
    '[class*="typing"]',
  ].join(', ')));

  for (const el of candidates) {
    if (!shown(el) || seen.has(el)) continue;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    const cls = `${el.getAttribute('class') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-testid') || ''}`.toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    const busy = el.getAttribute('aria-busy') === 'true' || el.getAttribute('data-loading') === 'true';
    const determinate = role === 'progressbar' && (
      el.hasAttribute('aria-valuenow')
      || el.hasAttribute('aria-valuemax')
      || /\b\d+\s*(?:of|\/)\s*\d+\b/i.test(text)
      || /\b\d+\s*%/.test(text)
      || /\bdone\b/i.test(text)
    );
    if (determinate && !busy) continue;
    const progress = role === 'progressbar' && !determinate;
    const named = /\b(spinner|loader|loading|typing)\b/.test(cls);
    const spoken = /^(loading|please wait|typing)\b/i.test(text) || /\btyping[.…]*$/i.test(text) || /^[.…·•]{1,6}$/.test(text);
    if (!busy && !progress && !named && !spoken) continue;
    if (!busy && !progress && !spoken && named && text.length > 40) continue;
    seen.add(el);
    keys.push(keyFor(el, busy ? 'busy' : progress ? 'progress' : spoken ? 'text' : 'spinner'));
  }

  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && shown(parent)) {
      const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^(loading|please wait)([.…]*)$/i.test(text) || /^typing[.…]*$/i.test(text)) {
        const key = keyFor(parent, 'text');
        if (!keys.includes(key)) keys.push(key);
      }
    }
    node = walker.nextNode();
  }

  const textLen = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().length;
  return { keys, textLen };
}

function readRawMarkup(): string {
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'KBD', 'SAMP']);
  const tag = /<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s[^>]*)?>/i;
  const escaped = /&lt;\/?[a-z][a-z0-9]*(?:\s[^&]*?)?&gt;/i;
  const fence = /```/;
  const bold = /\*\*[^*]+\*\*/;
  const mustache = /\{\{[^}]{1,80}\}\}/;
  const interp = /\$\{[^}]{1,80}\}/;
  const prose = Array.from(document.querySelectorAll('article, main, [role="log"], [role="article"], .message, .chat, .comment, p, li, blockquote, pre, code, h1, h2, h3, header, nav, button, [role="button"]'));
  const roots = prose.length > 0 ? prose : [document.body || document.documentElement];

  const inCodeSurface = (el: Element | null): boolean => {
    if (!el) return false;
    return Boolean(el.closest([
      'code', 'pre', 'kbd', 'samp',
      '.highlight', '.astro-code',
      '[class*="prism"]', '[class*="shiki"]', '[class*="hljs"]',
      '[class*="highlight"]', '[class*="code-block"]', '[class*="codeblock"]',
    ].join(', ')));
  };

  const isPlaceholderTag = (raw: string, surrounding: string): boolean => {
    const inner = raw.replace(/^<\/?/, '').replace(/\/?>$/, '').trim().split(/\s+/)[0] || '';
    if (!inner) return false;
    if (/^(id|slug|token|name|email|uuid|key|value|path|url|user|item|type|hash|code)$/i.test(inner)) return true;
    if (/\*$/.test(inner) || /-\*$/.test(raw) || /<\s*[a-z][\w]*-\*\s*>/i.test(surrounding)) return true;
    if (/^[a-z][\w]*-[\w*-]+$/i.test(inner) && /\b(element|custom element|registers?|component)s?\b/i.test(surrounding)) return true;
    if (/^[A-Z][A-Za-z0-9]+$/.test(inner)) return true;
    if (new RegExp(`(?:^|[^\\w])[\\w.-]*<${inner}>@`, 'i').test(surrounding)) return true;
    if (/https?:\/\/[^\s]+\/<[a-z0-9]+>/i.test(surrounding)) return true;
    if (/<(?:code|pre|kbd|samp)\b[^>]*>[\s\S]{0,80}<\/(?:code|pre|kbd|samp)>/i.test(surrounding)) return true;
    return false;
  };

  const firstReportableTag = (
    text: string,
    pattern: RegExp,
    inChat: boolean,
    ignore: (raw: string, surrounding: string) => boolean,
  ): string => {
    const finder = new RegExp(pattern.source, 'gi');
    let match = finder.exec(text);
    while (match) {
      if (/[a-z]/i.test(match[0]) && (inChat || !ignore(match[0], text))) return match[0];
      match = finder.exec(text);
    }
    return '';
  };

  const looksLikeFrameworkSample = (text: string): boolean => {
    if (/\{[\s]*[A-Za-z_$][\w.$]*[\s]*\}/.test(text) && /<\/?[A-Za-z]/.test(text)) return true;
    const components = text.match(/<[A-Z][A-Za-z0-9]+>/g) || [];
    return components.length >= 1 && /component|jsx|astro|react|vue|svelte/i.test(text);
  };

  const tokenInsideBackticks = (text: string, token: string): boolean => {
    const spans = text.match(/`[^`]+`/g) || [];
    return spans.some(span => span.includes(token));
  };

  const documentedTemplateExample = (text: string, token: string): boolean => {
    if (tokenInsideBackticks(text, token)) return true;
    if (/\|?\s*default\s*:/i.test(token)) return true;
    const at = text.indexOf(token);
    const window = at >= 0 ? text.slice(Math.max(0, at - 80), at + token.length + 24) : text;
    return /\b(?:e\.g\.|eg,|example|merge tags?|personalization|fallback)\b/i.test(window);
  };

  const firstUndocumentedTemplate = (text: string, pattern: RegExp): string => {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    const finder = new RegExp(pattern.source, flags);
    let match = finder.exec(text);
    while (match) {
      if (!documentedTemplateExample(text, match[0])) return match[0];
      match = finder.exec(text);
    }
    return '';
  };

  for (const root of roots) {
    if (!root) continue;
    const inChat = Boolean(root.closest('[role="log"], .chat, .message, [class*="assistant" i]'));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      if (!parent) {
        node = walker.nextNode();
        continue;
      }
      const coded = inCodeSurface(parent);
      if (!inChat && (skip.has(parent.tagName) || parent.closest('script, style, textarea, kbd, samp') || coded)) {
        node = walker.nextNode();
        continue;
      }
      if (skip.has(parent.tagName) || parent.closest('script, style, textarea')) {
        node = walker.nextNode();
        continue;
      }
      const style = window.getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') {
        node = walker.nextNode();
        continue;
      }
      const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
      const tagsInText = text.match(new RegExp(tag.source, 'gi')) || [];
      const onlyPlaceholders = tagsInText.length > 0 && tagsInText.every(item => isPlaceholderTag(item, text));
      if (!inChat && (looksLikeFrameworkSample(text) || onlyPlaceholders)) {
        node = walker.nextNode();
        continue;
      }
      const tagged = firstReportableTag(text, tag, inChat, isPlaceholderTag);
      if (tagged) return tagged.slice(0, 40);
      const entity = text.match(escaped);
      if (entity) return entity[0].slice(0, 40);
      const leakedMustache = !coded ? firstUndocumentedTemplate(text, mustache) : '';
      if (leakedMustache) return leakedMustache.slice(0, 40);
      const leakedInterp = !coded ? firstUndocumentedTemplate(text, interp) : '';
      if (leakedInterp) return leakedInterp.slice(0, 40);
      if (!coded && /\[object Object\]/.test(text)) return '[object Object]';
      if (!coded && /^(undefined|null)$/i.test(text) && parent.closest('h1, h2, h3, header, nav, button, [role="button"], .price, .total, [class*="price"], [class*="total"]')) {
        return text;
      }
      if ((inChat || coded) && fence.test(text) && text.length < 400) return '```';
      if (inChat && bold.test(text) && text.length < 400) return '**';
      if (!coded && fence.test(text) && text.length < 400) return '```';
      node = walker.nextNode();
    }
  }
  return '';
}

function readNumericCorruption(): string {
  const inCode = (el: Element | null): boolean => Boolean(el?.closest('code, pre, kbd, samp'));
  const labeledNan = /\b(?:grand\s+)?(?:total|subtotal|price|qty|quantity|amount|cost)\b\s*[:\-]?\s*\$?NaN\b/i;
  const prose = /\b(?:makes?|made|became|becomes|describ(?:e|es|ed)|historical|benchmark|defect|bug[- ]?\d+|example|e\.g\.|such as|reads?|says?|mentions?|prose|documentation)\b/i;
  const renderedNan = (raw: string): string => {
    const blob = (raw || '').replace(/\s+/g, ' ').trim();
    if (!blob || !/\bNaN\b/.test(blob) || prose.test(blob) || /`[^`]*NaN[^`]*`/.test(blob)) return '';
    if (blob.length > 48 && /\b(?:the|a|an|when|if|because)\b/i.test(blob)) return '';
    const dollar = blob.match(/\$NaN\b/);
    if (dollar) return dollar[0];
    const labeled = blob.match(labeledNan);
    if (labeled) return labeled[0];
    if (/^\$?NaN$/.test(blob)) return blob;
    return '';
  };
  const metricSelector = 'td, th, [class*="price" i], [class*="total" i], [class*="qty" i], [class*="quantity" i], [class*="badge" i], [class*="metric" i], [data-price], [data-total], [data-qty]';
  for (const el of Array.from(document.querySelectorAll(metricSelector))) {
    if (inCode(el)) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const value = (el.textContent || '').replace(/\s+/g, ' ').trim();
    const metric = renderedNan(value) || (/^\$?NaN$/.test(value) ? value : '');
    if (metric) return metric;
  }

  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && !inCode(parent) && !parent.closest('script, style, textarea')) {
      const style = window.getComputedStyle(parent);
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        const hit = renderedNan(node.textContent || '');
        if (hit) return hit;
      }
    }
    node = walker.nextNode();
  }

  const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
  const nan = renderedNan(text);
  if (nan) return nan;
  const numericContext = /(?:[$€£₹]\s*-?Infinity\b|\b(?:total|subtotal|price|qty|quantity|cart|discount|count|amount|cost|sum)\b[^.\n]{0,24}-?Infinity\b|-?Infinity\s*%|\b(?:total|subtotal|price|qty|quantity)\b)/i;
  const metricNodes = Array.from(document.querySelectorAll('td, th, [class*="price" i], [class*="total" i], [class*="qty" i], [class*="badge" i], [class*="metric" i], [data-price], [data-total]'));
  for (const el of metricNodes) {
    const value = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (/^-?\$?Infinity$/.test(value) || /(?:[$€£₹]\s*)-?Infinity\b/.test(value)) return value.slice(0, 40);
  }
  const infNear = text.match(/(?:[$€£₹]\s*-?Infinity\b|\b(?:total|subtotal|price|qty|quantity|cart|discount|count|amount)\b\s*[:\-]?\s*-?\$?Infinity\b|-?Infinity\s*%)/i);
  if (infNear) return infNear[0];
  if (/^-?Infinity$/.test(text.trim()) && numericContext.test(text)) return text.trim();
  const qty = text.match(/\b(?:qty|quantity)\s*[:\-]?\s*(-\d+)\b/i);
  if (qty) return qty[0];

  const fields = Array.from(document.querySelectorAll('input[type="number"], input[name*="qty" i], input[name*="quantity" i]'));
  for (const el of fields) {
    const input = el as HTMLInputElement;
    const blob = `${input.name || ''} ${input.id || ''} ${input.getAttribute('aria-label') || ''} ${input.placeholder || ''}`.toLowerCase();
    if (!/qty|quantity|amount|count/.test(blob) && input.type !== 'number') continue;
    if (/qty|quantity/.test(blob) && /^-/.test(input.value || '')) return `quantity ${input.value}`;
  }
  const badges = Array.from(document.querySelectorAll('[class*="qty" i], [class*="quantity" i], [data-qty], [aria-label*="quantity" i]'));
  for (const el of badges) {
    const value = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (/^-\d+$/.test(value)) return `quantity ${value}`;
  }
  return '';
}

function readFeedbackSnap(): FeedbackSnap {
  const shown = (el: Element) => {
    const html = el as HTMLElement;
    if (html.hidden) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return ((el.textContent || '').replace(/\s+/g, ' ').trim()).length > 0;
  };
  const regions = Array.from(document.querySelectorAll([
    '[role="alert"]',
    '[role="status"]',
    '[aria-live]',
    '[aria-invalid="true"]',
    '.error',
    '.status',
    '[class*="error"]',
    '[class*="status"]',
    '[id*="status" i]',
    '[id*="error" i]',
    'form .help, form .hint, form output',
  ].join(', ')))
    .filter(shown)
    .map(el => (el.textContent || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' | ');
  return {
    regions,
    body: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 4000),
  };
}
