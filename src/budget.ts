/**
 * How the Quick pass splits its wall clock.
 *
 * The runner deadline used to start before explore, so a slow planner spent
 * the time the page checks need. Planning gets whatever is left after the
 * crawl, minus a reserve for those checks. A planner that would eat the
 * reserve is skipped and the grounded plan runs instead.
 */

/** Time kept for the guaranteed checks after planning, on a 120s run. */
export const CHECK_EXECUTION_RESERVE_MS = 45_000;

/** Default wall clock when the caller did not set `totalBudgetMs`. */
export const DEFAULT_RUN_BUDGET_MS = 12 * 60_000;

/** Time kept at the end of a run so the JSON report can still be written. */
export const REPORT_FINALIZE_RESERVE_MS = 20_000;

/** Share of the whole-run budget the crawl may spend before planning. */
export const CRAWL_PHASE_FRACTION = 0.45;

/** How many pages of one templated route the crawl keeps. */
export const TEMPLATE_ROUTE_SAMPLE = 2;

export function executionReserveMs(totalBudgetMs: number): number {
  if (!Number.isFinite(totalBudgetMs) || totalBudgetMs <= 0) return 0;
  return Math.min(CHECK_EXECUTION_RESERVE_MS, Math.floor(totalBudgetMs * 0.4));
}

/**
 * Milliseconds the planner may run. `undefined` means the run has no wall
 * clock, so planning is not capped. `0` means skip the model and use the
 * grounded plan so the checks still have their reserve.
 */
export function plannerBudgetMs(opts: {
  totalBudgetMs?: number;
  /** Absolute deadline already chosen for the run, including explore time. */
  deadlineAt?: number;
  now?: number;
}): number | undefined {
  const now = opts.now ?? Date.now();
  const deadline = opts.deadlineAt ?? (
    opts.totalBudgetMs ? now + opts.totalBudgetMs : undefined
  );
  if (deadline === undefined) return undefined;
  const total = opts.totalBudgetMs ?? Math.max(0, deadline - now);
  const reserve = executionReserveMs(total);
  return Math.max(0, deadline - now - reserve);
}

export function resolveRunBudgetMs(totalBudgetMs?: number): number {
  if (Number.isFinite(totalBudgetMs) && (totalBudgetMs as number) > 0) return totalBudgetMs as number;
  return DEFAULT_RUN_BUDGET_MS;
}

export function reportReserveMs(totalBudgetMs: number): number {
  if (!Number.isFinite(totalBudgetMs) || totalBudgetMs <= 0) return REPORT_FINALIZE_RESERVE_MS;
  return Math.min(REPORT_FINALIZE_RESERVE_MS, Math.max(5_000, Math.floor(totalBudgetMs * 0.05)));
}

/** Absolute deadline for crawl/explore so planning, flows, and the report still run. */
export function crawlPhaseDeadlineAt(opts: {
  deadlineAt: number;
  totalBudgetMs: number;
  now?: number;
}): number {
  const now = opts.now ?? Date.now();
  const remaining = Math.max(0, opts.deadlineAt - now);
  const crawlShare = Math.floor(opts.totalBudgetMs * CRAWL_PHASE_FRACTION);
  const leaveForLater = executionReserveMs(opts.totalBudgetMs) + reportReserveMs(opts.totalBudgetMs);
  const crawlBudget = Math.max(1_000, Math.min(crawlShare, Math.max(0, remaining - leaveForLater)));
  return Math.min(opts.deadlineAt - reportReserveMs(opts.totalBudgetMs), now + crawlBudget);
}

export function flowPhaseDeadlineAt(deadlineAt: number, totalBudgetMs: number): number {
  return deadlineAt - reportReserveMs(totalBudgetMs);
}

export function isBrowserClosedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err || '');
  return /target page, context or browser has been closed|browser has been closed|context has been closed|page has been closed/i.test(message);
}
