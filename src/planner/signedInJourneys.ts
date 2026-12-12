/**
 * Safe journeys inside the signed-in area.
 *
 * A journey starts on a page where the control is visible and the click
 * opens a different path. Clicking "Account" on /account is not a journey.
 * Logout, credential changes, password changes, account deletion, payment,
 * and checkout submits stay on the label and path deny-list.
 */

import type { SiteMap, SiteMapPage, TestFlow } from '../types.js';
import { sameCrawlPage } from '../explorer/queue.js';
import { isReservedFlowId } from './forms.js';
import {
  isSignedInAreaPath,
  isUnsafeSignedInControl,
  isUnsafeSignedInPath,
} from './signedInSafety.js';

const MAX_JOURNEYS = 4;

export function ensureSignedInAreaFlows(
  flows: TestFlow[],
  siteMap: SiteMap,
  maxFlows: number,
): { flows: TestFlow[]; added: string[] } {
  if (maxFlows < 1) return { flows: [], added: [] };
  const wanted = collectAreaTargets(siteMap).filter(item => !alreadyCovers(flows, item));
  const next = flows.slice();
  const added: string[] = [];
  for (const item of wanted) {
    if (next.length >= maxFlows) {
      const removable = lastDroppable(next);
      if (removable < 0) break;
      next.splice(removable, 1);
    }
    next.push(item.flow);
    added.push(item.label);
  }
  return { flows: next.slice(0, maxFlows), added };
}

interface AreaTarget {
  page: SiteMapPage;
  label: string;
  flow: TestFlow;
}

function collectAreaTargets(siteMap: SiteMap): AreaTarget[] {
  const found: AreaTarget[] = [];
  const seen = new Set<string>();
  const pages = [
    ...siteMap.pages.filter(page => !isSignedInAreaPath(page.url)),
    ...siteMap.pages.filter(page => isSignedInAreaPath(page.url)),
  ];
  for (const page of pages) {
    if (isUnsafeSignedInPath(page.url)) continue;
    for (const control of page.controls ?? []) {
      if (found.length >= MAX_JOURNEYS) return found;
      if (control.disabled) continue;
      const label = control.label.trim();
      const href = control.href?.trim();
      if (!label || !href) continue;
      if (isUnsafeSignedInControl(label, href)) continue;
      if (samePath(page.url, href)) continue;
      if (!isJourneyTarget(page.url, href, label)) continue;
      const key = pathnameOf(href);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      found.push({
        page,
        label,
        flow: areaFlow(page, label, href),
      });
    }
  }
  return found;
}

function isJourneyTarget(pageUrl: string, href: string, label: string): boolean {
  if (isSignedInAreaPath(href) && !isSignedInAreaPath(pageUrl)) return true;
  if (!isSignedInAreaPath(pageUrl)) return false;
  if (isSignedInAreaPath(href)) return true;
  return /\b(orders?|track(?:ing)?|profile|settings|preferences)\b/i.test(`${label} ${pathnameOf(href)}`);
}

function areaFlow(page: SiteMapPage, label: string, href: string): TestFlow {
  const path = pathnameOf(href);
  const slug = path.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'area';
  const name = path === '/account' ? 'View account' : `Open ${label}`.slice(0, 80);
  return {
    id: `signed-in-${slug}`,
    name,
    description: `From ${pathnameOf(page.url) || '/'} open "${label}", which goes to ${path}.`,
    kind: 'happy_path',
    startUrl: page.url,
    steps: [{
      action: `Click "${label}"`,
      expectation: `The browser opens ${path}.`,
    }],
    expectation: `The signed-in page ${path} opens.`,
    outcomeCheck: { kind: 'url_includes', value: path },
    severityIfFails: 'major',
  };
}

function alreadyCovers(flows: TestFlow[], item: AreaTarget): boolean {
  const label = item.label.toLowerCase();
  return flows.some(flow =>
    sameCrawlPage(flow.startUrl, item.page.url)
    && flow.steps.some(step => step.action.toLowerCase().includes(label)),
  );
}

function lastDroppable(flows: TestFlow[]): number {
  for (let i = flows.length - 1; i >= 0; i--) {
    if (isReservedFlowId(flows[i].id)) continue;
    if (flows[i].id.startsWith('signed-in-')) continue;
    return i;
  }
  return -1;
}

function samePath(left: string, right: string): boolean {
  return pathnameOf(left) === pathnameOf(right);
}

function pathnameOf(value: string): string {
  try {
    const path = new URL(value, 'https://signed-in.invalid').pathname || '/';
    return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  } catch {
    return '';
  }
}
