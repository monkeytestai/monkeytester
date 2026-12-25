/**
 * Ground-truth scoring for the v0.1 multi-model bake-off.
 *
 * Matching is case-insensitive. A reported bug matches a manifest bug when
 * every match field that the manifest actually lists is satisfied:
 *   urlContains, textAny, statusCodes, consoleAny, categories.
 * When several manifest bugs match, the highest score wins. Ties break on
 * the earlier manifest entry, then on id, so the same inputs always score
 * the same way.
 *
 * Each ground-truth id counts once toward recall. A second report of an
 * already-matched id is a duplicate: it is a true positive for precision
 * and it is not a false positive. An unmatched report is a false positive.
 */

export interface ManifestMatch {
  urlContains?: string[];
  textAny?: string[];
  statusCodes?: number[];
  consoleAny?: string[];
  categories?: string[];
}

export interface ManifestBug {
  id: string;
  module: string;
  title: string;
  severity: string;
  route: string;
  kind: string;
  match: ManifestMatch;
}

export interface ManifestControl {
  id: string;
  module: string;
  title: string;
  route: string;
}

export interface GroundTruthManifest {
  schema: number;
  app: string;
  version: string;
  fpGateMax?: number;
  bugs: ManifestBug[];
  controls: ManifestControl[];
}

export interface ReportedBugLike {
  id?: string;
  title?: string;
  observed?: string;
  expected?: string;
  triageNotes?: string;
  impact?: string;
  page_url?: string;
  affectedPages?: string[];
  reproSteps?: string[];
  fingerprintParts?: { category?: string };
  evidence?: {
    screenshots?: string[];
    consoleErrors?: { message?: string; url?: string }[];
    networkFailures?: { url?: string; status?: number; failureText?: string }[];
    domSnapshot?: string;
  };
}

export interface BugMatch {
  reportedIndex: number;
  reportedTitle: string;
  groundTruthId: string | null;
  score: number;
  duplicate: boolean;
}

export interface TrialMetrics {
  valid: boolean;
  invalidReason?: string;
  recall: number;
  falsePositiveRate: number;
  fpGatePassed: boolean;
  /** Null when the trial reported no bugs. */
  precision: number | null;
  uniqueMatchedBugs: number;
  truePositives: number;
  falsePositives: number;
  totalReported: number;
  matchedBugIds: string[];
  unmatchedTitles: string[];
  controlViolations: { controlId: string; route: string; title: string }[];
  costPerRunUsd: number | null;
  costPerRealBugUsd: number | null;
  wallClockSec: number;
  matches: BugMatch[];
}

export function classifyTrialValidity(input: {
  plannerFallback?: boolean;
  plannerFallbackReason?: string;
  error?: string;
  warnings?: string[];
}): { valid: boolean; invalidReason?: string } {
  const blob = `${input.plannerFallbackReason ?? ''}\n${input.error ?? ''}\n${(input.warnings ?? []).join('\n')}`;
  if (/planner exceeded|time budget|planner skipped|timed?\s*out|timeout/i.test(blob)) {
    return { valid: false, invalidReason: 'planner_timeout' };
  }
  if (/\b(401|403|429|5\d\d)\b/.test(blob) || /unauthorized|forbidden|banned|invalid api key|rate limit|econnreset/i.test(blob)) {
    return { valid: false, invalidReason: 'api_error' };
  }
  if (input.error) return { valid: false, invalidReason: 'api_error' };
  if (input.plannerFallback) return { valid: false, invalidReason: 'planner_fallback' };
  return { valid: true };
}

export interface MeanStd {
  mean: number;
  stddev: number;
}

export interface AggregateMetrics {
  model: string;
  depth: string;
  trials: number;
  validRuns: number;
  totalRuns: number;
  valid: boolean;
  invalidReason?: string;
  passAtK: number | null;
  recall: MeanStd;
  falsePositiveRate: MeanStd;
  precision: MeanStd | null;
  costPerRunUsd: MeanStd | null;
  costPerRealBugUsd: MeanStd | null;
  wallClockSec: MeanStd;
  fpGatePassed: boolean;
  controlViolations: number;
}

