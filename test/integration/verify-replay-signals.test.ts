/**
 * Verify must not call an unpatched bug fixed just because Playwright's
 * click resolved. Explore traces (no opening goto, indices starting at 1
 * or sparse) must still reach the recorded failing step.
 */

import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { LLM } from '../../src/llm/index.js';
import type { BugReport, RunResult, TraceStep } from '../../src/types.js';
import { verifyBugs } from '../../src/verify/index.js';
import { SEMANTIC_NO_LLM_DETAIL } from '../../src/verify/semantic.js';

type Mode = 'buggy' | 'fixed';

function shopPage(mode: Mode): string {
  const crash = mode === 'buggy'
    ? `throw new TypeError('Cannot read properties of undefined (reading "keys")');`
    : `document.getElementById('status').textContent = 'Keys loaded';`;
  const coupon = mode === 'buggy'
    ? `document.getElementById('total').textContent = 'Total NaN';`
    : `document.getElementById('total').textContent = 'Total $10';`;
  return `<!doctype html>
<html><head><title>Shop</title></head>
<body>
  <h1>Shop</h1>
  <button type="button" id="admin">Admin Keys</button>
  <button type="button" id="coupon">Apply coupon</button>
  <a id="missing" href="/missing">Broken link</a>
  <button type="button" id="save">Save note</button>
  <button type="button" id="help">Help</button>
  <button type="button" id="greet">Greet</button>
  <p id="status">Ready</p>
  <p id="total">Total $10</p>
  <p id="hello">Hello Ada</p>
  <script>
    document.getElementById('admin').onclick = () => { ${crash} };
    document.getElementById('coupon').onclick = () => { ${coupon} };
    document.getElementById('save').onclick = async () => {
      await fetch('/api/note', { method: 'POST' });
    };
    document.getElementById('greet').onclick = () => {
      document.getElementById('hello').textContent = ${mode === 'buggy' ? `'Hello stranger'` : `'Hello Ada'`};
    };
  </script>
</body></html>`;
}

