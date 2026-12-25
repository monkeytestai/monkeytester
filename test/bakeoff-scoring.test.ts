import { describe, expect, it } from 'vitest';
import {
  aggregateTrials,
  classifyTrialValidity,
  formatPrecision,
  parseManifest,
  passAtK,
  renderLeaderboardHtml,
  renderLeaderboardMarkdown,
  scoreTrial,
  type GroundTruthManifest,
  type ReportedBugLike,
} from '../scripts/bakeoff-score.js';
import { DEFAULT_PLANNER_TIMEOUT_MS, parsePlannerTimeoutMs } from '../scripts/bakeoff.js';

const manifest: GroundTruthManifest = parseManifest({
  schema: 1,
  app: 'bench-app-v0',
  version: '0.1.0',
  fpGateMax: 0.10,
  bugs: [
    {
      id: 'BUG-01',
      module: 'auth',
      title: 'Login returns 500',
      severity: 'critical',
      route: '/login',
      kind: 'http_5xx',
      match: {
        urlContains: ['/login'],
        textAny: ['500', 'login'],
        statusCodes: [500],
        consoleAny: ['TypeError'],
        categories: ['http', 'functional'],
      },
    },
    {
      id: 'BUG-02',
      module: 'cart',
      title: 'Cart total is wrong',
      severity: 'major',
      route: '/cart',
      kind: 'functional',
      match: {
        urlContains: ['/cart'],
        textAny: ['total'],
        categories: ['functional'],
      },
    },
  ],
  controls: [
    { id: 'CTRL-01', module: 'auth', title: 'Profile loads', route: '/profile' },
  ],
});

function loginBug(overrides: Partial<ReportedBugLike> = {}): ReportedBugLike {
  return {
    title: 'Login failed with 500',
    observed: 'POST /login returned 500 Internal Server Error',
    page_url: 'http://127.0.0.1:3100/login',
    fingerprintParts: { category: 'network' },
    evidence: {
      screenshots: ['login.png'],
      consoleErrors: [{ message: 'TypeError: cannot read password' }],
      networkFailures: [{ url: 'http://127.0.0.1:3100/login', status: 500 }],
    },
    ...overrides,
  };
}

function cartBug(): ReportedBugLike {
  return {
    title: 'Cart total stayed at zero',
    observed: 'The cart total did not update after add to cart',
    page_url: 'http://127.0.0.1:3100/cart',
    fingerprintParts: { category: 'assertion' },
    evidence: { screenshots: [], consoleErrors: [], networkFailures: [] },
  };
}

describe('manifest matching', () => {
  it('matches a reported login 500 against BUG-01 and ignores case', () => {
    const scored = scoreTrial({
      reported: [loginBug({ title: 'LOGIN FAILED WITH 500' })],
      manifest,
      costUsd: 0.12,
      wallClockSec: 9,
    });
    expect(scored.matchedBugIds).toEqual(['BUG-01']);
    expect(scored.recall).toBe(0.5);
    expect(scored.falsePositives).toBe(0);
  });

  it('picks the best match when two rules could apply', () => {
    const scored = scoreTrial({
      reported: [loginBug()],
      manifest: {
        ...manifest,
        bugs: [
          {
            ...manifest.bugs[1],
            id: 'BUG-LOOSE',
            match: { textAny: ['login'] },
          },
          manifest.bugs[0],
        ],
      },
      costUsd: 0.1,
      wallClockSec: 1,
    });
    expect(scored.matches[0]?.groundTruthId).toBe('BUG-01');
  });

  it('counts a duplicate report of the same ground-truth bug as a true positive, not a false positive', () => {
    const scored = scoreTrial({
      reported: [loginBug(), loginBug({ title: 'Login 500 again' })],
      manifest,
      costUsd: 0.2,
      wallClockSec: 4,
    });
    expect(scored.uniqueMatchedBugs).toBe(1);
    expect(scored.truePositives).toBe(2);
    expect(scored.falsePositives).toBe(0);
    expect(scored.recall).toBe(0.5);
    expect(scored.precision).toBe(1);
  });
});

