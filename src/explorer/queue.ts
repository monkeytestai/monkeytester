/**
 * Crawl-order helpers.
 *
 * The explorer used to walk links FIFO. On a shop homepage the first links
 * are category and product URLs, so a small `maxPages` never reaches the
 * contact form in the header or footer. These helpers keep that BFS, but
 * reserve a few slots for form / help / contact / support / about pages the
 * crawl actually saw. They never invent URLs.
 *
 * Scope is the site. `http://shop.example/` and `https://www.shop.example/help`
 * are the same site. Another subdomain, another host, or another explicit
 * port is not enqueued.
 */

import { contextMatchScore } from '../context.js';
import { sameRegistrableDomain } from '../auth/publicSuffix.js';

export interface DiscoveredLink {
  url: string;
  text?: string;
  /**
   * True when the URL was published by a sitemap and has not been seen as a
   * link in a page. A later page link clears it.
   */
  fromSitemap?: boolean;
}

export interface CrawlQueueItem {
  url: string;
  /** True when the URL or its anchor text looks like a public form surface. */
  surface: boolean;
  /** True when the URL is queued only because a sitemap listed it. */
  fromSitemap?: boolean;
  /** Anchor text, used only when an application charter is supplied. */
  hint?: string;
}

const SURFACE_PATH = /(?:^|\/)(contact|contacts|help|support|about|faq|faqs|feedback|quote|enquiries|enquiry|inquiries|inquiry|customer-service|customer-care|get-in-touch|newsletter|subscribe)(?:\/|$|[?#])/i;

const SURFACE_TEXT = /\b(contact|help|support|about|faq|faqs|feedback|get in touch|customer service|customer care|send (us )?a message|write to us|newsletter|subscribe)\b/i;

/** Passed into the page so the scraper can keep footer/help links past a long product grid. */
export const FORM_SURFACE_PATH_SOURCE = SURFACE_PATH.source;
export const FORM_SURFACE_TEXT_SOURCE = SURFACE_TEXT.source;

/**
 * Auth wall in the path or the query. Hyphen and underscore forms count
 * (`sign-in`, `sign_up`, `forgot-password`), and so does `?mode=signin`.
 * The keyword has to sit on a delimiter, so `author` does not match `auth`.
 */
const AUTH_TOKEN = /(?:^|[/?#=&._-])(?:log[-_]?in|sign[-_]?in|sign[-_]?up|register|forgot|reset|otp|auth)(?=$|[/?#=&._-])/i;

/**
 * How many auth URLs the crawl may enqueue from links it actually saw.
 * Separate from the form-surface reserve. The start URL is not counted.
 */
export const AUTH_LINK_BUDGET = 3;

/**
 * URL the crawler navigates to. The hash is dropped. The trailing slash is
 * kept: some hosts 404 the same path without it. Dedup uses `crawlPathKey`,
 * which ignores the slash.
 */
export function canonicalPageUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.toString();
  } catch {
    return value;
  }
}

/**
 * Signed-in page identity. Query and hash are not separate pages: a shop
 * link often repeats as `/shop?sort=`, `/shop#top`, and `/shop`. The hash
 * is already dropped by `canonicalPageUrl`. The query is dropped only for
 * a signed-in crawl, because those variants were filling the page budget
 * before `/account` was reached. An anonymous crawl still keeps the query.
 */
export function signedInPageUrl(value: string): string {
  const canonical = canonicalPageUrl(value);
  try {
    const url = new URL(canonical);
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return canonical;
  }
}

const CRAWL_ASSET = /\.(png|jpe?g|gif|svg|pdf|zip|ico|webp|avif|mp4|webm)(\?.*)?$/i;

/**
 * Identity of a page inside one crawl. `www` and the apex host are the same
 * page. `http` and `https` are the same page. An explicit port stays
 * distinct, so `:8080` is not `:80`.
 *
 * This is wider than the runner's HTTP 5xx host check on purpose. A start
 * URL of `http://shop.example/` often redirects to `https://www.shop.example/`,
 * and the crawl has to follow that. A 5xx on a different scheme is still a
 * different listener, so the oracle does not use this key.
 */
export function crawlPathKey(value: string): string | undefined {
  let url: URL;
  try { url = new URL(value); }
  catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const host = url.hostname.replace(/^www\./i, '').toLowerCase();
  const port = url.port ? `:${url.port}` : '';
  let path = url.pathname;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return `${host}${port}${path}${url.search}`;
}

/**
 * Template identity for catalogue, pagination, and other parameterized
 * listing routes. Unique product and article URLs stay distinct.
 */
export function routeTemplateKey(value: string): string | undefined {
  let url: URL;
  try { url = new URL(value); }
  catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const host = url.hostname.replace(/^www\./i, '').toLowerCase();
  const port = url.port ? `:${url.port}` : '';
  let path = url.pathname;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  const templated = isTemplatedListingPath(path, url.search);
  if (!templated) return `${host}${port}${path}${url.search}`;
  const collapsed = path
    .replace(/\/page\/\d+/gi, '/page/*')
    .replace(/\/pages\/\d+/gi, '/pages/*')
    .replace(/\/\d+(?=\/|$)/g, '/*')
    .replace(/\/([a-z0-9-]+)_(\d+)(?=\/|$)/gi, '/*');
  const search = url.search.replace(/([?&](?:page|pg|offset|start)=)\d+/gi, '$1*');
  return `${host}${port}${collapsed}${search}`;
}

export function isTemplatedListingPath(path: string, search = ''): boolean {
  if (/\/page\/\d+/i.test(path) || /\/pages\/\d+/i.test(path)) return true;
  if (/\/catalogue\/category\//i.test(path)) return true;
  if (/\/(?:category|categories|tag|tags|topic|topics|collection|collections)\//i.test(path)) return true;
  if (/[?&](?:page|pg)=\d+/i.test(search)) return true;
  return false;
}

export function templateVisitCount(seen: ReadonlyMap<string, number>, url: string): number {
  const key = routeTemplateKey(url);
  if (!key) return 0;
  return seen.get(key) ?? 0;
}

/** True when both URLs are the same path on the same crawl site. */
export function sameCrawlPage(a: string, b: string): boolean {
  if (canonicalPageUrl(a) === canonicalPageUrl(b)) return true;
  const left = crawlPathKey(a);
  const right = crawlPathKey(b);
  return Boolean(left && left === right);
}

/**
 * True when `href` is an http(s) document on the same site as `scope`.
 * `www` and the apex host match, and so do other subdomains of the same
 * registrable domain. Multi-tenant public suffixes stay isolated.
 * `http` and `https` match. A non-default port must match. Other hosts,
 * `mailto:`, and common asset types are not crawl targets.
 */
export function isSameCrawlSite(href: string, scope: string): boolean {
  let target: URL;
  let base: URL;
  try {
    base = new URL(scope);
    target = new URL(href, scope);
  } catch {
    return false;
  }
  if (!isHttpProtocol(target) || !isHttpProtocol(base)) return false;
  if (siteHost(target) !== siteHost(base) && !sameRegistrableDomain(target.hostname, base.hostname)) return false;
  if ((target.port || '') !== (base.port || '')) return false;
  if (CRAWL_ASSET.test(target.pathname)) return false;
  return true;
}

/**
 * Links the explorer may enqueue. Off-site, asset, and non-http URLs are
 * dropped. The returned URL is canonical. Anchor text is kept so a footer
 * "Help" link is still recognised as a form surface.
 */
export function linksOnCrawlSite(links: DiscoveredLink[], scope: string): DiscoveredLink[] {
  const accepted: DiscoveredLink[] = [];
  for (const link of links) {
    if (!link.url) continue;
    const url = canonicalPageUrl(link.url);
    if (!isSameCrawlSite(url, scope)) continue;
    accepted.push(link.text ? { url, text: link.text } : { url });
  }
  return accepted;
}

/**
 * URL to record after navigation. Prefer the URL the browser settled on
 * when the redirect stayed on this site (`http://apex` → `https://www`).
 * An open redirect to another host keeps the URL we asked for, and its
 * links are not followed.
 */
export function crawledPageUrl(requested: string, landed: string, scope: string): string {
  const settled = canonicalPageUrl(landed);
  if (isSameCrawlSite(settled, scope)) return settled;
  return canonicalPageUrl(requested);
}

const SITE_PATH_PREFIX = 'site-path:';

/** Record a URL and its scheme/www-insensitive path so the twin is not crawled again. */
export function rememberVisited(visited: Set<string>, url: string): void {
  const canonical = canonicalPageUrl(url);
  visited.add(canonical);
  const key = crawlPathKey(canonical);
  if (key) visited.add(`${SITE_PATH_PREFIX}${key}`);
}

export function wasVisited(visited: ReadonlySet<string>, url: string): boolean {
  const canonical = canonicalPageUrl(url);
  if (visited.has(url) || visited.has(canonical)) return true;
  const key = crawlPathKey(canonical);
  return Boolean(key && visited.has(`${SITE_PATH_PREFIX}${key}`));
}

function isHttpProtocol(url: URL): boolean {
  return url.protocol === 'http:' || url.protocol === 'https:';
}

function siteHost(url: URL): string {
  return url.hostname.replace(/^www\./i, '').toLowerCase();
}

export function looksLikeAuthUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return AUTH_TOKEN.test(`${url.pathname}${url.search}`);
  } catch {
    return AUTH_TOKEN.test(value);
  }
}

/**
 * Queue the start URL, and the same path with its query removed.
 * The origin root is included only when the start URL is that root.
 * A root that nothing links to is not invented, so a 404 there is not
 * reported as a broken link. A page that actually links the root still
 * enqueues it later.
 */
export function seedCrawlQueue(
  startUrl: string,
  opts?: { signedIn?: boolean; postLoginUrl?: string; landedPath?: string },
): CrawlQueueItem[] {
  const normalize = (value: string) => opts?.signedIn ? signedInPageUrl(value) : canonicalPageUrl(value);
  const start = normalize(startUrl);
  const urls = [start];
  if (!opts?.signedIn) {
    try {
      const parsed = new URL(start);
      const bare = canonicalPageUrl(`${parsed.origin}${parsed.pathname}`);
      if (!urls.some(existing => sameCrawlPage(existing, bare))) urls.push(bare);
    } catch { /* keep the start URL */ }
  }
  if (opts?.signedIn) {
    for (const extra of [opts.postLoginUrl, opts.landedPath]) {
      if (!extra) continue;
      let absolute = '';
      try { absolute = new URL(extra, start).href; }
      catch { continue; }
      if (!isSameCrawlSite(absolute, start)) continue;
      const seeded = normalize(absolute);
      if (!urls.some(existing => sameCrawlPage(existing, seeded))) urls.push(seeded);
    }
  }
  return urls.map(url => ({ url, surface: isFormSurfaceLink({ url }) }));
}

/** `<loc>` entries from a sitemap or sitemap index. Entities in URLs are decoded. */
export function urlsFromSitemap(xml: string): string[] {
  const out: string[] = [];
  const pattern = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) {
    out.push(match[1].replace(/&amp;/g, '&').trim());
  }
  return out;
}

/**
 * Same-origin URLs named by `robots.txt`: `Sitemap:` lines and `Allow:`
 * paths other than `/`. `Disallow` is not a page to visit.
 */
export function urlsFromRobots(text: string, scope: string): string[] {
  let origin: string;
  try { origin = new URL(scope).origin; }
  catch { return []; }
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const sitemap = line.match(/^sitemap:\s*(\S+)/i);
    if (sitemap) {
      out.push(sitemap[1]);
      continue;
    }
    const allow = line.match(/^allow:\s*(\S+)/i);
    if (!allow || allow[1] === '/') continue;
    try { out.push(new URL(allow[1], origin).href); }
    catch { /* skip a bad Allow path */ }
  }
  return out;
}

