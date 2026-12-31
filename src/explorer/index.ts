/**
 * Explorer phase
 *
 * Drives Playwright through the site, capturing the structural skeleton of
 * each page (title, headings, forms, buttons, links). The LLM is used per
 * page to:
 *   - write a one-sentence summary of what the page is for
 *   - call out the salient interactive elements
 *   - guess whether the page is auth-gated
 *
 * After all pages are visited (or the budget is exhausted) the LLM does one
 * final whole-site summary that names the site type ("ecommerce",
 * "saas dashboard", etc.).
 *
 * Link order is still breadth-first, but a few slots are reserved for
 * form / help / contact / support / about pages the crawl actually saw.
 * A shop homepage full of product links cannot spend the whole `maxPages`
 * budget before `/help` is visited. URLs that were never linked are not
 * invented.
 *
 * Crawl scope is the site, not a single `URL.origin`. `http://shop.example/`
 * and `https://www.shop.example/help` are the same site. Another host,
 * another subdomain, or another explicit port is not. A redirect that stays
 * on the site is recorded as the URL the browser landed on.
 *
 * What the explorer is NOT:
 *   - It does not log in. Auth-gated flows are surfaced to the planner so
 *     they can be flagged as `auth_required` later.
 *   - It does not click destructive buttons. The visit is read-only.
 */

import type { APIRequestContext, Browser, Page } from 'playwright';
import { openFencedContext } from '../auth/browser.js';
import type { AuthOriginPolicy, AuthStorageState } from '../auth/contract.js';
import { launchFencedBrowser } from '../auth/egress.js';
import { sessionScopeAllowed } from '../auth/origins.js';
import { captureDisabled, redactValue, secretNeedles } from '../auth/redact.js';
import { publicMetadata } from '../auth/report.js';
import { CANCELLED_DETAIL } from '../outcome.js';
import { UNPROXIED_HOSTED_EGRESS, UNPROXIED_HOSTED_WARNING } from '../auth/proxy.js';
import { adoptAttached, scrubModel, withSensitiveSinks } from '../auth/secrets.js';
import { basename } from 'node:path';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { LLM } from '../llm/index.js';
import {
  clipText,
  coerceBoolean,
  coerceEnum,
  coerceProse,
  coerceStringList,
  coerceToString,
  logModelDetail,
  unwrapModelObject,
} from '../llm/coerce.js';
import type { SiteMap, SiteMapControl, SiteMapForm, SiteMapFormInput, SiteMapPage, SiteMapInteractive } from '../types.js';
import { type EventBus, noopBus } from '../events.js';
import { installPageNameHelper } from '../runner/locate.js';
import { waitForSettledLocation } from './authRedirect.js';
import {
  AUTH_LINK_BUDGET,
  canonicalPageUrl,
  crawledPageUrl,
  enqueueLinks,
  isTemplatedListingPath,
  routeTemplateKey,
  FORM_SURFACE_PATH_SOURCE,
  FORM_SURFACE_TEXT_SOURCE,
  isFormSurfaceLink,
  isSameCrawlSite,
  linksOnCrawlSite,
  looksLikeAuthUrl,
  pickNextCrawlUrl,
  rememberVisited,
  sameCrawlPage,
  seedCrawlQueue,
  selectOutboundLinks,
  signedInPageUrl,
  urlsFromRobots,
  urlsFromSitemap,
  wasVisited,
  type CrawlQueueItem,
  type DiscoveredLink,
} from './queue.js';
import { decideAuthGated, screenFingerprint } from './screens.js';
import { signedInPageRecord } from './signedInPage.js';
import { applicationContextBlock, contextMatchScore } from '../context.js';
import { activateFlutterSemantics } from '../browser/flutterSemantics.js';

export interface ExploreOptions {
  /** Hard cap on how many pages the explorer visits. Default 8. */
  maxPages?: number;
  /** Per-page navigation timeout in ms. Default 20_000. */
  pageTimeoutMs?: number;
  /**
   * Epoch ms. The crawl stops taking new pages after this so planning and
   * flow execution still have budget. Additive.
   */
  deadlineAt?: number;
  /** Whether to launch the browser headless. Default true. */
  headless?: boolean;
  /**
   * If set, the explorer takes a viewport-sized screenshot of every page
   * visited and writes it to this directory. The resulting absolute path is
   * stored on the SiteMapPage.screenshotPath field for downstream consumers
   * (the SaaS report page, the runner phase, the triager).
   */
  screenshotsDir?: string;
  /** Optional event hook (used by Monkey.run to stream events). */
  onPage?: (page: SiteMapPage) => void;
  /** Optional live event bus. Receives explorer lifecycle events. */
  events?: EventBus;
  /**
   * Signed-in jar. Pair with authOrigin. Not copied onto the site map.
   * Explore does not prove the login. `Monkey` and the CLI do that first.
   * A raw jar still fences egress.
   */
  storageState?: AuthStorageState;
  authOrigin?: AuthOriginPolicy;
  /** Wins over `MTAI_EGRESS_PROXY`. Required for a public signed-in target. */
  egressProxy?: string;
  /** Wins over `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY`, including `false`. Ignored when a proxy is set. */
  allowHostedAuthWithoutProxy?: boolean;
  /** Abort closes the browser and stops the crawl. The map is marked `cancelled`. */
  signal?: AbortSignal;
  /**
   * Path or absolute URL that is visible only after sign-in. Seeded into
   * the frontier when `storageState` is set, so the crawl reaches it before
   * the page budget is spent on repeated shop links. Anonymous crawls ignore it.
   */
  postLoginUrl?: string;
  /**
   * Pathname the sign-in browser landed on, with no query. Seeded with
   * `postLoginUrl` on a signed-in crawl.
   */
  landedPath?: string;
  /**
   * Optional application charter. When omitted, crawl order and prompts
   * stay unchanged. Additive.
   */
  context?: string;
}

export async function explore(
  startUrl: string,
  llm: LLM,
  opts: ExploreOptions = {}
): Promise<SiteMap> {
  return withSensitiveSinks(secretNeedles(opts.storageState), async () => {
    adoptAttached(opts.storageState);
    const map = await exploreScoped(startUrl, scrubModel(llm), opts);
    return redactValue(map, secretNeedles(opts.storageState));
  });
}

