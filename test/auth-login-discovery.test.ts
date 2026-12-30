/**
 * Login discovery: button triggers, two-step forms, signup switches,
 * visible-field selection, and same-origin path fallbacks.
 * Fixture passwords stay in this file and must not appear in metadata.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createMemorySecretProvider, establishFormAuth } from '../src/index.js';
import { outcomeFromAuth } from '../src/auth/report.js';
import { loginTriggerAllowed } from '../src/auth/loginDiscover.js';

const USER = 'ada@example.test';
const PASSWORD = 'synthetic-pass-9';

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve, reject) => {
    server.listen({ port: 0, host: '127.0.0.1' }, () => {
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

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

const LOGIN_FORM = '<form method="post" action="/session"><input id="email" name="email" type="email" autocomplete="username"><input name="password" type="password"><button type="submit">Sign in</button></form>';

function html(body: string): string {
  return `<!doctype html>${body}`;
}

describe('login trigger labels', () => {
  it('accepts sign-in names and refuses logout, signup, oauth, and payment names', () => {
    expect(loginTriggerAllowed('Sign in')).toBe(true);
    expect(loginTriggerAllowed('Log in')).toBe(true);
    expect(loginTriggerAllowed('Login')).toBe(true);
    expect(loginTriggerAllowed('Account')).toBe(true);
    expect(loginTriggerAllowed('Sign out')).toBe(false);
    expect(loginTriggerAllowed('Log out')).toBe(false);
    expect(loginTriggerAllowed('Sign up')).toBe(false);
    expect(loginTriggerAllowed('Register')).toBe(false);
    expect(loginTriggerAllowed('Create account')).toBe(false);
    expect(loginTriggerAllowed('Continue with Google')).toBe(false);
    expect(loginTriggerAllowed('Continue with GitHub')).toBe(false);
    expect(loginTriggerAllowed('Continue with Apple')).toBe(false);
    expect(loginTriggerAllowed('Checkout')).toBe(false);
  });
});

describe('login discovery fixtures', () => {
  async function signed(port: number, path: string) {
    return establishFormAuth({
      targetUrl: `http://127.0.0.1:${port}${path}`,
      provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
      headless: true,
      postLoginUrl: '/account',
    });
  }

  function app(handler: (req: IncomingMessage, res: ServerResponse, hits: string[], bodies: string[]) => Promise<void> | void) {
    const hits: string[] = [];
    const bodies: string[] = [];
    return listen(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      hits.push(`${req.method} ${url.pathname}`);
      await handler(req, res, hits, bodies);
    }).then(server => ({ ...server, hits, bodies }));
  }

  async function acceptLogin(req: IncomingMessage, res: ServerResponse, bodies: string[]): Promise<boolean> {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/session') {
      const body = await readBody(req);
      bodies.push(body);
      const params = new URLSearchParams(body);
      res.writeHead(200, { 'content-type': 'text/html' });
      if (params.get('email') !== USER || params.get('password') !== PASSWORD) {
        res.end(html('<p role="alert">Invalid credentials</p>'));
        return true;
      }
      res.end(html(`<script>localStorage.setItem('bb-session','fixture-session-value');location.replace('/account');</script>`));
      return true;
    }
    if (url.pathname === '/account') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html('<p id="ready">Account</p>'));
      return true;
    }
    return false;
  }

  it('clicks a Sign in button that SPA-navigates to /login', async () => {
    const site = await app(async (req, res, _hits, bodies) => {
      if (await acceptLogin(req, res, bodies)) return;
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.writeHead(200, { 'content-type': 'text/html' });
      if (url.pathname === '/login') {
        res.end(html(LOGIN_FORM));
        return;
      }
      res.end(html(`<button type="button" id="go">Sign in</button>
        <script>
          document.getElementById('go').onclick = () => {
            history.pushState({}, '', '/login');
            document.body.innerHTML = ${JSON.stringify(LOGIN_FORM)};
          };
        </script>`));
    });
    try {
      const result = await signed(site.port, '/');
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      if (result.ok) {
        expect(result.metadata.loginPathSource).toBe('followed-link');
        expect(result.metadata.loginPath).toBe('/login');
      }
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
      expect(site.bodies.some(body => body.includes(`password=${encodeURIComponent(PASSWORD)}`))).toBe(true);
    } finally {
      await site.close();
    }
  }, 30_000);

  it('clicks a Sign in button that opens an in-page login modal', async () => {
    const site = await app(async (req, res, _hits, bodies) => {
      if (await acceptLogin(req, res, bodies)) return;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html(`<button type="button" id="go">Sign in</button>
        <div id="modal" hidden role="dialog">${LOGIN_FORM}</div>
        <script>
          document.getElementById('go').onclick = () => {
            document.getElementById('modal').hidden = false;
          };
        </script>`));
    });
    try {
      const result = await signed(site.port, '/');
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      if (result.ok) expect(result.metadata.loginPath).toBe('/');
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
    } finally {
      await site.close();
    }
  }, 30_000);

  it('completes a two-step email then password login and fails closed on magic-link only', async () => {
    const site = await app(async (req, res, _hits, bodies) => {
      if (await acceptLogin(req, res, bodies)) return;
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.writeHead(200, { 'content-type': 'text/html' });
      if (url.pathname === '/magic') {
        res.end(html(`<form id="step"><input id="email" name="email" type="email" autocomplete="username"><button type="button" id="go">Continue</button></form>
          <script>
            document.getElementById('go').onclick = () => {
              document.body.innerHTML = '<p>Check your email for a sign-in link</p>';
            };
          </script>`));
        return;
      }
      res.end(html(`<div id="one"><input id="email" name="email" type="email" autocomplete="username"><button type="button" id="go">Continue</button></div>
        <div id="two" hidden>
          <p id="who"></p>
          <form method="post" action="/session">
            <input type="hidden" name="email" id="kept">
            <input name="password" type="password">
            <button type="submit">Sign in</button>
          </form>
        </div>
        <script>
          document.getElementById('go').onclick = () => {
            const email = document.getElementById('email').value;
            document.getElementById('one').hidden = true;
            document.getElementById('two').hidden = false;
            document.getElementById('kept').value = email;
            document.getElementById('who').textContent = email;
          };
        </script>`));
    });
    try {
      const two = await signed(site.port, '/step');
      expect(two.ok, JSON.stringify(two.ok ? two.metadata : two.metadata)).toBe(true);
      expect(site.bodies.some(body => body.includes(`email=${encodeURIComponent(USER)}`) && body.includes(`password=${encodeURIComponent(PASSWORD)}`))).toBe(true);
      expect(JSON.stringify(two.metadata)).not.toContain(PASSWORD);

      site.bodies.length = 0;
      const magic = await signed(site.port, '/magic');
      expect(magic.ok).toBe(false);
      if (!magic.ok) {
        expect(magic.metadata.outcome).toBe('fields_not_found');
        expect(outcomeFromAuth(magic.metadata)?.outcome_reason).toBe('auth_fields_not_found');
        expect(magic.metadata.rejectReason).toBe('password_field_not_found');
      }
      expect(site.bodies.some(body => body.includes(PASSWORD))).toBe(false);
      expect(JSON.stringify(magic)).not.toContain(PASSWORD);
    } finally {
      await site.close();
    }
  }, 40_000);

  it('switches a signup tab to Sign in before filling credentials', async () => {
    const site = await app(async (req, res, _hits, bodies) => {
      if (await acceptLogin(req, res, bodies)) return;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html(`<div role="dialog">
        <h1 id="title">Create account</h1>
        <button type="button" id="signup" aria-selected="true">Sign up</button>
        <button type="button" id="signin">Sign in</button>
        <div id="panel">
          <form method="post" action="/register">
            <input name="email" type="email">
            <input name="password" type="password">
            <input name="confirm" type="password">
            <button type="submit">Create account</button>
          </form>
        </div>
      </div>
      <script>
        document.getElementById('signin').onclick = () => {
          document.getElementById('title').textContent = 'Sign in';
          document.getElementById('panel').innerHTML = ${JSON.stringify(LOGIN_FORM)};
        };
      </script>`));
    });
    try {
      const result = await signed(site.port, '/join');
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      expect(site.hits.some(hit => hit === 'POST /register')).toBe(false);
      expect(site.bodies.some(body => body.includes(`password=${encodeURIComponent(PASSWORD)}`))).toBe(true);
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
    } finally {
      await site.close();
    }
  }, 30_000);

  it('fills visible fields and ignores hidden honeypot inputs', async () => {
    const site = await app(async (req, res, _hits, bodies) => {
      if (await acceptLogin(req, res, bodies)) return;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html(`<form method="post" action="/session">
        <input name="email_hp" type="email" style="position:absolute;left:-9999px" value="">
        <input name="password_hp" type="password" aria-hidden="true" style="position:absolute;left:-9999px">
        <input id="email" name="email" type="email" autocomplete="username">
        <input name="password" type="password">
        <button type="submit">Sign in</button>
      </form>`));
    });
    try {
      const result = await signed(site.port, '/login');
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      const posted = site.bodies.join('\n');
      expect(posted).toContain(`email=${encodeURIComponent(USER)}`);
      expect(posted).toContain(`password=${encodeURIComponent(PASSWORD)}`);
      expect(posted).not.toContain(`email_hp=${encodeURIComponent(USER)}`);
      expect(posted).not.toContain(`password_hp=${encodeURIComponent(PASSWORD)}`);
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
    } finally {
      await site.close();
    }
  }, 30_000);

  it('falls back to /login when the landing page has no trigger, and fails closed when no login path exists', async () => {
    const site = await app(async (req, res, _hits, bodies) => {
      if (await acceptLogin(req, res, bodies)) return;
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/login') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html(LOGIN_FORM));
        return;
      }
      if (url.pathname === '/welcome') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html('<p>Welcome</p>'));
        return;
      }
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end(html('<p>Missing</p>'));
    });
    try {
      const found = await signed(site.port, '/welcome');
      expect(found.ok, JSON.stringify(found.ok ? found.metadata : found.metadata)).toBe(true);
      if (found.ok) {
        expect(found.metadata.loginPathSource).toBe('followed-link');
        expect(found.metadata.loginPath).toBe('/login');
      }

      const blank = await app(async (_req, res) => {
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end(html('<p>Missing</p>'));
      });
      try {
        const missing = await establishFormAuth({
          targetUrl: `http://127.0.0.1:${blank.port}/nowhere`,
          provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
          headless: true,
          postLoginUrl: '/account',
        });
        expect(missing.ok).toBe(false);
        if (!missing.ok) {
          expect(missing.metadata.outcome).toBe('fields_not_found');
          expect(outcomeFromAuth(missing.metadata)?.outcome_reason).toBe('auth_fields_not_found');
          expect(missing.metadata.rejectReason).toBe('password_field_not_found');
        }
        expect(JSON.stringify(missing)).not.toContain(PASSWORD);
      } finally {
        await blank.close();
      }
    } finally {
      await site.close();
    }
  }, 40_000);

  it('does not click Sign out, Sign up, or Continue with Google', async () => {
    const site = await app(async (req, res, hits, bodies) => {
      if (await acceptLogin(req, res, bodies)) return;
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/trap') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html('<p>trapped</p>'));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html(`<button type="button" onclick="location.href='/trap'">Sign out</button>
        <button type="button" onclick="location.href='/trap'">Sign up</button>
        <button type="button" onclick="location.href='/trap'">Continue with Google</button>
        <button type="button" id="go">Sign in</button>
        <script>
          document.getElementById('go').onclick = () => {
            history.pushState({}, '', '/login');
            document.body.innerHTML = ${JSON.stringify(LOGIN_FORM)};
          };
        </script>`));
    });
    try {
      const result = await signed(site.port, '/');
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      expect(site.hits.some(hit => hit.includes('/trap'))).toBe(false);
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);

      const onlyTraps = await app(async (req, res) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname === '/trap') {
          res.writeHead(200, { 'content-type': 'text/html' });
          res.end(html('<p>trapped</p>'));
          return;
        }
        res.writeHead(url.pathname === '/' ? 200 : 404, { 'content-type': 'text/html' });
        res.end(html(`<button type="button" onclick="location.href='/trap'">Sign out</button>
          <button type="button" onclick="location.href='/trap'">Sign up</button>
          <button type="button" onclick="location.href='/trap'">Continue with Google</button>`));
      });
      try {
        const refused = await signed(onlyTraps.port, '/');
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
          expect(['fields_not_found', 'mfa_required']).toContain(refused.metadata.outcome);
          expect(outcomeFromAuth(refused.metadata)?.outcome_reason).not.toBe('auth_rejected');
        }
        expect(onlyTraps.hits.some(hit => hit.includes('/trap'))).toBe(false);
        expect(JSON.stringify(refused)).not.toContain(PASSWORD);
      } finally {
        await onlyTraps.close();
      }
    } finally {
      await site.close();
    }
  }, 40_000);

  it('supports a role=button Sign in trigger', async () => {
    const site = await app(async (req, res, _hits, bodies) => {
      if (await acceptLogin(req, res, bodies)) return;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html(`<div role="button" tabindex="0" id="go">Sign in</div>
        <div id="modal" hidden>${LOGIN_FORM}</div>
        <script>
          document.getElementById('go').onclick = () => {
            document.getElementById('modal').hidden = false;
          };
        </script>`));
    });
    try {
      const result = await signed(site.port, '/');
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
    } finally {
      await site.close();
    }
  }, 30_000);
});
