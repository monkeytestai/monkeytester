/**
 * Same-site failed requests, plus broken same-site links fetched over HTTP
 * without rendering. The link probe is capped so a footer of 200 URLs cannot
 * dominate the run.
 */

import type { NetworkFailureEvidence } from '../types.js';
import { isSameCrawlSite, sameCrawlPage } from '../explorer/queue.js';
import { isBackgroundPrefetchOrTelemetry, isThirdPartyClientNoise } from './party.js';
import { DOCUMENT_PROBE_CAP, documentAssetLinks } from './assets.js';

/** About 20 ordinary link probes per run, shared across pages. */
export const BROKEN_LINK_CAP = 20;

/** Pagination probes are reserved per page so a long content list cannot hide Next / Page 2. */
export const PAGINATION_PROBE_CAP = 8;

const SKIP_STATUS = new Set([401, 403, 429]);

const SKIP_PATH = /favicon\.ico|apple-touch-icon|\.map$|\/pixel|\/beacon|\/track|\/analytics|\/gtm/i;

const ACTION_TYPES = new Set(['document', 'xhr', 'fetch', 'script', 'stylesheet', 'image']);

export interface ObservedRequest {
  url: string;
  method?: string;
  status?: number;
  failureText?: string;
  resourceType?: string;
}

export interface BrokenLink {
  url: string;
  status?: number;
  failureText?: string;
}

export function isReportableRequest(item: ObservedRequest, pageUrl: string): boolean {
  if (!item.url || !isSameCrawlSite(item.url, pageUrl)) return false;
  if (isThirdPartyClientNoise(item.url, pageUrl, item.status)) return false;
  if ((item.status === 401 || item.status === 403) && isBackgroundPrefetchOrTelemetry(item.url, pageUrl)) return false;
  if (SKIP_PATH.test(item.url)) return false;
  const type = (item.resourceType || 'other').toLowerCase();
  if (!ACTION_TYPES.has(type) && !item.failureText) return false;
  if (type === 'image' && SKIP_PATH.test(item.url)) return false;
  if (item.failureText) {
    if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_FAILED/i.test(item.failureText)) return false;
    return type === 'document' || type === 'xhr' || type === 'fetch' || type === 'script' || type === 'stylesheet';
  }
  const status = item.status ?? 0;
  if (status < 400 || SKIP_STATUS.has(status)) return false;
  return true;
}

export function requestEvidence(items: ObservedRequest[]): NetworkFailureEvidence[] {
  return items.slice(0, 8).map(item => ({
    url: item.url,
    method: (item.method || 'GET').toUpperCase(),
    ...(item.status ? { status: item.status } : {}),
    ...(item.failureText ? { failureText: item.failureText.slice(0, 180) } : {}),
    ...(item.resourceType ? { resourceType: item.resourceType } : {}),
  }));
}

