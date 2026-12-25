/**
 * State-aware UI defect oracles.
 *
 * These checks run after an action settles. They look for a clearly broken
 * page state: a loading indicator that appeared for this action and never
 * finished, raw markup painted as prose, NaN / Infinity / negative quantity
 * in visible totals, or a same-origin XHR/fetch 4xx with no user-facing
 * error. Decorative widgets that were already on the page are ignored.
 */

import type { Page } from 'playwright';
import { isSameCrawlSite } from '../explorer/queue.js';
import type { NetworkFailureEvidence } from '../types.js';
import type { ActionOutcome } from './actions.js';
import { flushStepEvents } from './evidence.js';

/** Bounded wait after an action before a still-visible spinner is a defect. */
export const LOADING_SETTLE_MS = 2_500;

const SKIP_CLIENT_STATUS = new Set([401, 403, 429]);

export interface LoadingSnap {
  keys: string[];
  textLen: number;
}

export interface UiDefect {
  error: string;
  observation: string;
}

export interface UiDefectContext {
  pageUrl: string;
  before?: LoadingSnap;
  network?: NetworkFailureEvidence[];
  /** Happy-path flows fail on an unhandled same-origin 4xx. Auth-negative flows do not. */
  happyPath?: boolean;
  settleMs?: number;
}

export async function snapshotLoading(page: Page): Promise<LoadingSnap> {
  return page.evaluate(readLoadingSnap).catch(() => ({ keys: [], textLen: 0 }));
}

/**
 * After the action, wait briefly for a spinner that this action started.
 * A spinner that was already visible is not attributed to the action.
 */
export async function waitForActionLoading(
  page: Page,
  before: LoadingSnap,
  settleMs = LOADING_SETTLE_MS,
): Promise<LoadingSnap> {
  await page.waitForLoadState('networkidle', { timeout: Math.min(settleMs, 1_200) }).catch(() => {});
  const started = Date.now();
  let now = await snapshotLoading(page);
  while (Date.now() - started < settleMs) {
    const appeared = now.keys.filter(key => !before.keys.includes(key));
    if (appeared.length === 0) return now;
    if (now.textLen > before.textLen + 8) return now;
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
  if (outcome.status === 'skipped' && (outcome.error === 'locator-unresolved' || outcome.error === 'sensitive-submit' || outcome.error === 'oauth-navigation')) {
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
  if (after.textLen > before.textLen + 8) return undefined;
  return {
    error: 'stuck-loading',
    observation: `A loading indicator stayed visible after the action (${appeared[0]}).`,
  };
}

async function stuckLoadingDefect(page: Page, ctx: UiDefectContext): Promise<UiDefect | undefined> {
  if (!ctx.before) return undefined;
  const after = await snapshotLoading(page);
  return stuckFromSnaps(ctx.before, after);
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
  const visibleError = await page.evaluate(readVisibleError).catch(() => false);
  if (visibleError) return undefined;
  return {
    error: `http-${hit.status}`,
    observation: `${hit.method || 'GET'} ${hit.url} returned HTTP ${hit.status} and the page showed no error.`,
  };
}

export function isUnhandledActionClientError(item: NetworkFailureEvidence, pageUrl: string): boolean {
  if (!item.url || !pageUrl) return false;
  if (!isSameCrawlSite(item.url, pageUrl)) return false;
  const type = (item.resourceType || '').toLowerCase();
  if (type && type !== 'xhr' && type !== 'fetch' && type !== 'document') return false;
  const status = item.status ?? 0;
  if (status < 400 || status >= 500) return false;
  if (SKIP_CLIENT_STATUS.has(status)) return false;
  if (/favicon\.ico|apple-touch-icon/i.test(item.url)) return false;
  return true;
}

function safeUrl(page: Page): string {
  try { return page.url(); } catch { return ''; }
}

/** Runs in the page. Kept as a function declaration so Playwright can serialize it. */
function readLoadingSnap(): LoadingSnap {
  function shown(el: Element): boolean {
    const html = el as HTMLElement;
    if (html.hidden) return false;
    const style = window.getComputedStyle(html);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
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
    const cls = `${el.getAttribute('class') || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    const busy = el.getAttribute('aria-busy') === 'true';
    const progress = role === 'progressbar';
    const named = /\b(spinner|loader|loading|typing)\b/.test(cls);
    const spoken = /^(loading|please wait|typing)\b/i.test(text) || /\btyping[.…]*$/i.test(text);
    if (!busy && !progress && !named && !spoken) continue;
    // A static decorative icon with no busy/progress/loading wording is ignored.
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
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'KBD', 'SAMP']);
  const tag = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/i;
  const fence = /```/;
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (!parent) {
      node = walker.nextNode();
      continue;
    }
    if (skip.has(parent.tagName) || parent.closest('code, pre, script, style, textarea, kbd, samp')) {
      node = walker.nextNode();
      continue;
    }
    const style = window.getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden') {
      node = walker.nextNode();
      continue;
    }
    const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    const tagged = text.match(tag);
    if (tagged) return tagged[0].slice(0, 40);
    if (fence.test(text) && text.length < 400) return '```';
    node = walker.nextNode();
  }
  return '';
}

function readNumericCorruption(): string {
  const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
  const nan = text.match(/\$?\bNaN\b/);
  if (nan) return nan[0];
  const inf = text.match(/(?:^|[^\w])(-?\$?\bInfinity\b)/);
  if (inf && /price|total|amount|qty|quantity|cart|cost|sum|subtotal|\$/i.test(text)) {
    return inf[1] || 'Infinity';
  }
  const qty = text.match(/\b(?:qty|quantity)\s*[:\-]?\s*(-\d+)\b/i);
  if (qty) return qty[0];

  const fields = Array.from(document.querySelectorAll('input[type="number"], input[name*="qty" i], input[name*="quantity" i]'));
  for (const el of fields) {
    const input = el as HTMLInputElement;
    const blob = `${input.name || ''} ${input.id || ''} ${input.getAttribute('aria-label') || ''} ${input.placeholder || ''}`.toLowerCase();
    if (!/qty|quantity|amount|count/.test(blob) && input.type !== 'number') continue;
    if (/qty|quantity/.test(blob) && /^-/.test(input.value || '')) return `quantity ${input.value}`;
  }
  return '';
}

function readVisibleError(): boolean {
  const errorish = /\b(error|invalid|failed|unable to|could not|couldn't|not found|something went wrong|try again|went wrong|required)\b/i;
  const shown = (el: Element) => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return ((el.textContent || '').replace(/\s+/g, ' ').trim()).length > 0;
  };
  const alerts = Array.from(document.querySelectorAll('[role="alert"], [role="status"], [aria-invalid="true"]')).filter(shown);
  if (alerts.some(el => errorish.test(el.textContent || '') || el.getAttribute('aria-invalid') === 'true')) return true;
  const text = (document.body?.innerText || '').slice(0, 4000);
  return errorish.test(text);
}