describe('recall, false positives, precision, and the 10% gate', () => {
  it('computes recall, FP rate, and precision from unique matches and unmatched reports', () => {
    const scored = scoreTrial({
      reported: [
        loginBug(),
        cartBug(),
        {
          title: 'Profile heading missing',
          observed: 'No h1 on profile',
          page_url: 'http://127.0.0.1:3100/profile',
          evidence: { screenshots: [], consoleErrors: [], networkFailures: [] },
        },
      ],
      manifest,
      costUsd: 0.3,
      wallClockSec: 12,
    });
    expect(scored.recall).toBe(1);
    expect(scored.falsePositives).toBe(1);
    expect(scored.falsePositiveRate).toBeCloseTo(1 / 3);
    expect(scored.precision).toBeCloseTo(2 / 3);
    expect(scored.fpGatePassed).toBe(false);
    expect(scored.costPerRealBugUsd).toBeCloseTo(0.15);
    expect(scored.controlViolations).toEqual([
      { controlId: 'CTRL-01', route: '/profile', title: 'Profile heading missing' },
    ]);
  });

  it('treats a zero-report trial as FP rate 0, precision n/a, and a passing gate', () => {
    const scored = scoreTrial({
      reported: [],
      manifest,
      costUsd: 0.05,
      wallClockSec: 3,
    });
    expect(scored.recall).toBe(0);
    expect(scored.falsePositiveRate).toBe(0);
    expect(scored.precision).toBeNull();
    expect(formatPrecision(scored.precision)).toBe('n/a');
    expect(scored.fpGatePassed).toBe(true);
    expect(scored.costPerRealBugUsd).toBeNull();
  });

  it('fails the gate when the false-positive rate is 10% or higher', () => {
    const clean = scoreTrial({ reported: [loginBug()], manifest, costUsd: 0.1, wallClockSec: 1 });
    expect(clean.falsePositiveRate).toBe(0);
    expect(clean.fpGatePassed).toBe(true);

    const tenPercent = scoreTrial({
      reported: [
        loginBug(),
        loginBug({ title: 'dup' }),
        loginBug({ title: 'dup2' }),
        loginBug({ title: 'dup3' }),
        loginBug({ title: 'dup4' }),
        loginBug({ title: 'dup5' }),
        loginBug({ title: 'dup6' }),
        loginBug({ title: 'dup7' }),
        loginBug({ title: 'dup8' }),
        { title: 'noise', observed: 'unrelated', page_url: 'http://127.0.0.1:3100/other', evidence: { screenshots: [], consoleErrors: [], networkFailures: [] } },
      ],
      manifest,
      costUsd: 0.1,
      wallClockSec: 1,
    });
    expect(tenPercent.falsePositiveRate).toBeCloseTo(0.10);
    expect(tenPercent.fpGatePassed).toBe(false);
  });
});

describe('variance across trials', () => {
  it('reports mean and sample stddev for recall, FP rate, cost, and wall clock', () => {
    const first = scoreTrial({
      reported: [loginBug()],
      manifest,
      costUsd: 0.10,
      wallClockSec: 10,
    });
    const second = scoreTrial({
      reported: [loginBug(), cartBug()],
      manifest,
      costUsd: 0.30,
      wallClockSec: 20,
    });
    const aggregate = aggregateTrials('gpt-4o-mini', 'basic', [first, second]);
    expect(aggregate.trials).toBe(2);
    expect(aggregate.recall.mean).toBeCloseTo(0.75);
    expect(aggregate.recall.stddev).toBeCloseTo(Math.SQRT1_2 * 0.5);
    expect(aggregate.falsePositiveRate.mean).toBe(0);
    expect(aggregate.costPerRunUsd?.mean).toBeCloseTo(0.20);
    expect(aggregate.wallClockSec.mean).toBe(15);
    expect(aggregate.wallClockSec.stddev).toBeCloseTo(Math.SQRT2 * 5);
    expect(aggregate.fpGatePassed).toBe(true);
  });
});

