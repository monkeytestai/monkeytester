/**
 * Short closed-loop exploratory QA: Observe → Act → Inspect.
 *
 * Used on standard and deep depths. Each high-interaction page gets a
 * bounded number of turns. Every action is checked against the engine
 * deny-list before it runs. Cost stays predictable: a hard page cap, turn
 * cap, and wall-clock budget.
 */

import type { Browser, Page } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { LLM } from '../llm/index.js';
import type { FlowResult, SiteMap, SiteMapPage, StepResult, TestFlow } from '../types.js';
import { compactStateForPrompt, observePage, type CompactPageState } from '../explorer/observe.js';
import { isHighInteractionPage, playbookPromptRules, extractOnPageHints } from '../planner/playbooks.js';
import { isUnsafeSignedInAction, isUnsafeSignedInControl, isUnsafeSignedInPath } from '../planner/signedInSafety.js';
import { captureLocator, executeAction, isBrowserBackShortcut, settleSPA, stepAsksForBrowserBack, type ResolvedAction } from './actions.js';
import { locateActionTarget } from './locate.js';
import { inspectUiDefects, snapshotFeedback, snapshotLoading } from './uiDefects.js';
import { blockSensitiveClick, isGuardBlockPageText, sensitiveKindFromText } from './sensitive.js';
import { judgeStateDelta, type StateJudgeFinding } from '../outcome/stateJudge.js';
import {
  refreshStaleNoResultsObservation,
  refreshStaleNoResultsState,
  settleEmptySearchResults,
  stepLooksLikeSearch,
} from './searchSettle.js';
import { isThirdPartyClientNoise } from '../checks/party.js';
import { openFencedContext } from '../auth/browser.js';
import { installDialogPolicy, installSubmissionGuards } from './sensitive.js';
import type { AuthOriginPolicy, AuthStorageState } from '../auth/contract.js';
import { isSecretFillStep, serializeTrace, serializeTraceStep } from '../trace/serialize.js';
import type { TraceLocator, TraceStep } from '../types.js';
import { personaPlannerGuidance } from '../persona/prompt.js';
import { applicationContextBlock, applicationContextPromptSuffix } from '../context.js';

export const EXPLORATORY_PREFIX = 'explore-';

export interface ExploratoryBudget {
  maxPages: number;
  turnsPerPage: number;
  budgetMs: number;
}

export interface ExploratoryAction {
  tool: 'click' | 'fill' | 'press' | 'goto' | 'back' | 'reload' | 'stop';
  target?: string;
  value?: string;
  rationale?: string;
}

export interface ExploratoryOptions {
  depth?: string;
  signedIn?: boolean;
  headless?: boolean;
  stepTimeoutMs?: number;
  screenshotsDir?: string;
  storageState?: AuthStorageState;
  authOrigin?: AuthOriginPolicy;
  deadlineAt?: number;
  signal?: AbortSignal;
  llm?: LLM;
  persona?: string;
  domain?: string;
  siteMap?: SiteMap;
  /** Optional application charter. Additive. */
  context?: string;
}

const ActionSchema = z.object({
  tool: z.enum(['click', 'fill', 'press', 'goto', 'back', 'reload', 'stop']),
  target: z.string().optional(),
  value: z.string().optional(),
  rationale: z.string().optional(),
}).passthrough();

export function isExploratoryFlowId(id: string): boolean {
  return id.startsWith(EXPLORATORY_PREFIX);
}

export function exploratoryEnabled(depth?: string, explicit?: boolean): boolean {
  if (explicit === false) return false;
  if (explicit === true) return true;
  const id = (depth || '').toLowerCase();
  return id === 'standard' || id === 'deep';
}

export function exploratoryBudget(depth?: string): ExploratoryBudget {
  const id = (depth || '').toLowerCase();
  if (id === 'deep') return { maxPages: 16, turnsPerPage: 6, budgetMs: 120_000 };
  if (id === 'standard') return { maxPages: 8, turnsPerPage: 4, budgetMs: 75_000 };
  return { maxPages: 2, turnsPerPage: 3, budgetMs: 25_000 };
}