describe('verify replay signals and Explore traces', () => {
  let server: Server;
  let mode: Mode = 'buggy';
  let baseUrl = '';
  const shots = mkdtempSync(join(tmpdir(), 'monkeytest-verify-signals-'));

  const llm: LLM = {
    providerLabel: 'stub',
    async generateJSON({ label, prompt }) {
      if (label !== 'verify.semantic') throw new Error(`unexpected LLM label ${label}`);
      const text = String(prompt);
      const visible = text.split('Visible page text after the step:')[1] || '';
      const stillBroken = /Total NaN|Hello stranger/.test(visible);
      return {
        stillBroken,
        detail: stillBroken
          ? 'The original displayed-value defect is still visible after replay.'
          : 'The original displayed-value defect did not recur.',
      };
    },
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url || '/';
      if (url.startsWith('/missing')) {
        res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><h1>Missing</h1></body></html>');
        return;
      }
      if (url.startsWith('/api/note')) {
        res.writeHead(mode === 'buggy' ? 500 : 204, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(mode === 'buggy' ? 'nope' : '');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(shopPage(mode));
    });
    await new Promise<void>((resolve, reject) => {
      server.listen(0, '127.0.0.1', () => resolve());
      server.once('error', reject);
    });
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  });

  it('reports an unpatched pageerror as still_broken, never fixed', async () => {
    mode = 'buggy';
    const run = plannedRun(baseUrl, pageErrorSteps(baseUrl), {
      errorSignal: 'page-error',
      title: 'Shop: Admin Keys',
      observed: 'Uncaught page error: Cannot read properties of undefined (reading "keys")',
    });
    const report = await verifyBugs(run, replayOpts(shots));
    expect(report.results[0].verdict).toBe('still_broken');
    expect(report.results[0].verdict).not.toBe('fixed');
    expect(report.exitCode).toBe(1);
  }, 60_000);

  it('reports an unpatched HTTP 404 as still_broken', async () => {
    mode = 'buggy';
    const run = plannedRun(baseUrl, http404Steps(baseUrl), {
      errorSignal: 'http-4xx',
      title: 'Shop: Broken link',
      observed: 'Document GET /missing returned HTTP 404.',
    });
    const report = await verifyBugs(run, replayOpts(shots));
    expect(report.results[0].verdict).toBe('still_broken');
    expect(report.exitCode).toBe(1);
  }, 60_000);

  it('reports an unpatched HTTP 500 as still_broken', async () => {
    mode = 'buggy';
    const run = plannedRun(baseUrl, http500Steps(baseUrl), {
      errorSignal: 'http-5xx',
      title: 'Shop: Save note',
      observed: 'POST /api/note returned HTTP 500.',
    });
    const report = await verifyBugs(run, replayOpts(shots));
    expect(report.results[0].verdict).toBe('still_broken');
    expect(report.exitCode).toBe(1);
  }, 60_000);

  it('reports an unpatched Total NaN bug as still_broken with an LLM, and blocked without one', async () => {
    mode = 'buggy';
    const run = exploreRun(baseUrl, nanSteps(), {
      errorSignal: 'numeric-corruption',
      title: 'Explore /: Apply coupon',
      observed: 'After the actions, the page showed Total NaN.',
    });

    const withLlm = await verifyBugs(run, { ...replayOpts(shots), llm });
    expect(withLlm.results[0].verdict).toBe('still_broken');
    expect(withLlm.results[0].detail.toLowerCase()).toContain('nan');

    const withoutLlm = await verifyBugs(run, replayOpts(shots));
    expect(withoutLlm.results[0].verdict).not.toBe('fixed');
    expect(['still_broken', 'blocked']).toContain(withoutLlm.results[0].verdict);

    const semantic = exploreRun(baseUrl, greetSteps(), {
      errorSignal: 'no-error',
      title: 'Explore /: Greet',
      observed: 'After clicking Greet, the page showed Hello stranger.',
    });
    const semanticWithLlm = await verifyBugs(semantic, { ...replayOpts(shots), llm });
    expect(semanticWithLlm.results[0].verdict).toBe('still_broken');
    const semanticWithoutLlm = await verifyBugs(semantic, replayOpts(shots));
    expect(semanticWithoutLlm.results[0].verdict).toBe('blocked');
    expect(semanticWithoutLlm.results[0].detail).toBe(SEMANTIC_NO_LLM_DETAIL);
  }, 60_000);

  it('reports a patched deterministic bug as fixed, and a patched semantic bug as fixed with an LLM', async () => {
    mode = 'fixed';
    const pageError = plannedRun(baseUrl, pageErrorSteps(baseUrl), {
      errorSignal: 'page-error',
      title: 'Shop: Admin Keys',
      observed: 'Uncaught page error: Cannot read properties of undefined (reading "keys")',
    });
    const fixedPageError = await verifyBugs(pageError, replayOpts(shots));
    expect(fixedPageError.results[0].verdict).toBe('fixed');
    expect(fixedPageError.exitCode).toBe(0);

    const nan = exploreRun(baseUrl, nanSteps(), {
      errorSignal: 'numeric-corruption',
      title: 'Explore /: Apply coupon',
      observed: 'After the actions, the page showed Total NaN.',
    });
    const fixedNan = await verifyBugs(nan, { ...replayOpts(shots), llm });
    expect(fixedNan.results[0].verdict).toBe('fixed');

    const greet = exploreRun(baseUrl, greetSteps(), {
      errorSignal: 'no-error',
      title: 'Explore /: Greet',
      observed: 'After clicking Greet, the page showed Hello stranger.',
    });
    const fixedGreet = await verifyBugs(greet, { ...replayOpts(shots), llm });
    expect(fixedGreet.results[0].verdict).toBe('fixed');
  }, 60_000);

  it('reports a skipped failing step as blocked, never fixed', async () => {
    mode = 'fixed';
    const steps: TraceStep[] = [
      gotoStep(baseUrl),
      {
        index: 1,
        action: 'Click "Missing control"',
        tool: 'click',
        status: 'skipped',
        observation: 'Recorded step was skipped.',
        locator: { strategy: 'text', target: 'Missing control', text: 'Missing control' },
      },
    ];
    const run = plannedRun(baseUrl, steps, {
      errorSignal: 'element-disabled',
      title: 'Shop: Missing control',
      observed: 'The control could not be used.',
    });
    const report = await verifyBugs(run, replayOpts(shots));
    expect(report.results[0].verdict).toBe('blocked');
    expect(report.results[0].verdict).not.toBe('fixed');
    expect(report.results[0].detail.toLowerCase()).toMatch(/skipped|failing step/);
  }, 60_000);

  it('replays an Explore trace with non-zero and sparse indices to the failing step', async () => {
    mode = 'buggy';
    const steps: TraceStep[] = [
      {
        index: 2,
        action: 'Click "Help"',
        tool: 'click',
        status: 'passed',
        observation: 'Clicked Help.',
        locator: { strategy: 'text', target: 'Help', text: 'Help' },
      },
      {
        index: 4,
        action: 'Click "Admin Keys"',
        tool: 'click',
        status: 'failed',
        error: 'pageerror',
        observation: 'Uncaught page error: Cannot read properties of undefined (reading "keys")',
        locator: { strategy: 'text', target: 'Admin Keys', text: 'Admin Keys' },
      },
    ];
    const run = exploreRun(baseUrl, steps, {
      errorSignal: 'page-error',
      title: 'Explore /: Admin Keys',
      observed: 'Uncaught page error: Cannot read properties of undefined (reading "keys")',
    });
    const report = await verifyBugs(run, replayOpts(shots));
    expect(report.results[0].detail).not.toMatch(/Replay ended before the failing step/);
    expect(report.results[0].verdict).toBe('still_broken');
    expect(report.exitCode).toBe(1);

    mode = 'fixed';
    const fixed = await verifyBugs(run, replayOpts(shots));
    expect(fixed.results[0].detail).not.toMatch(/Replay ended before the failing step/);
    expect(fixed.results[0].verdict).toBe('fixed');
  }, 60_000);
});