export interface LeaderboardRow {
  model: string;
  depth: string;
  trials: number;
  validRuns: string;
  recall: string;
  passAtK: string;
  falsePositiveRate: string;
  fpGatePassed: string;
  precision: string;
  costPerRunUsd: string;
  costPerRealBugUsd: string;
  wallClockSec: string;
  controlViolations: string;
}

const DEFAULT_FP_GATE = 0.10;

export function parseManifest(raw: unknown): GroundTruthManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('manifest.json must be an object.');
  }
  const value = raw as Partial<GroundTruthManifest>;
  if (value.schema !== 1) {
    throw new Error('manifest.json schema must be 1.');
  }
  if (!Array.isArray(value.bugs) || !Array.isArray(value.controls)) {
    throw new Error('manifest.json must include bugs[] and controls[].');
  }
  return {
    schema: 1,
    app: String(value.app ?? ''),
    version: String(value.version ?? ''),
    fpGateMax: typeof value.fpGateMax === 'number' ? value.fpGateMax : undefined,
    bugs: value.bugs,
    controls: value.controls,
  };
}

function lower(value: string | undefined): string {
  return (value ?? '').toLowerCase();
}

function includesAny(haystack: string, needles: string[] | undefined): boolean {
  if (!needles || needles.length === 0) return true;
  const text = haystack.toLowerCase();
  return needles.some(needle => needle && text.includes(needle.toLowerCase()));
}

function reportedUrls(bug: ReportedBugLike): string {
  const parts = [
    bug.page_url,
    ...(bug.affectedPages ?? []),
    ...(bug.evidence?.networkFailures ?? []).map(item => item.url),
    ...(bug.evidence?.consoleErrors ?? []).map(item => item.url),
    ...(bug.reproSteps ?? []),
  ];
  return parts.filter(Boolean).join('\n');
}

function reportedText(bug: ReportedBugLike): string {
  return [
    bug.title,
    bug.observed,
    bug.expected,
    bug.triageNotes,
    bug.impact,
    bug.evidence?.domSnapshot,
    ...(bug.reproSteps ?? []),
    ...(bug.evidence?.networkFailures ?? []).map(item => item.failureText),
    ...(bug.evidence?.consoleErrors ?? []).map(item => item.message),
  ].filter(Boolean).join('\n');
}

function reportedConsole(bug: ReportedBugLike): string {
  return (bug.evidence?.consoleErrors ?? []).map(item => item.message ?? '').join('\n');
}

function reportedStatuses(bug: ReportedBugLike): number[] {
  const fromNetwork = (bug.evidence?.networkFailures ?? [])
    .map(item => item.status)
    .filter((status): status is number => typeof status === 'number');
  const blob = `${reportedText(bug)}\n${reportedUrls(bug)}`;
  const fromText = [...blob.matchAll(/\b([1-5]\d\d)\b/g)].map(match => Number(match[1]));
  return [...fromNetwork, ...fromText];
}

function reportedCategories(bug: ReportedBugLike): string[] {
  const categories = new Set<string>();
  const fingerprint = lower(bug.fingerprintParts?.category);
  if (fingerprint) {
    categories.add(fingerprint);
    if (fingerprint === 'network' || fingerprint === 'navigation') categories.add('http');
    if (fingerprint === 'assertion' || fingerprint === 'interaction' || fingerprint === 'timeout') {
      categories.add('functional');
    }
  }
  const statuses = reportedStatuses(bug);
  if (statuses.some(status => status >= 400) || /\bhttp\b|\b5\d\d\b|\b4\d\d\b/.test(lower(reportedText(bug)))) {
    categories.add('http');
    categories.add('network');
  }
  if ((bug.evidence?.consoleErrors ?? []).length > 0) categories.add('console');
  if (categories.size === 0) categories.add('functional');
  return [...categories];
}

