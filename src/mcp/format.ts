/**
 * Compact, LLM-friendly report formatting for the MCP server.
 *
 * Returns fingerprints, severities, repro steps, and local PNG/WebM paths.
 * Never returns raw run JSON, DOM snapshots, or base64 screenshots.
 */

import type { BugReport, RunResult } from '../types.js';
import type { StoredRun } from '../persistence/index.js';

export interface CompactBugEvidence {
  screenshots: string[];
  video?: string;
  consoleErrors: string[];
  networkFailures: string[];
}

export interface CompactBug {
  fingerprint: string;
  title: string;
  severity: BugReport['severity'];
  pageUrl?: string;
  impact?: string;
  reproSteps: string[];
  observed: string;
  expected: string;
  evidence: CompactBugEvidence;
  fixPrompt: string;
}

export interface SeverityCounts {
  critical: number;
  major: number;
  minor: number;
}

export interface CompactRunReport {
  runId: string;
  url: string;
  outcome: string;
  outcomeDetail?: string;
  counts: SeverityCounts;
  totalBugs: number;
  truncated: boolean;
  bugs: CompactBug[];
  reportFile: string;
  exitEquivalent: 0 | 1 | 3;
  /** Resolved provider id. Additive. Never an API key. */
  provider?: string;
  /** Resolved explorer / planner / runner model ids. Additive. */
  models?: {
    explorer: string;
    planner: string;
    runner: string;
  };
}

const SEVERITY_ORDER: Record<BugReport['severity'], number> = {
  critical: 0,
  major: 1,
  minor: 2,
};

/**
 * Canonical bug identity returned by all MCP tools and accepted by `verify_bugs`.
 */
export function canonicalFingerprint(bug: Pick<BugReport, 'fingerprint' | 'fingerprintV2'>): string {
  return bug.fingerprintV2 || bug.fingerprint;
}

export function sortBugsBySeverity(bugs: readonly BugReport[]): BugReport[] {
  return [...bugs].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export function countBySeverity(bugs: readonly BugReport[]): SeverityCounts {
  const counts: SeverityCounts = { critical: 0, major: 0, minor: 0 };
  for (const bug of bugs) {
    if (bug.severity === 'critical') counts.critical++;
    else if (bug.severity === 'major') counts.major++;
    else counts.minor++;
  }
  return counts;
}

/**
 * Deterministic fix prompt template built from the compact bug fields.
 */
export function buildFixPrompt(bug: BugReport, fingerprint = canonicalFingerprint(bug)): string {
  const location = bug.page_url ? ` on ${bug.page_url}` : '';
  const repro = bug.reproSteps.length > 0
    ? ` Repro: ${bug.reproSteps.map((s, i) => `${i + 1}) ${s}`).join(' ')}`
    : '';
  return (
    `Fix this bug in the app: ${bug.title} (${bug.severity})${location}. `
    + `Observed: ${bug.observed} `
    + `Expected: ${bug.expected}${repro} `
    + `Keep the change minimal, then call verify_bugs with fingerprint ${fingerprint}.`
  );
}

/**
 * Map flowId -> videoPath from RunResult.flows so compact bugs can include
 * the local WebM recording path when present.
 */
export function flowVideoMap(run: RunResult): Map<string, string> {
  const map = new Map<string, string>();
  for (const flow of run.flows) {
    if (flow.videoPath) {
      map.set(flow.flowId, flow.videoPath);
    }
  }
  return map;
}

export function formatCompactBug(bug: BugReport, videos?: Map<string, string>): CompactBug {
  const fp = canonicalFingerprint(bug);
  const video = bug.flow_id ? videos?.get(bug.flow_id) : undefined;
  const evidence: CompactBugEvidence = {
    screenshots: [...(bug.evidence?.screenshots ?? [])],
    ...(video ? { video } : {}),
    consoleErrors: (bug.evidence?.consoleErrors ?? []).map((e) => {
      const loc = e.url ? (e.lineNumber != null ? ` (${e.url}:${e.lineNumber})` : ` (${e.url})`) : '';
      return `[${e.level}] ${e.message}${loc}`;
    }),
    networkFailures: (bug.evidence?.networkFailures ?? []).map((n) =>
      n.status != null
        ? `${n.method} ${n.url} -> HTTP ${n.status}`
        : `${n.method} ${n.url} -> ${n.failureText ?? 'failed'}`,
    ),
  };

  return {
    fingerprint: fp,
    title: bug.title,
    severity: bug.severity,
    ...(bug.page_url ? { pageUrl: bug.page_url } : {}),
    ...(bug.impact ? { impact: bug.impact } : {}),
    reproSteps: [...bug.reproSteps],
    observed: bug.observed,
    expected: bug.expected,
    evidence,
    fixPrompt: buildFixPrompt(bug, fp),
  };
}

export function computeExitEquivalent(run: RunResult, pagesVisited?: number): 0 | 1 | 3 {
  const hasBlocking = run.bugs.some((b) => b.severity === 'critical' || b.severity === 'major');
  if (hasBlocking) return 1;
  if (pagesVisited === 0 || run.outcome === 'could_not_test') return 3;
  return 0;
}

export function formatCompactRunReport(
  stored: StoredRun,
  opts: { reportFile: string; maxBugs?: number; pagesVisited?: number },
): CompactRunReport {
  const maxBugs = opts.maxBugs ?? 10;
  const sorted = sortBugsBySeverity(stored.run.bugs);
  const videos = flowVideoMap(stored.run);
  const capped = sorted.slice(0, maxBugs);
  const counts = countBySeverity(stored.run.bugs);
  const outcome =
    stored.run.outcome
    ?? (stored.run.bugs.length > 0 ? 'bugs_found' : 'clean');

  return {
    runId: stored.id,
    url: stored.run.startUrl,
    outcome,
    ...(stored.run.outcome_detail ? { outcomeDetail: stored.run.outcome_detail } : {}),
    counts,
    totalBugs: stored.run.bugs.length,
    truncated: sorted.length > capped.length,
    bugs: capped.map((b) => formatCompactBug(b, videos)),
    reportFile: opts.reportFile,
    exitEquivalent: computeExitEquivalent(stored.run, opts.pagesVisited),
    ...(stored.run.llm
      ? {
          provider: stored.run.llm.provider,
          models: {
            explorer: stored.run.llm.explorer,
            planner: stored.run.llm.planner,
            runner: stored.run.llm.runner,
          },
        }
      : {}),
  };
}