function replayOpts(shots: string) {
  return {
    screenshotsDir: shots,
    headless: true,
    recordVideo: false,
  };
}

function gotoStep(url: string): TraceStep {
  return {
    index: 0,
    action: `Open ${url}`,
    tool: 'goto',
    status: 'passed',
    observation: `Navigated to ${url}.`,
    locator: { strategy: 'css', target: url },
  };
}

function pageErrorSteps(url: string): TraceStep[] {
  return [
    gotoStep(url),
    {
      index: 1,
      action: 'Click "Admin Keys"',
      tool: 'click',
      status: 'failed',
      error: 'pageerror',
      observation: 'Clicked role:button:Admin Keys. Uncaught page error: Cannot read properties of undefined (reading "keys")',
      locator: { strategy: 'role', target: 'button:Admin Keys', role: 'button', name: 'Admin Keys', text: 'Admin Keys' },
    },
  ];
}

function http404Steps(url: string): TraceStep[] {
  return [
    gotoStep(url),
    {
      index: 1,
      action: 'Click "Broken link"',
      tool: 'click',
      status: 'failed',
      error: 'http-404',
      observation: `Document GET ${url}missing returned HTTP 404.`,
      locator: { strategy: 'text', target: 'Broken link', text: 'Broken link' },
    },
  ];
}

function http500Steps(url: string): TraceStep[] {
  return [
    gotoStep(url),
    {
      index: 1,
      action: 'Click "Save note"',
      tool: 'click',
      status: 'failed',
      error: 'http-500',
      observation: 'POST /api/note returned HTTP 500.',
      locator: { strategy: 'role', target: 'button:Save note', role: 'button', name: 'Save note', text: 'Save note' },
    },
  ];
}

function nanSteps(): TraceStep[] {
  return [
    {
      index: 1,
      action: 'Click "Apply coupon"',
      tool: 'click',
      status: 'failed',
      error: 'numeric-corruption',
      observation: 'After the actions, the page showed Total NaN.',
      locator: { strategy: 'text', target: 'Apply coupon', text: 'Apply coupon' },
    },
  ];
}

function greetSteps(): TraceStep[] {
  return [
    {
      index: 1,
      action: 'Click "Greet"',
      tool: 'click',
      status: 'failed',
      observation: 'After clicking Greet, the page showed Hello stranger.',
      locator: { strategy: 'text', target: 'Greet', text: 'Greet' },
    },
  ];
}

function plannedRun(
  startUrl: string,
  steps: TraceStep[],
  bug: { errorSignal: string; title: string; observed: string },
): RunResult {
  return makeRun(startUrl, 'shop', 'Shop', steps, bug);
}

function exploreRun(
  startUrl: string,
  steps: TraceStep[],
  bug: { errorSignal: string; title: string; observed: string },
): RunResult {
  return makeRun(startUrl, 'explore-home', 'Explore /', steps, bug);
}

function makeRun(
  startUrl: string,
  flowId: string,
  name: string,
  steps: TraceStep[],
  info: { errorSignal: string; title: string; observed: string },
): RunResult {
  const report: BugReport = {
    id: `bug-${flowId}`,
    fingerprint: 'abc123',
    fingerprintParts: {
      version: 2,
      category: info.errorSignal.startsWith('http') ? 'network' : 'assertion',
      location: startUrl,
      role: 'button',
      name: 'control',
      errorSignal: info.errorSignal,
    },
    trace: { version: 1, flowId, startUrl, steps },
    title: info.title,
    severity: 'major',
    affectedFlow: name,
    reproSteps: steps.map(step => step.action || step.tool),
    observed: info.observed,
    expected: 'The action completes without the original failure.',
    evidence: { screenshots: [], consoleErrors: [], networkFailures: [] },
    triageNotes: 'fixture',
  };
  return {
    startUrl,
    startedAt: '2026-12-27T00:00:00.000Z',
    finishedAt: '2026-12-27T00:00:01.000Z',
    flows: [{
      flowId,
      name,
      description: name,
      kind: flowId.startsWith('explore-') ? 'edge_case' : 'happy_path',
      startUrl,
      status: 'failed',
      steps: [],
      durationMs: 1,
      bugIds: [report.id],
      trace: { version: 1, flowId, name, startUrl, steps },
    }],
    bugs: [report],
    stats: {
      flowsTotal: 1,
      flowsPassed: 0,
      flowsFailed: 1,
      flowsBlocked: 0,
      stepsTotal: steps.length,
      stepsPassed: 0,
      stepsFailed: 1,
      bugsCritical: 0,
      bugsMajor: 1,
      bugsMinor: 0,
    },
  };
}
