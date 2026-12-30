/**
 * Remember the live email value typed before submit.
 *
 * After an invalid-email submit the page may reload and clear the field.
 * The pre-submit value is the evidence that the malformed probe actually ran.
 */

import type { Page } from 'playwright';

const typed = new WeakMap<Page, string>();

export function rememberTypedEmail(page: Page, value: string | undefined): void {
  const next = (value || '').trim();
  if (!next) return;
  typed.set(page, next);
}

export function rememberedTypedEmail(page: Page): string {
  return typed.get(page) || '';
}

export function isMalformedEmailValue(value: string | undefined): boolean {
  const text = (value || '').trim();
  if (!text) return false;
  return /\bnot-an-email\b/i.test(text) || !text.includes('@');
}

export async function readLiveEmailValue(page: Page): Promise<string> {
  return page.evaluate(() => {
    const fields = Array.from(document.querySelectorAll('input[type="email"], input[name*="email" i], input[autocomplete="email"], input[id*="email" i]')) as HTMLInputElement[];
    const live = fields.map(input => (input.value || '').trim()).find(Boolean);
    return live || '';
  }).catch(() => '');
}

export function urlShowsMalformedEmail(url: string | undefined): boolean {
  const raw = url || '';
  if (/\bnot-an-email\b/i.test(raw)) return true;
  try {
    const parsed = new URL(raw);
    for (const [key, value] of parsed.searchParams) {
      if (/email/i.test(key) && isMalformedEmailValue(value)) return true;
    }
  } catch { /* keep */ }
  return false;
}