const SKIP_LINK = /^(?:mailto:|tel:|javascript:|#)/i;

const PAGINATION_TEXT = /^(?:next|prev|previous|more|older|newer|load more|›|»|‹|«|\d+|page\s*\d+)$/i;
const PAGINATION_TEXT_LOOSE = /\b(?:next|prev(?:ious)?|page\s*\d+)\b/i;
const PAGINATION_HREF = /(?:[?&](?:page|pg|offset|start)=\d+|\/page\/\d+|\/pages\/\d+)(?:[/?#]|$)/i;

export interface SampledAnchor {
  href: string;
  text?: string;
  rel?: string;
  ariaLabel?: string;
  /** True when the anchor sits in a pagination nav / pager container. */
  inPagination?: boolean;
}

/** True when the anchor is a same-site pagination control, not a content link. */
export function isPaginationLink(anchor: SampledAnchor, pageUrl: string): boolean {
  if (anchor.inPagination) return true;
  const rel = (anchor.rel || '').toLowerCase();
  if (/\b(?:next|prev|previous)\b/.test(rel)) return true;
  const label = `${anchor.text || ''} ${anchor.ariaLabel || ''}`.replace(/\s+/g, ' ').trim();
  if (label && (PAGINATION_TEXT.test(label) || PAGINATION_TEXT_LOOSE.test(label))) return true;
  let absolute = anchor.href;
  try { absolute = new URL(anchor.href, pageUrl).href; } catch { /* keep */ }
  return PAGINATION_HREF.test(absolute);
}

/**
 * Absolute http(s) links on this site, deduped, skipping the page itself.
 * Same-origin pagination links are kept first so a capped sample still
 * probes Next / Page 2 / `?page=` / `/page/2` / `rel="next"`.
 */
export function sameSiteLinks(hrefs: string[], pageUrl: string, remaining: number): string[] {
  return sampleSameSiteLinks(hrefs.map(href => ({ href })), pageUrl, remaining);
}

export function sampleSameSiteLinks(anchors: SampledAnchor[], pageUrl: string, remaining: number): string[] {
  const split = splitSampledLinks(anchors, pageUrl);
  return [...split.pagination, ...split.ordinary].slice(0, Math.max(0, remaining));
}

/**
 * Pagination is kept even when the ordinary per-run cap is exhausted.
 * Ordinary links still honour `remaining`.
 */
export function splitSampledLinks(
  anchors: SampledAnchor[],
  pageUrl: string,
): { pagination: string[]; ordinary: string[]; documents: string[] } {
  const pagination: string[] = [];
  const ordinary: string[] = [];
  const seen = new Set<string>();
  let pageKey = pageUrl;
  try { pageKey = new URL(pageUrl).href; } catch { /* keep */ }
  const documents = documentAssetLinks(anchors.map(anchor => anchor.href), pageUrl, DOCUMENT_PROBE_CAP);
  for (const href of documents) seen.add(href);
  for (const anchor of anchors) {
    const raw = (anchor.href || '').trim();
    if (!raw || SKIP_LINK.test(raw)) continue;
    let absolute: string;
    try { absolute = new URL(raw, pageUrl).href; }
    catch { continue; }
    if (absolute === pageKey || seen.has(absolute)) continue;
    if (!isSameCrawlSite(absolute, pageUrl)) continue;
    if (SKIP_PATH.test(absolute)) continue;
    seen.add(absolute);
    if (isPaginationLink({ ...anchor, href: absolute }, pageUrl)) pagination.push(absolute);
    else ordinary.push(absolute);
  }
  return { pagination, ordinary, documents };
}

/** Links the broken-link check should fetch on this page. */
export function linksToProbe(anchors: SampledAnchor[], pageUrl: string, remainingOrdinary: number): string[] {
  const split = splitSampledLinks(anchors, pageUrl);
  return [
    ...split.pagination.slice(0, PAGINATION_PROBE_CAP),
    ...split.documents.slice(0, DOCUMENT_PROBE_CAP),
    ...split.ordinary.slice(0, Math.max(0, remainingOrdinary)),
  ];
}

export function linkEvidence(links: BrokenLink[]): NetworkFailureEvidence[] {
  return links.slice(0, 8).map(link => ({
    url: link.url,
    method: 'GET',
    ...(link.status ? { status: link.status } : {}),
    ...(link.failureText ? { failureText: link.failureText.slice(0, 180) } : {}),
    resourceType: 'document',
  }));
}

export function isBrokenStatus(status: number | undefined): boolean {
  if (status === undefined) return false;
  if (status < 400) return false;
  return !SKIP_STATUS.has(status);
}

export interface HttpFailureSource {
  url: string;
  status?: number;
  resourceType?: string;
}

/**
 * A 404 on a document discovered only through a sitemap is minor.
 * A link found in the page DOM keeps the check's own severity (`undefined`
 * here, so the flow severity still applies). A 5xx is not capped.
 */
export function sitemapDocumentSeverity(
  requests: readonly HttpFailureSource[],
  probedLinks: readonly { url: string }[],
  sitemapOnlyUrls: readonly string[],
): 'minor' | undefined {
  if (probedLinks.length > 0) return undefined;
  if (sitemapOnlyUrls.length === 0) return undefined;
  if (requests.some(item => (item.status || 0) >= 500)) return undefined;
  const documents = requests.filter(item =>
    item.status === 404 && (item.resourceType || 'document') === 'document',
  );
  if (documents.length === 0) return undefined;
  const onlySitemap = documents.every(item =>
    sitemapOnlyUrls.some(candidate => sameCrawlPage(candidate, item.url)),
  );
  return onlySitemap ? 'minor' : undefined;
}