function fieldScore(matched: boolean, weight: number): number {
  return matched ? weight : 0;
}

/**
 * Score one reported bug against one manifest bug. Returns null when any
 * listed match field fails.
 */
export function scoreBugMatch(reported: ReportedBugLike, expected: ManifestBug): number | null {
  const match = expected.match ?? {};
  const urls = reportedUrls(reported);
  const text = reportedText(reported);
  const consoleText = reportedConsole(reported);
  const statuses = reportedStatuses(reported);
  const categories = reportedCategories(reported);

  const urlNeedles = match.urlContains?.length ? match.urlContains : (expected.route ? [expected.route] : undefined);
  if (urlNeedles && !includesAny(urls, urlNeedles) && !includesAny(text, urlNeedles)) {
    return null;
  }
  if (match.textAny?.length && !includesAny(text, match.textAny)) return null;
  if (match.statusCodes?.length && !match.statusCodes.some(code => statuses.includes(code))) return null;
  if (match.consoleAny?.length && !includesAny(consoleText, match.consoleAny) && !includesAny(text, match.consoleAny)) {
    return null;
  }
  if (match.categories?.length) {
    const wanted = match.categories.map(item => item.toLowerCase());
    if (!wanted.some(item => categories.includes(item) || lower(text).includes(item))) return null;
  }

  let score = 1;
  score += fieldScore(Boolean(urlNeedles && (includesAny(urls, urlNeedles) || includesAny(text, urlNeedles))), 4);
  score += fieldScore(Boolean(match.textAny?.length && includesAny(text, match.textAny)), 3);
  score += fieldScore(Boolean(match.statusCodes?.length && match.statusCodes.some(code => statuses.includes(code))), 3);
  score += fieldScore(Boolean(match.consoleAny?.length && (includesAny(consoleText, match.consoleAny) || includesAny(text, match.consoleAny))), 2);
  score += fieldScore(Boolean(match.categories?.length && match.categories.some(item => categories.includes(item.toLowerCase()))), 2);
  if (expected.route && includesAny(reportedUrls(reported), [expected.route])) score += 1;
  if (expected.kind && lower(text).includes(expected.kind.toLowerCase())) score += 1;
  return score;
}

export function matchReportedBugs(reported: ReportedBugLike[], manifest: GroundTruthManifest): BugMatch[] {
  const claimed = new Set<string>();
  return reported.map((bug, reportedIndex) => {
    const ranked = manifest.bugs
      .map((expected, order) => ({ expected, order, score: scoreBugMatch(bug, expected) }))
      .filter((item): item is { expected: ManifestBug; order: number; score: number } => item.score !== null)
      .sort((a, b) => b.score - a.score || a.order - b.order || a.expected.id.localeCompare(b.expected.id));
    const best = ranked[0];
    if (!best) {
      return {
        reportedIndex,
        reportedTitle: bug.title ?? '',
        groundTruthId: null,
        score: 0,
        duplicate: false,
      };
    }
    const duplicate = claimed.has(best.expected.id);
    claimed.add(best.expected.id);
    return {
      reportedIndex,
      reportedTitle: bug.title ?? '',
      groundTruthId: best.expected.id,
      score: best.score,
      duplicate,
    };
  });
}

function routeHit(bug: ReportedBugLike, route: string): boolean {
  if (!route) return false;
  return includesAny(reportedUrls(bug), [route]) || includesAny(reportedText(bug), [route]);
}

