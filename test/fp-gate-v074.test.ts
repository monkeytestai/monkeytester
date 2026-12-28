/**
 * fp-gate-v1 Cell A1 false-positive and timeout regressions for 0.7.4.
 * Each cluster has a negative case (the live FP) and a positive case
 * (the real bug that must still fire).
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import {
  crawlPhaseDeadlineAt,
  DEFAULT_RUN_BUDGET_MS,
  flowPhaseDeadlineAt,
  isBrowserClosedError,
  REPORT_FINALIZE_RESERVE_MS,
  resolveRunBudgetMs,
} from '../src/budget.js';
import { filterThirdPartyAxeViolations, runAxe } from '../src/checks/axe.js';
import { executePageChecks } from '../src/checks/execute.js';
import { isBrokenStatus, isReportableRequest } from '../src/checks/http.js';
import { buildPageCheckFlows } from '../src/checks/plan.js';
import { isBackgroundPrefetchOrTelemetry, isCrossOriginFrameSrc, isThirdPartyClientNoise } from '../src/checks/party.js';
import { enqueueLinks, isTemplatedListingPath, routeTemplateKey } from '../src/explorer/queue.js';
import { evaluateOutcomeCheck, groundOutcomeCheck, snapPage } from '../src/outcome/check.js';
import {
  cartCountFromText,
  deterministicStateFindings,
  filterJudgeFindings,
  isExplicitEmptySearchResult,
} from '../src/outcome/stateJudge.js';
import { buildPlaybookFlows } from '../src/planner/playbooks.js';
import { inspectUiDefects, isUnhandledActionClientError } from '../src/runner/uiDefects.js';
import {
  clickTargetMatchesIntent,
  directActionFromStep,
  executeAction,
  isBrowserBackShortcut,
  stepAsksForBrowserBack,
  stepAsksToSubmitSearch,
} from '../src/runner/actions.js';
import { ensureFaultSurfaceFlows } from '../src/planner/faults.js';
import { triage } from '../src/triager/index.js';
import {
  classifyContactSubmit,
  contactMissingValidationObservation,
  EMPTY_CONTACT_VALIDATION,
  INVALID_EMAIL_CONTACT_VALIDATION,
  isGuardBlockPageText,
} from '../src/runner/sensitive.js';
import type { RunResult } from '../src/types.js';
import type { CompactPageState } from '../src/explorer/observe.js';
import type { SiteMap, SiteMapPage } from '../src/types.js';
import type { Result } from 'axe-core';

function page(partial: Partial<SiteMapPage> & { url: string }): SiteMapPage {
  return {
    title: partial.title || 'Page',
    summary: partial.summary || 'A generic page.',
    interactive: partial.interactive || [],
    outboundLinks: partial.outboundLinks || [],
    authGated: partial.authGated || false,
    ...partial,
  };
}

function site(pages: SiteMapPage[]): SiteMap {
  return {
    startUrl: pages[0]?.url || 'http://127.0.0.1/',
    siteType: 'app',
    summary: 'Generic fixture',
    pages,
    pendingUrls: [],
    failedUrls: [],
  };
}

function state(partial: Partial<CompactPageState>): CompactPageState {
  return {
    url: 'http://127.0.0.1/app',
    headings: [],
    alerts: [],
    controls: [],
    inputs: [],
    hints: [],
    totals: [],
    counts: [],
    visibleText: '',
    consoleErrors: [],
    networkErrors: [],
    ...partial,
  };
}

function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('no port'));
        return;
      }
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done, fail) => server.close(err => err ? fail(err) : done())),
      });
    });
  });
}

describe('1. raw-markup / unrendered-template detector', () => {
  it('ignores placeholder emails, docs samples, and code chrome from Cell A1', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();

      await tab.setContent('<main><p>Write to run-<id>@monkeytestai.com for a probe inbox.</p></main>');
      expect(await inspectUiDefects(tab, { pageUrl: 'https://monkeytest.ai/terms/', happyPath: true })).toBeUndefined();

      await tab.setContent('<main><p>&lt;h2&gt; { product.name } &lt;/h2&gt;</p><p>&lt;Logo&gt; &lt;NavLinks&gt;</p></main>');
      expect(await inspectUiDefects(tab, { pageUrl: 'https://astro.build/', happyPath: true })).toBeUndefined();

      await tab.setContent('<article><p>Install with <code>npm install</code> or the literal text &lt;code&gt;npm install&lt;/code&gt;.</p></article>');
      expect(await inspectUiDefects(tab, { pageUrl: 'https://astro.build/themes/details/themefisher-astro-bundle/', happyPath: true })).toBeUndefined();

      await tab.setContent('<main><p>Adds the &lt;SeoHead&gt; component to every page.</p><div class="astro-code"><span>&lt;h2&gt; Sample &lt;/h2&gt;</span></div></main>');
      expect(await inspectUiDefects(tab, { pageUrl: 'https://astro.build/integrations/?search=sitemap', happyPath: true })).toBeUndefined();

      await tab.setContent('<main><p>See https://docs.example/<slug> and token &lt;token&gt;.</p><pre class="highlight"><code>&lt;div&gt;sample&lt;/div&gt;</code></pre></main>');
      expect(await inspectUiDefects(tab, { pageUrl: 'https://docs.example/', happyPath: true })).toBeUndefined();
    } finally {
      await browser.close();
    }
  });

  it('still flags leaked markup, mustache, interpolation, and [object Object] in product UI', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<article><p>Hello &lt;script&gt;alert(1)&lt;/script&gt; world</p></article>');
      expect((await inspectUiDefects(tab, { pageUrl: 'https://shop.example/chat', happyPath: true }))?.error).toBe('raw-markup');

      await tab.setContent('<main><h1>{{ product.title }}</h1><p>Price ${amount}</p></main>');
      expect((await inspectUiDefects(tab, { pageUrl: 'https://shop.example/p/1', happyPath: true }))?.error).toBe('raw-markup');

      await tab.setContent('<header><p>[object Object]</p></header>');
      expect((await inspectUiDefects(tab, { pageUrl: 'https://shop.example/', happyPath: true }))?.error).toBe('raw-markup');

      await tab.setContent('<main><p>Use a fence:</p><p>``` not rendered ```</p></main>');
      expect((await inspectUiDefects(tab, { pageUrl: 'https://shop.example/chat', happyPath: true }))?.error).toBe('raw-markup');
    } finally {
      await browser.close();
    }
  });
});

describe('2. third-party iframe axe-core checks', () => {
  it('drops YouTube-style iframe violations and keeps first-party button-name', async () => {
    const filtered = filterThirdPartyAxeViolations([
      {
        id: 'button-name',
        impact: 'critical',
        help: 'Buttons must have discernible text',
        tags: [],
        description: '',
        helpUrl: '',
        nodes: [{
          html: '<button></button>',
          target: ['iframe#movie_player', '#movie_player'],
          impact: 'critical',
          any: [],
          all: [],
          none: [],
          failureSummary: '',
        }],
      } as unknown as Result,
      {
        id: 'button-name',
        impact: 'critical',
        help: 'Buttons must have discernible text',
        tags: [],
        description: '',
        helpUrl: '',
        nodes: [{
          html: '<button></button>',
          target: ['#buy'],
          impact: 'critical',
          any: [],
          all: [],
          none: [],
          failureSummary: '',
        }],
      } as unknown as Result,
    ], ['iframe#movie_player']);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].nodes[0].target).toEqual(['#buy']);

    expect(isCrossOriginFrameSrc('https://www.youtube.com/embed/abc', 'https://monkeytest.ai/blog/post')).toBe(true);
    expect(isCrossOriginFrameSrc('/local-frame', 'https://monkeytest.ai/blog/post')).toBe(false);

    const host = await listen((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      if (req.url === '/embed') {
        res.end('<button></button><p>player</p>');
        return;
      }
      res.end(`<!doctype html><html lang="en"><head><title>Host</title></head><body>
        <h1>Article</h1>
        <button id="buy">Buy</button>
        <iframe id="movie_player" src="https://example.invalid/embed"></iframe>
      </body></html>`);
    });
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    try {
      const tab = await context.newPage();
      await tab.goto(`${host.origin}/`);
      const clean = await runAxe(tab);
      expect(clean.serious.some(item => item.id === 'button-name')).toBe(false);

      await tab.setContent('<html lang="en"><head><title>Bad</title></head><body><button id="buy"></button></body></html>');
      const firstParty = await runAxe(tab);
      expect(firstParty.serious.some(item => item.id === 'button-name')).toBe(true);
    } finally {
      await browser.close();
      await host.close();
    }
  });
});

describe('3. navigation URL-unchanged misreads', () => {
  it('does not claim the URL stayed put after a real link navigation', async () => {
    const server = await listen((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      if (req.url === '/blog' || req.url === '/blog/') {
        res.end('<h1>All articles</h1><p>Index</p>');
        return;
      }
      res.end('<h1>Software testing</h1><a href="/blog/">All (21)</a><a href="/blog/">← All articles</a>');
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.goto(`${server.origin}/blog/category/software-testing/`);
      const before = await snapPage(tab);
      await tab.click('a');
      await tab.waitForURL(url => url.pathname.replace(/\/$/, '') === '/blog');
      const verdict = await evaluateOutcomeCheck(tab, { kind: 'url_changed' }, {
        startUrl: `${server.origin}/blog/category/software-testing/`,
        before,
        beforeAction: before,
        lastAction: 'Click "All (21)"',
      });
      expect(verdict.state).toBe('verified');
      expect(verdict.observation).not.toMatch(/url stayed|unchanged/i);
      expect(tab.url()).toMatch(/\/blog\/?$/);
    } finally {
      await browser.close();
      await server.close();
    }
  });

  it('still fails a click that truly leaves the URL and the page unchanged', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<button id="noop">Continue</button><p>Step 1</p>');
      const before = await snapPage(tab);
      await tab.click('#noop');
      const verdict = await evaluateOutcomeCheck(tab, { kind: 'url_changed' }, {
        startUrl: tab.url(),
        before,
        beforeAction: before,
        lastAction: 'Click "Continue"',
      });
      expect(verdict.state).toBe('failed');
    } finally {
      await browser.close();
    }
  });
});

describe('4. stale-search / empty-search heuristics', () => {
  it('treats explicit empty results and empty-query search pages as valid', () => {
    expect(isExplicitEmptySearchResult('0 tees for "zzqx"', 'https://bananabeings.com/search?q=zzqx')).toBe(true);
    expect(isExplicitEmptySearchResult('Search results', 'https://en.wikipedia.org/w/index.php?search=&title=Special%3ASearch')).toBe(true);

    const emptyHits = deterministicStateFindings({
      before: state({
        url: 'https://bananabeings.com/search?q=crew',
        visibleText: 'crew tee results listed here with titles',
        itemCount: 4,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: 'crew' }],
      }),
      after: state({
        url: 'https://bananabeings.com/search?q=zzqx',
        visibleText: '0 tees for "zzqx"',
        itemCount: 0,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: 'zzqx' }],
      }),
      actions: ['Fill the "Search" field zzqx', 'Press Enter'],
    });
    expect(emptyHits.some(item => item.evidence === 'stale-search-clear')).toBe(false);

    const wiki = deterministicStateFindings({
      before: state({
        url: 'https://en.wikipedia.org/wiki/Main_Page',
        visibleText: 'Wikipedia The Free Encyclopedia',
        inputs: [{ type: 'search', label: 'Search', name: 'search', value: '' }],
      }),
      after: state({
        url: 'https://en.wikipedia.org/w/index.php?search=&title=Special%3ASearch',
        visibleText: 'Search Wikipedia',
        inputs: [{ type: 'search', label: 'Search', name: 'search', value: '' }],
      }),
      actions: ['Click "Search"', 'Press Enter'],
    });
    expect(wiki.some(item => item.evidence === 'stale-search-clear')).toBe(false);
  });

  it('still flags a cleared search that keeps the previous filtered hits', () => {
    const stale = deterministicStateFindings({
      before: state({
        visibleText: 'Alpha Beta Gamma Delta',
        itemCount: 4,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      after: state({
        visibleText: 'Alpha',
        itemCount: 1,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      actions: ['Fill the "Search" field Alpha', 'Press Enter', 'Click "Clear filters"'],
    });
    expect(stale.some(item => item.evidence === 'stale-search-clear')).toBe(true);
  });
});

describe('5. playbooks, validation, numeric, search URL, cart, third-party HTTP', () => {
  it('does not emit email or empty-submit playbooks on pages without matching inputs', () => {
    const blog = buildPlaybookFlows(site([
      page({
        url: 'https://monkeytest.ai/blog/monkey-testing-nextjs-apps/',
        title: 'Monkey testing Next.js apps',
        summary: 'A long article. Continue reading.',
        controls: [{ kind: 'link', label: 'Continue' }, { kind: 'link', label: 'All articles' }],
      }),
    ]), { depth: 'standard' });
    expect(blog.some(flow => /invalid email|empty submit/i.test(flow.name))).toBe(false);

    const categories = Array.from({ length: 12 }, (_, index) => page({
      url: `https://books.toscrape.com/catalogue/category/books/travel_${index + 1}/index.html`,
      title: 'Travel',
      forms: [{ method: 'post', fields: [], submitLabel: 'Add to basket' }],
      controls: [{ kind: 'button', label: 'Add to basket' }],
    }));
    const catalogue = buildPlaybookFlows(site(categories), { depth: 'deep' });
    expect(catalogue.filter(flow => /empty submit/i.test(flow.name)).length).toBeLessThanOrEqual(1);
  });

  it('still emits invalid-email and empty-submit playbooks on a real form', () => {
    const flows = buildPlaybookFlows(site([
      page({
        url: 'http://127.0.0.1/contact',
        forms: [{
          method: 'post',
          fields: ['email', 'message'],
          submitLabel: 'Send',
          inputs: [
            { type: 'email', label: 'Email', name: 'email' },
            { type: 'textarea', label: 'Message', name: 'message' },
          ],
        }],
        inputs: [
          { type: 'email', label: 'Email', name: 'email' },
          { type: 'textarea', label: 'Message', name: 'message' },
        ],
        controls: [{ kind: 'button', label: 'Send' }],
      }),
    ]), { depth: 'standard' });
    expect(flows.some(flow => /invalid email/i.test(flow.name))).toBe(true);
    expect(flows.some(flow => /empty submit/i.test(flow.name))).toBe(true);
  });

  it('does not call a skipped fill or native HTML5 block a silent email accept', () => {
    const skipped = deterministicStateFindings({
      before: state({ visibleText: 'Newsletter' }),
      after: state({ visibleText: 'Please fill out this field.', alerts: ['Please fill out this field.'] }),
      actions: ['Fill the "Email" field with "not-an-email"', 'Click "Subscribe to our newsletter"'],
      deterministicErrors: ['skipped locator-unresolved Fill did not change Email'],
    });
    expect(skipped.some(item => item.category === 'validation')).toBe(false);

    const native = deterministicStateFindings({
      before: state({ visibleText: 'Newsletter' }),
      after: state({
        visibleText: 'Please fill out this field.',
        alerts: ['Please fill out this field.'],
        inputs: [{ type: 'email', label: 'Email', value: '' }],
      }),
      actions: ['Fill the "Email" field with "not-an-email"', 'Click "Subscribe"'],
    });
    expect(native.some(item => /malformed email/i.test(item.title))).toBe(false);
  });

  it('still flags a malformed email that silently succeeds', () => {
    const findings = deterministicStateFindings({
      before: state({ visibleText: 'Contact form' }),
      after: state({ visibleText: 'Thank you, your message was sent.' }),
      actions: ['Fill the "Email" field with "not-an-email"', 'Click "Send"'],
    });
    expect(findings.some(item => item.category === 'validation')).toBe(true);
  });

  it('ignores the English word Infinity in prose and still flags Total: NaN / $Infinity', async () => {
    const prose = deterministicStateFindings({
      before: state({ visibleText: 'Albert Einstein' }),
      after: state({
        visibleText: 'The article discusses infinity in cosmology and the expanding universe over many paragraphs of encyclopedia prose.',
      }),
      actions: ['Open the article'],
    });
    expect(prose.some(item => item.category === 'numeric-corruption')).toBe(false);

    const nan = deterministicStateFindings({
      before: state({ visibleText: 'Total $12.00' }),
      after: state({ visibleText: 'Total NaN' }),
      actions: ['Click "-"'],
    });
    expect(nan.some(item => item.category === 'numeric-corruption')).toBe(true);

    const priced = deterministicStateFindings({
      before: state({ visibleText: 'Total $12.00' }),
      after: state({ visibleText: 'Total: Infinity', totals: ['Total: Infinity'] }),
      actions: ['Click "+"'],
    });
    expect(priced.some(item => item.category === 'numeric-corruption')).toBe(true);

    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<article><p>Physicists still debate whether the cosmos is infinite. Infinity appears here as ordinary prose about Albert Einstein and cosmology, with no cart or price.</p></article>');
      expect(await inspectUiDefects(tab, { pageUrl: 'https://en.wikipedia.org/wiki/Albert_Einstein', happyPath: true })).toBeUndefined();

      await tab.setContent('<p>Total: $NaN</p>');
      expect((await inspectUiDefects(tab, { pageUrl: 'https://shop.example/cart', happyPath: true }))?.error).toBe('numeric-corruption');

      await tab.setContent('<p class="total">Total: $Infinity</p>');
      expect((await inspectUiDefects(tab, { pageUrl: 'https://shop.example/cart', happyPath: true }))?.error).toBe('numeric-corruption');
    } finally {
      await browser.close();
    }
  });

  it('accepts a search that redirects to a matching article instead of requiring search=', async () => {
    expect(groundOutcomeCheck(
      { kind: 'url_includes', value: 'search=' },
      { steps: [{ action: 'Search for "Photosynthesis"' }], expectation: 'Search results include Photosynthesis.' },
    ).kind).toBe('observable_response');

    const server = await listen((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      if ((req.url || '').startsWith('/wiki/Photosynthesis')) {
        res.end('<h1>Photosynthesis</h1><p>Photosynthesis converts light into chemical energy.</p>');
        return;
      }
      res.end('<form action="/wiki/Photosynthesis"><input name="search" /><button>Search</button></form>');
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.goto(`${server.origin}/`);
      const before = await snapPage(tab);
      await tab.goto(`${server.origin}/wiki/Photosynthesis`);
      const verdict = await evaluateOutcomeCheck(tab, { kind: 'url_includes', value: 'search=' }, {
        startUrl: `${server.origin}/`,
        before,
        beforeAction: before,
        lastAction: 'Search for "Photosynthesis"',
      });
      expect(verdict.state).not.toBe('failed');
    } finally {
      await browser.close();
      await server.close();
    }
  });

  it('does not claim the cart was lost when Cart 1 is still visible after reload', () => {
    expect(cartCountFromText('Header Cart 1')).toBe(1);
    expect(cartCountFromText('Cart (1)')).toBe(1);
    const kept = deterministicStateFindings({
      before: state({ visibleText: 'Air vest Add to cart Cart 1' }),
      after: state({ visibleText: 'Air vest Add to cart Cart 1' }),
      actions: ['Click "Add to cart"', 'Reload the page'],
    });
    expect(kept.some(item => /cart contents lost/i.test(item.title))).toBe(false);

    const lost = deterministicStateFindings({
      before: state({ visibleText: 'Air vest Cart 1' }),
      after: state({ visibleText: 'Air vest Cart 0 Your cart is empty' }),
      actions: ['Reload the page'],
    });
    expect(lost.some(item => /cart contents lost/i.test(item.title))).toBe(true);
  });

  it('does not file third-party 401/403 embed or analytics noise, and still reports first-party 500/404', () => {
    const pageUrl = 'https://monkeytest.ai/features/';
    expect(isThirdPartyClientNoise('https://player.vimeo.com/video/1', pageUrl, 401)).toBe(true);
    expect(isThirdPartyClientNoise('https://www.google-analytics.com/g/collect', pageUrl, 403)).toBe(true);
    expect(isThirdPartyClientNoise('https://monkeytest.ai/cdn-cgi/rum', pageUrl, 403)).toBe(true);
    expect(isThirdPartyClientNoise('https://monkeytest.ai/api/checkout', pageUrl, 500)).toBe(false);
    expect(isReportableRequest({ url: 'https://player.vimeo.com/video/1', status: 401, resourceType: 'document' }, pageUrl)).toBe(false);
    expect(isReportableRequest({ url: 'https://monkeytest.ai/missing', status: 404, resourceType: 'document' }, pageUrl)).toBe(true);
    expect(isReportableRequest({ url: 'https://monkeytest.ai/api/checkout', status: 500, resourceType: 'fetch' }, pageUrl)).toBe(true);

    const noise = deterministicStateFindings({
      before: state({ url: pageUrl, visibleText: 'Features' }),
      after: state({
        url: pageUrl,
        visibleText: 'Features',
        networkErrors: ['GET https://player.vimeo.com/video/1 401', 'GET https://www.google-analytics.com/g/collect 403'],
      }),
      actions: ['Click "Watch"'],
    });
    expect(noise.some(item => item.category === 'http')).toBe(false);

    const firstParty = deterministicStateFindings({
      before: state({ url: 'https://shop.example/cart', visibleText: 'Cart' }),
      after: state({
        url: 'https://shop.example/cart',
        visibleText: 'Cart',
        networkErrors: ['POST https://shop.example/api/cart 500'],
      }),
      actions: ['Click "Add" happy path'],
    });
    expect(firstParty.some(item => item.category === 'http')).toBe(true);
  });
});

describe('6. timeouts, template routes, and graceful finalization', () => {
  it('caps crawl time so planning and flows keep a reserve, and always has a default deadline', () => {
    expect(resolveRunBudgetMs(undefined)).toBe(DEFAULT_RUN_BUDGET_MS);
    expect(resolveRunBudgetMs(120_000)).toBe(120_000);
    const now = 1_000_000;
    const deadlineAt = now + DEFAULT_RUN_BUDGET_MS;
    const crawlUntil = crawlPhaseDeadlineAt({ deadlineAt, totalBudgetMs: DEFAULT_RUN_BUDGET_MS, now });
    expect(crawlUntil).toBeLessThan(deadlineAt - REPORT_FINALIZE_RESERVE_MS + 1);
    expect(crawlUntil).toBeGreaterThan(now);
    expect(flowPhaseDeadlineAt(deadlineAt, DEFAULT_RUN_BUDGET_MS)).toBe(deadlineAt - REPORT_FINALIZE_RESERVE_MS);
    expect(isBrowserClosedError(new Error('Target page, context or browser has been closed'))).toBe(true);
  });

  it('dedupes catalogue and pagination templates while keeping unique product URLs', () => {
    expect(isTemplatedListingPath('/catalogue/category/books/travel_2/index.html')).toBe(true);
    expect(isTemplatedListingPath('/blog/page/2')).toBe(true);
    expect(routeTemplateKey('https://books.toscrape.com/catalogue/category/books/travel_2/index.html'))
      .toBe(routeTemplateKey('https://books.toscrape.com/catalogue/category/books/mystery_3/index.html'));
    expect(routeTemplateKey('https://shop.example/product/1')).not.toBe(routeTemplateKey('https://shop.example/product/2'));

    const queue: { url: string; surface: boolean }[] = [];
    const visited = new Set<string>();
    enqueueLinks(
      queue,
      visited,
      Array.from({ length: 12 }, (_, index) => ({
        url: `https://books.toscrape.com/catalogue/category/books/cat_${index + 1}/index.html`,
      })),
      0,
    );
    expect(queue.length).toBeLessThanOrEqual(2);
    expect(queue.length).toBeGreaterThan(0);
  });
});

describe('round 2. determinate progress bars and empty-submit targets', () => {
  it('does not treat a determinate checklist progressbar as a stuck spinner', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent(`
        <p>Checklist</p>
        <div role="progressbar" class="progress-track mt-3" aria-valuenow="0" aria-valuemax="16" style="width:120px;height:8px">0 of 16 done · 0%</div>
        <form><input name="email" /><button type="submit">Subscribe</button></form>
      `);
      const hit = await inspectUiDefects(tab, {
        pageUrl: 'https://checkops.com/tech',
        before: { keys: [], textLen: 0 },
        happyPath: true,
      });
      expect(hit?.error).not.toBe('stuck-loading');
    } finally {
      await browser.close();
    }
  });

  it('still flags an indeterminate progressbar that appeared and stayed', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent(`
        <p>Ready</p>
        <div role="progressbar" aria-busy="true" style="width:24px;height:24px">Loading</div>
      `);
      const hit = await inspectUiDefects(tab, {
        pageUrl: 'https://shop.example/search',
        before: { keys: [], textLen: 0 },
        happyPath: true,
      });
      expect(hit?.error).toBe('stuck-loading');
    } finally {
      await browser.close();
    }
  });

  it('does not plan empty-submit against a navigation link', () => {
    const flows = buildPlaybookFlows(site([
      page({
        url: 'https://checkops.com/tech',
        title: 'Tech',
        forms: [{ method: 'get', fields: ['q'], submitLabel: 'Docs', inputs: [{ type: 'text', label: 'Email', name: 'email' }] }],
        inputs: [{ type: 'text', label: 'Email', name: 'email' }],
        controls: [{ kind: 'link', label: 'Docs' }, { kind: 'link', label: 'Continue' }],
      }),
    ]), { depth: 'standard' });
    expect(flows.some(flow => /empty submit/i.test(flow.name))).toBe(false);
  });

  it('still plans empty-submit against a real form submit button', () => {
    const flows = buildPlaybookFlows(site([
      page({
        url: 'https://checkops.com/subscribe',
        forms: [{ method: 'post', fields: ['email'], submitLabel: 'Subscribe', inputs: [{ type: 'email', label: 'Email', name: 'email' }] }],
        inputs: [{ type: 'email', label: 'Email', name: 'email' }],
        controls: [{ kind: 'button', label: 'Subscribe' }],
      }),
    ]), { depth: 'standard' });
    expect(flows.some(flow => /empty submit/i.test(flow.name))).toBe(true);
  });
});

describe('round 2. stale search after a later filter click', () => {
  it('does not treat a later Free or category filter as stale clear results', () => {
    const afterClear = deterministicStateFindings({
      before: state({
        visibleText: '0 of 1048 tools',
        itemCount: 0,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      after: state({
        visibleText: '1048 tools listed here with names and categories',
        itemCount: 1048,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      actions: ['Fill the "Search" field zzqxnomatch', 'Press Enter', 'Click "Clear filters"'],
    });
    expect(afterClear.some(item => item.evidence === 'stale-search-clear')).toBe(false);

    const laterFilter = deterministicStateFindings({
      before: state({
        visibleText: '1048 tools listed here with names and categories',
        itemCount: 1048,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      after: state({
        visibleText: '757 of 1048 tools',
        itemCount: 757,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      actions: [
        'Fill the "Search" field zzqxnomatch',
        'Press Enter',
        'Click "Clear filters"',
        'Click "Free"',
      ],
    });
    expect(laterFilter.some(item => item.evidence === 'stale-search-clear')).toBe(false);
  });

  it('still flags a cleared search that keeps the previous filtered hits', () => {
    const stale = deterministicStateFindings({
      before: state({
        visibleText: 'Alpha Beta Gamma Delta',
        itemCount: 4,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      after: state({
        visibleText: 'Alpha',
        itemCount: 1,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      actions: ['Fill the "Search" field Alpha', 'Press Enter', 'Click "Clear filters"'],
    });
    expect(stale.some(item => item.evidence === 'stale-search-clear')).toBe(true);
  });
});

describe('round 2. hallucinated persistence claims', () => {
  it('rejects a chat-reload claim when the step was a navigation click and no chat existed', () => {
    const filtered = filterJudgeFindings([{
      title: 'Chat messages disappeared after reload',
      observed: 'Messages that were visible in the chat log before reload were gone afterwards.',
      expected: 'Reload keeps saved chat messages.',
      severity: 'major',
      evidence: 'chat-reload',
      category: 'interaction',
    }], {
      before: state({ visibleText: 'Nessus vulnerability scanner', headings: ['Nessus'] }),
      after: state({ visibleText: 'Nessus vulnerability scanner', headings: ['Nessus'] }),
      actions: ['Click "Nessus"'],
    });
    expect(filtered).toEqual([]);

    const noReload = deterministicStateFindings({
      before: state({ visibleText: 'Tools directory', messageLog: 'hello there friend' }),
      after: state({ visibleText: 'Nessus', messageLog: '' }),
      actions: ['Click "Nessus"'],
    });
    expect(noReload.some(item => /chat messages disappeared/i.test(item.title))).toBe(false);
  });

  it('still flags chat messages that vanish after a real reload', () => {
    const findings = deterministicStateFindings({
      before: state({
        visibleText: 'Support chat. Type a message',
        messageLog: 'hello there friend',
        controls: [{ kind: 'button', label: 'Send' }],
      }),
      after: state({
        visibleText: 'Support chat. Type a message',
        messageLog: '',
        controls: [{ kind: 'button', label: 'Send' }],
      }),
      actions: ['Reload the page'],
    });
    expect(findings.some(item => /chat messages disappeared/i.test(item.title))).toBe(true);
  });
});

describe('round 2. search relevance uses metadata, not card title alone', () => {
  it('does not file irrelevant-search when the result metadata matches the query', () => {
    const filtered = filterJudgeFindings([{
      title: 'Search returned irrelevant products',
      observed: 'Searching vest returned Stay In and Still Moving, whose titles do not contain vest.',
      expected: 'Results match the query.',
      severity: 'major',
      evidence: 'Stay In, Still Moving',
      category: 'search',
    }], {
      before: state({ visibleText: 'Shop' }),
      after: state({
        visibleText: 'Stay In. Fit: Vest. A men\'s sport vest. Still Moving. Fit: Vest. A women\'s sport vest.',
      }),
      actions: ['Fill the "Search" field vest', 'Press Enter'],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a search-relevance bug when results clearly contradict the query', () => {
    const kept = filterJudgeFindings([{
      title: 'Search returned irrelevant products',
      observed: 'Searching vest returned unrelated cookware with no vest category or description.',
      expected: 'Results match the query.',
      severity: 'major',
      evidence: 'Saucepan, Skillet',
      category: 'search',
    }], {
      before: state({ visibleText: 'Shop' }),
      after: state({ visibleText: 'Saucepan. Stainless skillet. Cookware sale.' }),
      actions: ['Fill the "Search" field vest', 'Press Enter'],
    });
    expect(kept.some(item => /irrelevant/i.test(item.title))).toBe(true);
  });
});

describe('round 2. inconclusive guards and background 403s', () => {
  it('does not treat background RUM or RSC prefetch 403s as an opening failure', () => {
    const pageUrl = 'https://www.bananabeings.com/help';
    expect(isBackgroundPrefetchOrTelemetry('https://www.bananabeings.com/cdn-cgi/rum', pageUrl)).toBe(true);
    expect(isBackgroundPrefetchOrTelemetry('https://www.bananabeings.com/login?_rsc=abc', pageUrl)).toBe(true);
    expect(isUnhandledActionClientError(
      { url: 'https://www.bananabeings.com/cdn-cgi/rum', status: 403, resourceType: 'fetch' },
      pageUrl,
    )).toBe(false);
    expect(isUnhandledActionClientError(
      { url: 'https://www.bananabeings.com/login?_rsc=abc', status: 403, resourceType: 'fetch' },
      pageUrl,
    )).toBe(false);
    expect(isReportableRequest(
      { url: 'https://www.bananabeings.com/login?_rsc=1', status: 403, resourceType: 'fetch' },
      pageUrl,
    )).toBe(false);
  });

  it('still reports a first-party document 404 and a first-party API 500', () => {
    expect(isReportableRequest(
      { url: 'https://www.bananabeings.com/missing', status: 404, resourceType: 'document' },
      'https://www.bananabeings.com/help',
    )).toBe(true);
    expect(isReportableRequest(
      { url: 'https://www.bananabeings.com/api/contact', status: 500, resourceType: 'fetch' },
      'https://www.bananabeings.com/help',
    )).toBe(true);
  });

  it('does not file a bug from an inconclusive contact_submit_blocked flow', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [{
        flowId: 'help-contact',
        name: 'Help contact form validation',
        description: 'Empty submit',
        kind: 'edge_case',
        startUrl: 'https://www.bananabeings.com/help',
        status: 'inconclusive',
        outcome_reason: 'contact_submit_blocked',
        steps: [{
          index: 1,
          action: 'Click "Send message"',
          status: 'failed',
          observation: 'Blocked contact. The message was not sent. The outcome is inconclusive (contact_submit_blocked).',
          error: 'sensitive-submit',
        }],
        bugIds: [],
        severityIfFails: 'major',
      }],
      bugs: [],
      stats: {
        flowsTotal: 1, flowsPassed: 0, flowsFailed: 0, flowsBlocked: 0, flowsInconclusive: 1,
        stepsTotal: 1, stepsPassed: 0, stepsFailed: 1,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    expect(triage(run).bugs).toEqual([]);
  });
});

describe('round 3. background 403s, guard reloads, and invalid-email copy', () => {
  it('does not file a happy-path 403 for checkout RSC prefetch or RUM when search rendered', () => {
    const findings = deterministicStateFindings({
      before: state({
        url: 'https://www.bananabeings.com/',
        visibleText: 'Shop home',
      }),
      after: state({
        url: 'https://www.bananabeings.com/search?q=zzqx',
        visibleText: '0 tees for "zzqx"',
        networkErrors: [
          'GET https://www.bananabeings.com/checkout?_rsc=abc 403',
          'POST https://www.bananabeings.com/cdn-cgi/rum 403',
        ],
      }),
      actions: ['Search a visible list item', 'Fill the "Search" field', 'Press Enter'],
    });
    expect(findings.some(item => item.category === 'http')).toBe(false);
  });

  it('still files a happy-path first-party API 500', () => {
    const findings = deterministicStateFindings({
      before: state({ url: 'https://shop.example/cart', visibleText: 'Cart' }),
      after: state({
        url: 'https://shop.example/cart',
        visibleText: 'Cart',
        networkErrors: ['POST https://shop.example/api/cart 500'],
      }),
      actions: ['Click "Add" happy path'],
    });
    expect(findings.some(item => item.category === 'http')).toBe(true);
  });

  it('does not file a bug when reload lands on a read-only guard page after contact_submit_blocked', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [{
        flowId: 'playbook-reload-help',
        name: 'Reload persistence on /help',
        description: 'Reload after contact submit',
        kind: 'happy_path',
        startUrl: 'https://www.bananabeings.com/help',
        status: 'failed',
        steps: [
          {
            index: 1,
            action: 'Click "Send message"',
            status: 'skipped',
            observation: 'Refused to submit a contact form. The message was not sent. The outcome is inconclusive (contact_submit_blocked).',
            error: 'sensitive-submit',
          },
          {
            index: 2,
            action: 'Reload the page',
            status: 'failed',
            observation: 'Blocked by fp-gate-v1 read-only guard (mutating-method)',
            error: 'http-403',
          },
        ],
        bugIds: [],
        severityIfFails: 'major',
      }],
      bugs: [],
      stats: {
        flowsTotal: 1, flowsPassed: 0, flowsFailed: 1, flowsBlocked: 0,
        stepsTotal: 2, stepsPassed: 0, stepsFailed: 1,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    const triaged = triage(run);
    expect(triaged.bugs).toEqual([]);
    expect(triaged.flows[0].status).toBe('inconclusive');
  });

  it('describes an invalid-email contact submit as malformed email, not an empty form', () => {
    expect(contactMissingValidationObservation('Invalid email on /help Fill the "Email" field not-an-email')).toBe(INVALID_EMAIL_CONTACT_VALIDATION);
    expect(contactMissingValidationObservation('help contact form validation invalid email\nClick "Send message"')).toBe(EMPTY_CONTACT_VALIDATION);
    expect(INVALID_EMAIL_CONTACT_VALIDATION).toMatch(/malformed email|not-an-email/i);
    expect(INVALID_EMAIL_CONTACT_VALIDATION).not.toMatch(/empty contact form/i);
    expect(contactMissingValidationObservation('Empty submit on /help')).toBe(EMPTY_CONTACT_VALIDATION);
    expect(isGuardBlockPageText('Blocked by fp-gate-v1 read-only guard (mutating-method)')).toBe(true);
  });
});

describe('round 4. remaining engine false positives', () => {
  it('treats Alt/Meta+ArrowLeft as browser Back and restores the previous URL', async () => {
    expect(isBrowserBackShortcut('Alt+ArrowLeft')).toBe(true);
    expect(isBrowserBackShortcut('Meta+ArrowLeft')).toBe(true);
    expect(isBrowserBackShortcut('Alt+Left')).toBe(true);
    expect(stepAsksForBrowserBack('Press Alt+ArrowLeft to go back')).toBe(true);

    const site = await listen((req, res) => {
      const url = req.url || '/';
      res.setHeader('content-type', 'text/html');
      if (url.startsWith('/shop?o=casual')) {
        res.end('<main><h1>Casual</h1><a href="/shop?g=men&c=vest">Men Vest</a></main>');
        return;
      }
      res.end('<main><h1>Men · Vest</h1><a href="/shop?o=casual">Casual</a></main>');
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.goto(`${site.origin}/shop?g=men&c=vest`);
      await tab.goto(`${site.origin}/shop?o=casual`);
      const outcome = await executeAction(tab, { tool: 'press', value: 'Alt+ArrowLeft' }, 5_000, {
        intent: 'Press Alt+ArrowLeft',
      });
      expect(outcome.status).toBe('passed');
      expect(tab.url()).toContain('/shop?g=men&c=vest');
    } finally {
      await browser.close();
      await site.close();
    }
  });

  it('still reports Back when history navigation lands on a broken page', async () => {
    const site = await listen((req, res) => {
      const url = req.url || '/';
      res.setHeader('content-type', 'text/html');
      if (url.startsWith('/broken')) {
        res.end('<main><h1>Application error</h1><p>Something went wrong</p></main>');
        return;
      }
      res.end('<main><h1>Shop</h1><a href="/broken">Broken</a></main>');
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.goto(`${site.origin}/broken`);
      await tab.goto(`${site.origin}/shop`);
      const outcome = await executeAction(tab, { tool: 'press', value: 'Alt+ArrowLeft' }, 5_000, {
        intent: 'Press Alt+ArrowLeft',
      });
      expect(outcome.status).toBe('failed');
      expect(outcome.observation).toMatch(/broken page|Application error|Something went wrong/i);
    } finally {
      await browser.close();
      await site.close();
    }
  });

  it('ignores merge-tag examples in backticks and checklist prose', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent(`<main><article><h1>Newsletter checklist</h1><p>Set safe default fallbacks for every personalization merge tag (e.g., \`Hi {{ first_name | default: 'there' }}\`)</p></article></main>`);
      expect(await inspectUiDefects(tab, {
        pageUrl: 'https://checkops.example/tech/newsletter-email-campaign-launch-checklist',
        happyPath: true,
      })).toBeUndefined();

      await tab.setContent('<main><p>Example merge tag: Hi {{ first_name | default: \'there\' }}</p></main>');
      expect(await inspectUiDefects(tab, { pageUrl: 'https://checkops.example/docs', happyPath: true })).toBeUndefined();
    } finally {
      await browser.close();
    }
  });

  it('still flags unrendered merge tags in headings and buttons', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<main><h1>Hello {{ first_name }}</h1><button>Save ${amount}</button></main>');
      expect((await inspectUiDefects(tab, { pageUrl: 'https://shop.example/account', happyPath: true }))?.error).toBe('raw-markup');
    } finally {
      await browser.close();
    }
  });

  it('does not blame a skipped step after a later click navigated successfully', () => {
    const filtered = filterJudgeFindings([{
      title: 'Gorilla Testing card did not open',
      observed: 'Step 3 was skipped and the page stayed on /blog/.',
      expected: 'The Gorilla Testing card opens its article.',
      severity: 'major',
      evidence: '/blog/',
      category: 'navigation',
    }], {
      before: state({ url: 'https://monkeytest.ai/blog/', visibleText: 'Blog' }),
      after: state({ url: 'https://monkeytest.ai/blog/category/testing-guides/', visibleText: 'Testing Guides' }),
      actions: [
        'Click the Gorilla Testing card skipped',
        'Click "Testing Guides" passed',
      ],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a navigation bug when the executed click stayed put', () => {
    const kept = filterJudgeFindings([{
      title: 'Testing Guides did not open',
      observed: 'The page stayed on /blog/ after clicking Testing Guides.',
      expected: 'Testing Guides opens the category page.',
      severity: 'major',
      evidence: '/blog/',
      category: 'navigation',
    }], {
      before: state({ url: 'https://monkeytest.ai/blog/', visibleText: 'Blog' }),
      after: state({ url: 'https://monkeytest.ai/blog/', visibleText: 'Blog' }),
      actions: ['Click "Testing Guides" passed'],
    });
    expect(kept).toHaveLength(1);
  });

  it('marks a CSS click inconclusive when the resolved card does not match the planned label', async () => {
    expect(clickTargetMatchesIntent(
      { text: 'MonkeyTest vs. Handwritten Playwright Scripts', href: '/blog/monkeytest-vs-playwright-scripts/' },
      'Gorilla Testing',
    )).toBe(false);
    expect(clickTargetMatchesIntent(
      { text: 'Testing Guides', href: '/blog/category/testing-guides/' },
      'Testing Guides',
    )).toBe(true);

    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent(`
        <main>
          <article><a href="/blog/gorilla-testing/">Gorilla Testing</a></article>
          <article><a href="/blog/monkeytest-vs-playwright-scripts/">MonkeyTest vs. Handwritten Playwright Scripts</a></article>
        </main>
      `);
      const outcome = await executeAction(tab, {
        tool: 'click',
        locator: 'css',
        target: 'article:nth-of-type(2) > a',
      }, 5_000, { intent: 'Click the "Gorilla Testing" card' });
      expect(outcome.status).toBe('skipped');
      expect(outcome.observation).toMatch(/does not match the intended "Gorilla Testing"/i);
      expect(outcome.observation).toMatch(/MonkeyTest vs\. Handwritten Playwright Scripts/);
    } finally {
      await browser.close();
    }
  });

  it('treats a successful click as matching the actually opened href, not a stale planned label', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.goto('data:text/html,<main><h1>MonkeyTest vs. Handwritten Playwright Scripts</h1></main>');
      const landed = tab.url();
      const verdict = await evaluateOutcomeCheck(tab, { kind: 'text_visible', value: 'Gorilla Testing' }, {
        startUrl: 'https://monkeytest.ai/blog/',
        before: { url: 'https://monkeytest.ai/blog/', signal: 'Blog' },
        lastAction: `Click the "Gorilla Testing" card Clicked css:article:nth-of-type(2) > a. Actual: "MonkeyTest vs. Handwritten Playwright Scripts" (${landed}).`,
      });
      expect(verdict.state).not.toBe('failed');
    } finally {
      await browser.close();
    }
  });

  it('deduplicates the same empty-submit defect across a planned flow and a playbook', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [
        {
          flowId: 'help-contact-empty-submit',
          name: 'Empty submit on /help',
          description: 'Submit the help form empty',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 2,
            action: 'Click "Send message"',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'playbook-empty-submit-help',
          name: 'Empty submit on /help',
          description: 'Playbook empty submit',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 1,
            action: 'Leave the form fields empty',
            status: 'failed',
            observation: 'No validation message was shown.',
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
      ],
      bugs: [],
      stats: {
        flowsTotal: 2, flowsPassed: 0, flowsFailed: 2, flowsBlocked: 0,
        stepsTotal: 2, stepsPassed: 0, stepsFailed: 2,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    const triaged = triage(run);
    expect(triaged.bugs).toHaveLength(1);
  });

  it('keeps invalid-email and empty-submit as distinct defects on the same form', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [
        {
          flowId: 'help-contact-empty-submit',
          name: 'Empty submit on /help',
          description: 'Submit the help form empty',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 2,
            action: 'Click "Send message"',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'playbook-invalid-email-help',
          name: 'Invalid email on /help',
          description: 'Malformed email',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 1,
            action: 'Fill the "Email" field not-an-email',
            status: 'failed',
            observation: INVALID_EMAIL_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
      ],
      bugs: [],
      stats: {
        flowsTotal: 2, flowsPassed: 0, flowsFailed: 2, flowsBlocked: 0,
        stepsTotal: 2, stepsPassed: 0, stepsFailed: 2,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    const triaged = triage(run);
    expect(triaged.bugs).toHaveLength(2);
  });
});

describe('round 5. remaining engine guardrails', () => {
  it('suppresses a stayed-on navigation claim when the recorded URL matches the clicked href', () => {
    const filtered = filterJudgeFindings([{
      title: 'All (21) did not navigate',
      observed: 'After clicking All (21), the URL stayed on the AI Testing Tools category.',
      expected: 'All (21) opens https://monkeytest.ai/blog/.',
      severity: 'major',
      evidence: 'https://monkeytest.ai/blog/category/ai-testing-tools/',
      category: 'navigation',
    }], {
      before: state({
        url: 'https://monkeytest.ai/blog/category/ai-testing-tools/',
        visibleText: 'AI Testing Tools',
      }),
      after: state({
        url: 'https://monkeytest.ai/blog/',
        visibleText: 'Blog All (21)',
      }),
      actions: [
        'Click "All (21)" passed',
        'Clicked text:All (21). Actual: "All (21)" (https://monkeytest.ai/blog/).',
      ],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a navigation bug when the click stayed on the same URL', () => {
    const kept = filterJudgeFindings([{
      title: 'All (21) did not navigate',
      observed: 'After clicking All (21), the URL stayed on the AI Testing Tools category.',
      expected: 'All (21) opens the blog index.',
      severity: 'major',
      evidence: 'https://monkeytest.ai/blog/category/ai-testing-tools/',
      category: 'navigation',
    }], {
      before: state({
        url: 'https://monkeytest.ai/blog/category/ai-testing-tools/',
        visibleText: 'AI Testing Tools',
      }),
      after: state({
        url: 'https://monkeytest.ai/blog/category/ai-testing-tools/',
        visibleText: 'AI Testing Tools',
      }),
      actions: ['Click "All (21)" passed'],
    });
    expect(kept).toHaveLength(1);
  });

  it('retries a status-less link probe and does not file working 200 links as broken', async () => {
    expect(isBrokenStatus(undefined)).toBe(false);
    expect(isBrokenStatus(200)).toBe(false);
    expect(isBrokenStatus(404)).toBe(true);

    let flakyHits = 0;
    const site = await listen((req, res) => {
      const url = req.url || '/';
      if (url.startsWith('/flaky')) {
        flakyHits += 1;
        if (flakyHits === 1) {
          req.socket.destroy();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<main><h1>Flaky recovered</h1></main>');
        return;
      }
      if (url.startsWith('/dead')) {
        req.socket.destroy();
        return;
      }
      if (url.startsWith('/missing')) {
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<main><h1>Missing</h1></main>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<main><h1>Home</h1><a href="/flaky">Flaky</a><a href="/dead">Dead</a><a href="/ok">OK</a></main>');
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const flows = buildPageCheckFlows(siteFor(`${site.origin}/`), 4).flows.filter(flow => flow.id === 'check-http');
      const results = await executePageChecks(browser, flows, {
        screenshotsDir: '/tmp/fp-gate-r5-http',
        headless: true,
        stepTimeoutMs: 8_000,
      });
      const step = results[0]?.steps[0];
      expect(step?.status).toBe('passed');
      expect(step?.observation || '').not.toMatch(/request failed|failed\./i);
      expect(flakyHits).toBeGreaterThanOrEqual(2);
    } finally {
      await browser.close();
      await site.close();
    }
  });

  it('still files a broken-link bug when the probe returns HTTP 404', async () => {
    const site = await listen((req, res) => {
      const url = req.url || '/';
      if (url.startsWith('/missing')) {
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<main><h1>Missing</h1></main>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<main><h1>Home</h1><a href="/missing">Missing</a></main>');
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const flows = buildPageCheckFlows(siteFor(`${site.origin}/`), 4).flows.filter(flow => flow.id === 'check-http');
      const results = await executePageChecks(browser, flows, {
        screenshotsDir: '/tmp/fp-gate-r5-http-404',
        headless: true,
        stepTimeoutMs: 8_000,
      });
      const step = results[0]?.steps[0];
      expect(step?.status).toBe('failed');
      expect(step?.error).toMatch(/http-404/);
    } finally {
      await browser.close();
      await site.close();
    }
  });

  it('does not file a footer demo or Bug mode disclaimer as leaked debug text', () => {
    const filtered = filterJudgeFindings([{
      title: 'Leaked debug label in the footer',
      observed: 'The footer showed "Demo shop for trying a website... Bug mode: buggy."',
      expected: 'Production pages do not leak debug labels.',
      severity: 'minor',
      evidence: 'Bug mode: buggy',
      category: 'ui',
    }], {
      before: state({ url: 'https://www.bananabeings.com/help', visibleText: 'Help' }),
      after: state({
        url: 'https://www.bananabeings.com/help',
        visibleText: 'Help. Demo shop for trying a website. Bug mode: buggy.',
      }),
      actions: ['Go back passed'],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a real functional failure even when a demo disclaimer is on the page', () => {
    const kept = filterJudgeFindings([{
      title: 'Checkout crashed after Place order',
      observed: 'Place order raised an uncaught page error and the cart total became NaN.',
      expected: 'Checkout completes or shows a clear validation error.',
      severity: 'critical',
      evidence: 'NaN',
      category: 'numeric-corruption',
    }], {
      before: state({ visibleText: 'Cart Demo shop for trying a website. Bug mode: buggy.' }),
      after: state({ visibleText: 'Cart total NaN. Demo shop for trying a website. Bug mode: buggy.' }),
      actions: ['Click "Place order" passed'],
    });
    expect(kept).toHaveLength(1);
  });

  it('drops a UI error that followed a read-only proxy 403', () => {
    const filtered = filterJudgeFindings([{
      title: 'Refresh failed on the Nessus tool page',
      observed: 'The page showed "Refresh failed before a response came back" after POST /api/tools/nessus/refresh returned 403.',
      expected: 'Refresh succeeds or shows a real API error.',
      severity: 'major',
      evidence: 'POST /api/tools/nessus/refresh 403',
      category: 'http',
    }], {
      before: state({ url: 'https://checkops.example/tools/nessus', visibleText: 'Nessus' }),
      after: state({
        url: 'https://checkops.example/tools/nessus',
        visibleText: 'Refresh failed before a response came back. Blocked by fp-gate-v1 read-only guard (mutating-method).',
        networkErrors: ['POST https://checkops.example/api/tools/nessus/refresh 403 read-only guard'],
      }),
      actions: ['Click "Refresh" passed'],
      deterministicErrors: ['POST https://checkops.example/api/tools/nessus/refresh 403 read-only guard'],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a real non-guard 500 API error', () => {
    const findings = deterministicStateFindings({
      before: state({ url: 'https://checkops.example/tools/nessus', visibleText: 'Nessus' }),
      after: state({
        url: 'https://checkops.example/tools/nessus',
        visibleText: 'Nessus',
        networkErrors: ['POST https://checkops.example/api/tools/nessus/refresh 500'],
      }),
      actions: ['Click "Refresh"'],
    });
    expect(findings.some(item => item.category === 'http')).toBe(true);
  });
});

describe('round 6. stale urlAfter and validation fingerprint split', () => {
  it('suppresses a stayed-on claim when urlAfter is stale but the observation recorded the clicked href', () => {
    const filtered = filterJudgeFindings([{
      title: 'All articles did not navigate',
      observed: 'After clicking ← All articles, the URL stayed on the article.',
      expected: '← All articles opens https://monkeytest.ai/blog/.',
      severity: 'major',
      evidence: 'https://monkeytest.ai/blog/ai-testing-tool-buyers-guide-website-teams-2026/',
      category: 'navigation',
    }], {
      before: state({
        url: 'https://monkeytest.ai/blog/ai-testing-tool-buyers-guide-website-teams-2026/',
        visibleText: 'Buyer guide',
      }),
      after: state({
        url: 'https://monkeytest.ai/blog/ai-testing-tool-buyers-guide-website-teams-2026/',
        visibleText: 'Buyer guide',
      }),
      actions: [
        'Click "← All articles" passed',
        'Clicked text:← All articles. Actual: "← All articles" (https://monkeytest.ai/blog/).',
      ],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a stayed-on navigation bug when urlAfter and the observation both stayed put', () => {
    const kept = filterJudgeFindings([{
      title: 'All articles did not navigate',
      observed: 'After clicking ← All articles, the URL stayed on the article.',
      expected: '← All articles opens the blog index.',
      severity: 'major',
      evidence: 'https://monkeytest.ai/blog/ai-testing-tool-buyers-guide-website-teams-2026/',
      category: 'navigation',
    }], {
      before: state({
        url: 'https://monkeytest.ai/blog/ai-testing-tool-buyers-guide-website-teams-2026/',
        visibleText: 'Buyer guide',
      }),
      after: state({
        url: 'https://monkeytest.ai/blog/ai-testing-tool-buyers-guide-website-teams-2026/',
        visibleText: 'Buyer guide',
      }),
      actions: [
        'Click "← All articles" passed',
        'Clicked text:← All articles. Actual: "← All articles" (https://monkeytest.ai/blog/ai-testing-tool-buyers-guide-website-teams-2026/).',
      ],
    });
    expect(kept).toHaveLength(1);
  });

  it('keeps empty-submit and invalid-email distinct when both click Send message', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [
        {
          flowId: 'playbook-empty-submit-help',
          name: 'Empty submit on /help',
          description: 'Playbook empty submit',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 2,
            action: 'Click "Send message"',
            tool: 'click',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'playbook-invalid-email-help',
          name: 'Invalid email on /help',
          description: 'Malformed email',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 5,
            action: 'Click "Send message"',
            tool: 'click',
            status: 'failed',
            observation: INVALID_EMAIL_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
      ],
      bugs: [],
      stats: {
        flowsTotal: 2, flowsPassed: 0, flowsFailed: 2, flowsBlocked: 0,
        stepsTotal: 2, stepsPassed: 0, stepsFailed: 2,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    const triaged = triage(run);
    expect(triaged.bugs).toHaveLength(2);
    expect(triaged.bugs.some(bug => /empty contact form/i.test(bug.observed))).toBe(true);
    expect(triaged.bugs.some(bug => /not-an-email|malformed email/i.test(bug.observed))).toBe(true);
  });

  it('still collapses planned-flow and playbook empty-submit on the same route', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [
        {
          flowId: 'help-contact-empty-submit',
          name: 'Empty submit on /help',
          description: 'Submit the help form empty',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 2,
            action: 'Click "Send message"',
            tool: 'click',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'playbook-empty-submit-help',
          name: 'Empty submit on /help',
          description: 'Playbook empty submit',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 1,
            action: 'Leave the form fields empty',
            tool: 'click',
            status: 'failed',
            observation: 'No validation message was shown.',
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
      ],
      bugs: [],
      stats: {
        flowsTotal: 2, flowsPassed: 0, flowsFailed: 2, flowsBlocked: 0,
        stepsTotal: 2, stepsPassed: 0, stepsFailed: 2,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    const triaged = triage(run);
    expect(triaged.bugs).toHaveLength(1);
  });
});

describe('round 7. wizard wipe scope and contact observation wording', () => {
  it('does not treat a deliberate empty search fill as Back wiping wizard data', () => {
    const findings = deterministicStateFindings({
      before: state({
        url: 'https://www.bananabeings.com/search?q=zzz-no-match',
        visibleText: 'No results for zzz-no-match',
        inputs: [{ type: 'search', label: 'Search tees', name: 'q', value: 'zzz-no-match' }],
      }),
      after: state({
        url: 'https://www.bananabeings.com/search?q=zzz-no-match',
        visibleText: 'No results for zzz-no-match',
        inputs: [{ type: 'search', label: 'Search tees', name: 'q', value: '' }],
      }),
      actions: [
        'Go back to the previous page passed',
        'Fill "Search tees" with "" passed',
      ],
    });
    expect(findings.some(item => /wiped previously entered wizard data/i.test(item.title))).toBe(false);
  });

  it('still flags Back that actually clears previously entered wizard fields', () => {
    const findings = deterministicStateFindings({
      before: state({
        url: 'https://shop.example/checkout',
        visibleText: 'Checkout step 2 Continue',
        headings: ['Checkout'],
        inputs: [
          { type: 'text', label: 'Full name', name: 'name', value: 'Ada Lovelace' },
          { type: 'email', label: 'Email', name: 'email', value: 'ada@example.com' },
        ],
        controls: [{ kind: 'button', label: 'Back' }, { kind: 'button', label: 'Continue' }],
      }),
      after: state({
        url: 'https://shop.example/checkout',
        visibleText: 'Checkout step 2 Continue',
        headings: ['Checkout'],
        inputs: [
          { type: 'text', label: 'Full name', name: 'name', value: '' },
          { type: 'email', label: 'Email', name: 'email', value: '' },
        ],
        controls: [{ kind: 'button', label: 'Back' }, { kind: 'button', label: 'Continue' }],
      }),
      actions: ['Click the visible Back button passed'],
    });
    expect(findings.some(item => /wiped previously entered wizard data/i.test(item.title))).toBe(true);
  });

  it('uses empty-submit wording when the flow name mentions invalid email but no malformed value was filled', () => {
    expect(contactMissingValidationObservation('help contact form validation invalid email\nLeave the form fields empty\nClick "Send message"')).toBe(EMPTY_CONTACT_VALIDATION);
    expect(contactMissingValidationObservation('Fill the "Email" field not-an-email\nClick "Send message"')).toBe(INVALID_EMAIL_CONTACT_VALIDATION);
  });

  it('collapses a planned empty /help submit with the playbook empty-submit bug', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [
        {
          flowId: 'help-contact-form-validation',
          name: 'help contact form validation invalid email',
          description: 'Submit the help form',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 1,
            action: 'Click "Send message"',
            tool: 'click',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'playbook-empty-submit-help',
          name: 'Empty submit on /help',
          description: 'Playbook empty submit',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 2,
            action: 'Click "Send message"',
            tool: 'click',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
      ],
      bugs: [],
      stats: {
        flowsTotal: 2, flowsPassed: 0, flowsFailed: 2, flowsBlocked: 0,
        stepsTotal: 2, stepsPassed: 0, stepsFailed: 2,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    const triaged = triage(run);
    expect(triaged.bugs).toHaveLength(1);
    expect(triaged.bugs[0].observed).toMatch(/empty contact form/i);
  });
});

describe('round 8. Back stale-content and submit-time contact classification', () => {
  it('rejects a Back stale-content claim when the settled Tutorials listing replaced the article', () => {
    const filtered = filterJudgeFindings([{
      title: 'Back left stale article content on screen',
      observed: 'After Back, the page still shows the article body, byline, and "← All articles".',
      expected: 'Back returns to the Tutorials listing.',
      severity: 'major',
      evidence: '← All articles',
      category: 'navigation',
    }], {
      before: state({
        url: 'https://monkeytest.ai/blog/exploratory-qa-github-actions-preview-prs/',
        visibleText: 'Exploratory QA article body. ← All articles',
        headings: ['Exploratory QA'],
      }),
      after: state({
        url: 'https://monkeytest.ai/blog/category/tutorials/',
        visibleText: '6 articles in Tutorials. Tutorials chip selected.',
        headings: ['Tutorials'],
      }),
      actions: ['Go back to the previous page passed', 'Went back to https://monkeytest.ai/blog/category/tutorials/.'],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a Back stale-content bug when the URL did not change', () => {
    const kept = filterJudgeFindings([{
      title: 'Back left stale article content on screen',
      observed: 'After Back, the page still shows the article body and "← All articles".',
      expected: 'Back returns to the Tutorials listing.',
      severity: 'major',
      evidence: '← All articles',
      category: 'navigation',
    }], {
      before: state({
        url: 'https://monkeytest.ai/blog/exploratory-qa-github-actions-preview-prs/',
        visibleText: 'Exploratory QA article body. ← All articles',
      }),
      after: state({
        url: 'https://monkeytest.ai/blog/exploratory-qa-github-actions-preview-prs/',
        visibleText: 'Exploratory QA article body. ← All articles',
      }),
      actions: ['Go back to the previous page passed'],
    });
    expect(kept).toHaveLength(1);
  });

  it('classifies empty vs malformed email from live submit-time field values', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<form><input type="email" name="email" value=""><textarea name="message"></textarea></form>');
      expect(await classifyContactSubmit(tab, 'email=&message=')).toBe('empty-submit');
      await tab.setContent('<form><input type="email" name="email" value="not-an-email"><textarea name="message">Hello</textarea></form>');
      expect(await classifyContactSubmit(tab, 'email=not-an-email&message=Hello')).toBe('invalid-email');
    } finally {
      await browser.close();
    }
  });

  it('does not let upcoming not-an-email steps or flow names override an empty submit-time form', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [
        {
          flowId: 'help-contact-form-validation',
          name: 'help contact form validation',
          description: 'Submit empty then later try not-an-email',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 1,
            action: 'Click "Send message"',
            tool: 'click',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'playbook-empty-submit-help',
          name: 'Empty submit on /help',
          description: 'Playbook empty submit',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 2,
            action: 'Click "Send message"',
            tool: 'click',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'playbook-invalid-email-help',
          name: 'Invalid email on /help',
          description: 'Malformed email',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 5,
            action: 'Click "Send message"',
            tool: 'click',
            status: 'failed',
            observation: INVALID_EMAIL_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
      ],
      bugs: [],
      stats: {
        flowsTotal: 3, flowsPassed: 0, flowsFailed: 3, flowsBlocked: 0,
        stepsTotal: 3, stepsPassed: 0, stepsFailed: 3,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    const triaged = triage(run);
    expect(triaged.bugs).toHaveLength(2);
    expect(triaged.bugs.filter(bug => /empty contact form/i.test(bug.observed))).toHaveLength(1);
    expect(triaged.bugs.some(bug => /not-an-email|malformed email/i.test(bug.observed))).toBe(true);
  });
});

describe('round 9. remaining 10-site false positives', () => {
  it('maps Submit the search to Enter on the filled search field', () => {
    expect(stepAsksToSubmitSearch('Submit the search.')).toBe(true);
    const action = directActionFromStep('Submit the search.', {
      url: 'https://www.bananabeings.com/',
      title: 'Shop',
      headings: ['Shop'],
      buttons: ['Search'],
      links: [],
      inputs: [{ type: 'search', label: 'Search', name: 'q', id: 'header-search' }],
    });
    expect(action?.tool).toBe('press');
    expect(action?.value).toBe('Enter');
  });

  it('drops a search-did-nothing claim when the current step only filled the box', () => {
    const filtered = filterJudgeFindings([{
      title: 'Search did nothing after Enter',
      observed: 'Enter was pressed after filling tee, but search did nothing.',
      expected: 'Search submits and shows matching tees.',
      severity: 'major',
      evidence: 'tee',
      category: 'search',
    }], {
      before: state({ visibleText: 'Shop', inputs: [{ type: 'search', label: 'Search tees', name: 'q', value: '' }] }),
      after: state({ visibleText: 'Shop', inputs: [{ type: 'search', label: 'Search tees', name: 'q', value: 'tee' }] }),
      actions: ['Fill "Search tees" with "tee" passed'],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a search bug when Enter was actually pressed', () => {
    const kept = filterJudgeFindings([{
      title: 'Search did nothing after Enter',
      observed: 'Enter was pressed after filling tee, but search did nothing.',
      expected: 'Search submits and shows matching tees.',
      severity: 'major',
      evidence: 'tee',
      category: 'search',
    }], {
      before: state({ visibleText: 'Shop', inputs: [{ type: 'search', label: 'Search tees', name: 'q', value: 'tee' }] }),
      after: state({ visibleText: 'Shop', inputs: [{ type: 'search', label: 'Search tees', name: 'q', value: 'tee' }] }),
      actions: ['Fill "Search tees" with "tee" passed', 'Press Enter passed'],
    });
    expect(kept).toHaveLength(1);
  });

  it('ignores documented custom-element wildcards and still flags real leaked tags', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<main><p>The package registers the &lt;baht-*&gt; elements for currency.</p></main>');
      expect(await inspectUiDefects(tab, { pageUrl: 'https://astro.build/integrations/baht/', happyPath: true })).toBeUndefined();
      await tab.setContent('<main><h1>Hello <span>world</span></h1><p>Visible &lt;script&gt;alert(1)&lt;/script&gt; leak</p></main>');
      expect((await inspectUiDefects(tab, { pageUrl: 'https://shop.example/', happyPath: true }))?.error).toBe('raw-markup');
    } finally {
      await browser.close();
    }
  });

  it('collapses identical raw-markup findings on the same path', () => {
    const run: RunResult = {
      startUrl: 'https://astro.build/integrations/baht/',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [
        {
          flowId: 'docs-baht',
          name: 'Open baht docs',
          description: 'Read the page',
          kind: 'happy_path',
          startUrl: 'https://astro.build/integrations/baht/?q=1',
          status: 'failed',
          steps: [{
            index: 1,
            action: 'Open the page',
            status: 'failed',
            observation: 'Visible raw markup: <baht',
            error: 'raw-markup',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'explore-baht',
          name: 'Explore baht',
          description: 'Explore',
          kind: 'edge_case',
          startUrl: 'https://astro.build/integrations/baht/?q=2',
          status: 'failed',
          steps: [{
            index: 1,
            action: 'Open the page',
            status: 'failed',
            observation: 'Visible raw markup: <baht',
            error: 'raw-markup',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
      ],
      bugs: [],
      stats: {
        flowsTotal: 2, flowsPassed: 0, flowsFailed: 2, flowsBlocked: 0,
        stepsTotal: 2, stepsPassed: 0, stepsFailed: 2,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    expect(triage(run).bugs).toHaveLength(1);
  });

  it('does not plan a fault-disabled flow for an illustrative preview button', () => {
    const siteMap = site([page({
      url: 'https://astro.build/themes/snapback/',
      title: 'Snapback Cap preview',
      summary: 'Illustrative code sample preview.',
      controls: [{ kind: 'button', label: 'Add to cart', disabled: true }],
    })]);
    const faults = ensureFaultSurfaceFlows([], siteMap, 4);
    expect(faults.added).toEqual([]);
  });

  it('still plans a fault-disabled flow for a real disabled shop control', () => {
    const siteMap = site([page({
      url: 'https://shop.example/checkout',
      title: 'Checkout',
      summary: 'Checkout form.',
      controls: [{ kind: 'button', label: 'Apply coupon', disabled: true }],
    })]);
    const faults = ensureFaultSurfaceFlows([], siteMap, 4);
    expect(faults.added).toContain('Apply coupon');
  });

  it('does not flag stale clear results after a later nonsense query with no results', () => {
    const findings = deterministicStateFindings({
      before: state({
        visibleText: '1048 tools listed',
        itemCount: 1048,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      after: state({
        visibleText: 'No results found',
        itemCount: 0,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: 'zzqxnoresultexpected' }],
      }),
      actions: ['Click "Clear"', 'Fill the "Search" field zzqxnoresultexpected', 'Press Enter'],
    });
    expect(findings.some(item => item.evidence === 'stale-search-clear' || /clear left the list empty/i.test(item.title))).toBe(false);
  });

  it('drops a wrong-heading claim when the clicked Live Streams page actually rendered', () => {
    const filtered = filterJudgeFindings([{
      title: 'Live Streams opened the wrong page',
      observed: 'After clicking Live Streams, the page showed "Release Videos".',
      expected: 'Live Streams opens the live streams page.',
      severity: 'major',
      evidence: 'Release Videos',
      category: 'navigation',
    }], {
      before: state({ url: 'https://playwright.dev/community', visibleText: 'Community', headings: ['Community'] }),
      after: state({
        url: 'https://playwright.dev/community/live-streams',
        visibleText: 'Live Streams. Upcoming videos.',
        headings: ['Live Streams'],
      }),
      actions: ['Click "Live Streams" passed'],
    });
    expect(filtered).toEqual([]);
  });

  it('still keeps a wrong-destination bug when the claimed heading is actually on screen', () => {
    const kept = filterJudgeFindings([{
      title: 'Live Streams opened the wrong page',
      observed: 'After clicking Live Streams, the page showed "Release Videos".',
      expected: 'Live Streams opens the live streams page.',
      severity: 'major',
      evidence: 'Release Videos',
      category: 'navigation',
    }], {
      before: state({ url: 'https://playwright.dev/community', visibleText: 'Community' }),
      after: state({
        url: 'https://playwright.dev/community/release-videos',
        visibleText: 'Release Videos',
        headings: ['Release Videos'],
      }),
      actions: ['Click "Live Streams" passed'],
    });
    expect(kept).toHaveLength(1);
  });

  it('treats a visible placeholder as an element_visible match', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<main><input placeholder="What needs to be done?"><input hidden placeholder="Hidden task"></main>');
      const visible = await evaluateOutcomeCheck(tab, { kind: 'element_visible', value: 'What needs to be done?' }, {
        startUrl: 'https://todomvc.example/',
      });
      expect(visible.state).toBe('verified');
      const hidden = await evaluateOutcomeCheck(tab, { kind: 'element_visible', value: 'Hidden task' }, {
        startUrl: 'https://todomvc.example/',
      });
      expect(hidden.state).toBe('failed');
    } finally {
      await browser.close();
    }
  });

  it('does not flag a transparent ancestor spinner that disappears after settle', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<main><h1>Search</h1><div style="opacity:0"><div class="spinner">Loading</div></div></main>');
      expect(await inspectUiDefects(tab, {
        pageUrl: 'https://en.wikipedia.org/wiki/Special:Search',
        happyPath: true,
        before: { keys: [], textLen: 6 },
      })).toBeUndefined();
    } finally {
      await browser.close();
    }
  });

  it('still flags a persistent visible loading spinner', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent('<main><h1>Search</h1><div class="spinner">Loading</div></main>');
      expect((await inspectUiDefects(tab, {
        pageUrl: 'https://en.wikipedia.org/wiki/Special:Search',
        happyPath: true,
        before: { keys: [], textLen: 6 },
      }))?.error).toBe('stuck-loading');
    } finally {
      await browser.close();
    }
  });

  it('collapses planned empty-submit even when a later step mentions not-an-email', () => {
    const run: RunResult = {
      startUrl: 'https://www.bananabeings.com/help',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      flows: [
        {
          flowId: 'help-contact-form-validation',
          name: 'help contact form validation',
          description: 'Empty then invalid email',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [
            {
              index: 1,
              action: 'Click "Send message"',
              status: 'failed',
              observation: EMPTY_CONTACT_VALIDATION,
              error: 'missing-validation',
            },
            {
              index: 2,
              action: 'Type not-an-email in the email field',
              status: 'blocked',
              observation: 'Blocked after the earlier failure.',
            },
          ],
          bugIds: [],
          severityIfFails: 'major',
        },
        {
          flowId: 'playbook-empty-submit-help',
          name: 'Empty submit on /help',
          description: 'Playbook empty submit',
          kind: 'edge_case',
          startUrl: 'https://www.bananabeings.com/help',
          status: 'failed',
          steps: [{
            index: 2,
            action: 'Click "Send message"',
            status: 'failed',
            observation: EMPTY_CONTACT_VALIDATION,
            error: 'missing-validation',
          }],
          bugIds: [],
          severityIfFails: 'major',
        },
      ],
      bugs: [],
      stats: {
        flowsTotal: 2, flowsPassed: 0, flowsFailed: 2, flowsBlocked: 0,
        stepsTotal: 3, stepsPassed: 0, stepsFailed: 2,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    expect(triage(run).bugs).toHaveLength(1);
  });
});

function siteFor(url: string): SiteMap {
  return site([page({ url, title: 'Home' })]);
}

