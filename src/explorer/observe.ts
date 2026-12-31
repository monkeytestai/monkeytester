/**
 * Compact structured DOM observation for the closed-loop exploratory phase.
 * Password and secret field values are omitted. The snapshot is small enough
 * to send to the planner model on each turn.
 */

import type { Page } from 'playwright';
import { activateFlutterSemantics } from '../browser/flutterSemantics.js';
import { extractOnPageHints, type OnPageHint } from '../planner/playbooks.js';

export interface ObservedControl {
  kind: string;
  label: string;
  disabled?: boolean;
}

export interface ObservedInput {
  type?: string;
  label?: string;
  name?: string;
  value?: string;
}

export interface CompactPageState {
  url: string;
  headings: string[];
  alerts: string[];
  controls: ObservedControl[];
  inputs: ObservedInput[];
  hints: OnPageHint[];
  totals: string[];
  counts: string[];
  /** Visible list, card, or row count when the page exposes one. */
  itemCount?: number;
  /** Rendered chat or message-log text, when the page has one. Additive. */
  messageLog?: string;
  visibleText: string;
  consoleErrors: string[];
  networkErrors: string[];
}

const SECRET_FIELD = /password|passwd|secret|token|otp|credential/i;

export async function observePage(
  page: Page,
  extras: { consoleErrors?: string[]; networkErrors?: string[] } = {},
): Promise<CompactPageState> {
  await activateFlutterSemantics(page);
  const raw = await page.evaluate(readCompactDom).catch(() => emptyDom(safeUrl(page)));
  const hints = extractOnPageHints(raw.visibleText, raw.controls.map(control => control.label));
  return {
    ...raw,
    hints,
    consoleErrors: (extras.consoleErrors ?? []).slice(0, 8),
    networkErrors: (extras.networkErrors ?? []).slice(0, 8),
  };
}

export function compactStateForPrompt(state: CompactPageState): string {
  return JSON.stringify({
    url: state.url,
    headings: state.headings.slice(0, 8),
    alerts: state.alerts.slice(0, 6),
    controls: state.controls.slice(0, 20),
    inputs: state.inputs.slice(0, 12).map(input => ({
      type: input.type,
      label: input.label,
      name: input.name,
      value: SECRET_FIELD.test(`${input.type || ''} ${input.name || ''} ${input.label || ''}`) ? '[redacted]' : input.value,
    })),
    hints: state.hints.map(hint => ({ kind: hint.kind, value: hint.value })),
    totals: state.totals.slice(0, 8),
    counts: state.counts.slice(0, 8),
    text: state.visibleText.slice(0, 1200),
    consoleErrors: state.consoleErrors,
    networkErrors: state.networkErrors,
  });
}

export function visibleTextDiff(before: CompactPageState, after: CompactPageState): { added: string; removed: string } {
  const beforeTokens = tokenSet(before.visibleText);
  const afterTokens = tokenSet(after.visibleText);
  const added = [...afterTokens].filter(token => !beforeTokens.has(token)).slice(0, 40).join(' ');
  const removed = [...beforeTokens].filter(token => !afterTokens.has(token)).slice(0, 40).join(' ');
  return { added, removed };
}

function tokenSet(text: string): Set<string> {
  return new Set(
    text.toLowerCase().split(/[^a-z0-9$€£.+-]+/i).map(token => token.trim()).filter(token => token.length >= 2),
  );
}

function emptyDom(url: string): Omit<CompactPageState, 'hints' | 'consoleErrors' | 'networkErrors'> {
  return {
    url,
    headings: [],
    alerts: [],
    controls: [],
    inputs: [],
    totals: [],
    counts: [],
    itemCount: 0,
    messageLog: '',
    visibleText: '',
  };
}

function safeUrl(page: Page): string {
  try { return page.url(); } catch { return ''; }
}