export function scoreTrial(opts: {
  reported: ReportedBugLike[];
  manifest: GroundTruthManifest;
  costUsd: number | null;
  wallClockSec: number;
  plannerFallback?: boolean;
  plannerFallbackReason?: string;
  error?: string;
  warnings?: string[];
}): TrialMetrics {
  const matches = matchReportedBugs(opts.reported, opts.manifest);
  const matchedBugIds = [...new Set(matches.map(item => item.groundTruthId).filter((id): id is string => Boolean(id)))];
  const unmatched = matches.filter(item => item.groundTruthId === null);
  const totalReported = opts.reported.length;
  const uniqueMatchedBugs = matchedBugIds.length;
  const truePositives = matches.filter(item => item.groundTruthId !== null).length;
  const falsePositives = unmatched.length;
  const bugCount = opts.manifest.bugs.length;
  const recall = bugCount === 0 ? 0 : uniqueMatchedBugs / bugCount;
  const falsePositiveRate = totalReported === 0 ? 0 : falsePositives / totalReported;
  const gate = opts.manifest.fpGateMax ?? DEFAULT_FP_GATE;
  const precision = totalReported === 0 ? null : truePositives / totalReported;
  const controlViolations = unmatched.flatMap(item => {
    const bug = opts.reported[item.reportedIndex];
    return opts.manifest.controls
      .filter(control => routeHit(bug, control.route))
      .map(control => ({ controlId: control.id, route: control.route, title: bug.title ?? '' }));
  });
  const costPerRealBugUsd = uniqueMatchedBugs === 0 || opts.costUsd === null
    ? null
    : opts.costUsd / uniqueMatchedBugs;

  const validity = classifyTrialValidity(opts);
  return {
    valid: validity.valid,
    ...(validity.invalidReason ? { invalidReason: validity.invalidReason } : {}),
    recall,
    falsePositiveRate,
    fpGatePassed: validity.valid && falsePositiveRate < gate,
    precision,
    uniqueMatchedBugs,
    truePositives,
    falsePositives,
    totalReported,
    matchedBugIds,
    unmatchedTitles: unmatched.map(item => item.reportedTitle),
    controlViolations,
    costPerRunUsd: opts.costUsd,
    costPerRealBugUsd,
    wallClockSec: opts.wallClockSec,
    matches,
  };
}

export function meanStd(values: number[]): MeanStd {
  if (values.length === 0) return { mean: 0, stddev: 0 };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  if (values.length === 1) return { mean, stddev: 0 };
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return { mean, stddev: Math.sqrt(variance) };
}

function meanStdOrNull(values: Array<number | null>): MeanStd | null {
  const present = values.filter((value): value is number => value !== null);
  if (present.length === 0) return null;
  return meanStd(present);
}

export function passAtK(trials: TrialMetrics[], bugCount: number): number | null {
  const valid = trials.filter(trial => trial.valid !== false);
  if (valid.length === 0 || bugCount <= 0) return valid.length === 0 ? null : 0;
  const matched = new Set(valid.flatMap(trial => trial.matchedBugIds));
  return matched.size / bugCount;
}

export function aggregateTrials(
  model: string,
  depth: string,
  trials: TrialMetrics[],
  bugCount = 0,
): AggregateMetrics {
  const valid = trials.filter(trial => trial.valid !== false);
  const invalidReason = trials.find(trial => trial.valid === false)?.invalidReason;
  return {
    model,
    depth,
    trials: trials.length,
    validRuns: valid.length,
    totalRuns: trials.length,
    valid: valid.length > 0,
    ...(valid.length === 0 && invalidReason ? { invalidReason } : {}),
    passAtK: passAtK(trials, bugCount),
    recall: meanStd(valid.map(trial => trial.recall)),
    falsePositiveRate: meanStd(valid.map(trial => trial.falsePositiveRate)),
    precision: meanStdOrNull(valid.map(trial => trial.precision)),
    costPerRunUsd: meanStdOrNull(valid.map(trial => trial.costPerRunUsd)),
    costPerRealBugUsd: meanStdOrNull(valid.map(trial => trial.costPerRealBugUsd)),
    wallClockSec: meanStd(valid.map(trial => trial.wallClockSec)),
    fpGatePassed: valid.length > 0 && valid.every(trial => trial.fpGatePassed),
    controlViolations: valid.reduce((sum, trial) => sum + trial.controlViolations.length, 0),
  };
}

