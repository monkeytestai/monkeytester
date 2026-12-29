/**
 * v1 MCP server for @monkeytestai/monkeytester (stdio transport).
 *
 * Exposes the Find -> Fix -> Prove loop to coding agents (Cursor, Claude Code):
 *   - run_test    (explore + plan + run + triage)
 *   - get_report  (load a stored run in compact form)
 *   - list_runs   (list stored runs, newest first)
 *   - verify_bugs (replay bug traces to prove a fix)
 *   - diff_runs   (compare two runs by stable fingerprint)
 */

import { mkdirSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Monkey } from '../monkey.js';
import { EventBus } from '../events.js';
import { resolveDepthPreset, type DepthPresetName } from '../depth.js';
import { createLLM } from '../llm/index.js';
import { autoLLMConfig, detectProviderFromEnv } from '../llm/presets.js';
import type { LLMProvider } from '../types.js';
import {
  assertMcpStartupLlmOptions,
  hasMcpStartupLlmOptions,
  isMcpLlmProvider,
  mcpMissingProviderMessage,
  mcpProviderHasCredentials,
  resolveMcpLlmConfig,
  summarizeMcpLlm,
  type McpStartupLlmOptions,
} from './llm.js';
import { savePlan, saveRun, loadRun, listRuns, type StoredRun } from '../persistence/index.js';
import { verifyBugs, type VerifyOptions, type VerifyReport } from '../verify/index.js';
import { diffRuns, summariseDiff } from '../diff/index.js';
import { ENGINE_VERSION } from '../version.js';
import type { MonkeyLLMConfig, RunResult, SiteMap, TestPlan } from '../types.js';
import {
  McpToolError,
  NO_LLM_KEY_MESSAGE,
  classifyMcpError,
  type McpErrorCode,
} from './errors.js';
import {
  canonicalFingerprint,
  countBySeverity,
  flowVideoMap,
  formatCompactBug,
  formatCompactRunReport,
} from './format.js';
import { acquireRunLock } from './lock.js';
import {
  assertMcpAuthArgs,
  authBindFromResolution,
  resolveMcpAuth,
  type McpAuthArgs,
} from './auth.js';
import { authBlockedRun } from '../auth/report.js';
import type { AuthBindInput } from '../auth/bind.js';

const ENGINE_LABEL = `monkeytester/${ENGINE_VERSION}`;

export interface ExecutePipelineInput {
  url: string;
  llm: MonkeyLLMConfig;
  screenshotsDir: string;
  maxPages: number;
  maxFlows: number;
  focus?: 'forms-search-cta';
  pageTimeoutMs?: number;
  stepTimeoutMs?: number;
  flowTimeoutMs?: number;
  totalBudgetMs?: number;
  events: EventBus;
  signal: AbortSignal;
  /** Depth preset id. Additive. */
  depth?: string;
  /** Optional inline application charter. Additive. */
  context?: string;
  /** Optional UTF-8 `.md` or `.txt` charter path. Additive. */
  contextFile?: string;
  /** Absolute project dir, used to locate `.monkeytest/auth/session.json`. Additive. */
  projectDir?: string;
  useSession?: boolean;
  usernameEnv?: string;
  passwordEnv?: string;
  loginUrl?: string;
  postLoginUrl?: string;
  postLoginSelector?: string;
  /** Bound session after MCP auth resolution. Additive. */
  auth?: AuthBindInput;
}

export interface McpServerDeps {
  detectProvider: () => ReturnType<typeof detectProviderFromEnv>;
  autoLLMConfig: typeof autoLLMConfig;
  executePipeline: (input: ExecutePipelineInput) => Promise<{
    siteMap: SiteMap;
    plan: TestPlan;
    run: RunResult;
  }>;
  verifyBugs: (run: RunResult, opts: VerifyOptions) => Promise<VerifyReport>;
  savePlan: typeof savePlan;
  saveRun: typeof saveRun;
  loadRun: typeof loadRun;
  listRuns: typeof listRuns;
}