async function exploreScoped(
  startUrl: string,
  llm: LLM,
  opts: ExploreOptions = {}
): Promise<SiteMap> {

  const maxPages    = opts.maxPages ?? 8;
  const timeout     = opts.pageTimeoutMs ?? 20_000;
  const headless    = opts.headless ?? true;
  const events      = opts.events ?? noopBus();

    const visited = new Set<string>();
    const templateSeen = new Map<string, number>();
  const signedIn = Boolean(opts.storageState);
  const charter = opts.context?.trim() || undefined;
  let contextVisited = 0;
  const queue: CrawlQueueItem[] = seedCrawlQueue(startUrl, {
    signedIn,
    postLoginUrl: opts.postLoginUrl,
    landedPath: opts.landedPath,
  });
    const pages: SiteMapPage[] = [];
    const seenScreens = new Set<string>();
  const failures: { url: string; reason: string }[] = [];
  const warnings: string[] = [];
  let authUrlsQueued = 0;
  let surfaceVisited = 0;

  const screenshotsDir = opts.screenshotsDir ? resolve(opts.screenshotsDir) : null;
  if (screenshotsDir){
    mkdirSync(screenshotsDir, { recursive: true });
  }

  events.emit({
    phase: 'explorer', type: 'explore.start',
    message: `Crawling ${startUrl}…`,
    data: { startUrl, maxPages },
  });

  const launch = await launchFencedBrowser({
    headless,
    policy: opts.storageState && opts.authOrigin ? opts.authOrigin : undefined,
    ...(opts.egressProxy !== undefined ? { egressProxy: opts.egressProxy } : {}),
    ...(opts.allowHostedAuthWithoutProxy !== undefined ? { allowHostedAuthWithoutProxy: opts.allowHostedAuthWithoutProxy } : {}),
  });
  if (!launch.ok) {
    const detail = launch.detail;
    return {
      startUrl,
      siteType: 'unknown',
      summary: detail,
      pages: [],
      pendingUrls: [],
      failedUrls: [{ url: startUrl, reason: detail }],
      warnings: [detail],
      ...(opts.authOrigin ? {
        auth: publicMetadata({
          mode: 'session',
          outcome: launch.outcome,
          policy: opts.authOrigin,
          custody: 'in-memory',
          detail,
        }),
      } : {}),
    };
  }
  const browser: Browser = launch.browser;
  const unproxiedHosted = launch.hostedEgress === UNPROXIED_HOSTED_EGRESS;
  const stamp = <T extends { warnings?: string[]; hostedEgress?: 'unproxied-opt-in' }>(value: T): T => {
    if (!unproxiedHosted) return value;
    return {
      ...value,
      hostedEgress: 'unproxied-opt-in',
      warnings: [...new Set([...(value.warnings ?? []), UNPROXIED_HOSTED_WARNING])],
    };
  };
  if (opts.signal?.aborted) {
    await browser.close().catch(() => {});
    return stamp(cancelledMap(startUrl));
  }
  const stop = () => { void browser.close().catch(() => {}); };
  opts.signal?.addEventListener('abort', stop, { once: true });

  try {

    const context = await openFencedContext(browser, {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_0) AppleWebKit/537.36 '
        + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 monkeytest.ai',
      viewport: { width: 1280, height: 800 },
      storageState: opts.storageState,
      authOrigin: opts.authOrigin,
      egressPin: launch.pin,
    });
    await installPageNameHelper(context);

    // sitemap.xml and robots.txt are optional. A miss is not a failed page.
    // Seeds stay inside the page cap; auth URLs they name share AUTH_LINK_BUDGET.
    const listed = await listedSiteUrls(context.request, startUrl, maxPages, opts.authOrigin).catch(err => {
      if (opts.signal?.aborted) return [];
      throw err;
    });
    if (opts.signal?.aborted) {
      return stamp(redactValue(cancelledMap(startUrl), secretNeedles(opts.storageState)));
    }
    const room = Math.max(0, maxPages - queue.length);
    authUrlsQueued = enqueueLinks(
      queue,
      visited,
      listed.slice(0, room).map(item => ({ url: item.url, fromSitemap: item.fromSitemap })),
      authUrlsQueued,
      AUTH_LINK_BUDGET,
      { signedIn, templateSeen },
    );

    while (queue.length > 0 && pages.length < maxPages && !opts.signal?.aborted){
      if (opts.deadlineAt && Date.now() >= opts.deadlineAt) break;

      const index = pickNextCrawlUrl(queue, {
        pagesVisited: pages.length,
        maxPages,
        surfaceVisited,
        context: charter,
        contextVisited,
      });
      if (index < 0) break;
      const next = queue.splice(index, 1)[0];
      if (!next || wasVisited(visited, next.url)) continue;
      const requestedUrl = next.url;
      rememberVisited(visited, requestedUrl);
      if (charter && contextMatchScore(`${next.url} ${next.hint || ''}`, charter) > 0) {
        contextVisited += 1;
      }

      const page = await context.newPage();

      try {
        await page.goto(requestedUrl, { waitUntil: 'domcontentloaded', timeout });
        // SPAs (CRA, Next dev, Vite) often keep a websocket open for HMR so
        // networkidle never settles. We give it a brief shot, then fall back
        // to a `waitForFunction` that polls for actual rendered content.
        // The URL is read after that, so a client-side redirect to /signin
        // is the page we store.
        await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
        // Flutter Web paints to canvas until accessibility is enabled. Activate
        // before the text wait so crawl snapshots can see semantics nodes.
        await activateFlutterSemantics(page);
        await page.waitForFunction(
          () => (document.body?.innerText || '').replace(/\s+/g, '').length > 30,
          undefined,
          { timeout: 8_000 },
        ).catch(() => {});
        // A signed-in SPA can paint a loading sentence before its buttons
        // exist. The text wait above is then already satisfied, and the
        // scrape would record an empty control list. Wait for a control
        // when none is in the DOM yet. Anonymous pages are unchanged.
        if (signedIn) await waitForInteractive(page, 4_000);
        await waitForSettledLocation(page);
        await activateFlutterSemantics(page);
        const url = crawledPageUrl(requestedUrl, page.url(), startUrl);
        const identity = signedIn ? signedInPageUrl(url) : url;
        rememberVisited(visited, identity);
        if (pages.some(existing => sameCrawlPage(existing.url, identity))) {
          // A redirect landed on a page already recorded (root → /?mode=signin).
          // Do not spend another page slot on it.
          continue;
        }
        const landedTemplate = routeTemplateKey(identity);
        let landedPath = '';
        let landedSearch = '';
        try {
          const parsed = new URL(identity);
          landedPath = parsed.pathname;
          landedSearch = parsed.search;
        } catch { /* keep */ }
        if (landedTemplate && isTemplatedListingPath(landedPath, landedSearch)) {
          const seen = templateSeen.get(landedTemplate) ?? 0;
          if (seen >= 2) continue;
          templateSeen.set(landedTemplate, seen + 1);
        }

        const skeleton = redactValue(await scrapePageSkeleton(page), secretNeedles(opts.storageState));

        // A signed-in crawl does not take screenshots. Pixels cannot be scrubbed.
        let screenshotPath: string | undefined;
        if (screenshotsDir && !opts.storageState && !captureDisabled(page)){
          const filename = `page-${pages.length + 1}-${slugifyUrl(url)}.png`;
          const fullPath = join(screenshotsDir, filename);
          try {
            await page.screenshot({ path: fullPath, fullPage: false });
            screenshotPath = fullPath;
            events.emit({
              phase: 'explorer', type: 'explore.screenshot',
              message: `Captured screenshot of ${url}`,
              data: { url, screenshot: basename(fullPath) },
            });
          } catch (err) {
            // Don't fail the crawl just because a screenshot didn't save.
          }
        }

        // The LLM summarisation is best-effort. If it fails (404 model id,
        // 503, schema mismatch, …) we still want the page recorded with the
        // skeleton we already scraped — losing a screenshot + the entire page
        // because the LLM returned malformed JSON is overkill.
        let summary: { summary: string; interactive: SiteMapInteractive[]; authGated: boolean };
        let pageWarnings: string[] | undefined;
        if (signedIn) {
          // Structural controls are kept below. Page text is not sent to the
          // model. authGated is decided from the scraped fields, not this stub.
          summary = {
            summary: '',
            authGated: false,
            interactive: [],
          };
        } else try {
          summary = await summarisePageWithLLM(llm, url, skeleton, charter);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          logModelDetail(`explorer.summarisePage ${url}`, detail);
          const message = `Page summary from the model was incomplete for ${url}; continuing with the page title.`;
          const modelError = modelErrorWarning(detail);
          warnings.push(message, modelError);
          pageWarnings = [message, modelError];
          events.emit({
            phase: 'explorer', type: 'explore.warning',
            message,
            data: { url, detail },
          });
          summary = {
            summary: skeleton.title || `Page at ${url}`,
            interactive: [],
            authGated: false,
          };
        }

        const forms = skeleton.forms.filter(form => form.action || form.fields.length > 0 || form.submitLabel);
        const controls = skeleton.controls.filter(control => control.label);
        const linkSource = signedIn
          ? skeleton.links.map(link => ({ ...link, url: signedInPageUrl(link.url) }))
          : skeleton.links;
        const outbound = selectOutboundLinks(linksOnCrawlSite(linkSource, startUrl));
        // Password field or auth URL is decisive. The model flag is only a
        // secondary signal when those two are absent.
        const labels = [
          ...skeleton.forms.map(form => form.submitLabel || ''),
          ...skeleton.buttons,
        ];
        const hasEmail = skeleton.inputs.some(input => {
          const type = (input.type || '').toLowerCase();
          return type === 'email' || /email/i.test(`${input.name || ''} ${input.label || ''}`);
        });
        const authGated = decideAuthGated(url, skeletonHasPassword(skeleton), summary.authGated, { labels, hasEmail });
        const fingerprint = screenFingerprint({
          title: skeleton.title,
          heading: skeleton.headings[0],
          fields: skeleton.inputs
            .map(input => [input.type || '', input.name || '', input.id || '', input.label || ''].join(':'))
            .filter(field => field.replace(/:/g, '').trim().length > 0),
        });
        if (fingerprint && seenScreens.has(fingerprint)) continue;
        if (fingerprint) seenScreens.add(fingerprint);

        const sm: SiteMapPage = signedIn ? signedInPageRecord(identity, {
          forms,
          inputs: skeleton.inputs,
          controls,
          links: outbound,
        }, {
          authGated,
          outboundLinks: outbound.map(link => link.url),
          ...(next.fromSitemap ? { fromSitemap: true } : {}),
        }) : {
          url,
          title: skeleton.title,
          ...(capturedExplorerTitle(url, skeleton.title) ? { documentTitle: capturedExplorerTitle(url, skeleton.title) } : {}),
          ...(skeleton.headings.length ? { headings: skeleton.headings.slice(0, 8) } : {}),
          ...(skeleton.landmarks.length ? { landmarks: skeleton.landmarks.slice(0, 8) } : {}),
          summary: summary.summary,
          interactive: withScrapedForm(summary.interactive, forms),
          outboundLinks: outbound.map(link => link.url),
          ...(forms.length ? { forms } : {}),
          ...(skeleton.inputs.length ? { inputs: skeleton.inputs } : {}),
          ...(controls.length ? { controls } : {}),
          authGated,
          ...(screenshotPath ? { screenshotPath } : {}),
          ...(pageWarnings?.length ? { warnings: pageWarnings } : {}),
          ...(next.fromSitemap ? { sitemapOnly: true } : {}),
        };

        pages.push(sm);
        if (isFormSurfaceLink({ url: sm.url, text: sm.title })) surfaceVisited += 1;
        opts.onPage?.(sm);
        events.emit({
          phase: 'explorer', type: 'explore.page_visited',
          message: `Explored ${signedIn ? identity : url}`,
          data: {
            url: signedIn ? identity : url,
            title: sm.title,
            summary: sm.summary,
            screenshot: screenshotPath ? basename(screenshotPath) : undefined,
            authGated: sm.authGated,
          },
        });

        // Keep following links from an auth wall. Auth URLs have their own
        // budget so a sign-in page can still reach signup and forgot-password
        // without filling the whole crawl with account screens.
        authUrlsQueued = enqueueLinks(queue, visited, outbound, authUrlsQueued, AUTH_LINK_BUDGET, { signedIn, templateSeen });
        for (const link of outbound) {
          if (sameCrawlPage(link.url, sm.url)) continue;
          for (const existing of pages) {
            if (existing.sitemapOnly && sameCrawlPage(existing.url, link.url)) {
              delete existing.sitemapOnly;
            }
          }
        }

      } catch (err) {
        if (opts.signal?.aborted) break;
        const reason = err instanceof Error ? err.message : String(err);
        failures.push({ url: requestedUrl, reason });
        events.emit({
          phase: 'explorer', type: 'explore.page_failed',
          message: `Failed to load ${requestedUrl}`,
          data: { url: requestedUrl, reason },
        });
      } finally {
        await page.close().catch(() => {});
      }

    }

    if (opts.signal?.aborted) {
      return stamp(redactValue({
        ...cancelledMap(startUrl),
        pages,
        pagesExplored: pages.length,
        pendingUrls: queue.map(item => item.url),
        failedUrls: failures,
      }, secretNeedles(opts.storageState)));
    }

    // A signed-in site summary is built from paths and control labels.
    // The model is not told it "never logged in", and it is not given page
    // body text. That prompt was describing every page as empty.
    const overall = signedIn
      ? fallbackSiteSummary(startUrl, pages)
      : await summariseSiteBestEffort(llm, startUrl, pages, charter, (message, detail) => {
        warnings.push(message, modelErrorWarning(detail));
        events.emit({
          phase: 'explorer', type: 'explore.warning',
          message,
          data: { detail },
        });
      });

    events.emit({
      phase: 'explorer', type: 'explore.complete',
      message: `Crawl complete: ${pages.length} page${pages.length === 1 ? '' : 's'} visited`
        + (failures.length ? `, ${failures.length} failed.` : '.'),
      data: {
        siteType: overall.siteType,
        pagesVisited: pages.length,
        pagesExplored: pages.length,
        pagesFailed: failures.length,
        ...(warnings.length ? { warnings } : {}),
      },
    });

    return stamp(redactValue({
      startUrl,
      siteType: overall.siteType,
      summary: overall.summary,
      productName: overall.productName ?? undefined,
      publicJourneys: overall.publicJourneys ?? undefined,
      authSurfaces: overall.authSurfaces ?? undefined,
      pages,
      pagesExplored: pages.length,
      pendingUrls: queue.map(item => item.url),
      failedUrls: failures,
      ...(warnings.length ? { warnings } : {}),
    }, secretNeedles(opts.storageState)));

  } finally {
    opts.signal?.removeEventListener('abort', stop);
    await browser.close().catch(() => {});
  }

}