export function formatMeanStd(stat: MeanStd | null, digits = 3): string {
  if (!stat) return 'n/a';
  return `${stat.mean.toFixed(digits)} ± ${stat.stddev.toFixed(digits)}`;
}

export function formatPrecision(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(3);
}

export function formatUsd(value: number | null, digits = 4): string {
  return value === null ? 'n/a' : value.toFixed(digits);
}

export function rankAggregates(aggregates: AggregateMetrics[]): AggregateMetrics[] {
  return [...aggregates].sort((a, b) => {
    if (a.valid !== b.valid) return a.valid ? -1 : 1;
    return b.recall.mean - a.recall.mean || a.model.localeCompare(b.model);
  });
}

export function leaderboardRows(aggregates: AggregateMetrics[]): LeaderboardRow[] {
  return rankAggregates(aggregates).map(row => {
    const invalid = !row.valid;
    const reason = row.invalidReason ?? 'invalid';
    return {
      model: row.model,
      depth: row.depth,
      trials: row.trials,
      validRuns: `${row.validRuns}/${row.totalRuns}`,
      recall: invalid ? `INVALID (${reason})` : formatMeanStd(row.recall),
      passAtK: invalid || row.passAtK === null ? 'n/a' : row.passAtK.toFixed(3),
      falsePositiveRate: invalid ? `INVALID (${reason})` : formatMeanStd(row.falsePositiveRate),
      fpGatePassed: invalid ? 'no' : (row.fpGatePassed ? 'yes' : 'no'),
      precision: invalid ? 'n/a' : formatMeanStd(row.precision),
      costPerRunUsd: invalid ? 'n/a' : formatMeanStd(row.costPerRunUsd, 4),
      costPerRealBugUsd: invalid ? 'n/a' : formatMeanStd(row.costPerRealBugUsd, 4),
      wallClockSec: invalid ? 'n/a' : formatMeanStd(row.wallClockSec, 1),
      controlViolations: invalid ? 'n/a' : String(row.controlViolations),
    };
  });
}

const LEADERBOARD_HEADERS = [
  'model',
  'depth',
  'valid runs',
  'recall',
  'pass@k',
  'fp rate',
  'fp gate',
  'precision',
  'usd/run',
  'usd/bug',
  'wall s',
  'controls',
] as const;

function leaderboardCells(row: LeaderboardRow): string[] {
  return [
    row.model,
    row.depth,
    row.validRuns,
    row.recall,
    row.passAtK,
    row.falsePositiveRate,
    row.fpGatePassed,
    row.precision,
    row.costPerRunUsd,
    row.costPerRealBugUsd,
    row.wallClockSec,
    row.controlViolations,
  ];
}

export function renderLeaderboardMarkdown(aggregates: AggregateMetrics[]): string {
  const rows = leaderboardRows(aggregates);
  const header = `| ${LEADERBOARD_HEADERS.join(' | ')} |`;
  const divider = `| ${LEADERBOARD_HEADERS.map(() => '---').join(' | ')} |`;
  const body = rows.map(row => `| ${leaderboardCells(row).join(' | ')} |`);
  return ['# Bake-off leaderboard', '', header, divider, ...body, ''].join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderLeaderboardHtml(aggregates: AggregateMetrics[]): string {
  const rows = leaderboardRows(aggregates);
  const head = LEADERBOARD_HEADERS.map(cell => `<th>${escapeHtml(cell)}</th>`).join('');
  const body = rows.map(row => `<tr>${leaderboardCells(row).map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Bake-off leaderboard</title>
  <style>
    body { font-family: sans-serif; margin: 2rem; }
    table { border-collapse: collapse; }
    th, td { border: 1px solid #ccc; padding: 0.4rem 0.6rem; text-align: left; }
    th { background: #f4f4f4; }
  </style>
</head>
<body>
  <h1>Bake-off leaderboard</h1>
  <table>
    <thead><tr>${head}</tr></thead>
    <tbody>
${body}
    </tbody>
  </table>
</body>
</html>
`;
}
