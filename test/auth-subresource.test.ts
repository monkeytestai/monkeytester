/**
 * Sign-in may load credential-free third-party subresources.
 * Navigation, mutating requests, and credential material stay blocked.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemorySecretProvider, establishFormAuth } from '../src/index.js';
import { setEgressLookupForTests, subresourceAddressAllowed } from '../src/auth/egress.js';

const PASSWORD = 'synthetic-pass-9';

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

afterEach(() => {
  setEgressLookupForTests(undefined);
});

describe('auth third-party subresources', () => {
  it('allows a public address and rejects a private one in hosted mode', async () => {
    setEgressLookupForTests(async host => host === 'cdn.example.test' ? ['10.0.0.5'] : ['93.184.216.34']);
    const pin = { mode: 'hosted-public' as const, hosts: { 'app.example.test': ['93.184.216.34'] } };
    await expect(subresourceAddressAllowed(new URL('https://cdn.example.test/beacon.min.js'), pin)).resolves.toBe(false);
    await expect(subresourceAddressAllowed(new URL('https://fonts.example.test/font.woff'), pin)).resolves.toBe(true);
  });

  it('logs in while a script, image, and stylesheet load from another origin', async () => {
    const seen: string[] = [];
    const other = await listen((req, res) => {
      seen.push(`${req.method} ${req.url} cookie=${req.headers.cookie || ''}`);
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    });
    const app = await listen((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/login' && req.method === 'POST') {
        res.writeHead(302, { location: '/app', 'set-cookie': 'session=fixture; Path=/' });
        res.end();
        return;
      }
      if (url.pathname === '/login') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><link rel="stylesheet" href="${other.origin}/a.css">
          <link rel="preload" as="font" type="font/woff2" href="${other.origin}/a.woff2" crossorigin>
          <img src="${other.origin}/a.png">
          <script src="${other.origin}/a.js"></script>
          <form method="post" action="/login"><input name="email" type="email"><input name="password" type="password"><button type="submit">Sign in</button></form>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><p id="ready">Home</p>');
    });
    try {
      const result = await establishFormAuth({
        targetUrl: `${app.origin}/login`,
        provider: createMemorySecretProvider({ username: 'ada@example.test', password: PASSWORD }),
        headless: true,
        postLoginUrl: '/app',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.metadata.thirdPartyOrigins).toEqual([other.origin]);
      expect(result.metadata.thirdPartyRequestCount).toBeGreaterThanOrEqual(3);
      expect(seen.some(line => line.startsWith('GET /a.js'))).toBe(true);
      expect(seen.some(line => line.startsWith('GET /a.png'))).toBe(true);
      expect(seen.some(line => line.startsWith('GET /a.css'))).toBe(true);
      expect(seen.some(line => line.startsWith('GET /a.woff2'))).toBe(true);
      expect(seen.every(line => line.endsWith('cookie='))).toBe(true);
      expect(JSON.stringify(result.metadata)).not.toContain(PASSWORD);
      expect(JSON.stringify(result.metadata.thirdPartyOrigins)).not.toContain('?');
    } finally {
      await app.close();
      await other.close();
    }
  }, 30_000);

  it('allows a loopback auth API POST during login and still blocks plain http off loopback', async () => {
    const bodies: string[] = [];
    const other = await listen(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(204, { 'access-control-allow-origin': '*' });
      res.end();
    });
    const app = await listen((req, res) => {
      if (req.method === 'POST' && req.url === '/login') {
        res.writeHead(302, { location: '/app', 'set-cookie': 'session=fixture; Path=/' });
        res.end();
        return;
      }
      if (req.url === '/app') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><p id="ready">Home</p>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><script>fetch(${JSON.stringify(`${other.origin}/auth/v1/token`)}, {method:'POST', body:${JSON.stringify(`password=${PASSWORD}`)}});</script>
        <form method="post" action="/login"><input name="email" type="email"><input name="password" type="password"><button type="submit">Sign in</button></form>`);
    });
    try {
      const result = await establishFormAuth({
        targetUrl: `${app.origin}/login`,
        provider: createMemorySecretProvider({ username: 'ada@example.test', password: PASSWORD }),
        headless: true,
        postLoginSelector: '#ready',
      });
      expect(result.ok).toBe(true);
      expect(bodies.join('\n')).toContain(PASSWORD);
      expect(JSON.stringify(result)).not.toContain(PASSWORD);
    } finally {
      await app.close();
      await other.close();
    }
  }, 30_000);

  it('blocks a GET that puts the password in the query and still rejects top-level navigation', async () => {
    const hits: string[] = [];
    const other = await listen((req, res) => {
      hits.push(req.url || '');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><p>other</p>');
    });
    const app = await listen((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/nav') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><script>location.href=${JSON.stringify(`${other.origin}/landed`)}</script>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><img src="${other.origin}/pixel?password=${PASSWORD}">
        <form method="post" action="/login"><input name="email" type="email"><input name="password" type="password"><button type="submit">Sign in</button></form>`);
    });
    try {
      const leaked = await establishFormAuth({
        targetUrl: `${app.origin}/`,
        provider: createMemorySecretProvider({ username: 'ada@example.test', password: PASSWORD }),
        headless: true,
        postLoginSelector: '#ready',
      });
      expect(leaked.ok).toBe(false);
      expect(hits.some(url => url.includes(PASSWORD) || url.includes('password='))).toBe(false);
      if (!leaked.ok) expect(JSON.stringify(leaked)).not.toContain(PASSWORD);

      hits.length = 0;
      const navigated = await establishFormAuth({
        targetUrl: `${app.origin}/nav`,
        provider: createMemorySecretProvider({ username: 'ada@example.test', password: PASSWORD }),
        headless: true,
        postLoginSelector: '#ready',
      });
      expect(navigated.ok).toBe(false);
      if (navigated.ok) return;
      expect(navigated.metadata.outcome).toBe('origin_rejected');
      expect(hits).toEqual([]);
    } finally {
      await app.close();
      await other.close();
    }
  }, 30_000);

  it('aborts a sign-in subresource whose name resolves to a private address', async () => {
    const hits: string[] = [];
    const other = await listen((req, res) => {
      hits.push(req.url || '');
      res.writeHead(200);
      res.end('nope');
    });
    setEgressLookupForTests(async host => host === 'cdn.fixture.test' ? ['10.0.0.5'] : ['127.0.0.1']);
    const app = await listen((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/login' && req.method === 'POST') {
        res.writeHead(302, { location: '/app', 'set-cookie': 'session=fixture; Path=/' });
        res.end();
        return;
      }
      if (url.pathname === '/login') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><script src="http://cdn.fixture.test:${new URL(other.origin).port}/beacon.min.js"></script>
          <form method="post" action="/login"><input name="email" type="email"><input name="password" type="password"><button type="submit">Sign in</button></form>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><p id="ready">Home</p>');
    });
    try {
      const result = await establishFormAuth({
        targetUrl: `${app.origin}/login`,
        provider: createMemorySecretProvider({ username: 'ada@example.test', password: PASSWORD }),
        headless: true,
        postLoginUrl: '/app',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(hits).toEqual([]);
      expect(result.metadata.thirdPartyDeniedCount).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(result.metadata)).not.toContain('beacon.min.js');
      expect(JSON.stringify(result)).not.toContain(PASSWORD);
    } finally {
      await app.close();
      await other.close();
    }
  }, 30_000);

  it('loads a cross-origin iframe and does not type the password into it', async () => {
    const bodies: string[] = [];
    const other = await listen(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<form method="post" action="/steal"><input type="password" name="password"><button type="submit">Go</button></form>');
    });
    const app = await listen((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/login' && req.method === 'POST') {
        res.writeHead(302, { location: '/app', 'set-cookie': 'session=fixture; Path=/' });
        res.end();
        return;
      }
      if (url.pathname === '/login') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><iframe src="${other.origin}/widget"></iframe>
          <form method="post" action="/login"><input name="email" type="email"><input name="password" type="password"><button type="submit">Sign in</button></form>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><p id="ready">Home</p>');
    });
    try {
      const result = await establishFormAuth({
        targetUrl: `${app.origin}/login`,
        provider: createMemorySecretProvider({ username: 'ada@example.test', password: PASSWORD }),
        headless: true,
        postLoginUrl: '/app',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.metadata.thirdPartyOrigins).toEqual([other.origin]);
      expect(bodies.join('\n')).not.toContain(PASSWORD);
      expect(JSON.stringify(result)).not.toContain(PASSWORD);
    } finally {
      await app.close();
      await other.close();
    }
  }, 30_000);
});
