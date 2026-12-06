/**
 * Username selection, post-login matching, and storage-backed sessions.
 * The password exists only in this file and must not appear in metadata.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createMemorySecretProvider, establishFormAuth, openFencedContext } from '../src/index.js';
import { policyFrom, sameSiteUrl } from '../src/auth/origins.js';
import { chromium } from 'playwright';

const USER = 'ada@example.test';
const PASSWORD = 'synthetic-pass-9';

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve, reject) => {
    server.listen({ port: 0, host: '::', ipv6Only: false }, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('no port'));
        return;
      }
      resolve({
        port: address.port,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

describe('www and apex post-login paths', () => {
  it('treats www and the apex host as the same site, and a trailing slash as the same path', () => {
    const policy = policyFrom('https://www.bananabeings.com/login');
    expect(policy.ok).toBe(true);
    if (!policy.ok) return;
    expect(sameSiteUrl(new URL('https://bananabeings.com/account/'), policy.policy)).toBe(true);
    expect(sameSiteUrl(new URL('https://www.bananabeings.com/account'), policy.policy)).toBe(true);
    expect(sameSiteUrl(new URL('https://shop.bananabeings.com/account'), policy.policy)).toBe(false);
    expect(sameSiteUrl(new URL('http://bananabeings.com/account'), policy.policy)).toBe(false);
  });
});

describe('form login field selection', () => {
  it('signs in past a header search box, a localStorage session, a www redirect, and a leftover login link', async () => {
    const seen: string[] = [];
    const app = await listen(async (req, res) => {
      const host = String(req.headers.host || '');
      const url = new URL(req.url || '/', `http://${host}`);
      if (req.method === 'POST' && url.pathname === '/login') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const body = Buffer.concat(chunks).toString('utf8');
        seen.push(body);
        const params = new URLSearchParams(body);
        if (params.get('email') !== USER || params.get('password') !== PASSWORD) {
          res.writeHead(200, { 'content-type': 'text/html' });
          res.end(`<!doctype html><form method="post" action="/login"><p role="alert">Invalid credentials</p>
            <input id="email" name="email" type="text"><input name="password" type="password"><button type="submit">Sign in</button></form>`);
          return;
        }
        const port = host.split(':')[1] || '';
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><script>localStorage.setItem('bb-session','fixture-session-value');location.replace(${JSON.stringify(`http://bb.localhost:${port}/account/`)});</script>`);
        return;
      }
      if (url.pathname === '/login') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><header><a href="/login">Log in</a>
          <form action="/search" role="search"><input id="header-search" name="q" type="text" placeholder="Search"></form></header>
          <form method="post" action="/login"><input id="email" name="email" type="text" autocomplete="username"><input name="password" type="password"><button type="submit">Sign in</button></form>`);
        return;
      }
      if (url.pathname === '/account' || url.pathname === '/account/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><header><a href="/login">Log in</a></header><p id="ready">Account</p>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    try {
      const result = await establishFormAuth({
        targetUrl: `http://www.bb.localhost:${app.port}/login`,
        provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
        headless: true,
        postLoginUrl: '/account',
      });
      expect(result.ok, JSON.stringify(result.ok ? result.metadata.outcome : { ...result.metadata, detail: result.metadata.detail })).toBe(true);
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
      expect(seen.some(body => body.includes(`email=${encodeURIComponent(USER)}`))).toBe(true);
      expect(seen.some(body => body.includes('q='))).toBe(false);
      if (!result.ok) return;
      expect(result.metadata.rejectReason).toBeUndefined();
      expect(result.storageState.cookies.some(cookie => cookie.value && !/csrf/i.test(cookie.name))).toBe(false);
      expect(result.storageState.origins.some(origin => origin.localStorage.some(item => item.name === 'bb-session'))).toBe(true);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('reports stable reasons without secret values', async () => {
    const app = await listen(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const page = (html: string) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html);
      };
      if (url.pathname === '/no-user') {
        page('<!doctype html><form><input name="q" type="text"><input type="password"><button type="submit">Sign in</button></form>');
        return;
      }
      if (url.pathname === '/no-submit') {
        page('<!doctype html><form><input id="email" name="email" type="email"><input type="password"></form>');
        return;
      }
      if (url.pathname === '/no-password') {
        page('<!doctype html><header><a href="/login">Log in</a></header><p>Home</p>');
        return;
      }
      if (url.pathname === '/bad' && req.method === 'POST') {
        page('<!doctype html><form method="post" action="/bad"><p role="alert">Invalid credentials</p><input id="email" name="email" type="email"><input type="password"><button type="submit">Sign in</button></form>');
        return;
      }
      if (url.pathname === '/bad') {
        page('<!doctype html><form method="post" action="/bad"><input id="email" name="email" type="email"><input type="password"><button type="submit">Sign in</button></form>');
        return;
      }
      if (url.pathname === '/stay' && req.method === 'POST') {
        page('<!doctype html><form method="post" action="/stay"><input id="email" name="email" type="email"><input type="password"><button type="submit">Sign in</button></form>');
        return;
      }
      if (url.pathname === '/stay') {
        page('<!doctype html><form method="post" action="/stay"><input id="email" name="email" type="email"><input type="password"><button type="submit">Sign in</button></form>');
        return;
      }
      if (url.pathname === '/mismatch' && req.method === 'POST') {
        page(`<!doctype html><script>localStorage.setItem('bb-session','fixture-session-value');location.replace('/home');</script>`);
        return;
      }
      if (url.pathname === '/home') {
        page('<!doctype html><p id="ready">Home</p>');
        return;
      }
      if (url.pathname === '/mismatch') {
        page('<!doctype html><form method="post" action="/mismatch"><input id="email" name="email" type="email"><input type="password"><button type="submit">Sign in</button></form>');
        return;
      }
      if (url.pathname === '/empty' && req.method === 'POST') {
        res.writeHead(302, { location: '/account' });
        res.end();
        return;
      }
      if (url.pathname === '/account') {
        page('<!doctype html><header><a href="/login">Log in</a></header><p id="ready">Account</p>');
        return;
      }
      if (url.pathname === '/empty') {
        page('<!doctype html><form method="post" action="/empty"><input id="email" name="email" type="email"><input type="password"><button type="submit">Sign in</button></form>');
        return;
      }
      if (url.pathname === '/memory' && req.method === 'POST') {
        page(`<!doctype html><script>sessionStorage.setItem('bb-session','fixture-session-value');location.replace('/account');</script>`);
        return;
      }
      if (url.pathname === '/memory') {
        page('<!doctype html><header><form action="/search" role="search"><input name="q" type="search"></form><a href="/login">Log in</a></header><form method="post" action="/memory"><input id="email" name="email" type="text"><input type="password"><button type="submit">Sign in</button></form>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const run = (path: string) => establishFormAuth({
      targetUrl: `http://127.0.0.1:${app.port}${path}`,
      provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
      headless: true,
      postLoginUrl: '/account',
    });
    try {
      const missingUser = await run('/no-user');
      expect(missingUser.ok).toBe(false);
      if (!missingUser.ok) {
        expect(missingUser.metadata.rejectReason).toBe('username_field_not_found');
        expect(missingUser.metadata.rejectContext?.field?.name).not.toBe('q');
        expect(JSON.stringify(missingUser.metadata)).not.toContain(PASSWORD);
      }
      const missingSubmit = await run('/no-submit');
      expect(missingSubmit.ok).toBe(false);
      if (!missingSubmit.ok) expect(missingSubmit.metadata.rejectReason).toBe('submit_not_found');
      const missingPassword = await run('/no-password');
      expect(missingPassword.ok).toBe(false);
      if (!missingPassword.ok) expect(missingPassword.metadata.rejectReason).toBe('password_field_not_found');
      const bad = await run('/bad');
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.metadata.rejectReason).toBe('error_text_detected');
      const stayed = await run('/stay');
      expect(stayed.ok).toBe(false);
      if (!stayed.ok) {
        expect(stayed.metadata.rejectReason).toBe('still_on_login_page');
        expect(stayed.metadata.rejectContext?.path).toBe('/stay');
        expect(stayed.metadata.rejectContext?.field).toMatchObject({ tag: 'input', name: 'email', id: 'email' });
      }
      const mismatch = await run('/mismatch');
      expect(mismatch.ok).toBe(false);
      if (!mismatch.ok) {
        expect(mismatch.metadata.rejectReason).toBe('post_login_url_mismatch');
        expect(mismatch.metadata.rejectContext?.path).toBe('/home');
        expect(mismatch.metadata.rejectContext?.sessionSignals).toContain('localStorage');
      }
      const empty = await run('/empty');
      expect(empty.ok).toBe(false);
      if (!empty.ok) expect(empty.metadata.rejectReason).toBe('session_not_detected');

      const memory = await run('/memory');
      expect(memory.ok).toBe(true);
      if (!memory.ok) return;
      expect(memory.storageState.origins.some(origin => (origin.sessionStorage || []).some(item => item.name === 'bb-session'))).toBe(true);
      expect(JSON.stringify(memory.metadata)).not.toContain(PASSWORD);
      expect(JSON.stringify(memory.metadata)).not.toContain('fixture-session-value');
      const browser = await chromium.launch({ headless: true });
      const context = await openFencedContext(browser, {
        storageState: memory.storageState,
        authOrigin: memory.authOrigin,
        viewport: { width: 800, height: 600 },
      });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${app.port}/account`, { waitUntil: 'domcontentloaded' });
      const restored = await page.evaluate(() => sessionStorage.getItem('bb-session'));
      expect(restored).toBe('fixture-session-value');
      await context.close();
      await browser.close();
    } finally {
      await app.close();
    }
  }, 40_000);
});
