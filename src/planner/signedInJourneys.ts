/**
 * Safe journeys inside the signed-in area.
 *
 * When a session is already established, the plan keeps views the crawl
 * actually saw: account, profile, order history, and settings. Logout,
 * credential changes, password changes, account deletion, payment, and
 * checkout submits are refused by the label and path deny-list.
 */

import type { SiteMap, SiteMapPage, TestFlow } from '../types.js';
import { sameCrawlPage } from '../explorer/queue.js';
import { isReservedFlowId } from './forms.js';
import {
  isSignedInAreaPath,
  isUnsafeSignedInControl,
  isUnsafeSignedInPath,
} from './signedInSafety.js';

export type SignedInAreaKind = 'account' | 'profile' | 'orders' | 'settings';

const KIND_NAME: Record<SignedInAreaKind, string> = {
  account: 'View account',
  profile: 'View profile',
  orders: 'View order history',
  settings: 'View settings',
};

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
  kind: SignedInAreaKind;
  flow: TestFlow;
}

function collectAreaTargets(siteMap: SiteMap): AreaTarget[] {
  const found: AreaTarget[] = [];
  const seen = new Set<SignedInAreaKind>();
  const pages = [
    ...siteMap.pages.filter(page => isSignedInAreaPath(page.url)),
    ...siteMap.pages.filter(page => !isSignedInAreaPath(page.url)),
  ];
  for (const page of pages) {
    if (isUnsafeSignedInPath(page.url)) continue;
    for (const control of page.controls ?? []) {
      if (control.disabled) continue;
      const label = control.label.trim();
      if (!label) continue;
      const kind = areaKind(label, control.href, page.url);
      if (!kind || seen.has(kind)) continue;
      seen.add(kind);
      found.push({
        page,
        label,
        kind,
        flow: areaFlow(page, label, kind),
      });
    }
  }
  return found;
}

function areaKind(label: string, href: string | undefined, pageUrl: string): SignedInAreaKind | undefined {
  if (isUnsafeSignedInControl(label, href)) return undefined;
  const fromHref = href && isSignedInAreaPath(href) ? kindFromPath(href) : undefined;
  if (fromHref) return fromHref;
  const fromLabel = kindFromLabel(label);
  if (!fromLabel) return undefined;
  if (!href || isSignedInAreaPath(pageUrl)) return fromLabel;
  return undefined;
}

function kindFromPath(value: string): SignedInAreaKind | undefined {
  if (!isSignedInAreaPath(value)) return undefined;
  const segments = pathnameOf(value).split('/').filter(Boolean).map(segment => segment.toLowerCase());
  if (segments.some(segment => /order/.test(segment))) return 'orders';
  if (segments.some(segment => /profile/.test(segment))) return 'profile';
  if (segments.some(segment => /setting|preference/.test(segment))) return 'settings';
  if (segments.some(segment => /account/.test(segment))) return 'account';
  return undefined;
}

function kindFromLabel(label: string): SignedInAreaKind | undefined {
  if (/\border\b/i.test(label)) return 'orders';
  if (/\bprofile\b/i.test(label)) return 'profile';
  if (/\b(?:settings?|preferences)\b/i.test(label)) return 'settings';
  if (/\b(?:my account|view account|account)\b/i.test(label)) return 'account';
  return undefined;
}

function areaFlow(page: SiteMapPage, label: string, kind: SignedInAreaKind): TestFlow {
  const title = KIND_NAME[kind];
  return {
    id: `signed-in-${kind}`,
    name: title,
    description: `Open the signed-in ${kind} view using "${label}".`,
    kind: 'happy_path',
    startUrl: page.url,
    steps: [{
      action: `Click "${label}"`,
      expectation: `The signed-in ${kind} view opens.`,
    }],
    expectation: `The signed-in ${kind} view opens.`,
    outcomeCheck: { kind: 'observable_response' },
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

function pathnameOf(value: string): string {
  try {
    const path = new URL(value, 'https://signed-in.invalid').pathname || '/';
    return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  } catch {
    return '';
  }
}