export interface CreateMcpServerOptions {
  /** Default repo root used when a tool call omits `projectDir`. */
  defaultProjectDir?: string;
  /** Injectable engine dependencies for unit tests. */
  deps?: Partial<McpServerDeps>;
  /**
   * Startup provider / model selection for `run_test` and `verify_bugs --heal`.
   * Omit every field to keep `autoLLMConfig({ quality: 'balanced' })`.
   * API keys are never accepted here; they are read from the environment.
   */
  llm?: McpStartupLlmOptions;
}

const defaultDeps: McpServerDeps = {
  detectProvider: detectProviderFromEnv,
  autoLLMConfig,
  executePipeline: async (input) => {
    const monkey = new Monkey({
      llm: input.llm,
      strictOracles: true,
      failOn5xx: true,
      context: input.context,
      contextFile: input.contextFile,
    });
    return monkey.executeAndTriage(input.url, {
      depth: input.depth,
      context: input.context,
      contextFile: input.contextFile,
      ...(input.auth ? { auth: input.auth } : {}),
      explore: {
        maxPages: input.maxPages,
        headless: true,
        screenshotsDir: input.screenshotsDir,
        pageTimeoutMs: input.pageTimeoutMs,
      },
      plan: {
        maxFlows: input.maxFlows,
        focus: input.focus,
        maxPages: input.maxPages,
      },
      run: {
        screenshotsDir: input.screenshotsDir,
        headless: true,
        stepTimeoutMs: input.stepTimeoutMs,
        flowTimeoutMs: input.flowTimeoutMs,
        totalBudgetMs: input.totalBudgetMs,
        depth: input.depth,
      },
      events: input.events,
      signal: input.signal,
    });
  },
  verifyBugs,
  savePlan,
  saveRun,
  loadRun,
  listRuns,
};

function resolveProjectDir(raw: string | undefined, defaultProjectDir?: string): string {
  const dir = raw?.trim() || defaultProjectDir?.trim();
  if (!dir) {
    throw new McpToolError(
      'bad_args',
      'projectDir is required (absolute path to the repository root where .monkeytest/ is stored).',
    );
  }
  if (!isAbsolute(dir)) {
    throw new McpToolError(
      'bad_args',
      `projectDir must be an absolute path (got "${dir}").`,
    );
  }
  return resolve(dir);
}

function validateHttpUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new McpToolError('bad_args', `Invalid URL: "${raw}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new McpToolError(
      'bad_args',
      `Only http:// and https:// URLs are allowed (got "${parsed.protocol}").`,
    );
  }
  return parsed.toString();
}

function okResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errResult(code: McpErrorCode, message: string) {
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: JSON.stringify({ error: code, message }, null, 2) }],
  };
}

function handleError(err: unknown) {
  const { code, message } = classifyMcpError(err);
  return errResult(code, message);
}

function runFilePath(monkeyDir: string, runId: string): string {
  return resolve(monkeyDir, 'runs', `${runId}.json`);
}

function resolveRunId(raw: string, ids: string[]): string {
  if (raw === 'latest') {
    if (!ids[0]) throw new McpToolError('bad_args', 'No stored runs found in .monkeytest/runs/.');
    return ids[0];
  }
  if (raw === 'prev') {
    if (!ids[1]) {
      throw new McpToolError(
        'bad_args',
        `Need at least 2 stored runs to resolve "prev" (found ${ids.length}).`,
      );
    }
    return ids[1];
  }
  return raw;
}

function resolveStartupProvider(opts: McpStartupLlmOptions | undefined): LLMProvider | undefined {
  const provider = opts?.provider?.trim();
  if (!provider) return undefined;
  return isMcpLlmProvider(provider) ? provider : undefined;
}

function llmReady(
  options: CreateMcpServerOptions,
  deps: McpServerDeps,
): { ok: true } | { ok: false; message: string } {
  const startup = options.llm;
  const explicit = resolveStartupProvider(startup);
  if (!explicit) {
    return deps.detectProvider()
      ? { ok: true }
      : { ok: false, message: NO_LLM_KEY_MESSAGE };
  }

  // Injected detectProvider keeps unit tests independent of process env.
  if (options.deps?.detectProvider) {
    return deps.detectProvider()
      ? { ok: true }
      : { ok: false, message: mcpMissingProviderMessage(explicit) };
  }

  return mcpProviderHasCredentials(explicit, startup?.baseURL)
    ? { ok: true }
    : { ok: false, message: mcpMissingProviderMessage(explicit) };
}

