/**
 * Async search UIs can flash "No results found" before the real hits paint.
 * Wait inside the active search container, not across unrelated page lists.
 */

import type { Page } from 'playwright';
import type { CompactPageState } from '../explorer/observe.js';

export const SEARCH_SETTLE_MS = 4_000;
const POLL_MS = 250;
const EMPTY_RESULTS = /\b(no results found|no results|0 results|nothing found|no matches|did not match)\b/i;

export function stepLooksLikeSearch(text: string | undefined): boolean {
  return /\b(search|query|filter|find)\b/i.test(text || '');
}

export function pageShowsEmptySearchResults(text: string): boolean {
  return EMPTY_RESULTS.test(text || '');
}

export interface SearchScopeSnap {
  present: boolean;
  text: string;
  hits: number;
  empty: boolean;
  loading: boolean;
  query: boolean;
  modalOpen: boolean;
}

export async function settleEmptySearchResults(page: Page, budgetMs = SEARCH_SETTLE_MS): Promise<SearchScopeSnap> {
  const started = Date.now();
  let snap = await readSearchScope(page);
  if (searchScopeSettled(snap)) return snap;
  while (Date.now() - started < budgetMs) {
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
    snap = await readSearchScope(page);
    if (snap.hits > 0) return snap;
  }
  return snap;
}

export async function refreshStaleNoResultsState(
  page: Page,
  state: CompactPageState,
): Promise<CompactPageState> {
  if (!pageShowsEmptySearchResults(state.visibleText)) return state;
  const live = await readSearchScope(page);
  const body = await page.locator('body').innerText().catch(() => state.visibleText);
  if (live.hits > 0 || !pageShowsEmptySearchResults(`${live.text}\n${body}`)) {
    return {
      ...state,
      visibleText: body.replace(/\s+/g, ' ').trim().slice(0, 2500) || state.visibleText,
    };
  }
  return state;
}

export function refreshStaleNoResultsObservation(observation: string, liveText: string): string {
  if (!pageShowsEmptySearchResults(observation)) return observation;
  if (pageShowsEmptySearchResults(liveText)) return observation;
  return `${observation} Settled search results replaced a transient empty-results message.`.trim();
}

function searchScopeSettled(snap: SearchScopeSnap): boolean {
  if (snap.hits > 0) return true;
  if (!snap.present) return true;
  // A visible search box with no query is not an in-flight search.
  if (!snap.query && !snap.empty && !snap.loading && !snap.modalOpen) return true;
  // Keep polling while the scoped UI is blank, loading, or showing a
  // transient empty-results message. Unrelated page lists must not end the wait.
  return false;
}

export async function readSearchScope(page: Page): Promise<SearchScopeSnap> {
  return page.evaluate(() => {
    const emptyRe = /\b(no results found|no results|0 results|nothing found|no matches|did not match)\b/i;
    const visible = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const html = el as HTMLElement;
      if (html.hidden) return false;
      const style = window.getComputedStyle(html);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return true;
    };
    const searchInput = (): HTMLInputElement | null => {
      const active = document.activeElement;
      if (active && (active instanceof HTMLInputElement || active.getAttribute('role') === 'searchbox' || active.getAttribute('role') === 'combobox')) {
        const input = active as HTMLInputElement;
        const blob = `${input.type || ''} ${input.name || ''} ${input.id || ''} ${input.placeholder || ''} ${input.getAttribute('aria-label') || ''} ${input.getAttribute('role') || ''}`;
        if (/search|query|combobox|searchbox/i.test(blob) || input.type === 'search') return input;
      }
      const candidates = Array.from(document.querySelectorAll('input[type="search"], input[name="q"], [role="searchbox"], [role="combobox"], input[placeholder*="search" i], input[aria-label*="search" i]')) as HTMLInputElement[];
      return candidates.find(el => visible(el) && (el.value || '').trim()) || candidates.find(visible) || null;
    };
    const input = searchInput();
    const ownedId = input?.getAttribute('aria-controls') || input?.getAttribute('aria-owns') || '';
    const owned = ownedId ? document.getElementById(ownedId) : null;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"]), .DocSearch-Modal, .DocSearch-Dropdown, [aria-modal="true"]'));
    const dialog = dialogs.find(node => visible(node) && (!input || node.contains(input) || node.querySelector('input, [role="searchbox"], [role="combobox"]')))
      || dialogs.find(visible)
      || null;
    const form = input?.closest('form, [role="search"], .search, [class*="search" i]') || null;
    const container = dialog
      || (visible(owned) ? owned : null)
      || form
      || input?.parentElement
      || null;
    const query = Boolean((input?.value || '').trim());
    if (!container) {
      return { present: query, text: '', hits: 0, empty: false, loading: query, query, modalOpen: false };
    }
    const text = ((container as HTMLElement).innerText || container.textContent || '').replace(/\s+/g, ' ').trim();
    const resultsRoot = container.querySelector('[role="listbox"], .DocSearch-Hits, .DocSearch-Dropdown, #hits, [id*="result" i], [class*="results" i], [class*="hits" i]') || container;
    const hitNodes = Array.from(resultsRoot.querySelectorAll('[role="option"], .DocSearch-Hit, .DocSearch-Hits li, [class*="hit" i], li, article'));
    const hits = hitNodes.filter(node => {
      if (!visible(node)) return false;
      if (node.closest('.DocSearch-Footer, footer, [class*="footer" i]')) return false;
      const value = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (value.length < 3) return false;
      return !emptyRe.test(value);
    }).length;
    const loading = Boolean(
      container.querySelector('[aria-busy="true"], [role="progressbar"], .DocSearch-Loading, [class*="loading" i], [class*="spinner" i]'),
    ) || (!text && query);
    return {
      present: true,
      text: text.slice(0, 500),
      hits,
      empty: emptyRe.test(text),
      loading,
      query,
      modalOpen: Boolean(dialog),
    };
  }).catch(() => ({ present: false, text: '', hits: 0, empty: false, loading: false, query: false, modalOpen: false }));
}
