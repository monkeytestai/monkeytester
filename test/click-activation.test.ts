/**
 * A click must hit the visible control, and a client-side route must be
 * visible to the outcome check. A hidden duplicate of the same label must
 * not receive the click.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import type { AuthStorageState } from '../src/auth/contract.js';
import { openFencedContext } from '../src/auth/browser.js';
import { evaluateOutcomeCheck } from '../src/outcome/check.js';
import { executeAction } from '../src/runner/actions.js';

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

const HOME = `<!doctype html>
<html><body>
  <nav id="mobile" style="display:none">
    <a id="hidden-account" href="/account">Account</a>
  </nav>
  <header>
    <a id="account" href="/account">Account</a>
    <button id="cart" type="button">Cart</button>
  </header>
  <main id="main">Shop home with plenty of visible text so a settle check does not wait.</main>
  <script>
    window.__hidden = 0;
    document.getElementById('hidden-account').addEventListener('click', () => { window.__hidden += 1; });
    document.getElementById('account').addEventListener('click', (event) => {
      event.preventDefault();
      setTimeout(() => {
        history.pushState({}, '', '/account');
        document.getElementById('main').textContent = 'Welcome, Demo';
      }, 200);
    });
    document.getElementById('cart').addEventListener('click', () => {
      setTimeout(() => {
        document.getElementById('main').textContent = 'Your bag is open';
      }, 200);
    });
  </script>
</body></html>`;

describe('visible click activation', () => {
  it('clicks the visible client-routed link, not the hidden duplicate, and waits for the URL', async () => {
    const app = await listen((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(HOME);
    });
    const browser = await chromium.launch({ headless: true });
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
    try {
      const context = await openFencedContext(browser, {
        storageState: jar,
        authOrigin: { targetOrigin: app.origin, idpOrigins: [] },
        viewport: { width: 1280, height: 720 },
      });
      const page = await context.newPage();
      await page.goto(`${app.origin}/`, { waitUntil: 'domcontentloaded' });
      const account = await executeAction(page, {
        tool: 'click',
        locator: 'role',
        target: 'link:Account',
      }, 8_000, { readMostly: true });
      expect(account.status).toBe('passed');
      expect(page.url()).toContain('/account');
      expect(await page.locator('#main').innerText()).toContain('Welcome, Demo');
      expect(await page.evaluate(() => (window as unknown as { __hidden: number }).__hidden)).toBe(0);
      const verdict = await evaluateOutcomeCheck(page, { kind: 'url_includes', value: '/account' }, {
        startUrl: `${app.origin}/`,
      });
      expect(verdict.state).toBe('verified');

      await page.goto(`${app.origin}/`, { waitUntil: 'domcontentloaded' });
      const cart = await executeAction(page, {
        tool: 'click',
        locator: 'role',
        target: 'button:Cart',
      }, 8_000, { readMostly: true });
      expect(cart.status).toBe('passed');
      expect(await page.locator('#main').innerText()).toContain('Your bag is open');
      await context.close();
    } finally {
      await browser.close();
      await app.close();
    }
  }, 30_000);
});