export function isDeniedExploratoryAction(action: {
  tool?: string;
  target?: string;
  url?: string;
  label?: string;
  value?: string;
}): boolean {
  const blob = [action.tool, action.target, action.url, action.label, action.value].filter(Boolean).join(' ');
  if (!blob.trim()) return false;
  if (isUnsafeSignedInAction(blob)) return true;
  if (action.url && isUnsafeSignedInPath(action.url)) return true;
  if (action.target && isUnsafeSignedInPath(action.target)) return true;
  if (isUnsafeSignedInControl(action.label || action.target || '', action.url)) return true;
  if (sensitiveKindFromText(blob) === 'payment' || sensitiveKindFromText(blob) === 'deletion') return true;
  if (/\b(log[\s-]*out|sign[\s-]*out|change password|update password|delete account)\b/i.test(blob)) return true;
  return false;
}

export function pickExploratoryPages(siteMap: SiteMap, budget: ExploratoryBudget, signedIn = false): SiteMapPage[] {
  const pages = siteMap.pages.filter(page => {
    if (!signedIn && (page.authGated)) return false;
    if (isUnsafeSignedInPath(page.url)) return false;
    return isHighInteractionPage(page);
  });
  const ordered = [
    ...pages.filter(page => page.url !== siteMap.startUrl),
    ...pages.filter(page => page.url === siteMap.startUrl),
  ];
  const seen = new Set<string>();
  const picked: SiteMapPage[] = [];
  for (const page of ordered) {
    const key = page.url.split('#')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(page);
    if (picked.length >= budget.maxPages) break;
  }
  return picked;
}

export function nextDeterministicAction(state: CompactPageState, used: Set<string>): ExploratoryAction | undefined {
  const unused = (key: string) => !used.has(key);
  const email = state.inputs.find(input => (input.type || '') === 'email' || /\bemail\b/i.test(`${input.label || ''} ${input.name || ''}`));
  if (email && unused('invalid-email')) {
    used.add('invalid-email');
    return { tool: 'fill', target: email.label || email.name, value: 'not-an-email', rationale: 'malformed email' };
  }
  const submit = state.controls.find(control => !control.disabled && /\b(submit|save|send|apply|search|continue|next)\b/i.test(control.label));
  if (email && submit && unused('submit-invalid')) {
    used.add('submit-invalid');
    return { tool: 'click', target: submit.label, rationale: 'submit malformed input' };
  }
  const hint = state.hints.find(item => item.kind === 'promo' || item.kind === 'sample-code');
  const codeField = state.inputs.find(input => /\b(promo|coupon|code|voucher)\b/i.test(`${input.label || ''} ${input.name || ''}`));
  if (hint && codeField && unused('hint-code')) {
    used.add('hint-code');
    return { tool: 'fill', target: codeField.label || codeField.name, value: hint.value, rationale: 'visible sample code' };
  }
  const minus = state.controls.find(control => /^(-|−|–|minus)$/i.test(control.label.trim()) || /\b(decrement|decrease)\b/i.test(control.label));
  if (minus && unused('qty-minus')) {
    used.add('qty-minus');
    return { tool: 'click', target: minus.label, rationale: 'quantity decrement' };
  }
  const chip = state.hints.find(item => item.kind === 'quick-prompt');
  if (chip && unused('quick-prompt')) {
    used.add('quick-prompt');
    return { tool: 'click', target: chip.value, rationale: 'quick prompt' };
  }
  const clear = state.controls.find(control => /\b(clear|reset)\b/i.test(control.label));
  if (clear && unused('clear')) {
    used.add('clear');
    return { tool: 'click', target: clear.label, rationale: 'clear filter' };
  }
  const back = state.controls.find(control => /^(back|previous|prev)$/i.test(control.label.trim()));
  if (back && unused('wizard-back')) {
    used.add('wizard-back');
    return { tool: 'click', target: back.label, rationale: 'wizard back button' };
  }
  if (unused('reload') && used.size >= 2) {
    used.add('reload');
    return { tool: 'reload', rationale: 'reload persistence' };
  }
  return undefined;
}