function resolveServerLlm(
  options: CreateMcpServerOptions,
  deps: McpServerDeps,
): MonkeyLLMConfig {
  if (!hasMcpStartupLlmOptions(options.llm)) {
    return deps.autoLLMConfig({ quality: 'balanced' });
  }
  return resolveMcpLlmConfig(options.llm, deps.autoLLMConfig);
}

/**
 * Create a configured `McpServer` instance with all five v1 tools registered.
 */
export function createMcpServer(options: CreateMcpServerOptions = {}): McpServer {
  assertMcpStartupLlmOptions(options.llm);
  const deps: McpServerDeps = { ...defaultDeps, ...options.deps };
  const defaultProjectDir = options.defaultProjectDir
    ? resolveProjectDir(options.defaultProjectDir)
    : undefined;

  const server = new McpServer({
    name: 'monkeytester',
    version: ENGINE_VERSION,
  });

  // ── 1. run_test ──────────────────────────────────────────────────────────
  server.registerTool(
    'run_test',
    {
      title: 'Run exploratory QA test',
      description:
        'Explore a web app URL with Playwright and your LLM, run planned journeys and page checks, '
        + 'and return compact confirmed bugs with evidence paths and fix prompts. Writes to <projectDir>/.monkeytest/.',
      inputSchema: {
        projectDir: z
          .string()
          .optional()
          .describe('Absolute path to the repo root (writes to <projectDir>/.monkeytest/).'),
        url: z.string().describe('Target http:// or https:// URL (e.g. http://localhost:3000).'),
        depth: z
          .enum(['basic', 'standard', 'deep', 'shallow'])
          .optional()
          .default('basic')
          .describe('Crawl depth preset: basic (default, Quick pass), standard, deep, or shallow.'),
        maxPages: z.number().int().positive().optional().describe('Override preset max pages to crawl.'),
        maxFlows: z.number().int().positive().optional().describe('Override preset max LLM flows.'),
        maxBugs: z.number().int().positive().optional().default(10).describe('Max bugs to return (most severe first).'),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .default(180_000)
          .describe('Hard timeout in milliseconds (default 180000).'),
        context: z.string().optional().describe('Optional application charter: product goals, journeys, or invariants.'),
        contextFile: z.string().optional().describe('Optional UTF-8 .md or .txt charter path. Combined with context when both are set.'),
        useSession: z.boolean().optional().describe('Reuse .monkeytest/auth/session.json. Does not accept a raw session token.'),
        usernameEnv: z.string().optional().describe('Environment variable NAME for the account. Not the account itself.'),
        passwordEnv: z.string().optional().describe('Environment variable NAME for the password. Not the password.'),
        loginUrl: z.string().optional().describe('Optional login path or same-origin URL.'),
        postLoginUrl: z.string().optional().describe('Optional stricter post-login URL proof.'),
        postLoginSelector: z.string().optional().describe('Optional stricter post-login selector proof.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args, extra) => {
      let releaseLock: (() => void) | undefined;
      try {
        const projectDir = resolveProjectDir(args.projectDir, defaultProjectDir);
        const url = validateHttpUrl(args.url);
        assertMcpAuthArgs(args as unknown as Record<string, unknown>);
        const monkeyDir = resolve(projectDir, '.monkeytest');

        const ready = llmReady(options, deps);
        if (!ready.ok) {
          throw new McpToolError('no_llm_key', ready.message);
        }
        const llm = resolveServerLlm(options, deps);
        const llmMeta = summarizeMcpLlm(llm);
        const preset = resolveDepthPreset(args.depth as DepthPresetName);
        const maxPages = args.maxPages ?? preset.maxPages;
        const maxFlows = args.maxFlows ?? preset.maxFlows;

        releaseLock = acquireRunLock(monkeyDir);
        const screenshotsDir = resolve(monkeyDir, 'shots');
        mkdirSync(screenshotsDir, { recursive: true });

        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, args.timeoutMs);

        const onClientAbort = () => controller.abort();
        extra.signal?.addEventListener('abort', onClientAbort, { once: true });

        const events = new EventBus();
        const progressToken = extra._meta?.progressToken;
        let progressStep = 0;
        const unsub = progressToken !== undefined
          ? events.on((evt) => {
              progressStep += 1;
              void extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: {
                    progressToken,
                    progress: progressStep,
                    message: `[${evt.phase}] ${evt.message}`,
                  },
                })
                .catch(() => undefined);
            })
          : () => undefined;

        try {
          const authArgs: McpAuthArgs = {
            useSession: args.useSession,
            usernameEnv: args.usernameEnv,
            passwordEnv: args.passwordEnv,
            loginUrl: args.loginUrl,
            postLoginUrl: args.postLoginUrl,
            postLoginSelector: args.postLoginSelector,
          };
          const authResolution = await resolveMcpAuth({ url, projectDir, args: authArgs });
          if (authResolution.kind === 'blocked') {
            const blocked = authBlockedRun(url, authResolution.result.metadata);
            const planFile = deps.savePlan({
              startUrl: url,
              siteType: 'unknown',
              flows: [],
              notes: authResolution.result.metadata.detail,
              auth: authResolution.result.metadata,
            }, { dir: monkeyDir, engine: ENGINE_LABEL });
            const { path: reportFile, id: runId } = deps.saveRun(blocked, {
              dir: monkeyDir,
              planRef: { path: planFile, createdAt: new Date().toISOString() },
              engine: ENGINE_LABEL,
            });
            const stored: StoredRun = {
              schema: 1,
              createdAt: new Date().toISOString(),
              engine: ENGINE_LABEL,
              id: runId,
              run: blocked,
            };
            return okResult(formatCompactRunReport(stored, {
              reportFile,
              maxBugs: args.maxBugs,
              pagesVisited: 0,
            }));
          }
          const auth = authResolution.kind === 'ready'
            ? authBindFromResolution(url, authResolution, authArgs)
            : undefined;

          const { siteMap, plan, run } = await deps.executePipeline({
            url,
            llm,
            screenshotsDir,
            maxPages,
            maxFlows,
            focus: preset.focus,
            pageTimeoutMs: preset.pageTimeoutMs,
            stepTimeoutMs: preset.stepTimeoutMs,
            flowTimeoutMs: preset.flowTimeoutMs,
            totalBudgetMs: preset.totalBudgetMs,
            depth: preset.id,
            context: args.context,
            contextFile: args.contextFile,
            projectDir,
            useSession: args.useSession,
            usernameEnv: args.usernameEnv,
            passwordEnv: args.passwordEnv,
            loginUrl: args.loginUrl,
            postLoginUrl: args.postLoginUrl,
            postLoginSelector: args.postLoginSelector,
            ...(auth ? { auth } : {}),
            events,
            signal: controller.signal,
          });

          if (timedOut) {
            throw new McpToolError(
              'timeout',
              `Test run exceeded timeoutMs (${args.timeoutMs} ms).`,
            );
          }

          if (siteMap.pages.length === 0) {
            throw new McpToolError(
              'unreachable_url',
              `Explorer loaded no pages from ${url}. Verify the server is running and reachable.`,
            );
          }

          const runWithLlm = { ...run, llm: llmMeta };
          const planFile = deps.savePlan(plan, { dir: monkeyDir, engine: ENGINE_LABEL });
          const { path: reportFile, id: runId } = deps.saveRun(runWithLlm, {
            dir: monkeyDir,
            planRef: { path: planFile, createdAt: new Date().toISOString() },
            engine: ENGINE_LABEL,
          });

          const stored: StoredRun = {
            schema: 1,
            createdAt: new Date().toISOString(),
            engine: ENGINE_LABEL,
            id: runId,
            run: runWithLlm,
          };

          const report = formatCompactRunReport(stored, {
            reportFile,
            maxBugs: args.maxBugs,
            pagesVisited: siteMap.pages.length,
          });
          return okResult(report);
        } finally {
          clearTimeout(timer);
          extra.signal?.removeEventListener('abort', onClientAbort);
          unsub();
        }
      } catch (err) {
        return handleError(err);
      } finally {
        releaseLock?.();
      }
    },
  );

  // ── 2. get_report ────────────────────────────────────────────────────────
  server.registerTool(
    'get_report',
    {
      title: 'Get stored test report',
      description: 'Load a stored monkeytester run from <projectDir>/.monkeytest/runs/ in compact form.',
      inputSchema: {
        projectDir: z
          .string()
          .optional()
          .describe('Absolute path to the repo root containing .monkeytest/.'),
        runId: z
          .string()
          .optional()
          .default('latest')
          .describe('Run id or "latest" (default).'),
        maxBugs: z
          .number()
          .int()
          .positive()
          .optional()
          .default(10)
          .describe('Max bugs to return (most severe first).'),
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    async (args) => {
      try {
        const projectDir = resolveProjectDir(args.projectDir, defaultProjectDir);
        const monkeyDir = resolve(projectDir, '.monkeytest');
        const stored = deps.loadRun(args.runId, { dir: monkeyDir });
        const report = formatCompactRunReport(stored, {
          reportFile: runFilePath(monkeyDir, stored.id),
          maxBugs: args.maxBugs,
        });
        return okResult(report);
      } catch (err) {
        return handleError(err);
      }
    },
  );

  // ── 3. list_runs ─────────────────────────────────────────────────────────
  server.registerTool(
    'list_runs',
    {
      title: 'List stored test runs',
      description: 'List stored monkeytester runs in <projectDir>/.monkeytest/runs/, newest first.',
      inputSchema: {
        projectDir: z
          .string()
          .optional()
          .describe('Absolute path to the repo root containing .monkeytest/.'),
        limit: z
          .number()
          .int()
          .positive()
          .optional()
          .default(10)
          .describe('Maximum number of runs to return (default 10).'),
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    async (args) => {
      try {
        const projectDir = resolveProjectDir(args.projectDir, defaultProjectDir);
        const monkeyDir = resolve(projectDir, '.monkeytest');
        const ids = deps.listRuns(monkeyDir).slice(0, args.limit);
        const items = ids.map((id) => {
          const stored = deps.loadRun(id, { dir: monkeyDir });
          return {
            runId: stored.id,
            startUrl: stored.run.startUrl,
            createdAt: stored.createdAt,
            outcome: stored.run.outcome ?? (stored.run.bugs.length > 0 ? 'bugs_found' : 'clean'),
            bugs: countBySeverity(stored.run.bugs),
          };
        });
        return okResult(items);
      } catch (err) {
        return handleError(err);
      }
    },
  );

  // ── 4. verify_bugs ───────────────────────────────────────────────────────
  server.registerTool(
    'verify_bugs',
    {
      title: 'Verify bug fixes',
      description:
        'Replay recorded bug traces from a stored run against the live app and report whether each bug is '
        + 'fixed, still_broken, flaky, healed, or blocked.',
      inputSchema: {
        projectDir: z
          .string()
          .optional()
          .describe('Absolute path to the repo root containing .monkeytest/.'),
        runId: z
          .string()
          .optional()
          .default('latest')
          .describe('Run id or "latest" (default).'),
        fingerprints: z
          .array(z.string().min(1))
          .optional()
          .describe('Optional list of canonical bug fingerprints to verify.'),
        repeat: z
          .number()
          .int()
          .positive()
          .optional()
          .default(1)
          .describe('How many times to replay each bug trace (default 1).'),
        heal: z
          .boolean()
          .optional()
          .default(false)
          .describe('Allow LLM locator healing if a recorded selector misses (default false).'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      let releaseLock: (() => void) | undefined;
      try {
        const projectDir = resolveProjectDir(args.projectDir, defaultProjectDir);
        const monkeyDir = resolve(projectDir, '.monkeytest');
        releaseLock = acquireRunLock(monkeyDir);

        const stored = deps.loadRun(args.runId, { dir: monkeyDir });
        const screenshotsDir = resolve(monkeyDir, 'shots');
        mkdirSync(screenshotsDir, { recursive: true });

        let llmConfig: MonkeyLLMConfig | undefined;
        if (args.heal) {
          const ready = llmReady(options, deps);
          if (!ready.ok) {
            throw new McpToolError('no_llm_key', ready.message);
          }
          llmConfig = resolveServerLlm(options, deps);
        } else if (llmReady(options, deps).ok) {
          try {
            llmConfig = resolveServerLlm(options, deps);
          } catch {
            llmConfig = undefined;
          }
        }

        const report = await deps.verifyBugs(stored.run, {
          screenshotsDir,
          headless: true,
          repeat: args.repeat,
          fingerprints: args.fingerprints,
          heal: args.heal,
          strictOracles: true,
          failOn5xx: true,
          ...(llmConfig ? { llm: createLLM(llmConfig.runner ?? llmConfig.planner) } : {}),
        });

        return okResult({
          runId: stored.id,
          stats: {
            fixed: report.stats.fixed,
            still_broken: report.stats.still_broken,
            flaky: report.stats.flaky,
            healed: report.stats.healed,
            blocked: report.stats.blocked,
          },
          results: report.results.map((r) => ({
            fingerprint: canonicalFingerprint(r),
            title: r.title,
            severity: r.severity,
            verdict: r.verdict,
            fired: r.fired,
            repeat: r.repeat,
            detail: r.detail,
          })),
        });
      } catch (err) {
        return handleError(err);
      } finally {
        releaseLock?.();
      }
    },
  );

  // ── 5. diff_runs ─────────────────────────────────────────────────────────
  server.registerTool(
    'diff_runs',
    {
      title: 'Diff two test runs',
      description: 'Compare two stored runs by stable bug fingerprint to see new, fixed, persisting, and regressed bugs.',
      inputSchema: {
        projectDir: z
          .string()
          .optional()
          .describe('Absolute path to the repo root containing .monkeytest/.'),
        base: z
          .string()
          .optional()
          .default('prev')
          .describe('Base run id, "prev" (default), or "latest".'),
        head: z
          .string()
          .optional()
          .default('latest')
          .describe('Head run id, "latest" (default), or "prev".'),
        maxBugs: z
          .number()
          .int()
          .positive()
          .optional()
          .default(10)
          .describe('Max bugs per category to return (default 10).'),
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    async (args) => {
      try {
        const projectDir = resolveProjectDir(args.projectDir, defaultProjectDir);
        const monkeyDir = resolve(projectDir, '.monkeytest');
        const ids = deps.listRuns(monkeyDir);
        const baseId = resolveRunId(args.base, ids);
        const headId = resolveRunId(args.head, ids);

        const baseRun = deps.loadRun(baseId, { dir: monkeyDir });
        const headRun = deps.loadRun(headId, { dir: monkeyDir });
        const diff = diffRuns(baseRun.run, headRun.run);

        const baseVideos = flowVideoMap(baseRun.run);
        const headVideos = flowVideoMap(headRun.run);

        return okResult({
          base: baseId,
          head: headId,
          summary: summariseDiff(diff),
          stats: diff.stats,
          newBugs: diff.newBugs.slice(0, args.maxBugs).map((e) => formatCompactBug(e.bug, headVideos)),
          fixedBugs: diff.fixedBugs.slice(0, args.maxBugs).map((e) => formatCompactBug(e.bug, baseVideos)),
          regressedBugs: diff.regressedBugs.slice(0, args.maxBugs).map((e) => formatCompactBug(e.bug, headVideos)),
        });
      } catch (err) {
        return handleError(err);
      }
    },
  );

  return server;
}

/**
 * Start the MCP server on stdio. Redirects `console.log` to `console.error`
 * so stray engine logs never corrupt the JSON-RPC stream on stdout.
 */
export async function startMcpServer(options: CreateMcpServerOptions = {}): Promise<void> {
  // stdout carries JSON-RPC only. Route any stray console.log to stderr.
  // eslint-disable-next-line no-console
  console.log = (...args: unknown[]) => console.error(...args);

  const server = createMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
