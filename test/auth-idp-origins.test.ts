/**
 * Simplified auth guards: HTTPS auth API calls during login, same-site
 * redirects, and fail-closed checks for http and private addresses.
 */

import { describe, expect, it } from 'vitest';
import { setEgressLookupForTests, connectionAllowed } from '../src/auth/egress.js';
import {
  loginAuthApiAllowed,
  policyFrom,
  sameSiteUrl,
  sessionScopeAllowed,
} from '../src/auth/origins.js';
import { registrableDomain, sameRegistrableDomain } from '../src/auth/publicSuffix.js';
import { deriveRunOutcome, triage } from '../src/index.js';
import type { FlowResult, RunResult, StepResult } from '../src/types.js';

function policy(target: string) {
  const built = policyFrom(target);
  if (!built.ok) throw new Error(built.detail);
  return built.policy;
}

describe('login auth API destinations', () => {
  it('allows HTTPS cross-origin auth API calls and rejects plain http off loopback', () => {
    expect(loginAuthApiAllowed(new URL('https://xyz.supabase.co/auth/v1/token?grant_type=password'))).toBe(true);
    expect(loginAuthApiAllowed(new URL('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword'))).toBe(true);
    expect(loginAuthApiAllowed(new URL('https://auth.customer.test/login'))).toBe(true);
    expect(loginAuthApiAllowed(new URL('http://127.0.0.1:9/auth'))).toBe(true);
    expect(loginAuthApiAllowed(new URL('http://localhost:3000/auth'))).toBe(true);
    expect(loginAuthApiAllowed(new URL('http://xyz.supabase.co/auth/v1/token'))).toBe(false);
    expect(loginAuthApiAllowed(new URL('http://evil.example/steal'))).toBe(false);
  });

  it('blocks a public hostname that resolves to a private address', async () => {
    setEgressLookupForTests(async host => host === 'auth.internal.test' ? ['10.0.0.8'] : ['93.184.216.34']);
    try {
      const pin = { mode: 'hosted-public' as const, hosts: { 'app.example.test': ['93.184.216.34'] } };
      const scope = policy('https://app.example.test');
      await expect(connectionAllowed(new URL('https://auth.internal.test/login'), scope, pin, true, true)).resolves.toBe(false);
      await expect(connectionAllowed(new URL('https://xyz.supabase.co/auth/v1/token'), scope, pin, true, true)).resolves.toBe(true);
    } finally {
      setEgressLookupForTests(undefined);
    }
  });
});

describe('apex, www, and same-site subdomains', () => {
  it('keeps apex, www, and same-site subdomains in login and session scope', () => {
    const apex = policy('https://bananabeings.com');
    expect(sameSiteUrl(new URL('https://www.bananabeings.com/account'), apex)).toBe(true);
    expect(sessionScopeAllowed(new URL('https://www.bananabeings.com/account'), apex)).toBe(true);
    expect(sessionScopeAllowed(new URL('https://bananabeings.com/account'), apex)).toBe(true);
    expect(sessionScopeAllowed(new URL('https://api.bananabeings.com/v1'), apex)).toBe(true);
    expect(sessionScopeAllowed(new URL('https://auth.bananabeings.com/login'), apex)).toBe(true);
    expect(sessionScopeAllowed(new URL('https://evil.example/account'), apex)).toBe(false);
    expect(sessionScopeAllowed(new URL('http://www.bananabeings.com/account'), apex)).toBe(false);

    const landed = { ...apex, canonicalOrigin: 'https://www.bananabeings.com' };
    expect(sessionScopeAllowed(new URL('https://www.bananabeings.com/help'), landed)).toBe(true);
  });

  it('does not treat multi-tenant public suffixes as one site', () => {
    expect(sameRegistrableDomain('app.vercel.app', 'evil.vercel.app')).toBe(false);
    expect(registrableDomain('app.vercel.app')).toBe('app.vercel.app');
    expect(sessionScopeAllowed(new URL('https://evil.vercel.app/'), policy('https://app.vercel.app'))).toBe(false);
    expect(sessionScopeAllowed(new URL('https://evil.pages.dev/'), policy('https://site.pages.dev'))).toBe(false);
    expect(sessionScopeAllowed(new URL('https://evil.hostingersite.com/'), policy('https://app.hostingersite.com'))).toBe(false);
    expect(sessionScopeAllowed(new URL('https://b.co.uk/'), policy('https://a.co.uk'))).toBe(false);
  });
});

describe('false clean when no journey completes', () => {
  it('never reports clean when user journeys fail to load or stay inconclusive', () => {
    const blocked = journey('account', 'inconclusive', 'request_blocked', 'net::ERR_BLOCKED_BY_CLIENT');
    const check = journey('check-console', 'passed');
    const run = triage({
      ...emptyRun(),
      flows: [blocked, { ...blocked, flowId: 'orders', name: 'Orders' }, check],
    }, { pagesVisited: 3 });
    expect(run.outcome).not.toBe('clean');
    expect(run.outcome_detail?.toLowerCase()).not.toMatch(/worked smoothly/);
    expect(run.outcome_detail).toMatch(/our test couldn't complete/i);

    const derived = deriveRunOutcome({
      ...emptyRun(),
      flows: [
        { ...blocked, status: 'inconclusive', outcome_reason: 'request_blocked' },
        { ...check, status: 'passed' },
      ],
    }, { pagesVisited: 2 });
    expect(derived.outcome).not.toBe('clean');
    expect(derived.outcome_detail.toLowerCase()).not.toMatch(/worked smoothly/);
  });
});

function journey(
  flowId: string,
  status: FlowResult['status'],
  reason?: FlowResult['outcome_reason'],
  error?: string,
): FlowResult {
  const step: StepResult = {
    index: 1,
    action: 'Open the page',
    status: status === 'passed' ? 'passed' : 'skipped',
    observation: error || 'The page loaded.',
    error,
  };
  return {
    flowId,
    name: flowId,
    description: flowId,
    kind: 'happy_path',
    startUrl: 'https://www.bananabeings.com/account',
    status,
    steps: [step],
    durationMs: 10,
    bugIds: [],
    ...(reason ? { outcome_reason: reason } : {}),
  };
}

function emptyRun(): RunResult {
  return {
    startUrl: 'https://bananabeings.com',
    startedAt: '2026-10-30T00:00:00.000Z',
    finishedAt: '2026-10-30T00:00:01.000Z',
    flows: [],
    bugs: [],
    stats: {
      flowsTotal: 0, flowsPassed: 0, flowsFailed: 0, flowsBlocked: 0, flowsInconclusive: 0,
      stepsTotal: 0, stepsPassed: 0, stepsFailed: 0,
      bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
    },
  };
}
