/**
 * Replay each known bug's trace and decide whether it is fixed.
 *
 * Deterministic bugs (page errors, console errors, HTTP >= 400, locator /
 * interaction failures) never call an LLM. Pass `heal: true` plus an `llm`
 * to re-resolve a step whose recorded locator no longer matches; that
 * attempt is marked `healed` when the original failure does not come back.
 *
 * Semantic / visual bugs are re-checked with `llm` when one is provided.
 * Without an LLM they are `blocked`, never falsely `fixed`.
 */

import type { Browser } from 'playwright';
import { launchFencedBrowser } from '../auth/egress.js';
import { publicMetadata } from '../auth/report.js';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BugReport, BugTrace, FlowTrace, RunResult } from '../types.js';
import { bugMatchesFingerprint } from '../diff/index.js';
import { replayTraces, type ReplayOptions } from '../runner/replay.js';
import type { AuthBindInput } from '../auth/bind.js';
import type { AuthPublicMetadata } from '../auth/contract.js';
import {
  aggregateVerdict,
  classifyAttempt,
  verifyExitCode,
  type VerifyAttempt,
  type VerifyVerdict,
} from './verdict.js';
import { bugFailureKind, replayShowsOriginalSignal } from './signals.js';
import { judgeSemanticReplay, SEMANTIC_NO_LLM_DETAIL } from './semantic.js';

export interface VerifyOptions extends ReplayOptions {
  /** Fresh in-memory session. A signed-in source run is not replayed without one. */
  auth?: AuthBindInput;
  /** How many times to replay each bug. Default 1. */
  repeat?: number;
  /** When set, only bugs with these fingerprints are checked. */
  fingerprints?: string[];
  /** Explicit bug list. Defaults to `run.bugs` (after the fingerprint filter). */
  bugs?: BugReport[];
}

export interface BugVerdict {
  /** Legacy v1 hash. Hosts that stored `bug.fingerprint` can keep comparing it. */
  fingerprint: string;
  /** Stable hash when the bug was triaged with v2. */
  fingerprintV2?: string;
  bugId: string;
  title: string;
  severity: BugReport['severity'];
  verdict: VerifyVerdict;
  attempts: VerifyAttempt[];
  /** How many attempts reproduced the bug. */
  fired: number;
  repeat: number;
  detail: string;
}

export interface VerifyReport {
  repeat: number;
  heal: boolean;
  results: BugVerdict[];
  stats: {
    total: number;
    fixed: number;
    still_broken: number;
    flaky: number;
    healed: number;
    blocked: number;
  };
  /** 1 when any bug is `still_broken` or `flaky`; otherwise 0. */
  exitCode: 0 | 1;
  /** Set when this verify was signed in or refused for lack of a new session. */
  auth?: AuthPublicMetadata;
}