export async function decideExploratoryAction(
  llm: LLM | undefined,
  state: CompactPageState,
  history: string[],
  used: Set<string>,
  guidance?: string,
): Promise<ExploratoryAction> {
  const fallback = nextDeterministicAction(state, used) ?? { tool: 'stop' as const, rationale: 'no remaining safe action' };
  if (!llm) return fallback;
  try {
    const result = await llm.generateJSON({
      label: 'runner.exploratoryDecide',
      system: `You are an exploratory QA agent. Choose ONE next high-value action on the current page.
${playbookPromptRules()}
${guidance ? `${guidance}\n` : ''}Never choose logout, password or credential changes, payment, checkout, or account deletion.
If nothing useful remains, return {"tool":"stop"}.`,
      prompt: `Current state:\n${compactStateForPrompt(state)}\n\nActions already taken:\n${history.join('\n') || '(none)'}\n\nReply with JSON: {"tool":"click|fill|press|goto|back|reload|stop","target":"visible label","value":"optional","rationale":"why"}`,
      schema: ActionSchema,
    });
    const action: ExploratoryAction = {
      tool: result.tool,
      target: result.target,
      value: result.value,
      rationale: result.rationale,
    };
    if (action.tool === 'stop') return action;
    if (isDeniedExploratoryAction(action)) return fallback.tool === 'stop' ? { tool: 'stop', rationale: 'denied' } : fallback;
    return action;
  } catch {
    return fallback;
  }
}

export async function runExploratoryPhase(
  browser: Browser,
  siteMap: SiteMap,
  opts: ExploratoryOptions,
): Promise<FlowResult[]> {
  if (!exploratoryEnabled(opts.depth, true) && !opts.depth) {
    // Caller already decided to invoke this phase.
  }
  const budget = exploratoryBudget(opts.depth);
  const pages = pickExploratoryPages(siteMap, budget, opts.signedIn === true);
  const deadline = Math.min(opts.deadlineAt ?? Number.POSITIVE_INFINITY, Date.now() + budget.budgetMs);
  const flows: FlowResult[] = [];

  for (const pageInfo of pages) {
    if (opts.signal?.aborted || Date.now() >= deadline) break;
    const flow = await explorePage(browser, pageInfo, budget, deadline, opts);
    flows.push(flow);
  }
  return flows;
}