describe('leaderboard tables', () => {
  it('renders markdown and html with n/a for missing cost-per-bug', () => {
    const empty = scoreTrial({
      reported: [],
      manifest,
      costUsd: 0.04,
      wallClockSec: 8,
    });
    const aggregate = aggregateTrials('claude-haiku-4-5', 'standard', [empty]);
    const markdown = renderLeaderboardMarkdown([aggregate]);
    const html = renderLeaderboardHtml([aggregate]);
    expect(markdown).toContain('| model | depth | valid runs | recall | pass@k | fp rate | fp gate | precision | usd/run | usd/bug | wall s | controls |');
    expect(markdown).toContain('claude-haiku-4-5');
    expect(markdown).toContain('standard');
    expect(markdown).toContain('n/a');
    expect(html).toContain('<table>');
    expect(html).toContain('claude-haiku-4-5');
    expect(html).toContain('n/a');
    expect(html).not.toContain('<script>');
  });
});

describe('invalid trial gating', () => {
  it('marks planner fallback, planner timeout, and API errors invalid', () => {
    expect(classifyTrialValidity({ plannerFallback: true })).toEqual({
      valid: false,
      invalidReason: 'planner_fallback',
    });
    expect(classifyTrialValidity({
      plannerFallback: true,
      plannerFallbackReason: 'Planner exceeded its 45000ms budget.',
    }).invalidReason).toBe('planner_timeout');
    expect(classifyTrialValidity({ error: 'chat.completions failed: 401 expired key' }).invalidReason).toBe('api_error');
    expect(classifyTrialValidity({ error: '403 banned model' }).invalidReason).toBe('api_error');
    expect(classifyTrialValidity({}).valid).toBe(true);
  });

  it('excludes invalid trials from mean/stddev and shows INVALID on the leaderboard', () => {
    const valid = scoreTrial({
      reported: [loginBug(), cartBug()],
      manifest,
      costUsd: 0.2,
      wallClockSec: 10,
    });
    const invalid = scoreTrial({
      reported: [loginBug()],
      manifest,
      costUsd: 0.2,
      wallClockSec: 40,
      plannerFallback: true,
      plannerFallbackReason: 'Planner exceeded its 120000ms budget.',
    });
    expect(invalid.valid).toBe(false);
    const aggregate = aggregateTrials('openai/gpt-5-mini', 'basic', [valid, invalid], manifest.bugs.length);
    expect(aggregate.validRuns).toBe(1);
    expect(aggregate.totalRuns).toBe(2);
    expect(aggregate.recall.mean).toBe(1);
    expect(aggregate.recall.stddev).toBe(0);
    expect(passAtK([valid, invalid], manifest.bugs.length)).toBe(1);

    const allInvalid = aggregateTrials('x-ai/grok-4.7', 'basic', [invalid], manifest.bugs.length);
    const markdown = renderLeaderboardMarkdown([aggregate, allInvalid]);
    const html = renderLeaderboardHtml([allInvalid]);
    expect(markdown).toContain('1/2');
    expect(markdown).toContain('INVALID (planner_timeout)');
    expect(html).toContain('INVALID (planner_timeout)');
  });
});

describe('planner timeout flag', () => {
  it('defaults bake-off planner timeout to 120000ms and rejects bad values', () => {
    expect(DEFAULT_PLANNER_TIMEOUT_MS).toBe(120_000);
    expect(parsePlannerTimeoutMs(undefined)).toBe(120_000);
    expect(parsePlannerTimeoutMs('90000')).toBe(90_000);
    expect(() => parsePlannerTimeoutMs('0')).toThrow(/positive integer/);
  });
});
