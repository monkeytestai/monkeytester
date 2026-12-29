/**
 * Deterministic broken-asset checks: visible images that failed to load,
 * and same-origin document download links.
 *
 * Image candidates come from the live DOM (`complete` and `naturalWidth`).
 * A candidate is a bug only after the failure is confirmed: a recorded
 * 4xx/5xx, a same-origin probe, or a same-origin load error. Hidden images,
 * tracking pixels, unfinished loads, third-party trackers, and read-only
 * proxy blocks stay out.
 */

import type { Page } from 'playwright';
import { isAnalyticsBeaconUrl } from '../runner/sensitive.js';
import { isBackgroundPrefetchOrTelemetry, isThirdPartyClientNoise } from './party.js';
import type { ObservedRequest } from './http.js';

export const DOCUMENT_ASSET_EXT = /\.(?:pdf|csv|xlsx|docx|zip)(?:$|[?#])/i;

export const DOCUMENT_PROBE_CAP = 8;

export const DOCUMENT_PROBE_TIMEOUT_MS = 3_000;

export interface BrokenImageHit {
  src: string;
  status?: number;
  failureText?: string;
}

export interface ImageCandidate {
  src: string;
  complete: boolean;
  naturalWidth: number;
  hidden: boolean;
}

export function isDocumentAssetUrl(url: string): boolean {
  try {
    return DOCUMENT_ASSET_EXT.test(new URL(url).pathname);
  } catch {
    return DOCUMENT_ASSET_EXT.test(url);
  }
}

/** Strict origin match. Document probes do not follow www/apex twins. */
export function isStrictSameOrigin(href: string, pageUrl: string): boolean {
  try {
    const target = new URL(href, pageUrl);
    const page = new URL(pageUrl);
    return (target.protocol === 'http:' || target.protocol === 'https:') && target.origin === page.origin;
  } catch {
    return false;
  }
}

export function documentAssetLinks(hrefs: string[], pageUrl: string, remaining = DOCUMENT_PROBE_CAP): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  let pageKey = pageUrl;
  try { pageKey = new URL(pageUrl).href; } catch { /* keep */ }
  for (const raw of hrefs) {
    const href = (raw || '').trim();
    if (!href || /^(?:mailto:|tel:|javascript:|#)/i.test(href)) continue;
    let absolute: string;
    try { absolute = new URL(href, pageUrl).href; } catch { continue; }
    if (absolute === pageKey || seen.has(absolute)) continue;
    if (!isStrictSameOrigin(absolute, pageUrl)) continue;
    if (!isDocumentAssetUrl(absolute)) continue;
    seen.add(absolute);
    out.push(absolute);
    if (out.length >= Math.max(0, remaining)) break;
  }
  return out;
}

export async function findBrokenVisibleImages(
  page: Page,
  pageUrl: string,
  observed: readonly ObservedRequest[] = [],
): Promise<BrokenImageHit[]> {
  const candidates = await page.evaluate(readImageCandidates).catch(() => [] as ImageCandidate[]);
  const hits: BrokenImageHit[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate.complete || candidate.naturalWidth !== 0 || candidate.hidden) continue;
    const src = candidate.src;
    if (!src || seen.has(src)) continue;
    seen.add(src);
    if (isAnalyticsBeaconUrl(src) || /pixel|beacon|track|analytics|\/gtm/i.test(src)) continue;
    const confirmed = await confirmImageFailure(page, src, pageUrl, observed);
    if (confirmed) hits.push(confirmed);
  }
  return hits;
}

async function confirmImageFailure(
  page: Page,
  src: string,
  pageUrl: string,
  observed: readonly ObservedRequest[],
): Promise<BrokenImageHit | undefined> {
  const recorded = observed.find(item => sameResource(item.url, src));
  if (recorded?.status && recorded.status >= 400) {
    if (recorded.status === 401 || recorded.status === 403 || recorded.status === 429) return undefined;
    if (isThirdPartyClientNoise(src, pageUrl, recorded.status)) return undefined;
    if (isBackgroundPrefetchOrTelemetry(src, pageUrl)) return undefined;
    return { src, status: recorded.status };
  }
  if (recorded?.failureText) {
    if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_FAILED/i.test(recorded.failureText)) return undefined;
  }

  let sameOrigin = false;
  try { sameOrigin = new URL(src, pageUrl).origin === new URL(pageUrl).origin; } catch { sameOrigin = false; }
  if (!sameOrigin) return undefined;

  try {
    const head = await page.request.head(src, { timeout: DOCUMENT_PROBE_TIMEOUT_MS, failOnStatusCode: false, maxRedirects: 2 });
    const status = head.status();
    if (status === 405 || status === 501) {
      const get = await page.request.get(src, { timeout: DOCUMENT_PROBE_TIMEOUT_MS, failOnStatusCode: false, maxRedirects: 2 });
      return brokenImageStatus(src, get.status());
    }
    return brokenImageStatus(src, status);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|403|read-only/i.test(message)) return undefined;
    return { src, failureText: message.slice(0, 180) };
  }
}

function brokenImageStatus(src: string, status: number): BrokenImageHit | undefined {
  if (status < 400) return undefined;
  if (status === 401 || status === 403 || status === 429) return undefined;
  return { src, status };
}

function sameResource(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin && left.pathname === right.pathname && left.search === right.search;
  } catch {
    return a.includes(b) || b.includes(a);
  }
}

/** Runs in the page. Kept as a function declaration so Playwright can serialize it. */
function readImageCandidates(): ImageCandidate[] {
  const hiddenByStyle = (el: Element): boolean => {
    const html = el as HTMLElement;
    if (html.hidden) return true;
    if ((html.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return true;
    if (html.closest('[aria-hidden="true"]')) return true;
    let node: HTMLElement | null = html;
    while (node) {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return true;
      node = node.parentElement;
    }
    const rect = html.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return true;
    const attrW = Number(html.getAttribute('width') || 0);
    const attrH = Number(html.getAttribute('height') || 0);
    if ((attrW > 0 && attrW <= 1) || (attrH > 0 && attrH <= 1)) return true;
    return false;
  };

  return Array.from(document.images).map(img => {
    const src = (img.currentSrc || img.getAttribute('src') || img.src || '').trim();
    return {
      src,
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      hidden: !src || hiddenByStyle(img),
    };
  }).filter(item => item.src && !item.src.startsWith('data:'));
}
