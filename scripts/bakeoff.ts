/**
 * Compare planner models on the same URLs.
 *
 *   npx tsx scripts/bakeoff.ts \
 *     --urls https://jewellerycasting08.lovable.app/?mode=signin,https://the-internet.herokuapp.com/ \
 *     --models gpt-4o-mini,gpt-4o \
 *     --out bakeoff.json
 *
 * Each run writes one JSON record, then the process prints a comparison table.
 * Page summaries stay on the cheap explorer model. Only the planner model changes.
 *
 * v0.1 benchmark flags (optional):
 *   --depths basic,standard,deep
 *   --runs 3
 *   --reset-url http://127.0.0.1:3100/api/reset
 *   --manifest path/to/manifest.json
 */

import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Monkey } from '../src/monkey.js';
import { BASIC_PRESET, resolveDepthPreset, type DepthPreset } from '../src/depth.js';
import { estimateCostUsd, MODEL_PRICES, type TokenCostStep } from '../src/llm/prices.js';
import { isOwnAutomationBug } from '../src/automation/signatures.js';
import { findUncrawledReferences } from '../src/planner/inventory.js';
import type { BugReport, LLMUsageEvent, RunResult, TestPlan } from '../src/types.js';
import { credentialsComplete, resolveCliAuthSecrets } from '../src/auth/demoCredentials.js';
import {
  parseRoutingFlag,
  resolveBakeoffRoute,
  type BakeoffRouting,
} from './bakeoff-route.js';

export {
  OPENROUTER_BASE_URL,
  XAI_BASE_URL,
  modelLooksLikeOpenRouterSlug,
  parseBakeoffModel,
  parseRoutingFlag,
  resolveBakeoffLLMConfig,
  resolveBakeoffRoute,
  toOpenRouterSlug,
} from './bakeoff-route.js';
import {
  aggregateTrials,
  parseManifest,
  renderLeaderboardHtml,
  renderLeaderboardMarkdown,
  classifyTrialValidity,
  scoreTrial,
  type AggregateMetrics,
  type GroundTruthManifest,
  type TrialMetrics,
} from './bakeoff-score.js';

interface BakeoffRow {
  url: string;
  plannerModel: string;
  /** Depth preset id. `basic` when `--depths` is omitted. */
  depth: string;
  /** 1-based repetition when `--runs` is greater than 1. */
  run: number;
  caseCount: number;
  /** Confirmed bugs. Suggestions are not included. */
  realBugs: number;
  realBugTitles: string[];
  /** Style notes and third-party page errors. Not bugs. */
  suggestions: number;
  suggestionTitles: string[];
  inventedFlows: number;
  invented: { id: string; name: string; reason: string }[];
  falsePositiveCandidates: number;
  falsePositiveTitles: string[];
  plannerFallback: boolean;
  plannerFallbackReason?: string;
  warnings: string[];
  plannerLatencyMs: number;
  wallTimeMs: number;
  promptTokens: number;
  completionTokens: number;
  /** Each LLM call priced at that call's model. Null if any model has no price row. */
  costUsd: number | null;
  /** Per-call token rows, in order, before they are summed. */
  steps: TokenCostStep[];
  screenshotsDir: string;
  valid: boolean;
  invalidReason?: string;
  groundTruth?: TrialMetrics;
}

export const DEFAULT_PLANNER_TIMEOUT_MS = 120_000;

export function parsePlannerTimeoutMs(raw: string | undefined, fallback = DEFAULT_PLANNER_TIMEOUT_MS): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error('--planner-timeout-ms must be a positive integer.');
  }
  return value;
}

function gitCommitSha(): string {
  try {
    return execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function arg(name: string, argv: string[]): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  return argv[index + 1];
}

function list(value: string | undefined): string[] {
  return (value || '').split(',').map(item => item.trim()).filter(Boolean);
}

function positiveInt(name: string, argv: string[], fallback: number): number {
  const raw = arg(name, argv);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`${name} must be a positive integer.`);
    process.exit(2);
  }
  return value;
}

