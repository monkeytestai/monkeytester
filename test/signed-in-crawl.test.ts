/**
 * Signed-in crawl fixes from the bananabeings.com run:
 * controls kept without page text, planner wording, frontier dedupe,
 * post-login seed, sessionEstablished vs a site pass, screenshot_count,
 * and fallback notes.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { AuthStorageState } from '../src/auth/contract.js';
import { publicMetadata } from '../src/auth/report.js';
import { explore } from '../src/explorer/index.js';
import { planCrawlOrder } from '../src/explorer/queue.js';
import { signedInPageRecord } from '../src/explorer/signedInPage.js';
import type { LLM } from '../src/llm/index.js';
import { countCapturedScreenshots, countPublicScreens } from '../src/outcome.js';
import { authConstraint, plan, plannerFallbackNotes } from '../src/planner/index.js';
import type { SiteMap, TestFlow } from '../src/types.js';

const SECRET_TITLE = 'SECRET-TITLE-should-not-leak';
const SECRET_BODY = 'SECRET-BODY-should-not-leak';

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  return new Promise<{ origin: string; close: () => Promise<void> }>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('no port'));
        return;
      }
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

function html(body: string): string {
  return `<!doctype html><html><head><title>${SECRET_TITLE}</title></head><body>${body}</body></html>`;
}

describe('signed-in page record', () => {
  it('keeps scraped controls and drops title and body text', () => {
    const page = signedInPageRecord('https://www.bananabeings.com/shop?sort=price#top', {
      title: SECRET_TITLE,
      visibleText: `${SECRET_BODY} Welcome back`,
      headings: ['Hi there'],
      controls: [
        { kind: 'button', label: 'Add to cart' },
        { kind: 'link', label: 'Account', href: 'https://www.bananabeings.com/account?ref=1' },
        { kind: 'button', label: 'Log out' },
      ],
      forms: [],
      inputs: [{ type: 'search', label: 'Search', name: 'q', ref: 'e1' }],
      links: [{ url: 'https://www.bananabeings.com/shop?page=2', text: 'Shop' }],
    }, {
      authGated: false,
      outboundLinks: ['https://www.bananabeings.com/account?ref=1'],
    });

    const blob = JSON.stringify(page);
    expect(blob).not.toContain(SECRET_TITLE);
    expect(blob).not.toContain(SECRET_BODY);
    expect(blob).not.toContain('Hi there');
    expect(blob).not.toContain('sort=price');
    expect(blob).not.toContain('ref=1');
    expect(page.url).toBe('https://www.bananabeings.com/shop');
    expect(page.title).toBe('Shop');
    expect(page.summary).toContain('Signed-in page /shop');
    expect(page.summary).toContain('3 controls');
    expect(page.summary).not.toMatch(/no visible content/i);
    expect(page.interactive.map(item => item.label)).toContain('Add to cart');
    expect(page.controls?.map(control => control.label)).toEqual(['Add to cart', 'Account', 'Log out']);
    expect(page.controls?.find(control => control.label === 'Account')?.href).toBe('https://www.bananabeings.com/account');
    expect(page.authGated).toBe(false);
  });

  it('says the DOM had no controls instead of claiming the page had no content', () => {
    const page = signedInPageRecord('https://www.bananabeings.com/help', {
      title: SECRET_TITLE,
      visibleText: SECRET_BODY,
      controls: [],
    }, { authGated: false });
    expect(page.summary).toBe('Signed-in page /help. No interactive controls were in the DOM after the page settled.');
    expect(page.summary).not.toMatch(/no visible content/i);
    expect(JSON.stringify(page)).not.toContain(SECRET_TITLE);
  });
});

describe('signed-in planner prompt', () => {
  const siteMap: SiteMap = {
    startUrl: 'https://www.bananabeings.com/',
    siteType: 'ecommerce',
    summary: 'Signed-in shop.',
    pages: [
      {
        url: 'https://www.bananabeings.com/account',
        title: 'Account',
        summary: 'Signed-in page /account. 2 controls, including "Order history", "Shop".',
        interactive: [
          { kind: 'button', label: 'Order history' },
          { kind: 'link', label: 'Shop' },
        ],
        outboundLinks: ['https://www.bananabeings.com/shop'],
        authGated: false,
        controls: [
          { kind: 'button', label: 'Order history' },
          { kind: 'link', label: 'Shop', href: 'https://www.bananabeings.com/shop' },
          { kind: 'button', label: 'Log out' },
        ],
      },
    ],
    pendingUrls: [],
    failedUrls: [],
  };

  function capturingLlm(bucket: { system: string; prompt: string }[]): LLM {
    return {
      providerLabel: 'stub',
      async generateJSON(opts) {
        bucket.push({ system: opts.system || '', prompt: opts.prompt });
        return {
          flows: [
            {
              id: 'orders',
              name: 'Read order history',
              description: 'Open the account orders.',
              kind: 'happy_path',
              startUrl: 'https://www.bananabeings.com/account',
              steps: [{ action: 'Click "Order history"' }],
              expectation: 'Orders are listed.',
              outcomeCheck: { kind: 'url_changed' },
              severityIfFails: 'major',
            },
            {
              id: 'logout',
              name: 'Log out',
              description: 'Sign out of the account.',
              kind: 'destructive',
              startUrl: 'https://www.bananabeings.com/account',
              steps: [{ action: 'Click "Log out"' }],
              expectation: 'The session ends.',
              outcomeCheck: { kind: 'url_changed' },
              severityIfFails: 'major',
            },
          ],
        };
      },
    };
  }

  it('plans signed-in journeys and still refuses login flows when includeAuthFlows is false', async () => {
    const seen: { system: string; prompt: string }[] = [];
    const testPlan = await plan(siteMap, capturingLlm(seen), {
      signedIn: true,
      includeAuthFlows: false,
      maxFlows: 4,
      pageChecks: false,
      minFlows: 0,
    });
    expect(seen[0].system).not.toMatch(/anonymous-visitor/);
    expect(seen[0].system).toMatch(/signed-in path/);
    expect(seen[0].prompt).not.toMatch(/Skip auth-gated pages/);
    expect(seen[0].prompt).not.toMatch(/public journeys only/i);
    expect(seen[0].prompt).toMatch(/already signed in/);
    expect(seen[0].prompt).toMatch(/Do NOT include login/);
    expect(authConstraint(false, true)).not.toMatch(/public journeys only/i);
    expect(authConstraint(false, false)).toMatch(/Skip auth-gated pages/);
    expect(testPlan.flows.map(flow => flow.id)).toContain('orders');
    expect(testPlan.flows.some(flow => /log out/i.test(flow.name))).toBe(false);
    expect(testPlan.flows.some(flow => flow.id.startsWith('auth-neg-'))).toBe(false);
  });

  it('keeps the public-only sentence for an anonymous plan', async () => {
    const seen: { system: string; prompt: string }[] = [];
    await plan(siteMap, capturingLlm(seen), {
      includeAuthFlows: false,
      maxFlows: 2,
      pageChecks: false,
      minFlows: 0,
    });
    expect(seen[0].prompt).toMatch(/Skip auth-gated pages/);
    expect(seen[0].prompt).toMatch(/public journeys only/i);
    expect(seen[0].system).toMatch(/anonymous-visitor/);
  });

  it('names pages, controls, and the fallback reason when the model returns no flows', async () => {
    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON() {
        return { flows: [], notes: 'nothing to do' };
      },
    };
    const testPlan = await plan(siteMap, llm, {
      signedIn: true,
      includeAuthFlows: false,
      maxFlows: 4,
      pageChecks: false,
      minFlows: 0,
    });
    expect(testPlan.plannerFallback).toBe(true);
    expect(testPlan.notes).toContain('https://www.bananabeings.com/account');
    expect(testPlan.notes).toContain('Order history');
    expect(testPlan.notes).toContain('Controls found:');
    expect(testPlan.notes).toContain('Planner model returned no flow list.');
    expect(testPlan.flows.length).toBeGreaterThan(0);
    const empty = plannerFallbackNotes({ ...siteMap, pages: [] }, 'Planner model returned no flow list.');
    expect(empty).toContain('Pages visited (0)');
    expect(empty).toContain('Controls found: 0');
  });
});

describe('signed-in crawl frontier', () => {
  it('dedupes shop query and hash variants and seeds the post-login path', () => {
    const start = 'https://www.bananabeings.com/';
    const order = planCrawlOrder({
      startUrl: start,
      maxPages: 6,
      signedIn: true,
      postLoginUrl: '/account',
      landedPath: '/account/orders',
      edges: {
        [start]: [
          { url: 'https://www.bananabeings.com/shop?sort=price', text: 'Shop' },
          { url: 'https://www.bananabeings.com/shop?page=2', text: 'Shop' },
          { url: 'https://www.bananabeings.com/shop#reviews', text: 'Reviews' },
          { url: 'https://www.bananabeings.com/help', text: 'Help' },
        ],
        'https://www.bananabeings.com/shop?sort=price': [
          { url: 'https://www.bananabeings.com/shop?ref=home', text: 'Shop' },
        ],
      },
    });
    const paths = order.map(url => new URL(url).pathname + new URL(url).search + new URL(url).hash);
    expect(paths.filter(path => path === '/shop')).toHaveLength(1);
    expect(paths.some(path => path.startsWith('/shop?') || path.includes('#'))).toBe(false);
    expect(paths).toContain('/account');
    expect(paths).toContain('/account/orders');
    expect(order).not.toEqual(planCrawlOrder({
      startUrl: start,
      maxPages: 6,
      edges: {
        [start]: [
          { url: 'https://www.bananabeings.com/shop?sort=price', text: 'Shop' },
          { url: 'https://www.bananabeings.com/shop?page=2', text: 'Shop' },
        ],
      },
    }));
  });
});

describe('auth session and screenshot counts', () => {
  it('sets sessionEstablished only when status is authenticated', () => {
    const ok = publicMetadata({
      mode: 'form',
      outcome: 'authenticated',
      policy: { targetOrigin: 'https://www.bananabeings.com', idpOrigins: [] },
    });
    expect(ok.status).toBe('authenticated');
    expect(ok.sessionEstablished).toBe(true);
    const rejected = publicMetadata({
      mode: 'form',
      outcome: 'credentials_rejected',
      policy: { targetOrigin: 'https://www.bananabeings.com', idpOrigins: [] },
    });
    expect(rejected.status).not.toBe('authenticated');
    expect(rejected.sessionEstablished).toBe(false);
  });

  it('counts pages in public_screens and files in screenshot_count', () => {
    const pages = [
      { url: 'https://www.bananabeings.com/', authGated: false },
      { url: 'https://www.bananabeings.com/account', authGated: false },
      { url: 'https://www.bananabeings.com/login', authGated: false, screenshotPath: '/tmp/login.png' },
    ];
    expect(countPublicScreens(pages)).toBe(3);
    expect(countCapturedScreenshots(pages)).toBe(1);
    expect(countCapturedScreenshots(pages.map(page => ({ ...page, screenshotPath: undefined })))).toBe(0);
  });
});

describe('signed-in SPA crawl', () => {
  it('waits for controls, visits /account once, and does not store page text', async () => {
    const app = await listen((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (url.pathname === '/account') {
        res.end(html(`<p>${SECRET_BODY}</p><button>Order history</button><a href="/shop?page=2">Shop</a><a href="/shop#reviews">Reviews</a><a href="/account/secret" style="display:none">Secret menu</a><button aria-label="Menu"><svg></svg></button><button title="Open menu" style="display:none"></button><button>☰</button>`));
        return;
      }
      if (url.pathname === '/shop') {
        res.end(html('<button>Filter bananas</button><a href="/help">Help</a>'));
        return;
      }
      if (url.pathname === '/help') {
        res.end(html('<a href="/about">About</a>'));
        return;
      }
      res.end(html(`
        <p>${SECRET_BODY} Loading your signed-in shop, please wait.</p>
        <script>
          setTimeout(function () {
            var button = document.createElement('button');
            button.textContent = 'Add to cart';
            document.body.appendChild(button);
            var shop = document.createElement('a');
            shop.href = '/shop?sort=price';
            shop.textContent = 'Shop';
            document.body.appendChild(shop);
          }, 700);
        </script>
      `));
    });
    const jar: AuthStorageState = {
      cookies: [{
        name: 'session',
        value: 'fixture-session-cookie-value',
        domain: '127.0.0.1',
        path: '/',
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
      }],
      origins: [],
    };
    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON() {
        return { flows: [] };
      },
    };
    try {
      const siteMap = await explore(`${app.origin}/`, llm, {
        maxPages: 6,
        headless: true,
        pageTimeoutMs: 10_000,
        storageState: jar,
        authOrigin: { targetOrigin: app.origin, idpOrigins: [] },
        postLoginUrl: '/account',
      });
      const blob = JSON.stringify(siteMap);
      expect(blob).not.toContain(SECRET_TITLE);
      expect(blob).not.toContain(SECRET_BODY);
      const home = siteMap.pages.find(page => new URL(page.url).pathname === '/');
      expect(home?.controls?.map(control => control.label)).toContain('Add to cart');
      expect(home?.interactive.map(item => item.label)).toContain('Add to cart');
      expect(home?.summary).not.toMatch(/no visible content/i);
      expect(siteMap.pages.some(page => new URL(page.url).pathname === '/account')).toBe(true);
      const account = siteMap.pages.find(page => new URL(page.url).pathname === '/account');
      const labels = account?.controls?.map(control => control.label) || [];
      expect(labels).toEqual(expect.arrayContaining(['Menu', '☰']));
      expect(labels).not.toContain('Open menu');
      expect(labels).not.toContain('Secret menu');
      const shopVisits = siteMap.pages.filter(page => new URL(page.url).pathname === '/shop');
      expect(shopVisits).toHaveLength(1);
      expect(shopVisits[0].url).not.toContain('?');
      expect(countCapturedScreenshots(siteMap.pages)).toBe(0);
      expect(countPublicScreens(siteMap.pages)).toBeGreaterThan(0);

      const prompts: string[] = [];
      const planner: LLM = {
        providerLabel: 'stub',
        async generateJSON(opts) {
          prompts.push(opts.prompt);
          const flow: TestFlow = {
            id: 'cart',
            name: 'Add a banana',
            description: 'Use the cart button on the home page.',
            kind: 'happy_path',
            startUrl: `${app.origin}/`,
            steps: [{ action: 'Click "Add to cart"' }],
            expectation: 'The cart updates.',
            outcomeCheck: { kind: 'observable_response' },
            severityIfFails: 'major',
          };
          return { flows: [flow] };
        },
      };
      const testPlan = await plan(siteMap, planner, {
        signedIn: true,
        includeAuthFlows: false,
        maxFlows: 4,
        pageChecks: false,
        minFlows: 0,
      });
      expect(prompts[0]).not.toMatch(/public journeys only/i);
      expect(prompts[0]).not.toMatch(/Skip auth-gated pages/);
      expect(testPlan.flows.length).toBeGreaterThan(0);
      expect(testPlan.flows.some(flow => /Add to cart|Add a banana/i.test(`${flow.name} ${flow.steps.map(step => step.action).join(' ')}`))).toBe(true);
    } finally {
      await app.close();
    }
  }, 40_000);
});
