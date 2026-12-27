/**
 * Exploratory traces must store fill values so verify can replay them.
 * A missing value is blocked, never a silent empty fill that looks fixed.
 * Password-field values are not written onto the trace.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import type { LLM } from '../../src/llm/index.js';
import { runExploratoryPhase } from '../../src/runner/exploratory.js';
import { replayTraces } from '../../src/runner/replay.js';
import type { BugReport, FlowTrace, RunResult, SiteMap, TraceStep } from '../../src/types.js';
import { verifyBugs } from '../../src/verify/index.js';

const PASSWORD = 'demo-pass-never-log';

type Mode = 'buggy' | 'fixed';

describe('exploratory fill values on traces and replay', () => {
  let server: Server;
  let browser: Browser;
  let baseUrl = '';
  let mode: Mode = 'buggy';
  const shots = mkdtempSync(join(tmpdir(), 'monkeytest-explore-fill-'));

  beforeAll(async () => {
    server = createServer((req, res) => handle(req, res, () => mode));
    await new Promise<void>((resolve, reject) => {
      server.listen(0, '127.0.0.1', () => resolve());
      server.once('error', reject);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close().catch(() => {});
    await new Promise<void>((resolve, reject) => {
      server.close(err => err ? reject(err) : resolve());
    });
  });

  it('records the exploratory fill value and omits password-field secrets', async () => {
    const promo = await runExploratoryPhase(browser, cartMap(`${baseUrl}/cart`), {
      depth: 'standard',
      screenshotsDir: shots,
      llm: decideOnce({ tool: 'fill', target: 'Promo code', value: 'SAVE20' }),
    });
    const fill = promo[0]?.trace?.steps.find(step => step.tool === 'fill');
    expect(fill?.value).toBe('SAVE20');
    expect(fill?.action).toContain('SAVE20');

    const login = await runExploratoryPhase(browser, loginMap(`${baseUrl}/login`), {
      depth: 'standard',
      screenshotsDir: shots,
      llm: decideOnce({ tool: 'fill', target: 'Passphrase', value: PASSWORD }),
    });
    const secret = login[0]?.trace?.steps.find(step => step.tool === 'fill');
    expect(secret).toBeDefined();
    expect(secret).not.toHaveProperty('value');
    expect(JSON.stringify(login[0]?.trace)).not.toContain(PASSWORD);
    expect(secret?.action || '').not.toContain(PASSWORD);
  }, 60_000);

  it('replays a stored exploratory fill and reports still_broken then fixed', async () => {
    mode = 'buggy';
    const run = promoRun(`${baseUrl}/cart`, 'SAVE20');

    const replay = await replayTraces([traceOf(run)], replayOpts(shots));
    expect(replay.flows[0].steps.find(step => step.tool === 'fill')?.status).toBe('passed');
    expect(replay.flows[0].steps.some(step => step.status === 'failed')).toBe(true);

    const still = await verifyBugs(run, replayOpts(shots));
    expect(still.results[0].verdict).toBe('still_broken');
    expect(still.exitCode).toBe(1);

    mode = 'fixed';
    const fixed = await verifyBugs(run, replayOpts(shots));
    expect(fixed.results[0].verdict).toBe('fixed');
    expect(fixed.exitCode).toBe(0);
  }, 60_000);

  it('blocks verify when a fill step has no stored value, and never marks it fixed', async () => {
    mode = 'buggy';
    const run = promoRun(`${baseUrl}/cart`, undefined);

    const replay = await replayTraces([traceOf(run)], replayOpts(shots));
    const fill = replay.flows[0].steps.find(step => step.tool === 'fill' || step.action?.includes('Promo'));
    expect(fill?.status).toBe('blocked');
    expect(fill?.observation).toMatch(/no stored value/i);

    const report = await verifyBugs(run, {
      ...replayOpts(shots),
      llm: alwaysFixedLlm(),
    });
    expect(report.results[0].verdict).toBe('blocked');
    expect(report.results[0].verdict).not.toBe('fixed');
    expect(report.results[0].detail.toLowerCase()).toMatch(/no stored value|blocked|could not reach/);
    expect(report.stats.fixed).toBe(0);
  }, 60_000);

  it('replays an explicit empty fill as a clear, not a missing value', async () => {
    const url = `${baseUrl}/note`;
    const trace: FlowTrace = {
      version: 1,
      flowId: 'explore-note',
      name: 'Explore /note',
      startUrl: url,
      steps: [
        {
          index: 1,
          action: 'Fill "Note" with ""',
          tool: 'fill',
          status: 'passed',
          value: '',
          locator: { strategy: 'label', target: 'Note', label: 'Note', name: 'Note' },
        },
      ],
    };
    const replay = await replayTraces([trace], replayOpts(shots));
    expect(replay.flows[0].steps[0].status).toBe('passed');
    expect(replay.flows[0].steps[0].observation || '').not.toMatch(/no stored value/i);
    const seen = `${replay.flows[0].steps[0].pageText || ''} ${replay.flows[0].trace?.steps[0]?.pageText || ''}`;
    expect(seen).toMatch(/\(empty\)/);
  }, 60_000);
});

function replayOpts(shots: string) {
  return {
    screenshotsDir: shots,
    headless: true,
    recordVideo: false,
    strictOracles: true,
    failOn5xx: true,
  };
}

function decideOnce(action: { tool: 'fill'; target: string; value: string }): LLM {
  let used = false;
  return {
    providerLabel: 'stub',
    async generateJSON({ label }) {
      if (label === 'runner.exploratoryDecide') {
        if (used) return { tool: 'stop' };
        used = true;
        return action;
      }
      if (label === 'outcome.stateJudge') return { bugs: [] };
      throw new Error(`unexpected LLM label ${label}`);
    },
  };
}

function alwaysFixedLlm(): LLM {
  return {
    providerLabel: 'stub',
    async generateJSON({ label }) {
      if (label === 'verify.semantic') return { stillBroken: false, detail: 'looks fine' };
      throw new Error(`unexpected LLM label ${label}`);
    },
  };
}

function loginMap(url: string): SiteMap {
  return {
    startUrl: url,
    siteType: 'app',
    summary: 'Account fixture',
    pages: [{
      url,
      title: 'Account',
      summary: 'Account form',
      interactive: [],
      outboundLinks: [],
      authGated: false,
      forms: [{
        method: 'post',
        action: url,
        fields: ['passphrase'],
        submitLabel: 'Save',
        inputs: [{ type: 'password', label: 'Passphrase', name: 'passphrase' }],
      }],
      inputs: [{ type: 'password', label: 'Passphrase', name: 'passphrase' }],
      controls: [{ kind: 'button', label: 'Save' }],
    }],
    pendingUrls: [],
    failedUrls: [],
  };
}

function cartMap(url: string): SiteMap {
  return {
    startUrl: url,
    siteType: 'app',
    summary: 'Cart fixture',
    pages: [{
      url,
      title: 'Cart',
      summary: 'Use code SAVE20 at checkout.',
      interactive: [],
      outboundLinks: [],
      authGated: false,
      forms: [{
        method: 'post',
        action: url,
        fields: ['promo', 'password'],
        submitLabel: 'Apply',
        inputs: [
          { type: 'text', label: 'Promo code', name: 'promo' },
          { type: 'password', label: 'Password', name: 'password' },
        ],
      }],
      inputs: [
        { type: 'text', label: 'Promo code', name: 'promo' },
        { type: 'password', label: 'Password', name: 'password' },
      ],
      controls: [{ kind: 'button', label: 'Apply' }],
    }],
    pendingUrls: [],
    failedUrls: [],
  };
}

function promoRun(startUrl: string, value: string | undefined): RunResult {
  const fill: TraceStep = {
    index: 1,
    action: value === undefined ? 'Fill "Promo code" with "SAVE20"' : `Fill "Promo code" with "${value}"`,
    tool: 'fill',
    status: 'passed',
    observation: 'Typed into Promo code.',
    locator: { strategy: 'label', target: 'Promo code', label: 'Promo code', name: 'Promo code' },
    ...(value !== undefined ? { value } : {}),
  };
  const apply: TraceStep = {
    index: 2,
    action: 'Click "Apply"',
    tool: 'click',
    status: 'failed',
    error: 'pageerror',
    observation: 'Uncaught page error: promo boom',
    locator: { strategy: 'role', target: 'button:Apply', role: 'button', name: 'Apply', text: 'Apply' },
  };
  const steps = [fill, apply];
  const bug: BugReport = {
    id: 'bug-explore-promo',
    fingerprint: '63d67d39b0cf9d36',
    fingerprintParts: {
      version: 2,
      category: 'assertion',
      location: startUrl,
      role: 'button',
      name: 'apply',
      errorSignal: 'page-error',
    },
    trace: { version: 1, flowId: 'explore-cart', startUrl, steps },
    title: 'Explore /cart: Apply',
    severity: 'major',
    affectedFlow: 'Explore /cart',
    reproSteps: steps.map(step => step.action || step.tool),
    observed: 'Uncaught page error: promo boom',
    expected: 'Applying SAVE20 does not throw.',
    evidence: { screenshots: [], consoleErrors: [], networkFailures: [] },
    triageNotes: 'fixture',
  };
  return {
    startUrl,
    startedAt: '2026-12-27T00:00:00.000Z',
    finishedAt: '2026-12-27T00:00:01.000Z',
    flows: [{
      flowId: 'explore-cart',
      name: 'Explore /cart',
      description: 'Closed-loop observe, act, and inspect on a high-interaction page.',
      kind: 'edge_case',
      startUrl,
      status: 'failed',
      steps: [],
      durationMs: 1,
      bugIds: [bug.id],
      trace: { version: 1, flowId: 'explore-cart', name: 'Explore /cart', startUrl, steps },
    }],
    bugs: [bug],
    stats: {
      flowsTotal: 1,
      flowsPassed: 0,
      flowsFailed: 1,
      flowsBlocked: 0,
      stepsTotal: 2,
      stepsPassed: 1,
      stepsFailed: 1,
      bugsCritical: 0,
      bugsMajor: 1,
      bugsMinor: 0,
    },
  };
}

function traceOf(run: RunResult): FlowTrace {
  const bug = run.bugs[0];
  return {
    version: 1,
    flowId: bug.trace!.flowId,
    name: 'Explore /cart',
    startUrl: bug.trace!.startUrl,
    steps: bug.trace!.steps,
  };
}

function handle(
  req: IncomingMessage,
  res: ServerResponse,
  getMode: () => Mode,
): void {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/cart') {
    const buggy = getMode() === 'buggy';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><title>Cart</title></head><body>
      <h1>Cart</h1>
      <p>Use code SAVE20 at checkout.</p>
      <label for="promo">Promo code</label>
      <input id="promo" name="promo" />
      <button type="button" id="apply">Apply</button>
      <p id="total">Total $100.00</p>
      <p id="status"></p>
      <script>
        document.getElementById('apply').addEventListener('click', function () {
          var code = document.getElementById('promo').value;
          if (code === 'SAVE20') {
            if (${buggy ? 'true' : 'false'}) throw new Error('promo boom');
            document.getElementById('total').textContent = 'Total $80.00';
            document.getElementById('status').textContent = 'Discount applied';
            return;
          }
          document.getElementById('status').textContent = 'Invalid promo code.';
        });
      </script>
    </body></html>`);
    return;
  }
  if (url.pathname === '/login') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><title>Account</title></head><body>
      <h1>Account</h1>
      <form>
        <label for="passphrase">Passphrase</label>
        <input id="passphrase" name="passphrase" type="password" />
        <button type="button">Save</button>
      </form>
    </body></html>`);
    return;
  }
  if (url.pathname === '/note') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><title>Note</title></head><body>
      <h1>Note</h1>
      <label for="note">Note</label>
      <input id="note" name="note" value="hello" oninput="document.getElementById('shown').textContent = this.value ? this.value : '(empty)'" />
      <p id="shown">hello</p>
    </body></html>`);
    return;
  }
  res.writeHead(404);
  res.end('missing');
}