function modelFromProvider(provider: string): string {
  const index = provider.indexOf(':');
  return index === -1 ? provider : provider.slice(index + 1);
}

function isFalsePositiveCandidate(bug: BugReport): boolean {
  if (isOwnAutomationBug(bug)) return true;
  if (bug.severity === 'minor') return true;
  const text = `${bug.title}\n${bug.observed}`;
  return /autocomplete|tap target|viewport|meta description|h1/i.test(text);
}

export function resolveBakeoffAuth(
  argv: string[],
  manifest?: GroundTruthManifest,
  env: NodeJS.ProcessEnv = process.env,
): { email: string; password: string } | undefined {
  const fromFlags = resolveCliAuthSecrets({
    authEmail: arg('--auth-email', argv),
    authPassword: arg('--auth-password', argv),
    env,
  });
  if (credentialsComplete(fromFlags)) return { email: fromFlags.email, password: fromFlags.password };
  const extra = manifest as GroundTruthManifest & {
    auth?: { email?: string; password?: string };
    credentials?: { email?: string; password?: string };
    testAuth?: { email?: string; password?: string };
  } | undefined;
  const supplied = extra?.auth || extra?.credentials || extra?.testAuth;
  if (supplied?.email && supplied?.password) return { email: supplied.email, password: supplied.password };
  return undefined;
}