function cancelledMap(startUrl: string): SiteMap {
  return {
    startUrl,
    siteType: 'unknown',
    summary: CANCELLED_DETAIL,
    pages: [],
    pendingUrls: [],
    failedUrls: [],
    cancelled: true,
  };
}

/**
 * Same-origin URLs published in robots.txt and sitemap.xml. Missing files
 * are ignored. Nested sitemap indexes are followed one level.
 */
async function listedSiteUrls(
  request: APIRequestContext,
  startUrl: string,
  cap: number,
  policy?: AuthOriginPolicy,
): Promise<{ url: string; fromSitemap: boolean }[]> {
  if (cap < 1) return [];
  let origin: string;
  try { origin = new URL(startUrl).origin; }
  catch { return []; }

  const found: { url: string; fromSitemap: boolean }[] = [];
  const push = (value: string, fromSitemap: boolean) => {
    if (found.length >= cap) return;
    let absolute: string;
    try { absolute = new URL(value, origin).href; }
    catch { return; }
    if (!isSameCrawlSite(absolute, startUrl)) return;
    const canonical = canonicalPageUrl(absolute);
    const existing = found.find(item => sameCrawlPage(item.url, canonical));
    if (existing) {
      if (!fromSitemap) existing.fromSitemap = false;
      return;
    }
    found.push({ url: canonical, fromSitemap });
  };

  const robotsText = await readDiscoveryText(request, `${origin}/robots.txt`, startUrl, 0, policy);
  const robotUrls = robotsText ? urlsFromRobots(robotsText, startUrl) : [];
  for (const url of robotUrls) {
    if (!/sitemap/i.test(url)) push(url, false);
  }

  const sitemapTargets = [`${origin}/sitemap.xml`, ...robotUrls.filter(url => /sitemap/i.test(url))];
  const seenSitemaps = new Set<string>();
  for (const target of sitemapTargets) {
    if (seenSitemaps.has(target) || found.length >= cap) continue;
    seenSitemaps.add(target);
    if (!isSameCrawlSite(target, startUrl)) continue;
    const xml = await readDiscoveryText(request, target, startUrl, 0, policy);
    if (!xml) continue;
    for (const loc of urlsFromSitemap(xml)) {
      if (found.length >= cap) break;
      if (/sitemap[^/]*\.xml(?:\?|$)/i.test(loc) && !seenSitemaps.has(loc)) {
        seenSitemaps.add(loc);
        if (!isSameCrawlSite(loc, startUrl)) continue;
        const nested = await readDiscoveryText(request, loc, startUrl, 0, policy);
        if (nested) for (const inner of urlsFromSitemap(nested)) push(inner, true);
      } else {
        push(loc, true);
      }
    }
  }
  return found;
}