/** Public form / help / contact / about style link. Auth walls are not surfaces. */
export function isFormSurfaceLink(link: DiscoveredLink): boolean {
  if (!link.url || looksLikeAuthUrl(link.url)) return false;
  let path = link.url;
  try {
    const url = new URL(link.url);
    path = `${url.pathname}${url.search}`;
  } catch { /* use the raw string */ }
  if (SURFACE_PATH.test(path)) return true;
  return Boolean(link.text && SURFACE_TEXT.test(link.text));
}

/**
 * How many visited pages should be form/help surfaces before the crawl goes
 * back to ordinary BFS. `maxPages` of 1 can only be the start URL.
 */
export function formReserveCount(maxPages: number): number {
  if (!Number.isFinite(maxPages) || maxPages <= 1) return 0;
  return Math.min(3, Math.max(1, Math.floor(maxPages / 3)));
}

/**
 * Keep every form-surface link (so a footer "Help" past a long product grid
 * is not dropped) plus the first `cap` ordinary links, in document order.
 */
export function selectOutboundLinks(links: DiscoveredLink[], cap = 80): DiscoveredLink[] {
  const seen = new Set<string>();
  const unique: DiscoveredLink[] = [];
  for (const link of links) {
    if (!link.url || seen.has(link.url)) continue;
    seen.add(link.url);
    unique.push(link);
  }
  const surfaceUrls = new Set(unique.filter(link => isFormSurfaceLink(link)).map(link => link.url));
  const ordinary = unique.filter(link => !surfaceUrls.has(link.url));
  const keptOrdinary = new Set(ordinary.slice(0, Math.max(0, cap)).map(link => link.url));
  return unique.filter(link => surfaceUrls.has(link.url) || keptOrdinary.has(link.url));
}

