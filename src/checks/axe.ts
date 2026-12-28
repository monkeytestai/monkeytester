/**
 * axe-core WCAG A/AA.
 *
 * Serious and critical violations fail the step. Moderate and minor hits
 * are info. Missing `autocomplete` on a login field is minor even when axe
 * ranks that rule as serious.
 */

import AxeBuilder from '@axe-core/playwright';
import type { Page } from 'playwright';
import type { Result } from 'axe-core';
import { isCrossOriginFrameSrc } from './party.js';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/**
 * Common, noisy WCAG hits. They stay bugs, but never above minor, and
 * triage rolls every page into one item per rule.
 */
export const AXE_MINOR_RULES = new Set([
  'color-contrast',
  'scrollable-region-focusable',
]);

export function axeBugSeverity(ruleId: string, impact: string): 'critical' | 'major' | 'minor' {
  if (AXE_MINOR_RULES.has(ruleId)) return 'minor';
  if (impact === 'critical') return 'critical';
  return 'major';
}

export interface AxeJudgement {
  serious: { id: string; impact: string; help: string }[];
  /** Missing autocomplete on login fields. Minor, not serious. */
  autocomplete: string[];
  info: string[];
}

const LOGIN_FIELD = /type=["']?(?:password|email)|name=["']?(?:email|user|login|password)|autocomplete=["']?(?:username|email|current-password|new-password)/i;

export function splitAxeViolations(violations: Result[]): AxeJudgement {
  const serious: AxeJudgement['serious'] = [];
  const autocomplete: string[] = [];
  const info: string[] = [];

  for (const violation of violations) {
    const impact = violation.impact || 'minor';
    const loginAutocomplete = violation.id === 'autocomplete-valid' && violation.nodes.some(node =>
      LOGIN_FIELD.test(`${node.html} ${(node.target || []).join(' ')}`),
    );
    if (loginAutocomplete) {
      autocomplete.push(violation.help || 'Login fields are missing autocomplete.');
      continue;
    }
    if (impact === 'serious' || impact === 'critical') {
      serious.push({
        id: violation.id,
        impact,
        help: violation.help || violation.description || violation.id,
      });
    } else {
      info.push(`${violation.id}: ${violation.help || violation.description || impact}`);
    }
  }
  return { serious, autocomplete, info };
}

export async function thirdPartyIframeSelectors(page: Page): Promise<string[]> {
  const pageUrl = page.url();
  const frames = await page.locator('iframe').evaluateAll((nodes, hostUrl) => {
    return nodes.map((node, index) => {
      const iframe = node as HTMLIFrameElement;
      const src = iframe.getAttribute('src') || iframe.src || '';
      const id = iframe.id ? `#${CSS.escape(iframe.id)}` : '';
      const name = iframe.getAttribute('name');
      const selector = id
        ? `iframe${id}`
        : name
          ? `iframe[name="${name.replace(/"/g, '\\"')}"]`
          : `iframe:nth-of-type(${index + 1})`;
      return { src, selector, hostUrl };
    });
  }, pageUrl).catch(() => [] as { src: string; selector: string; hostUrl: string }[]);
  return frames
    .filter(frame => isCrossOriginFrameSrc(frame.src, pageUrl))
    .map(frame => frame.selector);
}

export function filterThirdPartyAxeViolations(
  violations: Result[],
  thirdPartySelectors: readonly string[],
): Result[] {
  if (thirdPartySelectors.length === 0) return violations;
  const needles = thirdPartySelectors.map(item => item.toLowerCase());
  return violations.flatMap(violation => {
    const nodes = violation.nodes.filter(node => {
      const target = (node.target || []).map(part => String(part).toLowerCase());
      if (target.length === 0) return true;
      const outer = target[0] || '';
      const traversesFrame = target.length > 1 || /(?:^|[\s>+~])iframe\b/.test(outer) || outer.startsWith('iframe');
      if (!traversesFrame) return true;
      return !needles.some(selector => outer === selector || outer.includes(selector) || selector.includes(outer));
    });
    if (nodes.length === 0) return [];
    return [{ ...violation, nodes }];
  });
}

export async function runAxe(page: Page): Promise<AxeJudgement> {
  const exclude = await thirdPartyIframeSelectors(page);
  let builder = new AxeBuilder({ page }).withTags(TAGS);
  for (const selector of exclude) {
    builder = builder.exclude(selector);
  }
  const results = await builder.analyze();
  return splitAxeViolations(filterThirdPartyAxeViolations(results.violations, exclude));
}

/** Login fields with no autocomplete attribute. Axe does not always flag the absence. */
export function readMissingLoginAutocomplete(): string[] {
  const fields: string[] = [];
  for (const node of Array.from(document.querySelectorAll('input'))) {
    const el = node as HTMLInputElement;
    if (el.disabled || el.type === 'hidden' || el.type === 'submit' || el.type === 'button') continue;
    const type = (el.type || '').toLowerCase();
    const name = `${el.getAttribute('name') || ''} ${el.id || ''}`.toLowerCase();
    const login = type === 'password' || type === 'email' || /user|login|email|password/.test(name);
    if (!login) continue;
    if ((el.getAttribute('autocomplete') || '').trim()) continue;
    fields.push(el.getAttribute('name') || el.id || type);
  }
  return fields;
}