function discoveryAllowed(url: string, scope: string, policy?: AuthOriginPolicy): boolean {
  if (!isSameCrawlSite(url, scope)) return false;
  if (!policy) return true;
  try { return sessionScopeAllowed(new URL(url, scope), policy); }
  catch { return false; }
}

async function readDiscoveryText(
  request: APIRequestContext,
  url: string,
  scope: string,
  hops = 0,
  policy?: AuthOriginPolicy,
): Promise<string | undefined> {
  if (hops > 3 || !discoveryAllowed(url, scope, policy)) return undefined;
  try {
    const response = await request.get(url, { timeout: 8_000, failOnStatusCode: false, maxRedirects: 0 });
    const status = response.status();
    if (status >= 300 && status < 400) {
      const location = response.headers()['location'];
      if (!location) return undefined;
      let next = '';
      try { next = new URL(location, url).href; } catch { return undefined; }
      if (!discoveryAllowed(next, scope, policy)) return undefined;
      return readDiscoveryText(request, next, scope, hops + 1, policy);
    }
    if (!response.ok()) return undefined;
    const body = await response.text();
    if (!body || body.length > 1_000_000) return undefined;
    return body;
  } catch {
    return undefined;
  }
}

/** Signed-in pages can hydrate after the first text paint. Anonymous crawls do not use this. */
async function waitForInteractive(page: Page, timeoutMs: number): Promise<void> {
  const selector = 'a[href], button, [role="button"], [role="textbox"], input:not([type="hidden"]), textarea, select, [role="link"]';
  const present = await page.locator(selector).count().catch(() => 0);
  if (present > 0) return;
  await page.waitForFunction(() => {
    return document.querySelectorAll('a[href], button, [role="button"], [role="textbox"], input:not([type="hidden"]), textarea, select, [role="link"]').length > 0;
  }, undefined, { timeout: timeoutMs }).catch(() => {});
}

function skeletonHasPassword(skeleton: PageSkeleton): boolean {
  if (skeleton.inputs.some(input => (input.type || '').toLowerCase() === 'password')) return true;
  return skeleton.forms.some(form =>
    (form.inputs || []).some(input => (input.type || '').toLowerCase() === 'password')
    || form.fields.some(field => field.toLowerCase() === 'password'),
  );
}

/* ── Page skeleton scraping ───────────────────────────────────────────── */

