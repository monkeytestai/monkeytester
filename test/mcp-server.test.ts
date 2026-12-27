import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createMcpServer,
  canonicalFingerprint,
  buildFixPrompt,
  classifyMcpError,
  CHROMIUM_MISSING_MESSAGE,
  type McpServerDeps,
  type McpStartupLlmOptions,
} from '../src/mcp/index.js';
import { acquireRunLock } from '../src/mcp/lock.js';
import { saveRun } from '../src/persistence/index.js';
import type { BugReport, RunResult, SiteMap, TestPlan } from '../src/types.js';

function makeBug(overrides: Partial<BugReport> = {}): BugReport {
  return {
    id: 'bug-1',
    fingerprint: 'legacyfp11111111',
    fingerprintV2: 'v2fp222222222222',
    title: 'WCAG: image-alt',
    severity: 'critical',
    affectedFlow: 'Home page check',
    flow_id: 'flow-check-axe',
    page_url: 'http://localhost:3000/',
    impact: 'Images must have alternative text',
    reproSteps: ['Open http://localhost:3000/', 'Check WCAG A and AA on http://localhost:3000/'],
    observed: 'critical image-alt: Images must have alternative text',
    expected: 'The page has no serious or critical WCAG A/AA violation.',
    evidence: {
      screenshots: ['/tmp/app/.monkeytest/shots/flow-check-axe-step-01-failed.png'],
      consoleErrors: [{ message: 'Uncaught TypeError', level: 'error', url: 'http://localhost:3000/app.js', lineNumber: 42 }],
      networkFailures: [{ url: 'http://localhost:3000/api/items', method: 'GET', status: 500 }],
      domSnapshot: '<html><body>HUGE DOM SNAPSHOT MUST NEVER APPEAR IN MCP OUTPUT</body></html>',
    },
    triageNotes: 'Missing alt text on hero image.',
    ...overrides,
  };
}

function makeRun(bugs: BugReport[], overrides: Partial<RunResult> = {}): RunResult {
  return {
    startUrl: 'http://localhost:3000',
    startedAt: '2026-12-24T05:00:00.000Z',
    finishedAt: '2026-12-24T05:00:45.000Z',
    flows: [
      {
        flowId: 'flow-check-axe',
        name: 'Home page check',
        status: bugs.length > 0 ? 'failed' : 'passed',
        steps: [],
        durationMs: 1200,
        videoPath: '/tmp/app/.monkeytest/shots/flow-check-axe.webm',
      },
    ],
    bugs,
    outcome: bugs.length > 0 ? 'bugs_found' : 'clean',
    outcome_detail: bugs.length > 0 ? `Found ${bugs.length} confirmed bug(s).` : 'No confirmed bugs found.',
    ...overrides,
  };
}

function makeSiteMap(pages = 2): SiteMap {
  return {
    startUrl: 'http://localhost:3000',
    crawledAt: '2026-12-24T05:00:00.000Z',
    pages: Array.from({ length: pages }, (_, i) => ({
      url: `http://localhost:3000/p${i}`,
      title: `Page ${i}`,
      summary: 'Test page',
      links: [],
      forms: [],
      controls: [],
      interactive: [],
      authGated: false,
    })),
  };
}

function makePlan(): TestPlan {
  return {
    startUrl: 'http://localhost:3000',
    generatedAt: '2026-12-24T05:00:05.000Z',
    flows: [],
  };
}