function loadManifest(path: string | undefined): GroundTruthManifest | undefined {
  if (!path) return undefined;
  try {
    const raw = JSON.parse(readFileSync(resolve(path), 'utf8')) as GroundTruthManifest & {
      auth?: { email?: string; password?: string };
      credentials?: { email?: string; password?: string };
      testAuth?: { email?: string; password?: string };
    };
    const parsed = parseManifest(raw);
    return Object.assign(parsed, {
      ...(raw.auth ? { auth: raw.auth } : {}),
      ...(raw.credentials ? { credentials: raw.credentials } : {}),
      ...(raw.testAuth ? { testAuth: raw.testAuth } : {}),
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}

function resolveDepths(raw: string | undefined): DepthPreset[] {
  const names = list(raw);
  const ids = names.length > 0 ? names : ['basic'];
  try {
    return ids.map(name => resolveDepthPreset(name));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}

async function resetFixture(resetUrl: string | undefined): Promise<void> {
  if (!resetUrl) return;
  const response = await fetch(resetUrl, { method: 'POST' });
  if (!response.ok) {
    throw new Error(`POST ${resetUrl} failed with HTTP ${response.status}`);
  }
}

function runOptionsFor(preset: DepthPreset): {
  maxPages: number;
  maxFlows: number;
  minFlows: number;
  focus?: DepthPreset['focus'];
  pageTimeoutMs?: number;
  stepTimeoutMs?: number;
  flowTimeoutMs?: number;
  totalBudgetMs?: number;
} {
  if (preset.id === 'basic') {
    return {
      maxPages: BASIC_PRESET.pages,
      maxFlows: BASIC_PRESET.llmFlows,
      minFlows: BASIC_PRESET.llmFlows,
      focus: 'forms-search-cta',
      pageTimeoutMs: BASIC_PRESET.pageTimeoutMs,
      stepTimeoutMs: BASIC_PRESET.stepTimeoutMs,
      flowTimeoutMs: BASIC_PRESET.flowTimeoutMs,
      totalBudgetMs: BASIC_PRESET.totalBudgetMs,
    };
  }
  return {
    maxPages: preset.maxPages,
    maxFlows: preset.maxFlows,
    minFlows: preset.maxFlows,
    focus: preset.focus,
    pageTimeoutMs: preset.pageTimeoutMs,
    stepTimeoutMs: preset.stepTimeoutMs,
    flowTimeoutMs: preset.flowTimeoutMs,
    totalBudgetMs: preset.totalBudgetMs,
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log('npx tsx scripts/bakeoff.ts --urls <url>[,<url>...] --models <id>[,<id>...] [--runs N] [--depths basic,standard,deep] [--routing auto|direct|openrouter] [--planner-timeout-ms 120000] [--allow-invalid] [--reset-url <url>] [--manifest manifest.json] [--out bakeoff.json] [--auth-email <email>] [--auth-password <pw>] [--no-demo-credentials]');
    console.log('Direct keys: OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY / GOOGLE_API_KEY, XAI_API_KEY, GROQ_API_KEY, MISTRAL_API_KEY.');
    console.log('OpenRouter: OPENROUTER_API_KEY. --models may use openai/gpt-5, anthropic:claude-sonnet-4-5, or openrouter:openai/gpt-5.');
    return;
  }
  const urls = list(arg('--urls', argv));
  const models = list(arg('--models', argv));
  const runs = positiveInt('--runs', argv, 1);
  const depths = resolveDepths(arg('--depths', argv));
  const resetUrl = arg('--reset-url', argv);
  const manifest = loadManifest(arg('--manifest', argv));
  const outPath = resolve(arg('--out', argv) || 'bakeoff.json');
  const depthsExplicit = arg('--depths', argv) !== undefined;
  let routing: BakeoffRouting = 'auto';
  try {
    routing = parseRoutingFlag(arg('--routing', argv));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
  let plannerTimeoutMs = DEFAULT_PLANNER_TIMEOUT_MS;
  try {
    plannerTimeoutMs = parsePlannerTimeoutMs(arg('--planner-timeout-ms', argv));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
  const allowInvalid = argv.includes('--allow-invalid');
  const useDemoCredentials = !argv.includes('--no-demo-credentials');
  const bakeoffAuth = resolveBakeoffAuth(argv, manifest);
  if (urls.length === 0 || models.length === 0) {
    console.error('Pass --urls and --models, comma-separated.');
    process.exit(2);
  }

  const rows: BakeoffRow[] = [];
  for (const url of urls) {
    for (const requestedModel of models) {
      let route;
      try {
        route = resolveBakeoffRoute(requestedModel, routing);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(2);
      }
      const plannerModel = route.plannerModel;
      const base = route.llm;
      for (const preset of depths) {
        const limits = runOptionsFor(preset);
        for (let runIndex = 1; runIndex <= runs; runIndex += 1) {
          await resetFixture(resetUrl);
          const steps: TokenCostStep[] = [];
          const onUsage = (event: LLMUsageEvent) => {
            steps.push({
              model: modelFromProvider(event.provider),
              promptTokens: event.inputTokens || 0,
              completionTokens: event.outputTokens || 0,
              cachedTokens: event.cachedInputTokens,
            });
          };
          const sink = <T extends { onUsage?: typeof onUsage }>(config: T): T => ({ ...config, onUsage });
          const monkey = new Monkey({
            plannerModel,
            depth: preset.id,
            llm: {
              explorer: sink(base.explorer),
              planner: sink(base.planner),
              runner: sink(base.runner ?? base.explorer),
            },
          });
          const screenshotsDir = depthsExplicit
            ? resolve('.monkeytest/bakeoff', slug(url), slug(plannerModel), preset.id, `run-${runIndex}`)
            : resolve('.monkeytest/bakeoff', slug(url), slug(plannerModel), `run-${runIndex}`);
          mkdirSync(screenshotsDir, { recursive: true });
          const wallStart = Date.now();
          let siteMap;
          let plan;
          let run;
          let trialError: string | undefined;
          try {
            ({ siteMap, plan, run } = await monkey.executeAndTriage(url, {
              plannerTimeoutMs,
              depth: preset.id,
              credentialsAvailable: Boolean(bakeoffAuth),
              useDemoCredentials,
              ...(bakeoffAuth ? { testAuth: bakeoffAuth } : {}),
              explore: {
                maxPages: limits.maxPages,
                pageTimeoutMs: limits.pageTimeoutMs,
                headless: true,
                screenshotsDir,
              },
              plan: {
                maxFlows: limits.maxFlows,
                minFlows: limits.minFlows,
                maxPages: limits.maxPages,
                depth: preset.id,
                credentialsAvailable: Boolean(bakeoffAuth) || useDemoCredentials,
                ...(limits.focus ? { focus: limits.focus } : {}),
              },
              run: {
                screenshotsDir,
                headless: true,
                recordVideo: false,
                stepTimeoutMs: limits.stepTimeoutMs,
                flowTimeoutMs: limits.flowTimeoutMs,
                totalBudgetMs: limits.totalBudgetMs,
                depth: preset.id,
              },
            }));
          } catch (err) {
            trialError = err instanceof Error ? err.message : String(err);
          }
          const wallTimeMs = Date.now() - wallStart;
          if (!siteMap || !plan || !run) {
            const validity = classifyTrialValidity({ error: trialError ?? 'api_error' });
            const row: BakeoffRow = {
              url,
              plannerModel,
              depth: preset.id,
              run: runIndex,
              caseCount: 0,
              realBugs: 0,
              realBugTitles: [],
              suggestions: 0,
              suggestionTitles: [],
              inventedFlows: 0,
              invented: [],
              falsePositiveCandidates: 0,
              falsePositiveTitles: [],
              plannerFallback: false,
              warnings: trialError ? [trialError] : [],
              plannerLatencyMs: 0,
              wallTimeMs,
              promptTokens: steps.reduce((sum, step) => sum + step.promptTokens, 0),
              completionTokens: steps.reduce((sum, step) => sum + step.completionTokens, 0),
              costUsd: estimateCostUsd(steps),
              steps,
              screenshotsDir,
              valid: false,
              invalidReason: validity.invalidReason ?? 'api_error',
            };
            rows.push(row);
            console.log(`\n${url} · ${plannerModel} · run ${runIndex}: INVALID (${row.invalidReason})`);
            continue;
          }
          const scored = scoreBakeoff(run, plan);
          const invented = inventedFlows(plan, siteMap);
          const costUsd = estimateCostUsd(steps);
          const reported = run.bugs.filter(bug => !isOwnAutomationBug(bug));
          const validity = classifyTrialValidity({
            plannerFallback: scored.plannerFallback,
            plannerFallbackReason: scored.plannerFallbackReason,
            error: trialError,
            warnings: [...(scored.warnings ?? []), ...(run.outcome_detail ? [run.outcome_detail] : [])],
          });
          const groundTruth = manifest
            ? scoreTrial({
              reported,
              manifest,
              costUsd,
              wallClockSec: wallTimeMs / 1000,
              plannerFallback: scored.plannerFallback,
              plannerFallbackReason: scored.plannerFallbackReason,
              error: trialError,
              warnings: scored.warnings,
            })
            : undefined;
          const row: BakeoffRow = {
            url,
            plannerModel,
            depth: preset.id,
            run: runIndex,
            caseCount: plan.flows.length,
            realBugs: scored.realBugs,
            realBugTitles: scored.realBugTitles,
            suggestions: scored.suggestions,
            suggestionTitles: scored.suggestionTitles,
            inventedFlows: invented.length,
            invented: invented.slice(0, 20),
            falsePositiveCandidates: scored.falsePositiveCandidates,
            falsePositiveTitles: scored.falsePositiveTitles,
            plannerFallback: scored.plannerFallback,
            ...(scored.plannerFallbackReason ? { plannerFallbackReason: scored.plannerFallbackReason } : {}),
            warnings: scored.warnings,
            plannerLatencyMs: plan.plannerLatencyMs ?? 0,
            wallTimeMs,
            promptTokens: steps.reduce((sum, step) => sum + step.promptTokens, 0),
            completionTokens: steps.reduce((sum, step) => sum + step.completionTokens, 0),
            costUsd,
            steps,
            screenshotsDir,
            valid: groundTruth ? groundTruth.valid : validity.valid,
            ...((groundTruth?.invalidReason ?? validity.invalidReason)
              ? { invalidReason: groundTruth?.invalidReason ?? validity.invalidReason }
              : {}),
            ...(groundTruth ? { groundTruth } : {}),
          };
          rows.push(row);
          writeRunArtifact(outPath, row, run, screenshotsDir);
          const partial = { prices: MODEL_PRICES, runs: rows };
          mkdirSync(dirname(outPath), { recursive: true });
          writeFileSync(outPath, JSON.stringify(partial, null, 2));
          const fallback = row.plannerFallback ? ' fallback' : '';
          const invalid = row.valid ? '' : ` INVALID (${row.invalidReason})`;
          const depthLabel = depthsExplicit || preset.id !== 'basic' ? ` · ${preset.id}` : '';
          console.log(`\n${url} · ${plannerModel}${depthLabel} · run ${runIndex}: ${row.caseCount} cases, ${row.realBugs} real bugs, ${row.suggestions} suggestions${fallback}${invalid}, ${row.wallTimeMs}ms`);
        }
      }
    }
  }

  const aggregates = aggregateRows(rows, manifest?.bugs.length ?? 0);
  const report = {
    provenance: {
      gitCommit: gitCommitSha(),
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      routing,
      depths: depths.map(preset => preset.id),
      runs,
      plannerTimeoutMs,
      manifestSchema: manifest?.schema ?? null,
      manifestVersion: manifest?.version ?? null,
    },
    prices: MODEL_PRICES,
    runs: rows,
    ...(manifest ? { manifest: { schema: manifest.schema, app: manifest.app, version: manifest.version, fpGateMax: manifest.fpGateMax ?? 0.10 }, aggregates } : { aggregates }),
  };
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  writeSummaryArtifacts(outPath, report, aggregates, true);
  printTable(rows);
  printGroundTruthTable(aggregates);
  console.log(`\nWrote ${outPath}`);
  const starved = aggregates.filter(row => row.validRuns === 0);
  if (starved.length > 0 && !allowInvalid) {
    console.error(`No valid trials for: ${starved.map(row => `${row.model}/${row.depth}`).join(', ')}. Pass --allow-invalid to exit 0.`);
    process.exit(4);
  }
}

export function scoreBakeoff(run: RunResult, plan: TestPlan): {
  realBugs: number;
  realBugTitles: string[];
  suggestions: number;
  suggestionTitles: string[];
  falsePositiveCandidates: number;
  falsePositiveTitles: string[];
  plannerFallback: boolean;
  plannerFallbackReason?: string;
  warnings: string[];
} {
  const real = run.bugs.filter(bug => !isOwnAutomationBug(bug));
  const candidates = run.bugs.filter(isFalsePositiveCandidate);
  const suggestions = run.suggestions ?? [];
  return {
    realBugs: real.length,
    realBugTitles: real.map(bug => bug.title).slice(0, 12),
    suggestions: suggestions.length,
    suggestionTitles: suggestions.map(item => item.title).slice(0, 12),
    falsePositiveCandidates: candidates.length,
    falsePositiveTitles: candidates.map(bug => bug.title).slice(0, 12),
    plannerFallback: plan.plannerFallback === true,
    ...(plan.plannerFallbackReason ? { plannerFallbackReason: plan.plannerFallbackReason } : {}),
    warnings: run.warnings ?? [],
  };
}

function inventedFlows(plan: TestPlan, siteMap: Parameters<typeof findUncrawledReferences>[1]) {
  const dropped = plan.droppedFlows ?? [];
  const still = findUncrawledReferences(plan.flows, siteMap);
  return [...dropped, ...still];
}

function artifactRoot(outPath: string): string {
  return resolve(dirname(outPath), 'bakeoff-artifacts');
}

function writeRunArtifact(outPath: string, row: BakeoffRow, run: RunResult, screenshotsDir: string): void {
  const dir = resolve(
    artifactRoot(outPath),
    slug(row.url),
    slug(row.plannerModel),
    row.depth,
    `run-${row.run}`,
  );
  mkdirSync(dir, { recursive: true });
  const screenshots = [
    ...run.bugs.flatMap(bug => bug.evidence?.screenshots ?? []),
    ...run.flows.flatMap(flow => flow.steps.map(step => step.screenshotPath).filter((path): path is string => Boolean(path))),
  ];
  writeFileSync(resolve(dir, 'run.json'), JSON.stringify({
    ...row,
    screenshotsDir,
    screenshots: [...new Set(screenshots)],
    bugs: run.bugs,
  }, null, 2));
}

function aggregateRows(rows: BakeoffRow[], bugCount: number): AggregateMetrics[] {
  const groups = new Map<string, BakeoffRow[]>();
  for (const row of rows) {
    const key = `${row.plannerModel}\t${row.depth}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return [...groups.entries()].map(([key, group]) => {
    const [model, depth] = key.split('\t');
    const trials = group.map(row => row.groundTruth ?? {
      valid: row.valid,
      ...(row.invalidReason ? { invalidReason: row.invalidReason } : {}),
      recall: 0,
      falsePositiveRate: 0,
      fpGatePassed: false,
      precision: null,
      uniqueMatchedBugs: 0,
      truePositives: 0,
      falsePositives: 0,
      totalReported: 0,
      matchedBugIds: [],
      unmatchedTitles: [],
      controlViolations: [],
      costPerRunUsd: row.costUsd,
      costPerRealBugUsd: null,
      wallClockSec: row.wallTimeMs / 1000,
      matches: [],
    } satisfies TrialMetrics);
    return aggregateTrials(model, depth, trials, bugCount);
  });
}

function writeSummaryArtifacts(
  outPath: string,
  report: unknown,
  aggregates: AggregateMetrics[],
  scored: boolean,
): void {
  const root = artifactRoot(outPath);
  mkdirSync(root, { recursive: true });
  writeFileSync(resolve(root, 'summary.json'), JSON.stringify(report, null, 2));
  if (!scored) return;
  writeFileSync(resolve(root, 'leaderboard.md'), renderLeaderboardMarkdown(aggregates));
  writeFileSync(resolve(root, 'leaderboard.html'), renderLeaderboardHtml(aggregates));
  writeFileSync(resolve(dirname(outPath), 'leaderboard.md'), renderLeaderboardMarkdown(aggregates));
  writeFileSync(resolve(dirname(outPath), 'leaderboard.html'), renderLeaderboardHtml(aggregates));
}

function printTable(rows: BakeoffRow[]): void {
  const header = ['url', 'model', 'run', 'cases', 'real bugs', 'suggestions', 'fallback', 'invented', 'fp candidates', 'planner ms', 'wall s', 'prompt', 'completion', 'usd'];
  const body = rows.map(row => [
    row.url,
    row.plannerModel,
    String(row.run),
    String(row.caseCount),
    String(row.realBugs),
    String(row.suggestions),
    row.plannerFallback ? 'yes' : 'no',
    String(row.inventedFlows),
    String(row.falsePositiveCandidates),
    String(row.plannerLatencyMs),
    (row.wallTimeMs / 1000).toFixed(1),
    String(row.promptTokens),
    String(row.completionTokens),
    row.costUsd === null ? 'n/a' : row.costUsd.toFixed(4),
  ]);
  const widths = header.map((cell, index) => Math.max(cell.length, ...body.map(line => line[index].length)));
  const format = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index])).join('  ');
  console.log(`\n${format(header)}`);
  console.log(widths.map(width => '-'.repeat(width)).join('  '));
  for (const line of body) console.log(format(line));
}

function printGroundTruthTable(aggregates: AggregateMetrics[]): void {
  console.log(`\n${renderLeaderboardMarkdown(aggregates)}`);
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'run';
}

const entry = process.argv[1] || '';
if (entry.endsWith('bakeoff.ts') || entry.endsWith('bakeoff.js')) {
  main().catch(err => {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(3);
  });
}
