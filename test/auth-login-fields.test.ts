/**
 * Username selection, post-login matching, and storage-backed sessions.
 * The password exists only in this file and must not appear in metadata.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createMemorySecretProvider, establishFormAuth, openFencedContext } from '../src/index.js';
import { policyFrom, sameSiteUrl } from '../src/auth/origins.js';
import { credentialStorageNeedles, storageContainsSecret } from '../src/auth/redact.js';
import { formatRejectDebug } from '../src/auth/establish.js';
import { outcomeFromAuth } from '../src/auth/report.js';
import { withSensitiveSinks } from '../src/auth/secrets.js';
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

describe('storage needles', () => {
  const state = (value: string) => ({
    cookies: [],
    origins: [{ origin: 'http://127.0.0.1', localStorage: [{ name: 'session', value }] }],
  });

  it('ignores the email unless that value is also another secret', () => {
    const email = 'Ada@Example.test';
    const password = 'synthetic-pass-9';
    const otp = 'totp-seed-canary-91ab';
    const emailNeedles = credentialStorageNeedles({
      secrets: [password, email],
      baseline: [password, email],
      username: email,
      password,
    });
    expect(storageContainsSecret(state(email), emailNeedles)).toBe(false);
    expect(storageContainsSecret(state('Synthetic-Pass-9'), emailNeedles)).toBe(true);
    const otpNeedles = credentialStorageNeedles({
      secrets: [password, email],
      baseline: [password, email, otp],
      username: email,
      password,
    });
    expect(storageContainsSecret(state(otp), otpNeedles)).toBe(true);
    const same = 'same-secret-value-91';
    const collided = credentialStorageNeedles({
      secrets: [same, same],
      baseline: [same],
      username: same,
      password: same,
    });
    expect(storageContainsSecret(state(same), collided)).toBe(true);
  });

  it('builds a reject debug line with no typed values', async () => {
    const password = 'canary-pass-6d4e8a1c0f';
    const email = 'canary-user-9f3a7c2e1b@example.test';
    await withSensitiveSinks([email, password], async () => {
      const line = formatRejectDebug('still_on_login_page', {
        field: { tag: 'input', type: 'email', name: password, id: 'email' },
        path: `/login?next=${password}#${email}`,
        sessionSignals: ['localStorage'],
      });
      expect(line).toContain('still_on_login_page');
      expect(line).toContain('"name":""');
      expect(line).not.toContain(password);
      expect(line).not.toContain(email);
      expect(line).not.toContain('?');
      expect(line).not.toContain('value');
    });
  });
});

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
      if (url.pathname === '/two-passwords') {
        page('<!doctype html><form><input id="email" name="email" type="email"><input type="password" name="password"><input type="password" name="confirm"><button type="submit">Sign in</button></form>');
        return;
      }
      if (url.pathname === '/stuck') {
        page('<!doctype html><form method="post" action="/stuck"><input id="email" name="email" type="email" oninput="this.value=\'\'"><input name="password" type="password"><button type="submit">Sign in</button></form>');
        return;
      }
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
        expect(missingUser.metadata.outcome).toBe('fields_not_found');
        expect(missingUser.metadata.status).toBe('fields_not_found');
        expect(outcomeFromAuth(missingUser.metadata)?.outcome_reason).toBe('auth_fields_not_found');
        expect(outcomeFromAuth(missingUser.metadata)?.outcome_reason).not.toBe('auth_rejected');
        expect(missingUser.metadata.rejectReason).toBe('username_field_not_found');
        expect(missingUser.metadata.rejectContext?.field?.name).not.toBe('q');
        expect(JSON.stringify(missingUser.metadata)).not.toContain(PASSWORD);
      }
      const missingSubmit = await run('/no-submit');
      expect(missingSubmit.ok).toBe(false);
      if (!missingSubmit.ok) {
        expect(missingSubmit.metadata.status).toBe('fields_not_found');
        expect(missingSubmit.metadata.rejectReason).toBe('submit_not_found');
      }
      const missingPassword = await run('/no-password');
      expect(missingPassword.ok).toBe(false);
      if (!missingPassword.ok) {
        expect(missingPassword.metadata.status).toBe('fields_not_found');
        expect(missingPassword.metadata.rejectReason).toBe('password_field_not_found');
      }
      const ambiguous = await run('/two-passwords');
      expect(ambiguous.ok).toBe(false);
      if (!ambiguous.ok) {
        expect(ambiguous.metadata.outcome).toBe('fields_not_found');
        expect(outcomeFromAuth(ambiguous.metadata)?.outcome_reason).toBe('auth_fields_not_found');
        expect(ambiguous.metadata.status).not.toBe('credentials_rejected');
      }
      const stuck = await run('/stuck');
      expect(stuck.ok).toBe(false);
      if (!stuck.ok) {
        expect(stuck.metadata.rejectReason).toBe('field_not_interactable');
        expect(stuck.metadata.status).toBe('fields_not_found');
        expect(outcomeFromAuth(stuck.metadata)?.outcome_reason).not.toBe('auth_rejected');
      }
      const bad = await run('/bad');
      expect(bad.ok).toBe(false);
      if (!bad.ok) {
        expect(bad.metadata.rejectReason).toBe('error_text_detected');
        expect(bad.metadata.status).toBe('credentials_rejected');
        expect(outcomeFromAuth(bad.metadata)?.outcome_reason).toBe('auth_rejected');
        expect(JSON.stringify(bad.metadata)).not.toContain(PASSWORD);
        expect(JSON.stringify(bad.metadata)).not.toContain(USER);
      }
      const stayed = await run('/stay');
      expect(stayed.ok).toBe(false);
      if (!stayed.ok) {
        expect(stayed.metadata.status).toBe('credentials_rejected');
        expect(outcomeFromAuth(stayed.metadata)?.outcome_reason).toBe('auth_rejected');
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

  it('accepts an email in localStorage and rejects a password or OTP stored there', async () => {
    const otp = 'totp-seed-canary-91ab';
    const app = await listen(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const page = (html: string) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html);
      };
      if (url.pathname === '/login' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        const kind = params.get('kind') || 'email';
        const stored = kind === 'password' ? PASSWORD : kind === 'otp' ? otp : USER;
        page(`<!doctype html><script>localStorage.setItem('session', ${JSON.stringify(stored)});location.replace('/account');</script>`);
        return;
      }
      if (url.pathname === '/account') {
        page('<!doctype html><p id="ready">Account</p><button type="button">Log out</button>');
        return;
      }
      const kind = url.searchParams.get('kind') || 'email';
      page(`<!doctype html><form method="post" action="/login"><input id="email" name="email" type="email"><input name="password" type="password"><input type="hidden" name="kind" value="${kind}"><button type="submit">Sign in</button></form>`);
    });
    const attempt = (kind: string, extra: string[] = []) => withSensitiveSinks(extra, () => establishFormAuth({
      targetUrl: `http://127.0.0.1:${app.port}/login?kind=${kind}`,
      provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
      headless: true,
      postLoginUrl: '/account',
    }));
    try {
      const email = await attempt('email');
      expect(email.ok, JSON.stringify(email.ok ? email.metadata.outcome : email.metadata)).toBe(true);
      const leakedPassword = await attempt('password');
      expect(leakedPassword.ok).toBe(false);
      if (!leakedPassword.ok) expect(leakedPassword.metadata.outcome).toBe('storage_unsafe');
      const leakedOtp = await attempt('otp', [otp]);
      expect(leakedOtp.ok).toBe(false);
      if (!leakedOtp.ok) expect(leakedOtp.metadata.outcome).toBe('storage_unsafe');
      expect(JSON.stringify(leakedOtp)).not.toContain(PASSWORD);
      expect(JSON.stringify(leakedOtp)).not.toContain(otp);
    } finally {
      await app.close();
    }
  }, 30_000);
});

describe('loginUrl and same-origin login link', () => {
  const form = '<!doctype html><form method="post" action="/login"><input id="email" name="email" type="email" autocomplete="username"><input name="password" type="password"><button type="submit">Sign in</button></form>';
  const account = '<!doctype html><p id="ready">Account</p>';

  function appAt(handler: (req: IncomingMessage, res: ServerResponse, hits: string[]) => void) {
    const hits: string[] = [];
    return listen(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      hits.push(`${req.method} ${url.pathname}`);
      await handler(req, res, hits);
    }).then(server => ({ ...server, hits }));
  }

  async function signed(port: number, extra: { targetUrl?: string; loginUrl?: string }) {
    return establishFormAuth({
      targetUrl: extra.targetUrl ?? `http://127.0.0.1:${port}/plain`,
      provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
      headless: true,
      postLoginUrl: '/account',
      ...(extra.loginUrl ? { loginUrl: extra.loginUrl } : {}),
    });
  }

  it('opens a loginUrl path or absolute URL, and rejects a cross-origin loginUrl', async () => {
    const app = await appAt(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const page = (html: string) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html);
      };
      if (req.method === 'POST' && url.pathname === '/login') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        if (params.get('email') !== USER || params.get('password') !== PASSWORD) {
          page('<!doctype html><p role="alert">Invalid credentials</p>');
          return;
        }
        page(`<!doctype html><script>localStorage.setItem('bb-session','fixture-session-value');location.replace('/account');</script>`);
        return;
      }
      if (url.pathname === '/login') {
        page(form);
        return;
      }
      if (url.pathname === '/account') {
        page(account);
        return;
      }
      page('<!doctype html><p>Home</p>');
    });
    try {
      const byPath = await signed(app.port, { loginUrl: '/login#frag-token' });
      expect(byPath.ok, JSON.stringify(byPath.ok ? byPath.metadata : byPath.metadata)).toBe(true);
      if (byPath.ok) {
        expect(byPath.metadata.loginPathSource).toBe('loginUrl');
        expect(byPath.metadata.loginPath).toBe('/login');
      }
      expect(JSON.stringify(byPath.metadata)).not.toContain('frag-token');
      expect(JSON.stringify(byPath.metadata)).not.toContain(PASSWORD);
      expect(app.hits.some(hit => hit.includes('frag-token'))).toBe(false);

      app.hits.length = 0;
      const absolute = await signed(app.port, { loginUrl: `http://127.0.0.1:${app.port}/login?from=abs#section` });
      expect(absolute.ok).toBe(true);
      if (absolute.ok) {
        expect(absolute.metadata.loginPathSource).toBe('loginUrl');
        expect(absolute.metadata.loginPath).toBe('/login');
      }
      expect(JSON.stringify(absolute.metadata)).not.toContain('from=abs');
      expect(JSON.stringify(absolute.metadata)).not.toContain('section');
      expect(JSON.stringify(absolute.metadata)).not.toContain('?');

      const before = app.hits.length;
      const cross = await signed(app.port, { loginUrl: `https://evil.example/login?password=${PASSWORD}` });
      expect(cross.ok).toBe(false);
      if (!cross.ok) {
        expect(cross.metadata.outcome).toBe('target_rejected');
        expect(outcomeFromAuth(cross.metadata)?.outcome_reason).toBe('auth_target_rejected');
        expect(cross.metadata.detail).not.toContain('evil.example');
      }
      expect(app.hits.length).toBe(before);
      expect(JSON.stringify(cross)).not.toContain(PASSWORD);
      expect(JSON.stringify(cross)).not.toContain('evil.example');
    } finally {
      await app.close();
    }
  }, 45_000);

  it('allows a loginUrl on the www/apex twin and signs in there', async () => {
    const app = await listen(async (req, res) => {
      const host = String(req.headers.host || '');
      const url = new URL(req.url || '/', `http://${host}`);
      const page = (html: string) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html);
      };
      if (req.method === 'POST' && url.pathname === '/login') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        if (params.get('email') !== USER || params.get('password') !== PASSWORD) {
          page('<!doctype html><p role="alert">Invalid credentials</p>');
          return;
        }
        page(`<!doctype html><script>localStorage.setItem('bb-session','fixture-session-value');location.replace('/account');</script>`);
        return;
      }
      if (url.pathname === '/login') {
        page(form);
        return;
      }
      if (url.pathname === '/account' || url.pathname === '/account/') {
        page(account);
        return;
      }
      page('<!doctype html><p>Home</p>');
    });
    try {
      const result = await establishFormAuth({
        targetUrl: `http://www.bb.localhost:${app.port}/`,
        loginUrl: `http://bb.localhost:${app.port}/login`,
        provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
        headless: true,
        postLoginUrl: '/account',
      });
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      if (!result.ok) return;
      expect(result.metadata.loginPathSource).toBe('loginUrl');
      expect(result.metadata.loginPath).toBe('/login');
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
      expect(result.storageState.origins.some(origin => origin.localStorage.some(item => item.name === 'bb-session'))).toBe(true);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('follows one same-origin login link and ignores buttons and off-origin links', async () => {
    const hits: string[] = [];
    const app = await listen(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      hits.push(`${req.method} ${url.pathname}${url.search}`);
      const page = (html: string) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html);
      };
      if (req.method === 'POST' && url.pathname === '/login') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        if (params.get('email') !== USER || params.get('password') !== PASSWORD) {
          page('<!doctype html><p role="alert">Invalid credentials</p>');
          return;
        }
        page(`<!doctype html><script>localStorage.setItem('bb-session','fixture-session-value');location.replace('/account');</script>`);
        return;
      }
      if (req.method === 'POST') {
        page('<!doctype html><p>posted</p>');
        return;
      }
      if (url.pathname === '/login') {
        page(form);
        return;
      }
      if (url.pathname === '/account') {
        page(account);
        return;
      }
      if (url.pathname === '/') {
        page('<!doctype html><header><a href="/account">Account</a><a href="/login?next=/account#skip">Log in</a></header><p>Home</p>');
        return;
      }
      if (url.pathname === '/off') {
        page('<!doctype html><a href="https://evil.example/login">Log in</a><a href="/pricing">Pricing</a><p>Home</p>');
        return;
      }
      if (url.pathname === '/button') {
        page('<!doctype html><form method="post" action="/clicked"><button type="submit">Log in</button></form>');
        return;
      }
      if (url.pathname === '/role') {
        page('<!doctype html><div role="link" href="/login">Sign in</div>');
        return;
      }
      if (url.pathname === '/plain') {
        page('<!doctype html><p>Welcome</p>');
        return;
      }
      page('<!doctype html><p>Other</p>');
    });
    const run = (path: string) => establishFormAuth({
      targetUrl: `http://127.0.0.1:${app.port}${path}`,
      provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
      headless: true,
      postLoginUrl: '/account',
    });
    try {
      const followed = await run('/');
      expect(followed.ok, JSON.stringify(followed.ok ? followed.metadata : followed.metadata)).toBe(true);
      if (followed.ok) {
        expect(followed.metadata.loginPathSource).toBe('followed-link');
        expect(followed.metadata.loginPath).toBe('/login');
      }
      expect(JSON.stringify(followed.metadata)).not.toContain('next=');
      expect(JSON.stringify(followed.metadata)).not.toContain('skip');
      expect(JSON.stringify(followed.metadata)).not.toContain('?');
      expect(JSON.stringify(followed.metadata)).not.toContain(PASSWORD);

      const off = await run('/off');
      expect(off.ok).toBe(false);
      if (!off.ok) {
        expect(off.metadata.outcome).toBe('fields_not_found');
        expect(outcomeFromAuth(off.metadata)?.outcome_reason).toBe('auth_fields_not_found');
        expect(off.metadata.rejectReason).toBe('password_field_not_found');
        expect(off.metadata.loginPathSource).toBe('root');
        expect(off.metadata.rejectContext?.loginPathSource).toBe('root');
        expect(off.metadata.rejectContext?.path).toBe('/off');
        expect(off.metadata.loginPath).toBe('/off');
      }
      expect(hits.some(hit => hit.includes('/pricing'))).toBe(false);
      expect(JSON.stringify(off)).not.toContain('evil.example');

      hits.length = 0;
      const button = await run('/button');
      expect(button.ok).toBe(false);
      if (!button.ok) {
        expect(button.metadata.rejectReason).toBe('password_field_not_found');
        expect(outcomeFromAuth(button.metadata)?.outcome_reason).toBe('auth_fields_not_found');
        expect(button.metadata.loginPathSource).toBe('root');
        expect(button.metadata.rejectContext?.path).toBe('/button');
      }
      expect(hits.some(hit => hit.startsWith('POST '))).toBe(false);
      expect(hits.some(hit => hit.includes('/clicked'))).toBe(false);

      const plain = await run('/plain');
      expect(plain.ok).toBe(false);
      if (!plain.ok) {
        expect(plain.metadata.outcome).toBe('fields_not_found');
        expect(outcomeFromAuth(plain.metadata)?.outcome_reason).toBe('auth_fields_not_found');
        expect(plain.metadata.rejectReason).toBe('password_field_not_found');
        expect(plain.metadata.loginPathSource).toBe('root');
        expect(plain.metadata.loginPath).toBe('/plain');
      }

      const role = await run('/role');
      expect(role.ok, JSON.stringify(role.ok ? role.metadata : role.metadata)).toBe(true);
      if (role.ok) expect(role.metadata.loginPathSource).toBe('followed-link');
    } finally {
      await app.close();
    }
  }, 60_000);
});
