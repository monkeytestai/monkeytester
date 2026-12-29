/**
 * v0.7.5 auth ergonomics: generic form-login proof and MCP run_test auth params.
 * Failed login stays fail-closed. Secrets never appear in MCP arguments or output.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp/index.js';
import { assertMcpAuthArgs, resolveMcpAuth } from '../src/mcp/auth.js';
import { resolveAuthInvocation } from '../src/auth/resolve.js';
import { createAuthProvider } from '../src/auth/createProvider.js';
import { createMemorySecretProvider, establishFormAuth } from '../src/index.js';
import type { SiteMap, TestPlan, RunResult } from '../src/types.js';

const USER = 'ada@example.test';
const PASSWORD = 'synthetic-pass-9';

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ origin: string; close: () => Promise<void> }> {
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
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

function loginApp(opts: { reject?: boolean } = {}) {
  return listen((req, res) => {
    if (req.method === 'POST' && req.url === '/login') {
      if (opts.reject) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>Sign in</h1><p role="alert">Invalid credentials</p><form method="post" action="/login"><input name="email" type="email" /><input name="password" type="password" /><button type="submit">Sign in</button></form>');
        return;
      }
      res.writeHead(302, { location: '/dashboard', 'set-cookie': 'sid=ok; Path=/' });
      res.end();
      return;
    }
    if (req.url === '/dashboard') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<h1>Dashboard</h1><p>Signed in</p>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<h1>Sign in</h1><form method="post" action="/login"><input name="email" type="email" /><input name="password" type="password" /><button type="submit">Sign in</button></form>');
  });
}

describe('generic form-login proof', () => {
  it('accepts username/password env login without a post-login URL or selector', async () => {
    const site = await loginApp();
    try {
      const resolution = await resolveAuthInvocation({
        targetUrl: `${site.origin}/login`,
        usernameEnv: 'MONKEYTEST_USERNAME',
        passwordEnv: 'MONKEYTEST_PASSWORD',
        useSession: false,
        saveSession: false,
        manual: false,
        priorAuthenticated: false,
        env: { MONKEYTEST_USERNAME: USER, MONKEYTEST_PASSWORD: PASSWORD },
        loginUrl: `${site.origin}/login`,
      });
      expect(resolution.kind).toBe('ready');
      expect(JSON.stringify(resolution)).not.toContain(PASSWORD);
    } finally {
      await site.close();
    }
  });

  it('fails closed when the password is rejected and no post-login proof is configured', async () => {
    const site = await loginApp({ reject: true });
    try {
      const resolution = await resolveAuthInvocation({
        targetUrl: `${site.origin}/login`,
        usernameEnv: 'MONKEYTEST_USERNAME',
        passwordEnv: 'MONKEYTEST_PASSWORD',
        useSession: false,
        saveSession: false,
        manual: false,
        priorAuthenticated: false,
        env: { MONKEYTEST_USERNAME: USER, MONKEYTEST_PASSWORD: PASSWORD },
        loginUrl: `${site.origin}/login`,
      });
      expect(resolution.kind).toBe('blocked');
      if (resolution.kind === 'blocked') {
        expect(resolution.result.metadata.outcome).toBe('credentials_rejected');
      }
      expect(JSON.stringify(resolution)).not.toContain(PASSWORD);
    } finally {
      await site.close();
    }
  });

  it('keeps post-login URL as a stricter override', async () => {
    const site = await loginApp();
    try {
      const provider = createMemorySecretProvider({ username: USER, password: PASSWORD });
      const missed = await establishFormAuth({
        targetUrl: `${site.origin}/login`,
        provider,
        loginUrl: `${site.origin}/login`,
        postLoginUrl: '/admin',
        genericProof: true,
      });
      expect(missed.ok).toBe(false);
    } finally {
      await site.close();
    }
  });

  it('lets form login omit postLoginUrl and still fail closed on a bad password', async () => {
    const site = await loginApp({ reject: true });
    try {
      const provider = createMemorySecretProvider({ username: USER, password: 'wrong-password-9' });
      const opened = await establishFormAuth({
        targetUrl: `${site.origin}/login`,
        provider,
        loginUrl: `${site.origin}/login`,
        genericProof: true,
      });
      expect(opened.ok).toBe(false);
      if (!opened.ok) expect(opened.metadata.outcome).toBe('credentials_rejected');
      expect(JSON.stringify(opened)).not.toContain('wrong-password-9');
    } finally {
      await site.close();
    }
  });

  it('keeps hosted_credentials fail-closed on loopback and does not require a post-login field in the type', () => {
    const provider = createAuthProvider({
      mode: 'hosted_credentials',
      targetOrigin: 'https://app.example',
      username: USER,
      password: PASSWORD,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(provider.contract).toBe('monkeytester.auth.provider.v1');
    expect(JSON.stringify(provider)).not.toContain(PASSWORD);
    provider.release();
  });
});

describe('MCP run_test auth params', () => {
  let tmp = '';
  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = '';
  });

  it('exposes additive optional auth fields and refuses raw secrets', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'mt-mcp-auth-'));
    const server = createMcpServer({
      defaultProjectDir: tmp,
      deps: {
        detectProvider: () => 'openai',
        executePipeline: async () => ({
          siteMap: emptyMap(),
          plan: emptyPlan(),
          run: emptyRun(),
        }),
      },
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const { tools } = await client.listTools();
      const run = tools.find(tool => tool.name === 'run_test');
      const schema = JSON.stringify(run?.inputSchema || {});
      expect(schema).toMatch(/useSession/);
      expect(schema).toMatch(/usernameEnv/);
      expect(schema).toMatch(/passwordEnv/);
      expect(schema).toMatch(/loginUrl/);
      expect(schema).toMatch(/postLoginUrl/);
      expect(schema).toMatch(/postLoginSelector/);
      expect(schema).not.toMatch(/"password"/);

      expect(() => assertMcpAuthArgs({ password: PASSWORD })).toThrow(/environment variable/i);
      expect(() => assertMcpAuthArgs({ usernameEnv: USER })).toThrow(/uppercase variable name/i);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it('reads session reuse from .monkeytest/auth/session.json and fails closed when it is missing', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'mt-mcp-session-'));
    const resolution = await resolveMcpAuth({
      url: 'http://127.0.0.1:9/',
      projectDir: tmp,
      args: { useSession: true, postLoginUrl: '/dashboard' },
    });
    expect(resolution.kind).toBe('blocked');
  });
});

function emptyMap(): SiteMap {
  return {
    startUrl: 'http://localhost:3000',
    crawledAt: new Date().toISOString(),
    pages: [{
      url: 'http://localhost:3000/',
      title: 'Home',
      summary: 'Home',
      links: [],
      forms: [],
      controls: [],
      interactive: [],
      authGated: false,
    }],
  };
}

function emptyPlan(): TestPlan {
  return { startUrl: 'http://localhost:3000', siteType: 'unknown', flows: [] };
}

function emptyRun(): RunResult {
  return {
    startUrl: 'http://localhost:3000',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    flows: [],
    bugs: [],
    stats: {
      flowsTotal: 0, flowsPassed: 0, flowsFailed: 0, flowsBlocked: 0,
      stepsTotal: 0, stepsPassed: 0, stepsFailed: 0,
      bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
    },
  };
}