/** Index to visit next. Form surfaces jump the queue until the reserve is filled. */
export function pickNextCrawlUrl(
  queue: CrawlQueueItem[],
  opts: {
    pagesVisited: number;
    maxPages: number;
    surfaceVisited: number;
    /** Optional application charter. When omitted, crawl order is unchanged. */
    context?: string;
    /** How many charter-matching pages have already been chosen. */
    contextVisited?: number;
  },
): number {
  if (queue.length === 0) return -1;
  if (opts.pagesVisited >= opts.maxPages) return -1;
  if (opts.surfaceVisited < formReserveCount(opts.maxPages)) {
    const surface = queue.findIndex(item => item.surface);
    if (surface >= 0) return surface;
  }
  const charter = opts.context?.trim();
  if (charter) {
    const budget = Math.max(1, Math.ceil(opts.maxPages / 2));
    if ((opts.contextVisited ?? 0) < budget) {
      let best = -1;
      let bestScore = 0;
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        const score = contextMatchScore(`${item.url} ${item.hint || ''}`, charter);
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      }
      if (best >= 0 && bestScore > 0) return best;
    }
  }
  const topLevel = queue.findIndex(item => isTopLevelNavUrl(item.url));
  if (topLevel >= 0) return topLevel;
  return 0;
}