async function explorePage(
  browser: Browser,
  pageInfo: SiteMapPage,
  budget: ExploratoryBudget,
  deadline: number,
  opts: ExploratoryOptions,
): Promise<FlowResult> {
  const started = Date.now();
  const flow: TestFlow = {
    id: `${EXPLORATORY_PREFIX}${slug(pageInfo.url)}`,
    name: `Explore ${shortUrl(pageInfo.url)}`,
    description: 'Closed-loop observe, act, and inspect on a high-interaction page.',
    kind: 'edge_case',
    startUrl: pageInfo.url,
    steps: [],
    expectation: 'Interactive mutations do not crash, corrupt math, or silently drop state.',
    outcomeCheck: { kind: 'observable_response' },
    severityIfFails: 'major',
  };

  const context = await openFencedContext(browser, {
    viewport: { width: 1280, height: 800 },
    storageState: opts.storageState,
    authOrigin: opts.authOrigin,
  });
  const page = await context.newPage();
  await installSubmissionGuards(page, {});
  installDialogPolicy(page);
  const consoleErrors: string[] = [];
  const networkErrors: string[] = [];
  const guardBlocks: string[] = [];
  const pendingBodies: Promise<void>[] = [];
  page.on('pageerror', err => { consoleErrors.push(err.message); });
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('response', response => {
    const status = response.status();
    if (status < 400) return;
    const method = response.request().method();
    const line = `${method} ${response.url()} ${status}`;
    if (status === 403) {
      pendingBodies.push(response.text().then(body => {
        const headerBlob = Object.values(response.headers()).join(' ');
        if (isGuardBlockPageText(body) || isGuardBlockPageText(headerBlob) || isGuardBlockPageText(line)) {
          guardBlocks.push(`${line} read-only guard`);
          return;
        }
        networkErrors.push(line);
      }).catch(() => {
        networkErrors.push(line);
      }));
      return;
    }
    networkErrors.push(line);
  });

  const steps: StepResult[] = [];
  const traceSteps: TraceStep[] = [];
  const history: string[] = [];
  const used = new Set<string>();
  let failed = false;
  let failureReason: string | undefined;

  try {
    await page.goto(pageInfo.url, { waitUntil: 'domcontentloaded', timeout: opts.stepTimeoutMs ?? 15_000 });
    await settleSPA(page);
    let before = await observePage(page, { consoleErrors, networkErrors });

    for (let turn = 1; turn <= budget.turnsPerPage; turn++) {
      if (opts.signal?.aborted || Date.now() >= deadline) break;
      before = await refreshStaleNoResultsState(page, before);
      const action = await decideExploratoryAction(
        opts.llm,
        before,
        history,
        used,
        [
          personaPlannerGuidance(opts.siteMap, { persona: opts.persona, domain: opts.domain, context: opts.context }),
          applicationContextPromptSuffix(opts.context),
        ].filter(Boolean).join('\n'),
      );
      if (action.tool === 'stop') break;
      if (isDeniedExploratoryAction(action)) {
        steps.push(stepResult(turn, describeAction(action), 'skipped', 'Refused a deny-list action.'));
        continue;
      }
      const loading = await snapshotLoading(page);
      const feedback = await snapshotFeedback(page);
      const secretFill = await fillTargetsSecret(page, action, before);
      const locator = await locatorForExploratoryAction(page, action);
      const guardBefore = guardBlocks.length;
      const outcome = await executeExploratoryAction(page, action, opts.stepTimeoutMs ?? 15_000);
      await settleSPA(page);
      await Promise.all(pendingBodies.splice(0)).catch(() => {});
      await settleExploratoryUrl(page, outcome.observation);
      if (stepLooksLikeSearch(`${describeAction(action)} ${action.target || ''} ${action.value || ''} ${action.rationale || ''}`)) {
        await settleEmptySearchResults(page);
      }
      const pageUrl = readLiveUrl(page, pageInfo.url);
      const stepGuards = guardBlocks.slice(guardBefore);
      const relevantNetwork = networkErrors.filter(line => {
        const url = line.match(/https?:\/\/\S+/)?.[0] || '';
        const status = Number((line.match(/\b(\d{3})\b/) || [])[1] || 0);
        if (status === 403 && stepGuards.length > 0) return false;
        return !url || !isThirdPartyClientNoise(url, pageUrl, status);
      });
      if (action.tool === 'back' || stepAsksForBrowserBack(`${action.target || ''} ${action.value || ''} ${describeAction(action)}`)) {
        await settleSPA(page);
        await page.waitForLoadState('domcontentloaded', { timeout: 1_500 }).catch(() => {});
      }
      let after = await observePage(page, { consoleErrors: [...consoleErrors], networkErrors: [...relevantNetwork] });
      after = await refreshStaleNoResultsState(page, after);
      after.url = readLiveUrl(page, after.url || pageUrl);
      if (action.tool === 'back') {
        const settled = await observePage(page, { consoleErrors: [...consoleErrors], networkErrors: [...relevantNetwork] });
        after.url = readLiveUrl(page, settled.url || after.url);
        after.visibleText = settled.visibleText;
        after.headings = settled.headings;
        after.alerts = settled.alerts;
        after.controls = settled.controls;
        after.inputs = settled.inputs;
      }
      const guardCaused = stepGuards.length > 0 || isGuardBlockPageText(after.visibleText);
      const defect = await inspectUiDefects(page, {
        pageUrl: after.url,
        before: loading,
        beforeFeedback: feedback,
        happyPath: action.tool !== 'fill',
      });
      const executed = outcome.status !== 'skipped';
      const findings = executed
        ? await judgeStateDelta(opts.llm, {
          before,
          after,
          actions: [
            ...history.filter(line => !/\bskipped\b/i.test(line)),
            `${describeAction(action)} ${outcome.status}`,
            refreshStaleNoResultsObservation(outcome.observation, after.visibleText),
          ],
          deterministicErrors: [
            ...(defect ? [defect.error, defect.observation] : []),
            ...consoleErrors,
            ...relevantNetwork,
            ...stepGuards,
          ],
          context: opts.context,
        })
        : [];
      const realServerError = relevantNetwork.some(line => /\b5\d\d\b/.test(line));
      const uiFromGuard = guardCaused && !realServerError && (
        findings.length > 0
        || /refresh failed|failed before a response|read-only guard|mutating-method/i.test(`${after.visibleText}\n${outcome.observation}`)
      );
      const guarded = (outcome.status === 'skipped' && /contact_submit_blocked|request_blocked|inconclusive|deny-list|does not match the intended/i.test(outcome.observation))
        || uiFromGuard;
      const status = outcome.status === 'skipped' || guarded
        ? 'skipped' as const
        : outcome.status === 'failed' || defect || findings.length > 0 ? 'failed' as const : outcome.status;
      const settledObservation = refreshStaleNoResultsObservation(outcome.observation, after.visibleText);
      const observation = [
        settledObservation,
        defect?.observation,
        findings[0] && !guarded ? `${findings[0].title}: ${findings[0].observed}` : '',
        guarded && guardCaused ? 'A mutating request was blocked by the read-only guard. The outcome is inconclusive (request_blocked).' : '',
      ].filter(Boolean).join(' ');
      const screenshotPath = await saveExploratoryShot(page, opts.screenshotsDir, flow.id, turn, status);
      const recordedAction = describeAction(action, secretFill);
      const storedValue = storedExploratoryValue(action, secretFill);
      const result = { ...stepResult(turn, recordedAction, status, observation, defect?.error || findings[0]?.category), ...(screenshotPath ? { screenshotPath } : {}) };
      steps.push(result);
      traceSteps.push(serializeTraceStep({
        index: turn,
        action: result.action,
        tool: action.tool === 'back' || action.tool === 'reload' ? 'goto' : action.tool,
        locator,
        ...(storedValue !== undefined ? { value: storedValue } : {}),
        urlAfter: readLiveUrl(page, after.url),
        startedAt: new Date().toISOString(),
        durationMs: 0,
        status,
        observation,
        error: result.error,
        resolution: 'recorded',
      }));
      history.push(`${recordedAction} ${status}`);
      if (status === 'failed') {
        failed = true;
        failureReason = result.error || observation;
        break;
      }
      before = after;
    }
  } catch (err) {
    failed = true;
    failureReason = err instanceof Error ? err.message : String(err);
    steps.push(stepResult(steps.length + 1, `Open ${pageInfo.url}`, 'failed', failureReason, failureReason));
  } finally {
    await context.close().catch(() => {});
  }

  if (steps.length === 0) {
    steps.push(stepResult(1, `Open ${pageInfo.url}`, 'passed', 'No safe exploratory action remained.'));
  }

  return {
    flowId: flow.id,
    name: flow.name,
    description: flow.description,
    kind: flow.kind,
    startUrl: flow.startUrl,
    status: failed ? 'failed' : 'passed',
    ...(failureReason ? { failureReason } : {}),
    steps,
    severityIfFails: flow.severityIfFails,
    durationMs: Date.now() - started,
    assertion: failed ? 'failed' : 'verified',
    bugIds: [],
    trace: serializeTrace({
      version: 1,
      flowId: flow.id,
      name: flow.name,
      description: flow.description,
      kind: flow.kind,
      startUrl: flow.startUrl,
      expectation: flow.expectation,
      severityIfFails: flow.severityIfFails,
      outcomeCheck: flow.outcomeCheck,
      steps: traceSteps,
    }),
  };
}