/** Runs in the page. Kept as a function declaration so Playwright can serialize it. */
function readCompactDom(): Omit<CompactPageState, 'hints' | 'consoleErrors' | 'networkErrors'> {
  const shown = (el: Element) => {
    const html = el as HTMLElement;
    if (html.hidden) return false;
    const style = window.getComputedStyle(html);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = html.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  };
  const textOf = (el: Element) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const all = (selector: string) => {
    const seen = new Set<Element>();
    const out: Element[] = [];
    const add = (nodes: ArrayLike<Element>) => {
      for (const node of Array.from(nodes)) {
        if (seen.has(node)) continue;
        seen.add(node);
        out.push(node);
      }
    };
    add(document.querySelectorAll(selector));
    for (const host of Array.from(document.querySelectorAll('flutter-view, flt-glass-pane, flt-semantics-host'))) {
      if (host.shadowRoot) add(host.shadowRoot.querySelectorAll(selector));
    }
    return out;
  };

  const headings = all('h1, h2, h3, [role="heading"]')
    .filter(shown)
    .map(textOf)
    .filter(Boolean)
    .slice(0, 10);

  const alerts = all('[role="alert"], [role="status"], [aria-live], .error, [class*="error"]')
    .filter(shown)
    .map(textOf)
    .filter(Boolean)
    .slice(0, 8);

  const controls: ObservedControl[] = [];
  for (const el of all('button, a, [role="button"], input[type="submit"], input[type="button"]')) {
    if (!shown(el) || controls.length >= 24) continue;
    const html = el as HTMLInputElement;
    const label = (html.innerText || html.value || el.getAttribute('aria-label') || el.getAttribute('title') || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!label) continue;
    controls.push({
      kind: el.tagName.toLowerCase() === 'a' ? 'link' : 'button',
      label: label.slice(0, 80),
      ...(html.disabled || el.getAttribute('aria-disabled') === 'true' ? { disabled: true } : {}),
    });
  }

  const inputs: ObservedInput[] = [];
  for (const el of all('input, textarea, select, [role="textbox"]:not(input)')) {
    if (!shown(el) || inputs.length >= 16) continue;
    const input = el as HTMLInputElement;
    const hinted = `${input.getAttribute('aria-label') || ''} ${textOf(el)}`;
    const type = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'
      ? (input.type || el.tagName)
      : (/password|passwd/i.test(hinted) ? 'password' : 'text')).toLowerCase();
    if (type === 'hidden' || type === 'submit' || type === 'button') continue;
    const labelled = input.labels && input.labels[0] ? textOf(input.labels[0]) : '';
    const label = labelled || input.getAttribute('aria-label') || input.placeholder || input.name || input.id || textOf(el) || '';
    const secret = /password|passwd|secret|token|otp/i.test(`${type} ${input.name || ''} ${label}`);
    inputs.push({
      type,
      label: label.slice(0, 60),
      name: input.name || undefined,
      value: secret ? undefined : (input.value || '').slice(0, 80),
    });
  }

  const visibleText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 2500);
  const totals = Array.from(visibleText.matchAll(/(?:total|subtotal|amount|price|discount)[^$€£\d-]{0,12}([$€£]?\s*-?\d+(?:[.,]\d{1,2})?|NaN|Infinity)/gi))
    .map(match => match[0].slice(0, 40))
    .slice(0, 8);
  const counts = Array.from(visibleText.matchAll(/\b(?:qty|quantity|items?|results?|count|cart)\s*[:\-]?\s*(-?\d+)\b/gi))
    .map(match => match[0].slice(0, 40))
    .slice(0, 8);
  const itemNodes = Array.from(document.querySelectorAll('li, article, [role="listitem"], [class*="card" i], [class*="item" i], tbody tr'))
    .filter(shown);
  const itemCount = itemNodes.length > 0 ? itemNodes.length : undefined;
  const log = document.querySelector('[role="log"], [class*="message-log" i], [class*="chat" i], [data-testid*="chat" i]');
  const messageLog = log ? textOf(log).slice(0, 1200) : '';

  return {
    url: location.href,
    headings,
    alerts,
    controls,
    inputs,
    totals,
    counts,
    itemCount,
    messageLog,
    visibleText,
  };
}