/** A distinct one-segment path such as `/cart`, not a deeper product URL. */
export function isTopLevelNavUrl(url: string): boolean {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return parts.length === 1;
  } catch {
    return false;
  }
}

export function enqueueLinks(
  queue: CrawlQueueItem[],
  visited: ReadonlySet<string>,
  links: DiscoveredLink[],
  authUrlsQueued: number,
  authLimit = AUTH_LINK_BUDGET,
  opts?: { signedIn?: boolean; templateSeen?: Map<string, number>; templateCap?: number },
): number {
  let authQueued = authUrlsQueued;
  const templateCap = opts?.templateCap ?? 2;
  for (const link of links) {
    const url = opts?.signedIn ? signedInPageUrl(link.url) : canonicalPageUrl(link.url);
    if (!url) continue;
    const existing = queue.find(item => sameCrawlPage(item.url, url));
    if (existing) {
      // A link in the page DOM is not sitemap-only, even if a sitemap listed it first.
      if (!link.fromSitemap) existing.fromSitemap = false;
      continue;
    }
    if (wasVisited(visited, url)) continue;
    const templateKey = routeTemplateKey(url);
    if (templateKey && isTemplatedListingPath(safePath(url), safeSearch(url))) {
      const queuedSame = queue.filter(item => routeTemplateKey(item.url) === templateKey).length;
      const visitedSame = opts?.templateSeen?.get(templateKey) ?? 0;
      if (queuedSame + visitedSame >= templateCap) continue;
    }
    const auth = looksLikeAuthUrl(url);
    if (auth) {
      if (authQueued >= authLimit) continue;
      authQueued += 1;
    }
    queue.push({
      url,
      surface: isFormSurfaceLink({ url, text: link.text }),
      ...(link.fromSitemap ? { fromSitemap: true } : {}),
      ...(link.text ? { hint: link.text } : {}),
    });
  }
  return authQueued;
}

