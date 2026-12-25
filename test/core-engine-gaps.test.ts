/**
 * Core-engine gaps: empty fill, post-action defect oracles, pagination
 * sampling, and assert_text / planner grounding. Fixtures are generic HTML,
 * not a named site.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { isPaginationLink, linksToProbe, sampleSameSiteLinks, sameSiteLinks } from '../src/checks/http.js';
import {
  evaluateOutcomeCheck,
  groundOutcomeCheck,
  looksLikeGuessedCounter,
  repairOutcomeCheck,
  snapPage,
} from '../src/outcome/check.js';
import { salvageModelFlows } from '../src/planner/salvage.js';
import {
  directActionFromStep,
  executeAction,
  fillAsksToClear,
  skeletonForLLM,
  valueForInput,
} from '../src/runner/actions.js';
import {
  applyUiDefects,
  feedbackHandledClientError,
  inspectUiDefects,
  isUnhandledActionClientError,
  snapshotFeedback,
  snapshotLoading,
} from '../src/runner/uiDefects.js';

describe('empty-string fill preservation', () => {
  it('keeps an explicit empty value and still samples when the value is omitted', () => {
    expect(valueForInput({ type: 'text', label: 'Email' }, '')).toBe('');
    expect(valueForInput({ type: 'email', label: 'Email' }, '')).toBe('');
    expect(valueForInput({ type: 'number', label: 'Quantity' }, '')).toBe('');
    expect(valueForInput({ type: 'password', label: 'Password' }, '')).toBe('');
    expect(valueForInput({ type: 'text', label: 'Name' })).toBe('Test User');
    expect(valueForInput({ type: 'text', label: 'Name' }, undefined)).toBe('Test User');
    expect(valueForInput({ type: 'email', label: 'Email' })).toBe('qa@example.com');
  });

  it('treats clear / leave-empty wording as a request to preserve ""', () => {
    expect(fillAsksToClear('Clear the "Email" field')).toBe(true);
    expect(fillAsksToClear('Fill the "Email" field with ""')).toBe(true);
    expect(fillAsksToClear('Leave the email field empty')).toBe(true);
    expect(fillAsksToClear('Fill the "Email" field')).toBe(false);
  });

  it('clears a filled input when the step asks for an empty value', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent('<label>Email <input name="email" value="keep-me" /></label>');
      const drafted = directActionFromStep(
        'Fill the "Email" field with ""',
        await skeletonForLLM(page),
        '',
      );
      expect(drafted?.value).toBe('');
      const outcome = await executeAction(page, {
        tool: 'fill',
        locator: 'label',
        target: 'Email',
        value: '',
        preserveValue: true,
      }, 5_000, { intent: 'Fill the "Email" field with ""' });
      expect(outcome.status).toBe('passed');
      expect(await page.locator('input[name=email]').inputValue()).toBe('');
    } finally {
      await browser.close();
    }
  });

  it('salvages an explicit empty fill value from a planner step', () => {
    const salvaged = salvageModelFlows([{
      id: 'empty-email',
      name: 'Empty email submit',
      description: 'Submit the form with an empty email.',
      kind: 'edge_case',
      startUrl: 'https://shop.example/contact',
      steps: [{ action: 'Fill the "Email" field', value: '' }],
      expectation: 'Validation is shown.',
      severityIfFails: 'major',
      outcomeCheck: { kind: 'validation_visible' },
    }]);
    expect(salvaged.flows[0]?.steps[0]?.value).toBe('');
  });
});

describe('state-aware post-action defect oracles', () => {
  it('flags a spinner that appeared for the action and stayed with no new content', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <p>Ready to search</p>
        <button id="go">Search</button>
        <script>
          document.getElementById('go').onclick = () => {
            const spin = document.createElement('div');
            spin.setAttribute('role', 'progressbar');
            spin.setAttribute('aria-busy', 'true');
            spin.textContent = 'Loading';
            spin.style.width = '24px';
            spin.style.height = '24px';
            document.body.appendChild(spin);
          };
        </script>
      `);
      const before = await snapshotLoading(page);
      await page.click('#go');
      const outcome = await applyUiDefects(page, { status: 'passed', observation: 'Clicked Search.' }, {
        pageUrl: 'https://shop.example/search',
        before,
        happyPath: true,
        settleMs: 400,
      });
      expect(outcome.status).toBe('failed');
      expect(outcome.error).toBe('stuck-loading');
    } finally {
      await browser.close();
    }
  });

  it('does not flag a decorative spinner that was already on the page', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <div class="spinner" style="width:16px;height:16px" aria-hidden="true"></div>
        <p>Welcome to the catalog of handmade goods.</p>
        <button id="go">Open</button>
      `);
      const before = await snapshotLoading(page);
      await page.click('#go');
      const hit = await inspectUiDefects(page, {
        pageUrl: 'https://shop.example/',
        before,
        happyPath: true,
      });
      expect(hit).toBeUndefined();
    } finally {
      await browser.close();
    }
  });

  it('flags visible raw markup in prose and ignores the same tags inside pre/code', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent('<article><p>Hello &lt;script&gt;alert(1)&lt;/script&gt; world</p></article>');
      const prose = await inspectUiDefects(page, { pageUrl: 'https://shop.example/chat', happyPath: true });
      expect(prose?.error).toBe('raw-markup');

      await page.setContent('<article><p>Example:</p><pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre></article>');
      const coded = await inspectUiDefects(page, { pageUrl: 'https://shop.example/docs', happyPath: true });
      expect(coded).toBeUndefined();

      await page.setContent('<article><p>Use a fence:</p><p>``` not rendered ```</p></article>');
      const fence = await inspectUiDefects(page, { pageUrl: 'https://shop.example/chat', happyPath: true });
      expect(fence?.error).toBe('raw-markup');
    } finally {
      await browser.close();
    }
  });

  it('flags NaN prices and negative quantities, and ignores ordinary totals', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent('<p>Total: $NaN</p><p>Qty: -1</p>');
      const bad = await inspectUiDefects(page, { pageUrl: 'https://shop.example/cart', happyPath: true });
      expect(bad?.error).toBe('numeric-corruption');

      await page.setContent('<p>Total: $12.00</p><p>Qty: 2</p><label>Quantity <input type="number" name="qty" value="2" /></label>');
      const ok = await inspectUiDefects(page, { pageUrl: 'https://shop.example/cart', happyPath: true });
      expect(ok).toBeUndefined();
    } finally {
      await browser.close();
    }
  });

  it('flags an unhandled same-origin 4xx and ignores the same status when an error is shown', async () => {
    const server = await listen((req, res) => {
      if (req.url === '/api/cart') {
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end('{"ok":false}');
        return;
      }
      const showError = req.url?.includes('handled');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><button id="go">Add</button>${showError ? '<p role="alert">Could not add item</p>' : '<p>Cart</p>'}
        <script>
          document.getElementById('go').onclick = () => fetch('/api/cart');
        </script>`);
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(`${server.origin}/`);
      const pending = page.waitForResponse(res => res.url().includes('/api/cart'));
      await page.click('#go');
      const response = await pending;
      expect(response.status()).toBe(422);
      const silent = await inspectUiDefects(page, {
        pageUrl: page.url(),
        happyPath: true,
        network: [{ url: `${server.origin}/api/cart`, method: 'GET', status: 422, resourceType: 'fetch' }],
      });
      expect(silent?.error).toBe('http-422');

      await page.goto(`${server.origin}/handled`);
      const handledWait = page.waitForResponse(res => res.url().includes('/api/cart'));
      await page.click('#go');
      await handledWait;
      const handled = await inspectUiDefects(page, {
        pageUrl: page.url(),
        happyPath: true,
        network: [{ url: `${server.origin}/api/cart`, method: 'GET', status: 422, resourceType: 'fetch' }],
      });
      expect(handled).toBeUndefined();

      expect(isUnhandledActionClientError(
        { url: 'https://cdn.example/api/cart', status: 422, resourceType: 'fetch' },
        `${server.origin}/`,
      )).toBe(false);
    } finally {
      await browser.close();
      await server.close();
    }
  });

  it('treats a 400 with "not valid" status text as handled, and still flags a silent 400', async () => {
    const server = await listen((req, res) => {
      if (req.url === '/api/cart/coupon') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end('{"ok":false}');
        return;
      }
      const silent = req.url?.includes('silent');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html>
        <form>
          <input name="coupon" value="" />
          <button id="go" type="button">Apply</button>
          <p id="coupon-status"></p>
        </form>
        <script>
          document.getElementById('go').onclick = async () => {
            await fetch('/api/cart/coupon', { method: 'POST' });
            if (!${silent ? 'true' : 'false'}) {
              document.getElementById('coupon-status').textContent = 'That coupon code is not valid.';
            }
          };
        </script>`);
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(`${server.origin}/`);
      const before = await snapshotFeedback(page);
      const pending = page.waitForResponse(res => res.url().includes('/api/cart/coupon'));
      await page.click('#go');
      await pending;
      await page.waitForFunction(() => (document.getElementById('coupon-status')?.textContent || '').includes('not valid'));
      const handled = await inspectUiDefects(page, {
        pageUrl: page.url(),
        happyPath: true,
        beforeFeedback: before,
        network: [{ url: `${server.origin}/api/cart/coupon`, method: 'POST', status: 400, resourceType: 'fetch' }],
      });
      expect(handled).toBeUndefined();
      expect(feedbackHandledClientError(before, await snapshotFeedback(page))).toBe(true);

      await page.goto(`${server.origin}/silent`);
      const silentBefore = await snapshotFeedback(page);
      const silentWait = page.waitForResponse(res => res.url().includes('/api/cart/coupon'));
      await page.click('#go');
      await silentWait;
      const silent = await inspectUiDefects(page, {
        pageUrl: page.url(),
        happyPath: true,
        beforeFeedback: silentBefore,
        network: [{ url: `${server.origin}/api/cart/coupon`, method: 'POST', status: 400, resourceType: 'fetch' }],
      });
      expect(silent?.error).toBe('http-400');
    } finally {
      await browser.close();
      await server.close();
    }
  });

  it('flags a typing indicator that stays after new content arrives', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <div id="log"><p>Hello</p></div>
        <button id="go">Ask</button>
        <script>
          document.getElementById('go').onclick = () => {
            const reply = document.createElement('p');
            reply.textContent = 'Here is a longer answer for the visitor.';
            document.getElementById('log').appendChild(reply);
            const typing = document.createElement('div');
            typing.className = 'typing';
            typing.setAttribute('aria-live', 'polite');
            typing.textContent = 'Typing…';
            typing.style.width = '48px';
            typing.style.height = '16px';
            document.body.appendChild(typing);
          };
        </script>
      `);
      const before = await snapshotLoading(page);
      await page.click('#go');
      const outcome = await applyUiDefects(page, { status: 'passed', observation: 'Clicked Ask.' }, {
        pageUrl: 'https://shop.example/chat',
        before,
        happyPath: true,
        settleMs: 400,
      });
      expect(outcome.status).toBe('failed');
      expect(outcome.error).toBe('stuck-loading');
    } finally {
      await browser.close();
    }
  });

  it('does not flag a working page with ordinary copy, prices, and code samples', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <main>
          <h1>Catalog</h1>
          <p>Total: $18.00</p>
          <p>Qty: 2</p>
          <pre><code>&lt;div&gt;sample&lt;/div&gt;</code></pre>
          <p role="status">Coupon applied.</p>
        </main>
      `);
      const hit = await inspectUiDefects(page, {
        pageUrl: 'https://shop.example/cart',
        happyPath: true,
        before: await snapshotLoading(page),
      });
      expect(hit).toBeUndefined();
    } finally {
      await browser.close();
    }
  });
});

describe('pagination links in broken-link sampling', () => {
  it('recognises Next, Page 2, rel=next, ?page=2, and /page/2', () => {
    const page = 'https://shop.example/list';
    expect(isPaginationLink({ href: '/list?page=2', text: '2' }, page)).toBe(true);
    expect(isPaginationLink({ href: '/page/2', text: 'Page 2' }, page)).toBe(true);
    expect(isPaginationLink({ href: '/list?page=2', text: 'Next', rel: 'next' }, page)).toBe(true);
    expect(isPaginationLink({ href: '/directory/page/2', text: '2' }, 'https://shop.example/directory')).toBe(true);
    expect(isPaginationLink({ href: '/product/1', text: 'Blue mug' }, page)).toBe(false);
  });

  it('keeps same-origin pagination inside a capped sample even when content links come first', () => {
    const hrefs = [
      ...Array.from({ length: 24 }, (_, index) => `https://shop.example/p/${index}`),
      'https://shop.example/list?page=2',
    ];
    const sampled = sameSiteLinks(hrefs, 'https://shop.example/list', 20);
    expect(sampled).toHaveLength(20);
    expect(sampled).toContain('https://shop.example/list?page=2');

    const rich = sampleSameSiteLinks([
      ...Array.from({ length: 24 }, (_, index) => ({ href: `https://shop.example/p/${index}`, text: `Item ${index}` })),
      { href: 'https://shop.example/list?page=2', text: 'Next', rel: 'next' },
      { href: 'https://other.example/list?page=2', text: 'Next', rel: 'next' },
    ], 'https://shop.example/list', 5);
    expect(rich[0]).toBe('https://shop.example/list?page=2');
    expect(rich).not.toContain('https://other.example/list?page=2');
  });

  it('still probes /directory/page/2 when the ordinary link budget is exhausted', () => {
    const anchors = [
      ...Array.from({ length: 24 }, (_, index) => ({
        href: `https://shop.example/directory/item/${index}`,
        text: `Entry ${index}`,
      })),
      { href: 'https://shop.example/directory/page/2', text: '2' },
    ];
    const probed = linksToProbe(anchors, 'https://shop.example/directory', 0);
    expect(probed).toContain('https://shop.example/directory/page/2');
    expect(probed.every(url => url.includes('/page/') || url.endsWith('/directory/page/2'))).toBe(true);
  });
});

describe('assert_text and planner grounding', () => {
  it('does not treat a guessed cart count as a text assertion', () => {
    expect(looksLikeGuessedCounter('View cart (1)')).toBe(true);
    const repaired = repairOutcomeCheck({
      expectation: 'See "View cart (1)" after adding the item.',
      steps: [{ action: 'Click "Add to cart"', expectation: 'The cart updates.' }],
    });
    expect(repaired?.kind).toBe('observable_response');
    expect(groundOutcomeCheck(
      { kind: 'text_visible', value: 'View cart (1)' },
      { steps: [{ action: 'Click "Add to cart"' }] },
    ).kind).toBe('observable_response');
  });

  it('does not require validation on an optional coupon field', () => {
    const grounded = groundOutcomeCheck(
      { kind: 'validation_visible' },
      {
        expectation: 'Applying a coupon shows a validation message.',
        steps: [{ action: 'Fill the "Coupon" field with "SAVE"' }, { action: 'Click "Apply"' }],
      },
    );
    expect(grounded.kind).toBe('observable_response');
    expect(groundOutcomeCheck(
      { kind: 'validation_visible' },
      { expectation: 'Empty submit shows a required field error.', steps: [{ action: 'Click "Submit"' }] },
    ).kind).toBe('validation_visible');
  });

  it('does not fail a working cart increment or product navigation as a text/url bug', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent('<a href="#/shop">Shop</a><p>View cart (3)</p>');
      const before = await snapPage(page);
      await page.setContent('<a href="#/shop">Shop</a><p>View cart (4)</p>');
      const cart = await evaluateOutcomeCheck(page, { kind: 'text_visible', value: 'View cart (1)' }, {
        startUrl: 'https://shop.example/shop',
        before,
        beforeAction: before,
        lastAction: 'Click "Add to cart"',
      });
      expect(cart.state).not.toBe('failed');

      const shopServer = await listen((req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        if (req.url === '/product/1') {
          res.end('<h1>Blue mug</h1><p>A ceramic mug.</p>');
          return;
        }
        res.end('<h1>Shop</h1><a href="/product/1">Blue mug</a>');
      });
      try {
        await page.goto(`${shopServer.origin}/shop`);
        const shop = await snapPage(page);
        await page.click('a');
        await page.waitForURL('**/product/1');
        const navigated = await evaluateOutcomeCheck(page, { kind: 'url_unchanged' }, {
          startUrl: shop.url,
          before: shop,
          beforeAction: shop,
          lastAction: 'Click "Blue mug"',
        });
        expect(navigated.state).not.toBe('failed');
      } finally {
        await shopServer.close();
      }
    } finally {
      await browser.close();
    }
  });
});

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
