/**
 * Flutter Web semantics activation for login discovery and crawl snapshots.
 * Fixture passwords stay in this file and must not appear in metadata.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { AUTH_PROVIDER_CONTRACT, createMemorySecretProvider, establishFormAuth } from '../src/index.js';
import { activateFlutterSemantics, CANVAS_LOGIN_DETAIL, pageLooksCanvasRendered } from '../src/browser/flutterSemantics.js';
import { observePage } from '../src/explorer/observe.js';
import { explore } from '../src/explorer/index.js';
import { outcomeFromAuth } from '../src/auth/report.js';
import type { LLM } from '../src/llm/index.js';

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

const FIELD_STYLE = 'display:block;width:240px;height:32px;margin:8px 0;';

function loginMarkup(): string {
  return `<form id="login" method="post" action="/session">
    <input id="email" name="email" type="email" autocomplete="username" aria-label="Email" style="${FIELD_STYLE}">
    <input id="password" name="password" type="password" aria-label="Password" style="${FIELD_STYLE}">
    <button type="submit" style="display:block;width:120px;height:32px;">Sign in</button>
  </form>`;
}

function flutterPage(opts: { shadow?: boolean; mountInputs?: boolean; alreadyActive?: boolean; canvasOnly?: boolean }): string {
  const mountInputs = opts.mountInputs !== false && !opts.canvasOnly;
  const mountScript = `
    function mountSemantics() {
      if (document.querySelector('flt-semantics-host')) return;
      const placeholder = findPlaceholder();
      if (placeholder) placeholder.remove();
      const host = document.createElement('flt-semantics-host');
      const tree = document.createElement('flt-semantics');
      tree.style.cssText = 'display:block;position:relative;';
      tree.innerHTML = ${JSON.stringify(mountInputs ? loginMarkup() : '<flt-semantics role="button" style="display:block;width:80px;height:24px;">Canvas</flt-semantics>')};
      host.appendChild(tree);
      document.body.appendChild(host);
    }
    function findPlaceholder() {
      const light = document.querySelector('flt-semantics-placeholder');
      if (light) return light;
      const pane = document.querySelector('flt-glass-pane');
      return pane && pane.shadowRoot ? pane.shadowRoot.querySelector('flt-semantics-placeholder') : null;
    }
    function arm(placeholder) {
      if (!placeholder) return;
      placeholder.addEventListener('click', mountSemantics);
      placeholder.addEventListener('pointerdown', mountSemantics);
    }
  `;

  if (opts.shadow) {
    return `<!doctype html>
<html><body>
  <flt-glass-pane id="pane"></flt-glass-pane>
  <script>
    ${mountScript}
    const pane = document.getElementById('pane');
    const shadow = pane.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<canvas width="800" height="600" style="width:800px;height:600px;"></canvas>'
      + '<flt-semantics-placeholder role="button" aria-label="Enable accessibility" style="position:absolute;width:1px;height:1px;opacity:0;"></flt-semantics-placeholder>';
    arm(shadow.querySelector('flt-semantics-placeholder'));
    ${opts.alreadyActive ? 'mountSemantics();' : ''}
  </script>
</body></html>`;
  }

  return `<!doctype html>
<html><body>
  <flutter-view>
    <flt-glass-pane>
      <canvas width="800" height="600" style="width:800px;height:600px;"></canvas>
    </flt-glass-pane>
    ${opts.alreadyActive || opts.canvasOnly ? '' : '<flt-semantics-placeholder role="button" aria-label="Enable accessibility" style="position:absolute;width:1px;height:1px;opacity:0;"></flt-semantics-placeholder>'}
  </flutter-view>
  <script>
    ${mountScript}
    arm(document.querySelector('flt-semantics-placeholder'));
    ${opts.alreadyActive ? 'mountSemantics();' : ''}
  </script>
</body></html>`;
}

function canvasOnlyPage(): string {
  return `<!doctype html>
<html><body>
  <canvas width="1000" height="700" style="width:1000px;height:700px;"></canvas>
</body></html>`;
}

function ordinaryPage(): string {
  return `<!doctype html>
<html><body>
  <form method="post" action="/session">
    <input name="email" type="email" autocomplete="username">
    <input name="password" type="password">
    <button type="submit">Sign in</button>
  </form>
</body></html>`;
}

async function withPage(html: string, run: (page: import('playwright').Page) => Promise<void>) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(html);
    await run(page);
  } finally {
    await browser.close().catch(() => {});
  }
}

const stubLlm: LLM = {
  providerLabel: 'openai:gpt-4o-mini',
  async generateJSON({ label }) {
    if (label === 'explorer.summarisePage') {
      return { summary: 'Flutter login.', authGated: true, interactive: [] };
    }
    if (label === 'explorer.summariseSite') {
      return { siteType: 'saas', summary: 'A Flutter Web app.', productName: 'Admin', publicJourneys: [], authSurfaces: [] };
    }
    throw new Error(`unexpected label ${label}`);
  },
};

describe('Flutter Web semantics activation', () => {
  it('is a fast no-op on an ordinary non-Flutter page', async () => {
    await withPage(ordinaryPage(), async page => {
      const started = Date.now();
      const result = await activateFlutterSemantics(page);
      expect(Date.now() - started).toBeLessThan(250);
      expect(result).toEqual({ flutter: false, activated: false, alreadyActive: false });
      expect(await page.locator('input[type="password"]').count()).toBe(1);
    });
  });

  it('activates a light-DOM placeholder and mounts login inputs', async () => {
    await withPage(flutterPage({}), async page => {
      expect(await page.locator('input[type="password"]').count()).toBe(0);
      const result = await activateFlutterSemantics(page);
      expect(result.flutter).toBe(true);
      expect(result.activated).toBe(true);
      expect(await page.locator('flt-semantics input[type="email"]').count()).toBe(1);
      expect(await page.locator('flt-semantics input[type="password"]').count()).toBe(1);
      const again = await activateFlutterSemantics(page);
      expect(again.alreadyActive).toBe(true);
      expect(await page.locator('flt-semantics-host').count()).toBe(1);
    });
  });

  it('activates a shadow-DOM placeholder inside flt-glass-pane', async () => {
    await withPage(flutterPage({ shadow: true }), async page => {
      expect(await page.locator('input[type="password"]').count()).toBe(0);
      const result = await activateFlutterSemantics(page);
      expect(result.flutter).toBe(true);
      expect(result.activated).toBe(true);
      expect(await page.locator('input[type="password"]').count()).toBe(1);
    });
  });

  it('returns immediately when Flutter semantics are already mounted', async () => {
    await withPage(flutterPage({ alreadyActive: true }), async page => {
      const started = Date.now();
      const result = await activateFlutterSemantics(page);
      expect(Date.now() - started).toBeLessThan(250);
      expect(result.alreadyActive).toBe(true);
      expect(await page.locator('flt-semantics-host').count()).toBe(1);
    });
  });
});

describe('Flutter login discovery and canvas diagnostics', () => {
  async function app(pageHtml: (path: string) => string | undefined) {
    const bodies: string[] = [];
    const server = await listen(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname === '/session') {
        const body = await readBody(req);
        bodies.push(body);
        const params = new URLSearchParams(body);
        res.writeHead(200, { 'content-type': 'text/html' });
        if (params.get('email') !== USER || params.get('password') !== PASSWORD) {
          res.end('<!doctype html><p role="alert">Invalid credentials</p>');
          return;
        }
        res.end('<!doctype html><script>localStorage.setItem("bb-session","fixture-session-value");location.replace("/account");</script>');
        return;
      }
      if (url.pathname === '/account') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><h1>Account</h1>');
        return;
      }
      const html = pageHtml(url.pathname);
      if (!html) {
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<!doctype html><p>Missing</p>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html);
    });
    return { ...server, bodies };
  }

  async function signed(port: number, path: string) {
    return establishFormAuth({
      targetUrl: `http://127.0.0.1:${port}${path}`,
      loginUrl: path,
      provider: createMemorySecretProvider({ username: USER, password: PASSWORD }),
      headless: true,
      postLoginUrl: '/account',
    });
  }

  it('signs in after light-DOM Flutter semantics mount login inputs', async () => {
    const site = await app(path => path === '/login' ? flutterPage({}) : undefined);
    try {
      const result = await signed(site.port, '/login');
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      expect(site.bodies.some(body => body.includes(`email=${encodeURIComponent(USER)}`) && body.includes(`password=${encodeURIComponent(PASSWORD)}`))).toBe(true);
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
      expect(AUTH_PROVIDER_CONTRACT).toBe('monkeytester.auth.provider.v1');
    } finally {
      await site.close();
    }
  }, 40_000);

  it('signs in after shadow-DOM Flutter semantics activation', async () => {
    const site = await app(path => path === '/login' ? flutterPage({ shadow: true }) : undefined);
    try {
      const result = await signed(site.port, '/login');
      expect(result.ok, JSON.stringify(result.ok ? result.metadata : result.metadata)).toBe(true);
      expect(site.bodies.some(body => body.includes(PASSWORD))).toBe(true);
    } finally {
      await site.close();
    }
  }, 40_000);

  it('fails closed with a canvas-rendered diagnostic when no HTML login inputs appear', async () => {
    const site = await app(path => {
      if (path === '/login') return flutterPage({ canvasOnly: true });
      if (path === '/canvas') return canvasOnlyPage();
      return undefined;
    });
    try {
      const flutter = await signed(site.port, '/login');
      expect(flutter.ok).toBe(false);
      if (!flutter.ok) {
        expect(flutter.metadata.outcome).toBe('fields_not_found');
        expect(flutter.metadata.status).toBe('fields_not_found');
        expect(outcomeFromAuth(flutter.metadata)?.outcome).toBe('could_not_test');
        expect(outcomeFromAuth(flutter.metadata)?.outcome_reason).toBe('auth_fields_not_found');
        expect(flutter.metadata.rejectReason).toBe('password_field_not_found');
        expect(flutter.metadata.detail).toBe(CANVAS_LOGIN_DETAIL);
        expect(flutter.metadata.detail).toMatch(/canvas-rendered/i);
        expect(flutter.metadata.detail).toMatch(/Flutter Web|CanvasKit/);
      }
      expect(site.bodies.some(body => body.includes(PASSWORD))).toBe(false);

      const canvas = await signed(site.port, '/canvas');
      expect(canvas.ok).toBe(false);
      if (!canvas.ok) {
        expect(canvas.metadata.outcome).toBe('fields_not_found');
        expect(outcomeFromAuth(canvas.metadata)?.outcome_reason).toBe('auth_fields_not_found');
        expect(canvas.metadata.detail).toMatch(/canvas-rendered/i);
      }
    } finally {
      await site.close();
    }
  }, 60_000);
});

describe('Flutter exploration and crawl snapshots', () => {
  it('observePage picks up Flutter semantics buttons and inputs after activation', async () => {
    await withPage(flutterPage({}), async page => {
      expect(await page.locator('input').count()).toBe(0);
      const state = await observePage(page);
      expect(state.inputs.some(input => input.type === 'email' || /email/i.test(input.label || ''))).toBe(true);
      expect(state.inputs.some(input => input.type === 'password')).toBe(true);
      expect(state.controls.some(control => /sign in/i.test(control.label))).toBe(true);
    });
  });

  it('crawl snapshot records Flutter semantics controls after activation', async () => {
    const server = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(flutterPage({}));
    });
    try {
      const siteMap = await explore(`http://127.0.0.1:${server.port}/login`, stubLlm, { maxPages: 1, headless: true });
      expect(siteMap.pages.length).toBe(1);
      const crawled = siteMap.pages[0]!;
      const labels = [
        ...(crawled.controls || []).map(control => control.label),
        ...(crawled.forms || []).flatMap(form => form.fields),
        ...(crawled.inputs || []).map(input => `${input.type || ''} ${input.label || ''} ${input.name || ''}`),
      ].join(' ');
      expect(labels).toMatch(/sign in/i);
      expect((crawled.inputs || []).some(input => (input.type || '') === 'password' || /password/i.test(input.label || ''))).toBe(true);
    } finally {
      await server.close();
    }
  }, 40_000);

  it('detects a dominant canvas with no HTML form inputs', async () => {
    await withPage(canvasOnlyPage(), async page => {
      expect(await pageLooksCanvasRendered(page)).toBe(true);
    });
    await withPage(ordinaryPage(), async page => {
      expect(await pageLooksCanvasRendered(page)).toBe(false);
    });
  });
});