function safePath(value: string): string {
  try { return new URL(value).pathname; } catch { return value; }
}

function safeSearch(value: string): string {
  try { return new URL(value).search; } catch { return ''; }
}

/**
 * Pure stand-in for the explorer loop. `edges` maps a visited URL to the
 * links discovered on that page. Off-site links are dropped with the same
 * site rule `explore` uses, so an `http://` apex start whose anchors were
 * rewritten to `https://www` still reaches `/help`.
 */
export function planCrawlOrder(input: {
  startUrl: string;
  maxPages: number;
  edges: Record<string, DiscoveredLink[]>;
  /** Drop query and hash variants, and seed the post-login path. */
  signedIn?: boolean;
  postLoginUrl?: string;
  landedPath?: string;
  /** Optional application charter. Omitted keeps the default crawl order. */
  context?: string;
}): string[] {
  const queue: CrawlQueueItem[] = seedCrawlQueue(input.startUrl, {
    signedIn: input.signedIn,
    postLoginUrl: input.postLoginUrl,
    landedPath: input.landedPath,
  });
  const visited = new Set<string>();
  const order: string[] = [];
  let surfaceVisited = 0;
  let authUrlsQueued = 0;
  let contextVisited = 0;

  while (order.length < input.maxPages) {
    const index = pickNextCrawlUrl(queue, {
      pagesVisited: order.length,
      maxPages: input.maxPages,
      surfaceVisited,
      context: input.context,
      contextVisited,
    });
    if (index < 0) break;
    const next = queue.splice(index, 1)[0];
    if (!next || wasVisited(visited, next.url)) continue;
    rememberVisited(visited, next.url);
    order.push(next.url);
    if (isFormSurfaceLink({ url: next.url })) surfaceVisited += 1;
    if (input.context && contextMatchScore(`${next.url} ${next.hint || ''}`, input.context) > 0) {
      contextVisited += 1;
    }
    const discovered = linksOnCrawlSite(edgesFor(input.edges, next.url, input.signedIn), input.startUrl);
    authUrlsQueued = enqueueLinks(
      queue,
      visited,
      selectOutboundLinks(discovered),
      authUrlsQueued,
      AUTH_LINK_BUDGET,
      { signedIn: input.signedIn },
    );
  }

  return order;
}

function edgesFor(edges: Record<string, DiscoveredLink[]>, url: string, signedIn?: boolean): DiscoveredLink[] {
  if (edges[url]) return edges[url];
  const canonical = signedIn ? signedInPageUrl(url) : canonicalPageUrl(url);
  if (edges[canonical]) return edges[canonical];
  if (signedIn) {
    for (const [candidate, links] of Object.entries(edges)) {
      if (signedInPageUrl(candidate) === canonical) return links;
    }
    return [];
  }
  const key = crawlPathKey(url);
  if (!key) return [];
  for (const [candidate, links] of Object.entries(edges)) {
    if (crawlPathKey(candidate) === key) return links;
  }
  return [];
}
