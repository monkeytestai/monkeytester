/**
 * Async search UIs can flash "No results found" before the real hits paint.
 * Wait a short bounded window before treating empty-results copy as final.
 */

import type { Page } from 'playwright';

export const SEARCH_SETTLE_MS = 3_500;
const POLL_MS = 250;
const EMPTY_RESULTS = /\b(no results found|no results|0 results|nothing found|no matches|did not match)\b/i;

export function stepLooksLikeSearch(text: string | undefined): boolean {
  return /\b(search|query|filter|find)\b/i.test(text || '');
}

export function pageShowsEmptySearchResults(text: string): boolean {
  return EMPTY_RESULTS.test(text || '');
}

export async function settleEmptySearchResults(page: Page, budgetMs = SEARCH_SETTLE_MS): Promise<void> {
  const started = Date.now();
  let text = await readVisible(page);
  if (!pageShowsEmptySearchResults(text)) return;
  while (Date.now() - started < budgetMs) {
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
    text = await readVisible(page);
    if (!pageShowsEmptySearchResults(text)) return;
    if (await resultItemsVisible(page)) return;
  }
}

async function readVisible(page: Page): Promise<string> {
  return page.locator('body').innerText().catch(() => '');
}

async function resultItemsVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('li, article, [role="listitem"], [role="option"], [class*="result" i], [class*="hit" i]'));
    return nodes.some(node => {
      const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (text.length < 3) return false;
      if (/\b(no results found|no results|0 results|nothing found)\b/i.test(text)) return false;
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return true;
    });
  }).catch(() => false);
}