export async function verifyBugs(run: RunResult, opts: VerifyOptions): Promise<VerifyReport> {
  if (run.auth?.outcome === 'authenticated' && !opts.storageState) {
    const repeat = opts.repeat ?? 1;
    const results: BugVerdict[] = (opts.bugs ?? run.bugs).map(bug => ({
      fingerprint: bug.fingerprint,
      fingerprintV2: bug.fingerprintV2,
      bugId: bug.id,
      title: bug.title,
      severity: bug.severity,
      attempts: Array.from({ length: repeat }, () => 'blocked' as const),
      verdict: 'blocked' as const,
      fired: 0,
      repeat,
      detail: 'Signed-in verify needs a new session. The previous session was not copied. This is not a fix.',
    }));
    const report: VerifyReport = {
      repeat,
      heal: opts.heal === true,
      results,
      stats: { total: results.length, fixed: 0, still_broken: 0, flaky: 0, healed: 0, blocked: results.length },
      exitCode: 1,
      auth: run.auth,
    };
    return report;
  }
  const repeat = opts.repeat ?? 1;
  if (!Number.isInteger(repeat) || repeat < 1){
    throw new Error(`verify repeat must be a positive integer (got ${repeat})`);
  }

  const wanted = opts.fingerprints ? new Set(opts.fingerprints) : undefined;
  const bugs = (opts.bugs ?? run.bugs).filter(bug => !wanted || [...wanted].some(fp => bugMatchesFingerprint(bug, fp)));

  const screenshotsDir = resolve(opts.screenshotsDir);
  mkdirSync(screenshotsDir, { recursive: true });

  const results: BugVerdict[] = [];
  const needsBrowser = bugs.some(bug => (bug.trace?.steps.length ?? 0) > 0);
  let browser = opts.browser;
  let egressPin = opts.egressPin;
  if (needsBrowser && !browser) {
    const launch = await launchFencedBrowser({
      headless: opts.headless ?? true,
      policy: opts.storageState && opts.authOrigin ? opts.authOrigin : undefined,
      ...(opts.egressProxy !== undefined ? { egressProxy: opts.egressProxy } : {}),
      ...(opts.allowHostedAuthWithoutProxy !== undefined ? { allowHostedAuthWithoutProxy: opts.allowHostedAuthWithoutProxy } : {}),
    });
    if (!launch.ok) {
      return {
        repeat,
        heal: opts.heal === true,
        results: [],
        stats: { total: 0, fixed: 0, still_broken: 0, flaky: 0, healed: 0, blocked: 0 },
        exitCode: 1,
        auth: publicMetadata({
          mode: 'session',
          outcome: launch.outcome,
          policy: opts.authOrigin ?? { targetOrigin: 'https://invalid.invalid', idpOrigins: [] },
          custody: 'in-memory',
          detail: launch.detail,
        }),
      };
    }
    browser = launch.browser;
    egressPin = launch.pin ?? egressPin;
  }
  const ownsBrowser = needsBrowser && !opts.browser;
  const stop = () => { void browser?.close().catch(() => {}); };
  opts.signal?.addEventListener('abort', stop, { once: true });

  try {
    for (const bug of bugs){
      if (opts.signal?.aborted) break;
      results.push(await verifyOne(run, bug, { ...opts, screenshotsDir, browser, egressPin }, repeat));
    }
  } finally {
    opts.signal?.removeEventListener('abort', stop);
    if (ownsBrowser) await browser?.close().catch(() => {});
  }

  const stats = {
    total: results.length,
    fixed: results.filter(r => r.verdict === 'fixed').length,
    still_broken: results.filter(r => r.verdict === 'still_broken').length,
    flaky: results.filter(r => r.verdict === 'flaky').length,
    healed: results.filter(r => r.verdict === 'healed').length,
    blocked: results.filter(r => r.verdict === 'blocked').length,
  };
  const report: VerifyReport = {
    repeat,
    heal: opts.heal === true,
    results,
    stats,
    exitCode: 0,
    ...(opts.storageState && opts.authOrigin ? {
      auth: publicMetadata({
        mode: 'session',
        outcome: 'authenticated',
        policy: opts.authOrigin,
        custody: 'in-memory',
        detail: 'Signed in for this process only. The session was not written on this report.',
      }),
    } : {}),
  };
  report.exitCode = verifyExitCode(report);
  return report;
}

async function verifyOne(
  run: RunResult,
  bug: BugReport,
  opts: VerifyOptions & { browser?: Browser },
  repeat: number,
): Promise<BugVerdict> {
  const base = {
    fingerprint: bug.fingerprint,
    fingerprintV2: bug.fingerprintV2,
    bugId: bug.id,
    title: bug.title,
    severity: bug.severity,
    repeat,
  };

  const trace = flowTraceForBug(run, bug);
  if (!trace){
    const attempts = Array.from({ length: repeat }, () => 'blocked' as const);
    return {
      ...base,
      verdict: 'blocked',
      attempts,
      fired: 0,
      detail: 'No trace was recorded for this bug (run predates trace capture, or the failure had no resolved actions).',
    };
  }

  const failingIndex = trace.steps[trace.steps.length - 1]?.index ?? 0;
  const attempts: VerifyAttempt[] = [];
  const details: string[] = [];

  for (let n = 0; n < repeat; n++){
    const replayed = await replayTraces([trace], {
      ...opts,
      recordVideo: opts.recordVideo ?? false,
      // Verify must see the same runtime oracles as a live CLI/MCP run.
      strictOracles: opts.strictOracles !== false,
      failOn5xx: opts.failOn5xx !== false,
    });
    const flow = replayed.flows[0];
    const steps = flow ? replayStepsForVerify(flow) : [];
    if (!flow || flow.status === 'error' && steps.length === 0){
      attempts.push('blocked');
      details.push(flow?.failureReason || 'Replay failed before any step.');
      continue;
    }
    const classified = await classifyReplay(bug, steps, failingIndex, opts);
    attempts.push(classified.outcome);
    details.push(classified.detail);
  }

  const verdict = aggregateVerdict(attempts);
  const fired = attempts.filter(attempt => attempt === 'still_broken').length;
  return {
    ...base,
    verdict,
    attempts,
    fired,
    detail: summariseDetails(verdict, details),
  };
}

