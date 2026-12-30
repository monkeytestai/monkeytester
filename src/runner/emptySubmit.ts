/**
 * Empty-submit playbooks must actually empty the form.
 *
 * "Leave the form fields empty" is not a fill of one named control. Prefill
 * (a saved workspace name, a remembered email) stays in the DOM unless the
 * runner clears it. A submit of those leftover values is not an empty-submit
 * test, so a clean save is not a missing-validation bug.
 */

import type { Page } from 'playwright';

const LEAVE_EMPTY = /\bleave(?:\s+the)?(?:\s+form)?(?:\s+fields?)?\s+empty\b/i;

export function stepAsksToLeaveFormEmpty(text: string | undefined): boolean {
  return LEAVE_EMPTY.test((text || '').replace(/\s+/g, ' ').trim());
}

export interface EmptySubmitClearResult {
  cleared: number;
  remaining: string[];
  ok: boolean;
}

/**
 * Clear visible text-like inputs and textareas, then read the live DOM
 * values. `ok` is false when a field that should be empty still has a value.
 */
export async function clearFormFieldsForEmptySubmit(page: Page): Promise<EmptySubmitClearResult> {
  const cleared = await page.evaluate(clearEmptySubmitFields).catch(() => 0);
  const remaining = await page.evaluate(readNonEmptyFormFields).catch(() => ['(unreadable)']);
  return { cleared, remaining, ok: remaining.length === 0 };
}

/** Runs in the page. Kept as a function declaration so Playwright can serialize it. */
function clearEmptySubmitFields(): number {
  const skip = new Set([
    'hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color',
  ]);
  const shown = (el: Element) => {
    const html = el as HTMLElement;
    if (html.hidden) return false;
    const style = window.getComputedStyle(html);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = html.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  };
  let cleared = 0;
  for (const el of Array.from(document.querySelectorAll('input, textarea'))) {
    if (!shown(el)) continue;
    const input = el as HTMLInputElement | HTMLTextAreaElement;
    if (input.disabled || input.readOnly) continue;
    const type = ((input as HTMLInputElement).type || el.tagName).toLowerCase();
    if (skip.has(type)) continue;
    if (!(input.value || '').length) continue;
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    cleared += 1;
  }
  return cleared;
}

function readNonEmptyFormFields(): string[] {
  const skip = new Set([
    'hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color',
  ]);
  const shown = (el: Element) => {
    const html = el as HTMLElement;
    if (html.hidden) return false;
    const style = window.getComputedStyle(html);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = html.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  };
  const leftover: string[] = [];
  for (const el of Array.from(document.querySelectorAll('input, textarea'))) {
    if (!shown(el)) continue;
    const input = el as HTMLInputElement | HTMLTextAreaElement;
    if (input.disabled || input.readOnly) continue;
    const type = ((input as HTMLInputElement).type || el.tagName).toLowerCase();
    if (skip.has(type)) continue;
    const value = (input.value || '').trim();
    if (!value) continue;
    leftover.push(`${input.name || input.id || type}:${value.slice(0, 40)}`);
  }
  return leftover;
}

export function emptySubmitClearObservation(result: EmptySubmitClearResult): string {
  if (result.ok) {
    return result.cleared > 0
      ? `Cleared ${result.cleared} prefilled form field${result.cleared === 1 ? '' : 's'} and confirmed they are empty.`
      : 'Form fields were already empty.';
  }
  return `Could not empty the form before submit (${result.remaining.slice(0, 3).join(', ')}). The outcome is inconclusive.`;
}