interface PageSkeleton {
  url: string;
  title: string;
  headings: string[];
  landmarks: string[];
  visibleText: string;     // first ~1500 chars of body text
  links: DiscoveredLink[];
  forms: SiteMapForm[];
  inputs: SiteMapFormInput[];
  buttons: string[];
  controls: SiteMapControl[];
}

async function scrapePageSkeleton(page: Page): Promise<PageSkeleton> {

  const url = page.url();
  const title = await page.title().catch(() => '');

  // Use page.evaluate for one cheap round-trip to collect everything we need.
  // Keep every form/help-style anchor, plus the first 80 ordinary ones, so a
  // long product grid cannot drop a footer "Help" link before it leaves the page.
  const collected = await page.evaluate(({ pathSource, textSource }) => {

    function txt(el: Element): string {
      return (el.textContent || '').trim().replace(/\s+/g, ' ');
    }

    function all(selector: string): Element[] {
      const seen = new Set<Element>();
      const out: Element[] = [];
      const add = (nodes: ArrayLike<Element>) => {
        for (const node of Array.from(nodes)) {
          if (seen.has(node)) continue;
          seen.add(node);
          out.push(node);
        }
      };
      add(document.querySelectorAll(selector));
      for (const host of Array.from(document.querySelectorAll('flutter-view, flt-glass-pane, flt-semantics-host'))) {
        if (host.shadowRoot) add(host.shadowRoot.querySelectorAll(selector));
      }
      return out;
    }

    const headings = all('h1, h2, h3, flt-semantics[role="heading"], [role="heading"]')
      .map(txt)
      .filter(Boolean)
      .slice(0, 20);

    const landmarks = all('main, nav, header, footer, [role="main"], [role="navigation"], [role="banner"], [role="contentinfo"], [role="search"]')
      .map(el => (el.getAttribute('role') || el.tagName.toLowerCase()).toLowerCase())
      .filter((value, index, all) => value && all.indexOf(value) === index)
      .slice(0, 8);

    const pathRe = new RegExp(pathSource, 'i');
    const textRe = new RegExp(textSource, 'i');
    function absolute(href: string): string {
      try { return new URL(href, document.baseURI).href; }
      catch { return ''; }
    }

    function isShown(el: Element): boolean {
      const html = el as HTMLElement;
      if (html.hidden) return false;
      const style = window.getComputedStyle(html);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = html.getBoundingClientRect();
      return rect.width >= 1 && rect.height >= 1;
    }

    const anchors = [
      ...all('a[href]').map(a => ({
        url: (a as HTMLAnchorElement).href,
        text: txt(a).slice(0, 80),
        visible: isShown(a),
      })),
      ...all('[role="link"], [data-href]').map(el => ({
        url: absolute(el.getAttribute('href') || el.getAttribute('data-href') || ''),
        text: txt(el).slice(0, 80),
        visible: isShown(el),
      })),
    ].filter(link => link.url);
    const surfaceUrls = new Set<string>();
    const ordinaryUrls = new Set<string>();
    for (const link of anchors) {
      let path = link.url;
      try {
        const parsed = new URL(link.url);
        path = `${parsed.pathname}${parsed.search}`;
      } catch { /* keep the raw href */ }
      const surface = pathRe.test(path) || (link.text ? textRe.test(link.text) : false);
      if (surface) surfaceUrls.add(link.url);
      else if (ordinaryUrls.size < 80) ordinaryUrls.add(link.url);
    }
    const seen = new Set<string>();
    const links = anchors.filter(link => {
      if (seen.has(link.url)) return false;
      if (!surfaceUrls.has(link.url) && !ordinaryUrls.has(link.url)) return false;
      seen.add(link.url);
      return true;
    });

    function fieldLabel(el: Element): string {
      const control = el as HTMLInputElement;
      if (control.id) {
        const byFor = document.querySelector(`label[for="${CSS.escape(control.id)}"]`);
        if (byFor) {
          const text = txt(byFor);
          if (text) return text.slice(0, 80);
        }
      }
      const aria = control.getAttribute('aria-label');
      if (aria && aria.trim()) return aria.trim().replace(/\s+/g, ' ').slice(0, 80);
      const labelledBy = control.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy.split(/\s+/).map(id => {
          const node = document.getElementById(id);
          return node ? txt(node) : '';
        }).filter(Boolean).join(' ').trim();
        if (text) return text.slice(0, 80);
      }
      const parent = control.closest('label');
      if (parent) {
        const clone = parent.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('input, textarea, select').forEach(node => node.remove());
        const text = txt(clone);
        if (text) return text.slice(0, 80);
      }
      return '';
    }

    function nearestContext(el: Element): { preceding: string; heading: string } {
      const chunks: string[] = [];
      let node = el.previousElementSibling;
      let hops = 0;
      while (node && hops < 4) {
        const text = txt(node);
        if (text) chunks.unshift(text.slice(0, 80));
        node = node.previousElementSibling;
        hops += 1;
      }
      let heading = '';
      let parent: Element | null = el.parentElement;
      let depth = 0;
      while (parent && depth < 6 && !heading) {
        let sib = parent.previousElementSibling;
        let sibHops = 0;
        while (sib && sibHops < 4 && !heading) {
          if (/^h[1-6]$/i.test(sib.tagName)) heading = txt(sib).slice(0, 80);
          sib = sib.previousElementSibling;
          sibHops += 1;
        }
        parent = parent.parentElement;
        depth += 1;
      }
      return {
        preceding: chunks.join(' ').replace(/\s+/g, ' ').trim().slice(0, 80),
        heading,
      };
    }

    const described = new Map<Element, {
      token: string;
      name?: string;
      label?: string;
      placeholder?: string;
      id?: string;
      type?: string;
      preceding?: string;
      heading?: string;
      required?: boolean;
      autocomplete?: string;
      ref: string;
    }>();
    let refCount = 0;
    function describeControl(el: Element) {
      const existing = described.get(el);
      if (existing) return existing;
      const control = el as HTMLInputElement;
      const tag = el.tagName.toLowerCase();
      const hinted = `${control.getAttribute('aria-label') || ''} ${txt(el)}`;
      const type = (tag === 'input'
        ? (control.type || 'text')
        : (el.getAttribute('role') === 'textbox' && /password|passwd/i.test(hinted) ? 'password' : (el.getAttribute('role') === 'textbox' ? 'text' : tag))).toLowerCase();
      const name = control.name || '';
      const placeholder = control.placeholder || '';
      const label = fieldLabel(el);
      const id = control.id || '';
      const ctx = nearestContext(el);
      const token = name || placeholder || type;
      const required = control.required === true || control.getAttribute('aria-required') === 'true';
      const autocomplete = (control.getAttribute('autocomplete') || '').trim();
      refCount += 1;
      const record = {
        token,
        ...(name ? { name } : {}),
        ...(label ? { label } : {}),
        ...(placeholder ? { placeholder } : {}),
        ...(id ? { id } : {}),
        ...(type ? { type } : {}),
        ...(ctx.preceding ? { preceding: ctx.preceding } : {}),
        ...(ctx.heading ? { heading: ctx.heading } : {}),
        ...(required ? { required: true } : {}),
        ...(autocomplete ? { autocomplete } : {}),
        ref: `e${refCount}`,
      };
      described.set(el, record);
      return record;
    }

    function isSkippableControl(el: Element): boolean {
      const tag = el.tagName.toLowerCase();
      const type = (tag === 'input' ? ((el as HTMLInputElement).type || 'text') : tag).toLowerCase();
      return type === 'hidden' || type === 'submit' || type === 'button' || type === 'image' || type === 'reset';
    }

    const pageInputs = all('input, textarea, select, [role="textbox"]:not(input)').flatMap(el => {
      if (isSkippableControl(el)) return [];
      const describedControl = describeControl(el);
      if (!describedControl.token) return [];
      return [{
        ...(describedControl.name ? { name: describedControl.name } : {}),
        ...(describedControl.label ? { label: describedControl.label } : {}),
        ...(describedControl.placeholder ? { placeholder: describedControl.placeholder } : {}),
        ...(describedControl.id ? { id: describedControl.id } : {}),
        ...(describedControl.type ? { type: describedControl.type } : {}),
        ...(describedControl.preceding ? { preceding: describedControl.preceding } : {}),
        ...(describedControl.heading ? { heading: describedControl.heading } : {}),
        ...(describedControl.required ? { required: true } : {}),
        ...(describedControl.autocomplete ? { autocomplete: describedControl.autocomplete } : {}),
        ref: describedControl.ref,
      }];
    }).slice(0, 25);

    const forms = all('form').slice(0, 10).map(f => {
      const form = f as HTMLFormElement;
      const controls = Array.from(form.querySelectorAll('input, textarea, select, [role="textbox"]:not(input)')).flatMap(el => {
        if (isSkippableControl(el)) return [];
        const describedControl = describeControl(el);
        if (!describedControl.token) return [];
        return [describedControl];
      });
      const submit = form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
      const submitLabel = submit ? (txt(submit) || (submit as HTMLInputElement).value || '') : '';
      return {
        action: form.action || '',
        method: (form.method || 'get').toLowerCase(),
        fields: controls.map(control => control.token),
        ...(controls.length ? {
          inputs: controls.map(control => ({
            ...(control.name ? { name: control.name } : {}),
            ...(control.label ? { label: control.label } : {}),
            ...(control.placeholder ? { placeholder: control.placeholder } : {}),
            ...(control.id ? { id: control.id } : {}),
            ...(control.type ? { type: control.type } : {}),
            ...(control.preceding ? { preceding: control.preceding } : {}),
            ...(control.heading ? { heading: control.heading } : {}),
            ...(control.required ? { required: true } : {}),
            ...(control.autocomplete ? { autocomplete: control.autocomplete } : {}),
            ref: control.ref,
          })),
        } : {}),
        ...(submitLabel ? { submitLabel: submitLabel.slice(0, 80) } : {}),
      };
    });

    function buttonLabel(el: Element): string {
      const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      if (aria) return aria.slice(0, 80);
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy.split(/\s+/).map(id => {
          const node = document.getElementById(id);
          return node ? txt(node) : '';
        }).filter(Boolean).join(' ').trim();
        if (text) return text.slice(0, 80);
      }
      const title = (el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
      if (title) return title.slice(0, 80);
      const alt = el.querySelector('img[alt]');
      const altText = (alt?.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
      if (altText) return altText.slice(0, 80);
      const nested = el.querySelector('[aria-label], [title]');
      const nestedName = (nested?.getAttribute('aria-label') || nested?.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
      if (nestedName) return nestedName.slice(0, 80);
      const text = txt(el);
      if (text) return text.slice(0, 80);
      return ((el as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    }

    const buttonControls = all('button, [role="button"], input[type="submit"], input[type="button"]')
      .filter(isShown)
      .map(b => {
        const label = buttonLabel(b);
        const disabled = Boolean((b as HTMLButtonElement).disabled) || b.getAttribute('aria-disabled') === 'true';
        return { kind: 'button' as const, label, ...(disabled ? { disabled: true } : {}) };
      })
      .filter(control => control.label);
    const buttons = [
      ...buttonControls.filter(control => control.disabled),
      ...buttonControls.filter(control => !control.disabled),
    ].slice(0, 40);

    const linkControls = anchors
      .filter(link => link.visible && link.text)
      .filter((link, index, all) => all.findIndex(item => item.url === link.url && item.text === link.text) === index)
      .slice(0, 40)
      .map(link => ({ kind: 'link' as const, label: link.text.slice(0, 80), href: link.url }));

    const visibleText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 2200);

    return { headings, landmarks, links, forms, inputs: pageInputs, buttons: buttons.map(control => control.label), controls: [...buttons, ...linkControls], visibleText };

  }, {
    pathSource: FORM_SURFACE_PATH_SOURCE,
    textSource: FORM_SURFACE_TEXT_SOURCE,
  });

  return {
    url,
    title,
    headings: collected.headings,
    landmarks: collected.landmarks ?? [],
    visibleText: collected.visibleText,
    links: collected.links,
    forms: collected.forms,
    inputs: collected.inputs,
    buttons: collected.buttons,
    controls: collected.controls,
  };

}

/* ── LLM: per-page summary ────────────────────────────────────────────── */

const INTERACTIVE_KINDS = ['form', 'button', 'link', 'input', 'menu'] as const;
const INTERACTIVE_KIND_ALIASES: Record<string, typeof INTERACTIVE_KINDS[number]> = {
  cta: 'button',
  submit: 'button',
  anchor: 'link',
  hyperlink: 'link',
  textbox: 'input',
  field: 'input',
  textarea: 'input',
  dropdown: 'menu',
  nav: 'menu',
  navigation: 'menu',
};

const InteractiveItemSchema = z.object({
  kind: z.enum(INTERACTIVE_KINDS),
  label: z.string().min(1).max(80),
  selector: z.string().min(1).max(200).optional(),
});

function coerceInteractiveItem(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const kind = coerceEnum(record.kind ?? record.type ?? record.role, INTERACTIVE_KINDS, INTERACTIVE_KIND_ALIASES);
  const label = coerceProse(record.label ?? record.name ?? record.text ?? record.title);
  const selector = coerceToString(record.selector ?? record.css);
  return {
    ...(kind ? { kind } : {}),
    ...(label ? { label: clipText(label, 80) } : {}),
    ...(selector ? { selector: clipText(selector, 200) } : {}),
  };
}

function coerceInteractiveList(value: unknown): SiteMapInteractive[] | undefined {
  if (value == null) return undefined;
  const rawList = Array.isArray(value) ? value.flat(2) : [value];
  const items: SiteMapInteractive[] = [];
  for (const item of rawList) {
    const parsed = InteractiveItemSchema.safeParse(coerceInteractiveItem(item));
    if (!parsed.success) continue;
    items.push(parsed.data.selector
      ? parsed.data
      : { kind: parsed.data.kind, label: parsed.data.label });
    if (items.length >= 10) break;
  }
  return items;
}

export const PageSummarySchema = z.preprocess(
  (value) => unwrapModelObject(value, ['summary', 'authGated', 'interactive']),
  z.object({
    summary: z.preprocess(
      (value) => {
        const text = coerceProse(value);
        return text ? clipText(text, 400) : value;
      },
      z.string().min(3).max(400),
    ),
    // Unrecognised values become false. The previous failure path stored false
    // anyway and dropped the sentence; keeping the sentence is more useful.
    authGated: z.preprocess((value) => coerceBoolean(value) ?? false, z.boolean()),
    interactive: z.preprocess(
      (value) => coerceInteractiveList(value) ?? [],
      z.array(InteractiveItemSchema).max(10),
    ),
  }),
);

async function summarisePageWithLLM(
  llm: LLM,
  url: string,
  skeleton: PageSkeleton,
  context?: string,
): Promise<{ summary: string; authGated: boolean; interactive: SiteMapInteractive[] }> {

  const prompt = `
You are a QA analyst inspecting a single web page during an exploratory crawl.
Based on the page metadata below, return JSON with three fields:

  - "summary": one sentence (max 30 words) naming the page's job for a visitor (e.g. "CRED marketing homepage promoting credit-card rewards"). A string, not an object.
  - "authGated": boolean true or false — true only if the page is a login/OTP wall, or clearly requires an existing session. A marketing page that merely links to Sign in is NOT auth-gated. Do not send "yes"/"no" strings; use JSON booleans.
  - "interactive": an array of up to 10 important elements (primary CTAs first). Each item is an object, never a bare string:
        kind     — exactly one of "form" | "button" | "link" | "input" | "menu" (lowercase)
        label    — a short string (max 60 chars)
        selector — optional CSS selector string. Omit the key if you are not sure. Do not send null.

URL: ${url}
Title: ${skeleton.title}

Headings:
${skeleton.headings.map(h => `  - ${h}`).join('\n') || '  (none)'}

Buttons:
${skeleton.buttons.map(b => `  - ${b}`).join('\n') || '  (none)'}

Forms:
${skeleton.forms.map((f, i) => `  ${i + 1}. method=${f.method || 'get'} action=${f.action || '(none)'} submit=${f.submitLabel || '(none)'} fields=[${f.fields.join(', ')}]`).join('\n') || '  (none)'}

Inputs (only these exist — do not invent a checkbox, text box, or other control):
${skeleton.inputs.length
    ? skeleton.inputs.map(input => `  - ${[input.type, input.label && `label="${input.label}"`, input.name && `name="${input.name}"`, input.preceding && `preceding="${input.preceding}"`, input.heading && `heading="${input.heading}"`, input.ref && `ref=${input.ref}`].filter(Boolean).join(' ')}`).join('\n')
    : '  (none)'}

Visible text (excerpt):
${skeleton.visibleText || '(empty)'}
${applicationContextBlock(context) ? `\n${applicationContextBlock(context)}\n` : ''}
Reply with JSON only.
`;

  const raw = await llm.generateJSON({
    label: 'explorer.summarisePage',
    prompt,
    schema: PageSummarySchema,
  });
  const parsed = PageSummarySchema.parse(raw);

  return {
    summary: parsed.summary,
    authGated: parsed.authGated,
    interactive: parsed.interactive ?? [],
  };

}

/* ── LLM: whole-site summary ──────────────────────────────────────────── */

const SITE_SUMMARY_FALLBACK_WARNING =
  'Site summary from the model was incomplete; continuing with a basic map of the site.';

function modelErrorWarning(detail: string): string {
  const clipped = detail.replace(/\s+/g, ' ').trim().slice(0, 400);
  return `Model error: ${clipped}`;
}

function llmProseField(min: number, max: number) {
  return z.preprocess((value) => {
    const text = coerceProse(value);
    return text ? clipText(text, max) : value;
  }, z.string().min(min).max(max));
}

function llmOptionalProse(max: number) {
  return z.preprocess((value) => {
    if (value == null || value === '') return undefined;
    const text = coerceProse(value);
    return text ? clipText(text, max) : undefined;
  }, z.string().min(1).max(max).optional());
}

function llmStringListField(minLength: number, maxItems: number) {
  return z.preprocess((value) => {
    if (value == null) return undefined;
    const list = coerceStringList(value, { minLength, maxItems });
    return list ?? undefined;
  }, z.array(z.string().min(minLength)).max(maxItems).optional());
}

export const SiteSummarySchema = z.preprocess(
  (value) => unwrapModelObject(value, ['siteType', 'summary', 'authSurfaces', 'publicJourneys', 'productName']),
  z.object({
    siteType: llmProseField(2, 80),
    summary: llmProseField(3, 1200),
    productName: llmOptionalProse(120),
    publicJourneys: llmStringListField(3, 6),
    authSurfaces: llmStringListField(2, 6),
  }),
);

interface SiteSummaryFields {
  siteType: string;
  summary: string;
  productName?: string;
  publicJourneys?: string[];
  authSurfaces?: string[];
}

async function summariseSiteWithLLM(
  llm: LLM,
  startUrl: string,
  pages: SiteMapPage[],
  context?: string,
): Promise<SiteSummaryFields> {

  if (pages.length === 0){
    return { siteType: 'unknown', summary: 'No pages were successfully visited.' };
  }

  const prompt = `
You just finished exploring a website as an anonymous visitor (you never logged in).
Understand the product, then describe it so a QA architect can design real user tests.

Return JSON:
  - "siteType": short category string, e.g. "ecommerce", "fintech consumer app", "saas marketing site",
                "blog", "documentation", "marketplace", "internal tool", "other".
  - "productName": brand or product name string if obvious, else omit the key.
  - "summary":  a string of 2–3 sentences (max 90 words): what the product does, who the visitor is,
                and which jobs they can complete WITHOUT an account.
  - "publicJourneys": an array of up to 5 short strings. Each item is one sentence
                (e.g. "Read credit-card benefits and open Apply"), never an object. Do not invent pages.
  - "authSurfaces": an array of short strings only, one per login / signup / OTP wall
                (e.g. "Login (/login)"). Never objects with url/label keys. Empty array if none.

Start URL: ${startUrl}

Pages visited:
${pages.map(p => `  - ${p.url}\n      title: ${p.title}\n      auth-gated: ${p.authGated}\n      summary: ${p.summary}\n      interactive: ${p.interactive.map(i => i.label).join(', ') || '(none)'}`).join('\n')}
${applicationContextBlock(context) ? `\n${applicationContextBlock(context)}\n` : ''}
Reply with JSON only.
`;

  const raw = await llm.generateJSON({
    label: 'explorer.summariseSite',
    prompt,
    schema: SiteSummarySchema,
  });
  return normaliseSiteSummary(SiteSummarySchema.parse(raw));

}

/**
 * Whole-site summary is best-effort. A schema miss used to abort the crawl
 * after every page had already been visited. Keep the pages and substitute a
 * map built from titles and URLs.
 */
async function summariseSiteBestEffort(
  llm: LLM,
  startUrl: string,
  pages: SiteMapPage[],
  context: string | undefined,
  onFallback: (message: string, detail: string) => void,
): Promise<SiteSummaryFields> {
  try {
    return await summariseSiteWithLLM(llm, startUrl, pages, context);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logModelDetail('explorer.summariseSite', detail);
    onFallback(SITE_SUMMARY_FALLBACK_WARNING, detail);
    return fallbackSiteSummary(startUrl, pages);
  }
}

function normaliseSiteSummary(parsed: z.infer<typeof SiteSummarySchema>): SiteSummaryFields {
  return {
    siteType: parsed.siteType,
    summary: parsed.summary,
    productName: parsed.productName ?? undefined,
    publicJourneys: parsed.publicJourneys ?? undefined,
    authSurfaces: parsed.authSurfaces ?? undefined,
  };
}

/** Crawl metadata when the model summary cannot be used. No page is invented. */
export function fallbackSiteSummary(startUrl: string, pages: SiteMapPage[]): SiteSummaryFields {
  if (pages.length === 0) {
    return { siteType: 'unknown', summary: 'No pages were successfully visited.' };
  }
  const host = hostOf(startUrl);
  const titles = uniqueStrings(pages.map(page => page.title.trim()).filter(title => title.length >= 2)).slice(0, 4);
  const blurbs = pages.map(pageBlurb).filter((line): line is string => Boolean(line)).slice(0, 3);
  const lead = `Explored ${pages.length} page${pages.length === 1 ? '' : 's'} on ${host}.`;
  const summary = clipText(
    blurbs.length
      ? `${lead} ${blurbs.join(' ')}`
      : `${lead}${titles.length ? ` Pages include ${titles.join(', ')}.` : ''}`,
    600,
  );
  const publicJourneys = uniqueStrings(pages.filter(page => !page.authGated).map(page => {
    const label = page.title.trim() || pathLabel(page.url);
    return label.length >= 3 ? `Visit ${label}` : '';
  })).slice(0, 5);
  const authSurfaces = uniqueStrings(pages.filter(page => page.authGated || looksLikeAuthUrl(page.url)).map(page => {
    const label = page.title.trim();
    if (label.length >= 2) return `${label} (${page.url})`;
    return page.url.length >= 2 ? page.url : '';
  })).slice(0, 6);
  return {
    siteType: inferSiteType(startUrl, pages),
    summary,
    ...(publicJourneys.length ? { publicJourneys } : {}),
    ...(authSurfaces.length ? { authSurfaces } : {}),
  };
}

function pageBlurb(page: SiteMapPage): string | undefined {
  const summary = page.summary.trim();
  if (summary.length < 3) return undefined;
  if (/schema|LLM summary unavailable|did not match/i.test(summary)) return undefined;
  if (summary === page.title.trim()) return undefined;
  return summary;
}

function inferSiteType(startUrl: string, pages: SiteMapPage[]): string {
  const blob = [startUrl, ...pages.map(page => `${page.url} ${page.title} ${page.summary}`)].join(' ').toLowerCase();
  if (/\b(cart|checkout|product|shop|store)\b/.test(blob)) return 'ecommerce';
  if (/\b(docs|documentation|api reference)\b/.test(blob)) return 'documentation';
  if (/\bblog\b/.test(blob)) return 'blog';
  if (/\b(pricing|dashboard|sign in|log in)\b/.test(blob)) return 'saas marketing site';
  return 'website';
}

function hostOf(startUrl: string): string {
  try { return new URL(startUrl).hostname.replace(/^www\./, ''); }
  catch { return startUrl; }
}

function capturedExplorerTitle(url: string, title: string): string | undefined {
  const value = title.trim();
  if (!value) return undefined;
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    if (last && value.toLowerCase() === last.toLowerCase()) return undefined;
  } catch {
    // Keep a non-empty title when the URL cannot be parsed.
  }
  return value;
}

function pathLabel(value: string): string {
  try {
    const path = new URL(value).pathname.replace(/\/+$/, '');
    const last = path.split('/').filter(Boolean).pop();
    return last || '';
  } catch {
    return '';
  }
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/* ── Helpers ──────────────────────────────────────────────────────────── */

/**
 * Filesystem-safe filename slug derived from a URL. Caps length so we don't
 * blow past OS path limits on deep URLs.
 */
function slugifyUrl(u: string): string {
  try {
    const url = new URL(u);
    const raw = (url.hostname + url.pathname + url.search)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return raw.slice(0, 80) || 'page';
  } catch {
    return 'page';
  }
}

function withScrapedForm(interactive: SiteMapInteractive[], forms: SiteMapForm[]): SiteMapInteractive[] {
  if (forms.length === 0 || interactive.some(item => item.kind === 'form')) return interactive;
  const form = [...forms].sort((a, b) => scrapedFormRank(b) - scrapedFormRank(a))[0];
  const label = (form.submitLabel || form.fields.slice(0, 3).join(', ') || 'form').slice(0, 60);
  return [...interactive, { kind: 'form', label }];
}

/** Header search boxes sort below a POST form so the planner sees the contact control. */
function scrapedFormRank(form: SiteMapForm): number {
  let score = 0;
  if ((form.method || 'get').toLowerCase() === 'post') score += 2;
  if (form.submitLabel) score += 1;
  if (/\/search(?:\/|$|\?)/i.test(form.action || '')) score -= 2;
  return score;
}