async function executeExploratoryAction(
  page: Page,
  action: ExploratoryAction,
  timeoutMs: number,
): Promise<{ status: 'passed' | 'failed' | 'skipped'; observation: string }> {
  if (action.tool === 'back' || (action.tool === 'press' && (isBrowserBackShortcut(action.value) || stepAsksForBrowserBack(`${action.target || ''} ${action.value || ''} ${action.rationale || ''}`)))) {
    const history = await page.evaluate(() => window.history.length).catch(() => 1);
    if (history <= 1) {
      const back = page.getByRole('button', { name: /^(back|previous|prev)$/i }).first();
      if (await back.count().catch(() => 0)) {
        await back.click({ timeout: timeoutMs }).catch(() => {});
        return { status: 'passed', observation: 'Clicked the visible Back button.' };
      }
      return { status: 'skipped', observation: 'No prior same-origin history and no visible Back button.' };
    }
    const before = (() => { try { return page.url(); } catch { return ''; } })();
    const beforeText = await page.locator('body').innerText().catch(() => '');
    try {
      await page.goBack({ timeout: timeoutMs });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { status: 'failed', observation: `Browser Back failed: ${message}` };
    }
    await settleSPA(page);
    await page.waitForLoadState('domcontentloaded', { timeout: 1_500 }).catch(() => {});
    await page.waitForFunction((prior: { url: string; text: string }) => {
      const url = location.href;
      const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
      return url !== prior.url || text !== prior.text;
    }, { url: before, text: beforeText.replace(/\s+/g, ' ').trim() }, { timeout: 1_500 }).catch(() => {});
    const after = (() => { try { return page.url(); } catch { return ''; } })();
    const afterText = await page.locator('body').innerText().catch(() => '');
    if (after && before && after === before && afterText.replace(/\s+/g, ' ').trim() === beforeText.replace(/\s+/g, ' ').trim()) {
      return { status: 'failed', observation: `Browser Back stayed on ${after}.` };
    }
    if (/chrome-error/i.test(after) || /\b(something went wrong|application error|uncaught)\b/i.test(afterText)) {
      return { status: 'failed', observation: `Browser Back landed on a broken page: ${after}.` };
    }
    return { status: 'passed', observation: `Went back to ${after || 'the previous page'}.` };
  }
  if (action.tool === 'reload') {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.waitForLoadState('networkidle', { timeout: 1_500 }).catch(() => {});
    await page.waitForFunction(() => {
      const text = document.body?.innerText || '';
      return /\b(?:cart|bag|basket)\s*\(?\s*\d+/i.test(text) || text.replace(/\s+/g, '').length > 20;
    }, undefined, { timeout: 1_500 }).catch(() => {});
    return { status: 'passed', observation: 'Reloaded the page.' };
  }
  if (action.tool === 'goto' && action.target) {
    if (isDeniedExploratoryAction(action)) {
      return { status: 'skipped', observation: 'Refused a deny-list navigation.' };
    }
    await page.goto(action.target, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    return { status: 'passed', observation: `Opened ${action.target}.` };
  }
  if (action.tool === 'click' && action.target) {
    const blocked = await blockSensitiveClick(page, `Click "${action.target}"`, { text: action.target, tag: 'button' });
    if (blocked) return { status: 'skipped', observation: blocked };
  }
  const resolved: ResolvedAction = {
    tool: action.tool === 'press' ? 'press' : action.tool === 'fill' ? 'fill' : 'click',
    target: action.target,
    value: action.value,
    locator: 'text',
    preserveValue: action.tool === 'fill',
  };
  const outcome = await executeAction(page, resolved, timeoutMs, { intent: describeAction(action), strictOracles: true });
  return { status: outcome.status === 'failed' ? 'failed' : outcome.status === 'skipped' ? 'skipped' : 'passed', observation: outcome.observation };
}

async function saveExploratoryShot(
  page: Page,
  dir: string | undefined,
  flowId: string,
  index: number,
  status: string,
): Promise<string | undefined> {
  if (!dir) return undefined;
  try {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `explore-${flowId}-step-${String(index).padStart(2, '0')}-${status}.png`);
    await page.screenshot({ path, fullPage: false });
    return path;
  } catch {
    return undefined;
  }
}

function stepResult(
  index: number,
  action: string,
  status: StepResult['status'],
  observation: string,
  error?: string,
): StepResult {
  return {
    index,
    action,
    status,
    observation,
    ...(error ? { error } : {}),
  };
}

const SECRET_FIELD = /password|passwd|secret|token|otp|credential/i;

function storedExploratoryValue(action: ExploratoryAction, secretFill: boolean): string | undefined {
  if (secretFill) return undefined;
  if (action.tool === 'fill') return action.value;
  if (action.tool === 'press') return action.value || action.target || 'Enter';
  if (action.tool === 'goto') return action.target;
  return undefined;
}

async function locatorForExploratoryAction(page: Page, action: ExploratoryAction): Promise<TraceLocator> {
  if (action.tool === 'goto') {
    return { strategy: 'css', target: action.target || '' };
  }
  if (action.tool === 'back' || action.tool === 'reload' || action.tool === 'stop') {
    return { strategy: 'text', target: action.tool };
  }
  const tool = action.tool === 'press' ? 'press' : action.tool === 'fill' ? 'fill' : 'click';
  const resolved: ResolvedAction = {
    tool,
    target: action.target,
    value: action.value,
    locator: 'text',
    preserveValue: action.tool === 'fill',
  };
  try {
    const hit = await locateActionTarget(page, resolved);
    if (!('reason' in hit)) return await captureLocator(page, hit.action);
  } catch {
    /* fall through to the text locator recorded today */
  }
  return captureLocator(page, resolved);
}

async function fillTargetsSecret(
  page: Page,
  action: ExploratoryAction,
  state: CompactPageState,
): Promise<boolean> {
  if (action.tool !== 'fill') return false;
  const target = action.target || '';
  if (SECRET_FIELD.test(target) || isSecretFillStep({ tool: 'fill', action: `Fill "${target}"`, locator: { strategy: 'text', target } })) {
    return true;
  }
  const observed = state.inputs.find(input => {
    const label = (input.label || '').trim().toLowerCase();
    const name = (input.name || '').trim().toLowerCase();
    const wanted = target.trim().toLowerCase();
    return Boolean(wanted) && (label === wanted || name === wanted || label.includes(wanted) || name.includes(wanted));
  });
  if (observed && (observed.type === 'password' || SECRET_FIELD.test(`${observed.type || ''} ${observed.name || ''} ${observed.label || ''}`))) {
    return true;
  }
  try {
    const hit = await locateActionTarget(page, {
      tool: 'fill',
      target,
      value: action.value,
      locator: 'text',
      preserveValue: true,
    });
    if ('reason' in hit) return false;
    const meta = await hit.locator.first().evaluate(el => {
      const input = el as HTMLInputElement;
      return {
        type: (input.type || el.getAttribute('type') || '').toLowerCase(),
        blob: `${input.type || ''} ${input.name || ''} ${input.id || ''} ${input.getAttribute('aria-label') || ''} ${input.placeholder || ''}`,
      };
    });
    return meta.type === 'password' || SECRET_FIELD.test(meta.blob);
  } catch {
    return false;
  }
}

function describeAction(action: ExploratoryAction, secretFill = false): string {
  if (action.tool === 'fill') {
    if (secretFill) return `Fill "${action.target || ''}" with a secret (redacted)`;
    return `Fill "${action.target || ''}" with "${action.value ?? ''}"`;
  }
  if (action.tool === 'click') return `Click "${action.target || ''}"`;
  if (action.tool === 'back') return 'Go back to the previous page';
  if (action.tool === 'reload') return 'Reload the page';
  if (action.tool === 'goto') return `Open ${action.target || ''}`;
  if (action.tool === 'press') return `Press ${action.value || action.target || 'Enter'}`;
  return 'Stop exploring';
}

function slug(url: string): string {
  try {
    return (new URL(url).pathname.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '') || 'home').slice(0, 40);
  } catch {
    return 'page';
  }
}