async function connectPair(
  deps?: Partial<McpServerDeps>,
  defaultProjectDir?: string,
  llm?: McpStartupLlmOptions,
) {
  const server = createMcpServer({ deps, defaultProjectDir, llm });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    server,
    client,
    close: async () => {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

function parseToolJson(result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  const content = result.content as Array<{ type: string; text: string }>;
  expect(content[0]?.type).toBe('text');
  return JSON.parse(content[0].text);
}

describe('v1 MCP server', () => {
  let tmpProject: string;

  beforeEach(() => {
    tmpProject = mkdtempSync(join(tmpdir(), 'mt-mcp-test-'));
  });

  afterEach(() => {
    rmSync(tmpProject, { recursive: true, force: true });
  });

  it('registers all 5 v1 tools with expected read-only annotations', async () => {
    const pair = await connectPair();
    try {
      const { tools } = await pair.client.listTools();
      const byName = new Map(tools.map((t) => [t.name, t]));
      expect([...byName.keys()].sort()).toEqual([
        'diff_runs',
        'get_report',
        'list_runs',
        'run_test',
        'verify_bugs',
      ]);

      expect(byName.get('run_test')?.annotations?.readOnlyHint).toBe(false);
      expect(byName.get('verify_bugs')?.annotations?.readOnlyHint).toBe(false);
      expect(byName.get('get_report')?.annotations?.readOnlyHint).toBe(true);
      expect(byName.get('list_runs')?.annotations?.readOnlyHint).toBe(true);
      expect(byName.get('diff_runs')?.annotations?.readOnlyHint).toBe(true);
    } finally {
      await pair.close();
    }
  });

  it('run_test keeps autoLLMConfig({ quality: "balanced" }) when no startup LLM flags are set', async () => {
    const autoCalls: unknown[] = [];
    let capturedLlm: unknown;
    const pair = await connectPair({
      detectProvider: () => 'openai',
      autoLLMConfig: (opts) => {
        autoCalls.push(opts);
        return {
          explorer: { provider: 'openai', model: 'gpt-4o-mini' },
          planner: { provider: 'openai', model: 'gpt-4o' },
          runner: { provider: 'openai', model: 'gpt-4o-mini' },
        };
      },
      executePipeline: async (input) => {
        capturedLlm = input.llm;
        return { siteMap: makeSiteMap(2), plan: makePlan(), run: makeRun([]) };
      },
    });
    try {
      const res = await pair.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'http://localhost:3000' },
      });
      expect(res.isError).toBeFalsy();
      expect(autoCalls).toEqual([{ quality: 'balanced' }]);
      expect(capturedLlm).toEqual({
        explorer: { provider: 'openai', model: 'gpt-4o-mini' },
        planner: { provider: 'openai', model: 'gpt-4o' },
        runner: { provider: 'openai', model: 'gpt-4o-mini' },
      });
      const data = parseToolJson(res);
      expect(data.provider).toBe('openai');
      expect(data.models).toEqual({
        explorer: 'gpt-4o-mini',
        planner: 'gpt-4o',
        runner: 'gpt-4o-mini',
      });
      const stored = JSON.parse(readFileSync(String(data.reportFile), 'utf8')) as {
        run: { llm?: Record<string, string> };
      };
      expect(stored.run.llm).toEqual({
        provider: 'openai',
        explorer: 'gpt-4o-mini',
        planner: 'gpt-4o',
        runner: 'gpt-4o-mini',
      });
      expect(JSON.stringify(stored)).not.toMatch(/apiKey|sk-/i);
    } finally {
      await pair.close();
    }
  });

  it('run_test uses OpenRouter startup flags and records the resolved models', async () => {
    let capturedLlm: unknown;
    const pair = await connectPair(
      {
        detectProvider: () => 'openai_compatible',
        autoLLMConfig: () => {
          throw new Error('autoLLMConfig must not run when startup provider flags are set');
        },
        executePipeline: async (input) => {
          capturedLlm = input.llm;
          return { siteMap: makeSiteMap(2), plan: makePlan(), run: makeRun([]) };
        },
      },
      undefined,
      {
        provider: 'openai_compatible',
        baseURL: 'https://openrouter.ai/api/v1',
        model: 'anthropic/claude-sonnet-4.5',
      },
    );
    try {
      const res = await pair.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'http://localhost:3000' },
      });
      expect(res.isError).toBeFalsy();
      expect(capturedLlm).toEqual({
        explorer: {
          provider: 'openai_compatible',
          baseURL: 'https://openrouter.ai/api/v1',
          model: 'gpt-4o-mini',
        },
        planner: {
          provider: 'openai_compatible',
          baseURL: 'https://openrouter.ai/api/v1',
          model: 'anthropic/claude-sonnet-4.5',
        },
        runner: {
          provider: 'openai_compatible',
          baseURL: 'https://openrouter.ai/api/v1',
          model: 'anthropic/claude-sonnet-4.5',
        },
      });
      const data = parseToolJson(res);
      expect(data.provider).toBe('openai_compatible');
      expect(data.models).toEqual({
        explorer: 'gpt-4o-mini',
        planner: 'anthropic/claude-sonnet-4.5',
        runner: 'anthropic/claude-sonnet-4.5',
      });
    } finally {
      await pair.close();
    }
  });

  it('run_test uses direct --provider openai --model and anthropic startup options', async () => {
    let openaiLlm: unknown;
    const openai = await connectPair(
      {
        detectProvider: () => 'openai',
        executePipeline: async (input) => {
          openaiLlm = input.llm;
          return { siteMap: makeSiteMap(2), plan: makePlan(), run: makeRun([]) };
        },
      },
      undefined,
      { provider: 'openai', model: 'gpt-4.1' },
    );
    try {
      const res = await openai.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'http://localhost:3000' },
      });
      expect(res.isError).toBeFalsy();
      expect(openaiLlm).toMatchObject({
        explorer: { provider: 'openai', model: 'gpt-4o-mini' },
        planner: { provider: 'openai', model: 'gpt-4.1' },
        runner: { provider: 'openai', model: 'gpt-4.1' },
      });
    } finally {
      await openai.close();
    }

    let anthropicLlm: unknown;
    const anthropic = await connectPair(
      {
        detectProvider: () => 'anthropic',
        executePipeline: async (input) => {
          anthropicLlm = input.llm;
          return { siteMap: makeSiteMap(2), plan: makePlan(), run: makeRun([]) };
        },
      },
      undefined,
      { provider: 'anthropic', model: 'claude-sonnet-4-5' },
    );
    try {
      const res = await anthropic.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'http://localhost:3000' },
      });
      expect(res.isError).toBeFalsy();
      expect(anthropicLlm).toMatchObject({
        explorer: { provider: 'anthropic', model: 'claude-haiku-4-5' },
        planner: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
        runner: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
      });
    } finally {
      await anthropic.close();
    }
  });

  it('run_test applies per-role explorer/planner/runner model overrides', async () => {
    let capturedLlm: unknown;
    const pair = await connectPair(
      {
        detectProvider: () => 'openai',
        executePipeline: async (input) => {
          capturedLlm = input.llm;
          return { siteMap: makeSiteMap(2), plan: makePlan(), run: makeRun([]) };
        },
      },
      undefined,
      {
        provider: 'openai',
        model: 'gpt-4o',
        explorerModel: 'gpt-4o-mini',
        plannerModel: 'gpt-4.1',
        runnerModel: 'gpt-4.1-mini',
      },
    );
    try {
      const res = await pair.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'http://localhost:3000' },
      });
      expect(res.isError).toBeFalsy();
      expect(capturedLlm).toMatchObject({
        explorer: { provider: 'openai', model: 'gpt-4o-mini' },
        planner: { provider: 'openai', model: 'gpt-4.1' },
        runner: { provider: 'openai', model: 'gpt-4.1-mini' },
      });
      expect(parseToolJson(res).models).toEqual({
        explorer: 'gpt-4o-mini',
        planner: 'gpt-4.1',
        runner: 'gpt-4.1-mini',
      });
    } finally {
      await pair.close();
    }
  });

  it('rejects invalid startup provider options when creating the server', () => {
    expect(() => createMcpServer({ llm: { provider: 'not-a-provider' } })).toThrow(/Unknown LLM provider/);
    expect(() => createMcpServer({
      llm: { baseURL: 'https://openrouter.ai/api/v1' },
    })).toThrow(/--base-url requires --provider openai_compatible/);
    expect(() => createMcpServer({
      llm: { provider: 'openai', baseURL: 'https://openrouter.ai/api/v1' },
    })).toThrow(/--base-url is only valid with --provider openai_compatible/);
  });

  it('run_test executes pipeline, saves plan+run, returns compact bugs without DOM snapshots, and emits progress', async () => {
    const criticalBug = makeBug({ id: 'b1', severity: 'critical', fingerprintV2: 'crit-v2' });
    const minorBug = makeBug({ id: 'b2', severity: 'minor', fingerprint: 'minor-v1', fingerprintV2: undefined, title: 'Minor contrast' });
    const majorBug = makeBug({ id: 'b3', severity: 'major', fingerprintV2: 'major-v2', title: 'Broken submit' });

    let capturedMaxPages = 0;
    let capturedMaxFlows = 0;
    const progressMessages: string[] = [];

    const pair = await connectPair({
      detectProvider: () => 'openai',
      autoLLMConfig: () => ({
        explorer: { provider: 'openai', model: 'gpt-4o-mini' },
        planner: { provider: 'openai', model: 'gpt-4o' },
        runner: { provider: 'openai', model: 'gpt-4o-mini' },
      }),
      executePipeline: async (input) => {
        capturedMaxPages = input.maxPages;
        capturedMaxFlows = input.maxFlows;
        input.events.emit({ phase: 'explorer', type: 'explore.start', message: 'Exploring localhost' });
        input.events.emit({ phase: 'runner', type: 'run.complete', message: 'Finished flows' });
        return {
          siteMap: makeSiteMap(3),
          plan: makePlan(),
          run: makeRun([minorBug, majorBug, criticalBug]),
        };
      },
    });

    try {
      const res = await pair.client.callTool(
        {
          name: 'run_test',
          arguments: {
            projectDir: tmpProject,
            url: 'http://localhost:3000',
            depth: 'basic',
            maxPages: 4,
            maxBugs: 2,
          },
        },
        undefined,
        {
          onprogress: (p) => {
            if (p.message) progressMessages.push(p.message);
          },
        },
      );

      expect(res.isError).toBeFalsy();
      expect(capturedMaxPages).toBe(4);
      expect(capturedMaxFlows).toBe(5); // basic preset default
      expect(progressMessages).toEqual(['[explorer] Exploring localhost', '[runner] Finished flows']);

      const data = parseToolJson(res);
      expect(data.outcome).toBe('bugs_found');
      expect(data.exitEquivalent).toBe(1);
      expect(data.counts).toEqual({ critical: 1, major: 1, minor: 1 });
      expect(data.totalBugs).toBe(3);
      expect(data.truncated).toBe(true);

      const bugs = data.bugs as Array<Record<string, unknown>>;
      expect(bugs).toHaveLength(2);
      // Sorted most severe first
      expect(bugs[0].severity).toBe('critical');
      expect(bugs[0].fingerprint).toBe('crit-v2');
      expect(bugs[1].severity).toBe('major');
      expect(bugs[1].fingerprint).toBe('major-v2');

      // Compact evidence: local paths only, never raw DOM snapshot
      const rawText = JSON.stringify(data);
      expect(rawText).not.toContain('HUGE DOM SNAPSHOT');
      expect(bugs[0].fixPrompt).toContain('verify_bugs with fingerprint crit-v2');
      expect((bugs[0].evidence as Record<string, unknown>).video).toBe('/tmp/app/.monkeytest/shots/flow-check-axe.webm');

      // Persisted on disk under <projectDir>/.monkeytest/
      expect(existsSync(resolve(tmpProject, '.monkeytest', 'plan.json'))).toBe(true);
      expect(existsSync(String(data.reportFile))).toBe(true);
    } finally {
      await pair.close();
    }
  });

  it('rejects non-http(s) URLs and relative projectDir with bad_args', async () => {
    const pair = await connectPair({ detectProvider: () => 'openai' });
    try {
      const badUrl = await pair.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'file:///etc/passwd' },
      });
      expect(badUrl.isError).toBe(true);
      expect(parseToolJson(badUrl).error).toBe('bad_args');

      const badDir = await pair.client.callTool({
        name: 'run_test',
        arguments: { projectDir: 'relative/path', url: 'http://localhost:3000' },
      });
      expect(badDir.isError).toBe(true);
      expect(parseToolJson(badDir).error).toBe('bad_args');
    } finally {
      await pair.close();
    }
  });

  it('returns no_llm_key when no provider key is set in env', async () => {
    const pair = await connectPair({ detectProvider: () => undefined });
    try {
      const res = await pair.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'http://localhost:3000' },
      });
      expect(res.isError).toBe(true);
      expect(parseToolJson(res).error).toBe('no_llm_key');
    } finally {
      await pair.close();
    }
  });

  it('maps Playwright missing Chromium error to chromium_missing', async () => {
    const pair = await connectPair({
      detectProvider: () => 'openai',
      autoLLMConfig: () => ({
        explorer: { provider: 'openai', model: 'gpt-4o-mini' },
        planner: { provider: 'openai', model: 'gpt-4o' },
      }),
      executePipeline: async () => {
        throw new Error("browserType.launch: Executable doesn't exist at /root/.cache/ms-playwright/chromium");
      },
    });
    try {
      const res = await pair.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'http://localhost:3000' },
      });
      expect(res.isError).toBe(true);
      const data = parseToolJson(res);
      expect(data.error).toBe('chromium_missing');
      expect(data.message).toBe(CHROMIUM_MISSING_MESSAGE);
    } finally {
      await pair.close();
    }
  });

  it('returns unreachable_url when explorer loads 0 pages', async () => {
    const pair = await connectPair({
      detectProvider: () => 'openai',
      autoLLMConfig: () => ({
        explorer: { provider: 'openai', model: 'gpt-4o-mini' },
        planner: { provider: 'openai', model: 'gpt-4o' },
      }),
      executePipeline: async () => ({
        siteMap: makeSiteMap(0),
        plan: makePlan(),
        run: makeRun([], { outcome: 'could_not_test' }),
      }),
    });
    try {
      const res = await pair.client.callTool({
        name: 'run_test',
        arguments: { projectDir: tmpProject, url: 'http://localhost:59999' },
      });
      expect(res.isError).toBe(true);
      expect(parseToolJson(res).error).toBe('unreachable_url');
    } finally {
      await pair.close();
    }
  });

  it('enforces run_in_progress lock per .monkeytest/ directory and cleans up stale PID locks', async () => {
    const monkeyDir = resolve(tmpProject, '.monkeytest');
    const release = acquireRunLock(monkeyDir);
    try {
      const pair = await connectPair({
        detectProvider: () => 'openai',
        autoLLMConfig: () => ({
          explorer: { provider: 'openai', model: 'gpt-4o-mini' },
          planner: { provider: 'openai', model: 'gpt-4o' },
        }),
      });
      try {
        const res = await pair.client.callTool({
          name: 'run_test',
          arguments: { projectDir: tmpProject, url: 'http://localhost:3000' },
        });
        expect(res.isError).toBe(true);
        expect(parseToolJson(res).error).toBe('run_in_progress');
      } finally {
        await pair.close();
      }
    } finally {
      release();
    }

    // Stale lock file from a non-existent PID should be cleaned up automatically
    writeFileSync(resolve(monkeyDir, '.mcp.lock'), JSON.stringify({ pid: 999999, startedAt: '2020-01-01T00:00:00Z' }));
    const release2 = acquireRunLock(monkeyDir);
    release2();
    expect(existsSync(resolve(monkeyDir, '.mcp.lock'))).toBe(false);
  });

  it('supports list_runs, get_report, diff_runs, and verify_bugs over stored runs', async () => {
    const monkeyDir = resolve(tmpProject, '.monkeytest');
    const bugA = makeBug({ id: 'a', fingerprint: 'fpA1', fingerprintV2: 'fpA2', title: 'Old bug', severity: 'major' });
    const bugB = makeBug({ id: 'b', fingerprint: 'fpB1', fingerprintV2: 'fpB2', title: 'Persisting bug', severity: 'minor' });
    const bugBRegressed = makeBug({ id: 'b2', fingerprint: 'fpB1', fingerprintV2: 'fpB2', title: 'Persisting bug', severity: 'critical' });
    const bugC = makeBug({ id: 'c', fingerprint: 'fpC1', fingerprintV2: 'fpC2', title: 'Brand new bug', severity: 'major' });

    saveRun(makeRun([bugA, bugB]), { dir: monkeyDir, id: '2026-12-24T01-00-00Z' });
    saveRun(makeRun([bugBRegressed, bugC]), { dir: monkeyDir, id: '2026-12-24T02-00-00Z' });

    const pair = await connectPair(
      {
        verifyBugs: async (_run, opts) => ({
          repeat: opts.repeat ?? 1,
          heal: opts.heal === true,
          exitCode: 0,
          stats: { total: 1, fixed: 1, still_broken: 0, flaky: 0, healed: 0, blocked: 0 },
          results: [
            {
              fingerprint: 'fpC1',
              fingerprintV2: 'fpC2',
              bugId: 'c',
              title: 'Brand new bug',
              severity: 'major',
              verdict: 'fixed',
              attempts: ['fixed'],
              fired: 0,
              repeat: opts.repeat ?? 1,
              detail: 'Did not reproduce on replay.',
            },
          ],
        }),
      },
      tmpProject, // test defaultProjectDir fallback too
    );

    try {
      // list_runs (newest first)
      const listRes = await pair.client.callTool({ name: 'list_runs', arguments: { limit: 5 } });
      expect(listRes.isError).toBeFalsy();
      const runs = parseToolJson(listRes) as unknown as Array<Record<string, unknown>>;
      expect(runs).toHaveLength(2);
      expect(runs[0].runId).toBe('2026-12-24T02-00-00Z');
      expect(runs[0].bugs).toEqual({ critical: 1, major: 1, minor: 0 });
      expect(runs[1].runId).toBe('2026-12-24T01-00-00Z');

      // get_report (latest)
      const repRes = await pair.client.callTool({ name: 'get_report', arguments: { runId: 'latest' } });
      expect(repRes.isError).toBeFalsy();
      const rep = parseToolJson(repRes);
      expect(rep.runId).toBe('2026-12-24T02-00-00Z');
      expect((rep.bugs as Array<Record<string, unknown>>)[0].fingerprint).toBe('fpB2');

      // diff_runs (prev -> latest)
      const diffRes = await pair.client.callTool({ name: 'diff_runs', arguments: { base: 'prev', head: 'latest' } });
      expect(diffRes.isError).toBeFalsy();
      const diff = parseToolJson(diffRes);
      expect(diff.stats).toEqual({ new: 1, fixed: 1, persisting: 0, regressed: 1, delta: 0 });
      expect((diff.newBugs as Array<Record<string, unknown>>)[0].fingerprint).toBe('fpC2');
      expect((diff.fixedBugs as Array<Record<string, unknown>>)[0].fingerprint).toBe('fpA2');
      expect((diff.regressedBugs as Array<Record<string, unknown>>)[0].fingerprint).toBe('fpB2');

      // verify_bugs
      const verRes = await pair.client.callTool({
        name: 'verify_bugs',
        arguments: { runId: 'latest', fingerprints: ['fpC2'], repeat: 2 },
      });
      expect(verRes.isError).toBeFalsy();
      const ver = parseToolJson(verRes);
      expect(ver.runId).toBe('2026-12-24T02-00-00Z');
      expect(ver.stats).toEqual({ fixed: 1, still_broken: 0, flaky: 0, healed: 0, blocked: 0 });
      expect((ver.results as Array<Record<string, unknown>>)[0]).toMatchObject({
        fingerprint: 'fpC2',
        verdict: 'fixed',
        fired: 0,
        repeat: 2,
      });
    } finally {
      await pair.close();
    }
  });

  it('helper utilities produce canonical fingerprints, deterministic fix prompts, and error codes', () => {
    const b = makeBug();
    expect(canonicalFingerprint(b)).toBe('v2fp222222222222');
    expect(canonicalFingerprint({ fingerprint: 'only-v1' })).toBe('only-v1');
    expect(buildFixPrompt(b)).toContain('verify_bugs with fingerprint v2fp222222222222');
    expect(classifyMcpError(new Error('net::ERR_CONNECTION_REFUSED')).code).toBe('unreachable_url');
    expect(classifyMcpError(Object.assign(new Error('aborted'), { name: 'AbortError' })).code).toBe('timeout');
  });

  it('ships a valid root action.yml composite GitHub Action with required inputs and outputs', () => {
    const actionPath = resolve(process.cwd(), 'action.yml');
    expect(existsSync(actionPath)).toBe(true);
    const raw = readFileSync(actionPath, 'utf8');
    expect(raw).toContain("using: 'composite'");
    expect(raw).toContain('url:');
    expect(raw).toContain('depth:');
    expect(raw).toContain('fail-on:');
    expect(raw).toContain('report-path:');
    expect(raw).toContain('bugs-found:');
    expect(raw).toContain('@monkeytestai/monkeytester@');
  });
});