function flowTraceForBug(run: RunResult, bug: BugReport): FlowTrace | undefined {
  const prefix: BugTrace | undefined = bug.trace;
  if (!prefix || prefix.steps.length === 0) return undefined;
  const flow = run.flows.find(item => item.flowId === prefix.flowId);
  return {
    version: 1,
    flowId: prefix.flowId,
    name: flow?.name || bug.affectedFlow || prefix.flowId,
    description: flow?.description,
    kind: flow?.kind,
    startUrl: prefix.startUrl || flow?.startUrl || run.startUrl,
    expectation: flow?.trace?.expectation,
    steps: prefix.steps,
  };
}

function replayStepsForVerify(flow: {
  steps: {
    index: number;
    action: string;
    expectation?: string;
    status: TraceStepStatus;
    observation: string;
    tool?: string;
    error?: string;
    resolution?: 'recorded' | 'healed';
    durationMs?: number;
    consoleErrors?: FlowTrace['steps'][number]['consoleErrors'];
    networkFailures?: FlowTrace['steps'][number]['networkFailures'];
    pageText?: string;
    screenshotPath?: string;
  }[];
  trace?: FlowTrace;
}): FlowTrace['steps'] {
  const byIndex = new Map<number, FlowTrace['steps'][number]>();
  for (const step of flow.trace?.steps ?? []) byIndex.set(step.index, { ...step });
  for (const step of flow.steps) {
    const existing = byIndex.get(step.index);
    byIndex.set(step.index, {
      ...(existing ?? {
        index: step.index,
        tool: (step.tool || 'noop') as FlowTrace['steps'][number]['tool'],
        status: step.status,
      }),
      index: step.index,
      action: step.action || existing?.action,
      expectation: step.expectation ?? existing?.expectation,
      tool: (step.tool || existing?.tool || 'noop') as FlowTrace['steps'][number]['tool'],
      status: step.status,
      observation: step.observation || existing?.observation,
      error: step.error ?? existing?.error,
      durationMs: step.durationMs ?? existing?.durationMs,
      resolution: step.resolution ?? existing?.resolution,
      consoleErrors: step.consoleErrors ?? existing?.consoleErrors,
      networkFailures: step.networkFailures ?? existing?.networkFailures,
      screenshotPath: step.screenshotPath ?? existing?.screenshotPath,
      ...(step.pageText || existing?.pageText ? { pageText: step.pageText || existing?.pageText } : {}),
    });
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

async function classifyReplay(
  bug: BugReport,
  steps: FlowTrace['steps'],
  failingIndex: number,
  opts: VerifyOptions,
): Promise<{ outcome: VerifyAttempt; detail: string }> {
  const classified = classifyAttempt(steps, failingIndex);
  if (classified.outcome !== 'fixed' && classified.outcome !== 'healed') return classified;

  const failing = [...steps].reverse().find(step => step.index === failingIndex);
  const kind = bugFailureKind(bug);
  if (kind === 'pageerror' || kind === 'console' || kind === 'http') {
    const signal = replayShowsOriginalSignal(kind, failing);
    if (signal.matched) {
      return { outcome: 'still_broken', detail: signal.detail };
    }
    return classified;
  }

  if (kind === 'semantic') {
    if (!opts.llm) {
      return { outcome: 'blocked', detail: SEMANTIC_NO_LLM_DETAIL };
    }
    const judged = await judgeSemanticReplay(opts.llm, bug, failing);
    if (judged.outcome === 'fixed' && classified.outcome === 'healed') {
      return { outcome: 'healed', detail: classified.detail };
    }
    return judged;
  }

  return classified;
}

type TraceStepStatus = FlowTrace['steps'][number]['status'];

function summariseDetails(verdict: VerifyVerdict, details: string[]): string {
  const unique = [...new Set(details.filter(Boolean))];
  if (unique.length === 0) return verdict;
  if (unique.length === 1) return unique[0];
  return unique.map((detail, i) => `#${i + 1} ${detail}`).join(' ');
}

export { aggregateVerdict, classifyAttempt, verifyExitCode };
export type { VerifyAttempt, VerifyVerdict };