function shortUrl(url: string): string {
  try { return new URL(url).pathname || '/'; } catch { return url; }
}

function readLiveUrl(page: Page, fallback: string): string {
  try { return page.url() || fallback; } catch { return fallback; }
}

async function settleExploratoryUrl(page: Page, observation: string): Promise<void> {
  const href = observation.match(/Actual: "[^"]+" \((https?:\/\/[^)\s]+|\/[^)\s]+)\)/)?.[1]
    || observation.match(/Clicked .+?\((https?:\/\/[^)\s]+|\/[^)\s]+)\)/)?.[1];
  if (!href) return;
  const current = readLiveUrl(page, '');
  try {
    const target = href.startsWith('http') ? new URL(href) : new URL(href, current || 'http://127.0.0.1/');
    const landed = current ? new URL(current) : undefined;
    if (landed && landed.origin === target.origin && (landed.pathname.replace(/\/$/, '') || '/') === (target.pathname.replace(/\/$/, '') || '/')) {
      return;
    }
  } catch { /* wait below */ }
  await page.waitForURL(url => {
    try {
      const next = typeof url === 'string' ? new URL(url) : url;
      const target = href.startsWith('http') ? new URL(href) : new URL(href, next.href);
      return (next.pathname.replace(/\/$/, '') || '/') === (target.pathname.replace(/\/$/, '') || '/');
    } catch {
      return false;
    }
  }, { timeout: 1_500 }).catch(() => {});
}

/** Re-export hint helper so tests can observe extraction from a live page snapshot. */
export { extractOnPageHints };
export type { StateJudgeFinding };
