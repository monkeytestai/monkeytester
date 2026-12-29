/**
 * Runner phase
 *
 * Executes a TestPlan in a real Chromium browser, step by step. For each step:
 *
 *   1. If the step quotes a label that is already on the page (`Click "Save
 *      order"`, `Fill the "email" field`), run that control directly. Otherwise
 *      ask the LLM to translate the instruction into a tool call. The DOM
 *      skeleton of the current page is the only source of targets.
 *   2. Execute the tool. Catch every error so a single broken step never
 *      crashes the whole run.
 *   3. Take a screenshot AFTER the attempt (failed steps are screenshotted
 *      too — the failure screenshot is the most valuable thing for a human
 *      reviewer).
 *   4. Record a StepResult and emit live events for the SSE stream.
 *
 * Once a step `failed`, all remaining steps in that flow are recorded as
 * `blocked` rather than attempted — this matches the behaviour humans
 * intuitively expect from a test report timeline.
 *
 * The runner does NOT do any LLM-driven flailing: it executes the literal
 * plan steps. The exploratory / adversarial behaviour (random monkey, fuzz
 * testing) is intentionally out of scope here — the philosophy is that the
 * planner already chose what to test; the runner just executes it
 * deterministically and reports.
 */

import type { Browser, Page } from 'playwright';
import { mkdirSync, renameSync, existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { LLM } from '../llm/index.js';
import type {
  TestPlan,
  TestFlow,
  TestStep,
  FlowResult,
  FlowAssertion,
  InboxProvider,
  StepResult,
  Suggestion,
  StepStatus,
  RunResult,
  TraceStep,
} from '../types.js';
import { type EventBus, noopBus } from '../events.js';
import { logModelDetail } from '../llm/coerce.js';
import {
  captureLocator,
  clickAsksForButton,
  directActionFromStep,
  executeAction,
  fillAsksToClear,
  groundFillAction,
  requestedMalformedEmail,
  resolveAction,
  settleSPA,
  skeletonForLLM,
  stepAsksForBrowserBack,
  stepAsksToSubmitSearch,
  type ResolvedAction,
} from './actions.js';
import { captureElementRing, installPageNameHelper, locateActionTarget } from './locate.js';
import { createFlowTimeout } from './timeout.js';
import { applyPassedOracles, attachStepEvidence, flushStepEvents } from './evidence.js';
import { applyUiDefects, inspectUiDefects, snapshotFeedback, snapshotLoading } from './uiDefects.js';
import { collectOrigins, outcomeWithSameOrigin5xx, promoteRecordedSteps } from './http5xx.js';
import { serializeTrace, serializeTraceStep } from '../trace/serialize.js';
import { humanStepLabel } from '../trace/stepLabel.js';
import { resolveFlowStatus } from './flowStatus.js';
import {
  appendSuggestions,
  applySubmissionGuard,
  assertionFromVerdict,
  isOutcomeAssertAction,
  oracleAssertion,
  passSignedOutVisit,
} from './flowJudge.js';
import { ENGINE_VERSION } from '../version.js';
import { isAuthNegativeFlowId } from '../planner/authNegative.js';
import { runAuthCheck } from './authNegative.js';
import { isPageCheckFlowId } from '../checks/plan.js';
import { executePageChecks } from '../checks/execute.js';
import { isSignupFlowId } from '../signup/plan.js';

/** Inbox sign-up waits up to 60s. The Quick pass flow cap must not cut that wait. */
export const SIGNUP_FLOW_TIMEOUT_MS = 75_000;
import { signupSubmitBlock } from '../signup/guard.js';
import { runSignupCheck } from '../signup/run.js';
import { emptySignupLedger, noteSignup, signupFields, type SignupLedger } from '../signup/ledger.js';
import { evaluateOutcomeCheck, snapPage, type PageSnap } from '../outcome/check.js';
import {
  authRedirectObservation,
  authRedirectSuggestion,
  classifyDocumentRedirect,
  isPageVisitFlow,
  waitForSettledLocation,
} from '../explorer/authRedirect.js';
import {
  ensureNetErrorEvidence,
  isRequestBlockedStep,
  netEvidenceFor,
  settleActionBrowserError,
} from './browserError.js';
import { installDialogPolicy, installSubmissionGuards, isContactSubmitBlock, isGuardBlockPageText, refreshFormActions, setStepIntent, submissionPolicy, type SensitiveKind } from './sensitive.js';
import { openFencedContext } from '../auth/browser.js';
import type { AuthOriginPolicy, AuthStorageState } from '../auth/contract.js';
import { captureDisabled, redactValue, rememberPageSecrets, secretNeedles } from '../auth/redact.js';
import { authBlockedRun, outcomeFromAuth, publicMetadata } from '../auth/report.js';
import { observeSignedInPage, type SessionWatch } from '../auth/proof.js';
import {
  clearFormFieldsForEmptySubmit,
  emptySubmitClearObservation,
  stepAsksToLeaveFormEmpty,
} from './emptySubmit.js';
import {
  refreshStaleNoResultsObservation,
  refreshStaleNoResultsState,
  settleEmptySearchResults,
  stepLooksLikeSearch,
} from './searchSettle.js';
import { readLiveEmailValue, rememberedTypedEmail } from './malformedEmail.js';
import { launchFencedBrowser } from '../auth/egress.js';
import { adoptAttached, scrubModel, withSensitiveSinks } from '../auth/secrets.js';
import { withCancelledOutcome } from '../outcome.js';
import { UNPROXIED_HOSTED_EGRESS, UNPROXIED_HOSTED_WARNING } from '../auth/proxy.js';
import { observePage } from '../explorer/observe.js';
import { deterministicStateFindings, filterJudgeFindings } from '../outcome/stateJudge.js';
import { isBackgroundPrefetchOrTelemetry } from '../checks/party.js';
import { isPlaybookFlowId } from '../planner/playbooks.js';
import { isBrowserClosedError } from '../budget.js';
import { exploratoryEnabled, runExploratoryPhase } from './exploratory.js';
import { probeLoginEmailCase } from '../auth/caseProbe.js';
import type { SiteMap } from '../types.js';

export interface RunnerOptions {
  /**
   * Where to save per-step screenshots AND per-flow videos. The runner creates
   * the directory if needed.
   * Screenshots: `flow-<flowId>-step-<n>-<status>.png`
   * Videos:      `flow-<flowId>.webm`
   */
  screenshotsDir: string;
  /** Per-step navigation/action timeout. Default 15s. */
  stepTimeoutMs?: number;
  /**
   * Fail a step on an uncaught page error, a document HTTP 404, an action
   * HTTP 5xx, or a disabled control. Default false. The CLI turns this on;
   * library callers keep the historical counts until they opt in.
   */
  strictOracles?: boolean;
  /**
   * Fail a passed or skipped step when it observed a same-origin HTTP ≥500
   * on a document, xhr, or fetch. Default false. The CLI turns this on
   * (`--fail-on-5xx` / `--no-fail-on-5xx`). Third-party and static-asset
   * failures stay evidence only. Independent of `strictOracles` so hosts
   * can catch server faults without the rest of the v2 oracles.
   */
  failOn5xx?: boolean;
  /** Hard cap on a flow's wall-clock time. Default 180s. */
  flowTimeoutMs?: number;
  /**
   * Epoch ms for the whole run. Page checks still waiting after this are
   * skipped. They are not failed as a timeout.
   */
  deadlineAt?: number;
  /**
   * Whole-run budget in milliseconds. `Monkey` turns this into `deadlineAt`
   * at the start of the run so crawl time counts. Direct `runPlan` callers
   * can pass `deadlineAt` instead.
   */
  totalBudgetMs?: number;
  /** Launch the browser headless. Default true. */
  headless?: boolean;
  /**
   * Record a WebM per flow. Default true. Replay and tests can turn this off;
   * the action trace does not depend on it.
   */
  recordVideo?: boolean;
  /** Hook for live progress events (legacy callback API). */
  onEvent?: (event: RunnerEvent) => void;
  /** Optional live event bus. Receives runner lifecycle events. */
  events?: EventBus;
  /**
   * Caller-supplied mailbox for the one sign-up in this run.
   * Absent means sign-up forms are validation-only. Additive.
   */
  inbox?: InboxProvider;
  /** Stable id passed to InboxProvider.allocate. Defaults to the run start time. */
  runId?: string;
  /**
   * Sensitive submits the host allows in addition to an inbox.
   * An inbox already allows sign-up, OTP / magic-link, and password reset.
   * Newsletter, checkout/payment, and account deletion stay blocked unless
   * named here. Additive.
   */
  allowSensitive?: SensitiveKind[];
  /**
   * Customer session. Required together with authOrigin. Not copied onto the run.
   * A raw jar does not run the post-login proof. `Monkey`, `bindAuthProvider`,
   * and the CLI do that before they call `runPlan`. Passing only this field
   * still fences egress and can stamp `auth.outcome: 'authenticated'`.
   */
  storageState?: AuthStorageState;
  authOrigin?: AuthOriginPolicy;
  /** Set by the runner after the browser is launched with this pin. */
  egressPin?: import('../auth/egress.js').EgressPin;
  /**
   * Proxy for `route.fetch` and `context.request`. Wins over `MTAI_EGRESS_PROXY`.
   * Required when the signed-in target is a public host. Loopback does not need it.
   */
  egressProxy?: string;
  /** Wins over `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY`, including `false`. Ignored when a proxy is set. */
  allowHostedAuthWithoutProxy?: boolean;
  /** Abort closes the browser and stops further flows. The run is `cancelled`. */
  signal?: AbortSignal;
  /** Envelope expiry. Re-checked before each flow, not only at bind. */
  sessionExpiresAt?: string;
  postLoginUrl?: string;
  postLoginSelector?: string;
  sessionWatch?: SessionWatch;
  /**
   * Depth preset id. `standard` and `deep` run a bounded closed-loop
   * exploratory phase after the planned flows. Additive.
   */
  depth?: string;
  /** Force the exploratory phase on or off. Omit to follow `depth`. Additive. */
  exploratory?: boolean;
  /** Crawl map used to pick high-interaction pages. Additive. */
  siteMap?: SiteMap;
  /**
   * Test credentials for the login-case probe. Never copied onto the run.
   * Additive.
   */
  testAuth?: { email: string; password: string };
  /** Exploratory-tester persona. Additive guidance for the closed-loop pass. */
  persona?: string;
  /** Domain pack override. Additive. */
  domain?: string;
  /**
   * Optional application charter. When omitted, runner prompts stay unchanged.
   * Additive. Never weakens the deny-list.
   */
  context?: string;
}

export type RunnerEvent =
  | { type: 'flow.start';    flowId: string;            flow: TestFlow }
  | { type: 'step.start';    flowId: string; index: number; step: TestStep }
  | { type: 'step.complete'; flowId: string; index: number; result: StepResult }
  | { type: 'flow.complete'; flowId: string; result: FlowResult };

/* ── Public entry point ───────────────────────────────────────────────── */

export async function runPlan(
  plan: TestPlan,
  llm: LLM,
  opts: RunnerOptions,
): Promise<RunResult> {
  return withSensitiveSinks(secretNeedles(opts.storageState), async () => {
    adoptAttached(opts.storageState);
    const result = await runPlanScoped(plan, scrubModel(llm), opts);
    return redactValue(result, secretNeedles(opts.storageState));
  });
}

async function runPlanScoped(
  plan: TestPlan,
  llm: LLM,
  opts: RunnerOptions,
): Promise<RunResult> {

  const screenshotsDir = resolve(opts.screenshotsDir);
  mkdirSync(screenshotsDir, { recursive: true });

  const stepTimeout = opts.stepTimeoutMs ?? 15_000;
  const flowTimeout = opts.flowTimeoutMs ?? 180_000;
  const headless    = opts.headless ?? true;
  const events      = opts.events ?? noopBus();

  const startedAt = new Date().toISOString();
  const flows: FlowResult[] = [];
  const signup = emptySignupLedger();
  const runId = opts.runId || startedAt;

  if (plan.auth?.outcome === 'authenticated' && !opts.storageState) {
    return authBlockedRun(plan.startUrl, publicMetadata({
      mode: plan.auth.mode,
      outcome: 'not_authorized',
      policy: { targetOrigin: plan.auth.targetOrigin, idpOrigins: plan.auth.idpOrigins },
      custody: plan.auth.custody,
      detail: 'Our test couldn\'t complete the run because this plan was signed in and this call did not pass a new session. This is not a verified run.',
    }));
  }

  if (plan.flows.length === 0){
    const empty = emptyRun(plan, startedAt);
    if (!opts.storageState || !opts.authOrigin) return empty;
    return {
      ...empty,
      auth: publicMetadata({
        mode: 'session',
        outcome: 'authenticated',
        policy: opts.authOrigin,
        custody: 'in-memory',
        detail: 'Signed in for this process only. The session was not written on this result.',
      }),
    };
  }

  const sessionWatch: SessionWatch = { lost: false, unproved: false };
  opts = { ...opts, sessionWatch };
  let envelopeExpired = false;
  const envelopeClosed = () => {
    if (!opts.storageState || !opts.sessionExpiresAt) return false;
    const expiresMs = Date.parse(opts.sessionExpiresAt);
    return Number.isNaN(expiresMs) || expiresMs <= Date.now();
  };
  if (envelopeClosed()) {
    return authBlockedRun(plan.startUrl, publicMetadata({
      mode: 'session',
      outcome: 'expired',
      policy: opts.authOrigin ?? { targetOrigin: 'https://invalid.invalid', idpOrigins: [] },
      custody: 'in-memory',
      ...(opts.sessionExpiresAt ? { expiresAt: opts.sessionExpiresAt } : {}),
      detail: 'Our test couldn\'t complete the run because the sign-in envelope expired before the browser finished. The session was not kept. This is not a verified run.',
    }));
  }

  const launch = await launchFencedBrowser({
    headless,
    policy: opts.storageState && opts.authOrigin ? opts.authOrigin : undefined,
    ...(opts.egressProxy !== undefined ? { egressProxy: opts.egressProxy } : {}),
    ...(opts.allowHostedAuthWithoutProxy !== undefined ? { allowHostedAuthWithoutProxy: opts.allowHostedAuthWithoutProxy } : {}),
  });
  if (!launch.ok) {
    return authBlockedRun(plan.startUrl, publicMetadata({
      mode: 'session',
      outcome: launch.outcome,
      policy: opts.authOrigin ?? { targetOrigin: 'https://invalid.invalid', idpOrigins: [] },
      custody: 'in-memory',
      detail: launch.detail,
    }));
  }
  const unproxiedHosted = launch.hostedEgress === 'unproxied-opt-in';
  const browser = launch.browser;
  if (launch.pin) opts = { ...opts, egressPin: launch.pin };
  const stop = () => { void browser.close().catch(() => {}); };
  if (opts.signal?.aborted) {
    await browser.close().catch(() => {});
    return withCancelledOutcome(emptyCancelledRun(plan.startUrl, startedAt));
  }
  opts.signal?.addEventListener('abort', stop, { once: true });

  try {

    const checkFlows = plan.flows.filter(flow => isPageCheckFlowId(flow.id));
    if (checkFlows.length > 0 && !envelopeClosed()) {
      const batch = await executePageChecks(browser, checkFlows, {
          screenshotsDir,
          stepTimeoutMs: stepTimeout,
          deadlineAt: opts.deadlineAt,
          storageState: opts.storageState,
          authOrigin: opts.authOrigin,
          egressPin: opts.egressPin,
          onFlowStart: item => {
            const index = plan.flows.findIndex(candidate => candidate.id === item.id);
            opts.onEvent?.({ type: 'flow.start', flowId: item.id, flow: item });
            events.emit({
              phase: 'runner', type: 'run.flow_start',
              message: `Flow ${index + 1}/${plan.flows.length}: ${item.name}`,
              data: {
                flowId: item.id,
                flowIndex: index + 1,
                flowsTotal: plan.flows.length,
                name: item.name,
                kind: item.kind,
                startUrl: item.startUrl,
                stepsTotal: item.steps.length,
              },
            });
          },
          onStep: (item, result) => {
            opts.onEvent?.({ type: 'step.complete', flowId: item.id, index: result.index, result });
          },
          onFlowComplete: result => {
            const index = plan.flows.findIndex(candidate => candidate.id === result.flowId);
            opts.onEvent?.({ type: 'flow.complete', flowId: result.flowId, result });
            events.emit({
              phase: 'runner', type: 'run.flow_complete',
              message: `Flow ${index + 1}/${plan.flows.length} ${result.status}: ${result.name}`,
              data: {
                flowId: result.flowId,
                flowIndex: index + 1,
                flowsTotal: plan.flows.length,
                status: result.status,
                failureReason: result.failureReason || null,
              },
            });
          },
        });
        flows.push(...batch);
    }

    for (let fi = 0; fi < plan.flows.length; fi++){
      if (opts.signal?.aborted) break;
      if (envelopeClosed()) {
        envelopeExpired = true;
        break;
      }
      if (sessionWatch.lost || sessionWatch.unproved) break;

      const flow = plan.flows[fi];
      if (isPageCheckFlowId(flow.id)) continue;
      if (opts.deadlineAt && Date.now() >= opts.deadlineAt) {
        const skipped = {
          ...skippedFlowResult(flow, 'budget_exhausted: the run finished its time budget before this flow.'),
          status: 'blocked' as const,
          outcome_reason: 'budget_exhausted' as const,
          outcome_detail: 'This flow was not run because the run finished its time budget. This is not a site bug.',
        };
        flows.push(skipped);
        continue;
      }

      // auth_required flows aren't currently runnable — record a neat
      // "blocked: needs credentials" entry instead of erroring out.
      if (flow.kind === 'auth_required'){
        const skipped = skippedFlowResult(flow, 'Skipped: this journey needs an account. Login-path testing is available on Chimp and Gorilla plans.');
        flows.push(skipped);
        opts.onEvent?.({ type: 'flow.complete', flowId: flow.id, result: skipped });
        events.emit({
          phase: 'runner', type: 'run.flow_complete',
          message: `Flow ${fi + 1}/${plan.flows.length} skipped (needs auth): ${flow.name}`,
          data: { flowId: flow.id, flowIndex: fi + 1, flowsTotal: plan.flows.length, status: skipped.status },
        });
        continue;
      }

      opts.onEvent?.({ type: 'flow.start', flowId: flow.id, flow });
      events.emit({
        phase: 'runner', type: 'run.flow_start',
        message: `Flow ${fi + 1}/${plan.flows.length}: ${flow.name}`,
        data: {
          flowId: flow.id,
          flowIndex: fi + 1,
          flowsTotal: plan.flows.length,
          name: flow.name,
          kind: flow.kind,
          startUrl: flow.startUrl,
          stepsTotal: flow.steps.length,
        },
      });

      const flowStarted = Date.now();
      const abort = new AbortController();
      const onUserAbort = () => abort.abort();
      opts.signal?.addEventListener('abort', onUserAbort, { once: true });
      // Firing the guard aborts the context immediately; cancel() after the
      // race clears the timer so a finished flow cannot reject later.
      const inboxSignup = isSignupFlowId(flow.id) && flow.steps.some(step => step.signupCheck === 'inbox_verify');
      const thisFlowTimeout = inboxSignup ? Math.max(flowTimeout, SIGNUP_FLOW_TIMEOUT_MS) : flowTimeout;
      const timeout = createFlowTimeout(flow.name, thisFlowTimeout, () => abort.abort());
      const work = runFlow(
        browser, flow, llm,
        { ...opts, screenshotsDir, stepTimeoutMs: stepTimeout, events, signup, runId },
        fi + 1, plan.flows.length,
        abort.signal,
      );
      work.catch(() => {});

      let result: FlowResult;
      try {
        const winner = await Promise.race([work, timeout.promise]);
        if (!winner || !('flowId' in winner)){
          throw new Error(`flow "${flow.name}" exceeded ${thisFlowTimeout}ms`);
        }
        result = winner;
      } catch (err) {
        abort.abort();
        const message = err instanceof Error ? err.message : String(err);
        result = errorFlowResult(flow, message, flowStarted);
        if (inboxSignup && /exceeded \d+ms/.test(message)) {
          noteSignup(signup, { saw: true, attempted: true, status: 'unverified', reason: 'timeout' });
          result = {
            ...result,
            outcome_reason: 'timeout',
            outcome_detail: 'The sign-up wait was cut off (signup_reason timeout).',
          };
        }
      } finally {
        opts.signal?.removeEventListener('abort', onUserAbort);
        timeout.cancel();
      }

      flows.push(result);
      opts.onEvent?.({ type: 'flow.complete', flowId: flow.id, result });
      events.emit({
        phase: 'runner', type: 'run.flow_complete',
        message: `Flow ${fi + 1}/${plan.flows.length} ${result.status}: ${flow.name}`,
        data: {
          flowId: flow.id,
          flowIndex: fi + 1,
          flowsTotal: plan.flows.length,
          status: result.status,
          failureReason: result.failureReason || null,
        },
      });

    }

    if (exploratoryEnabled(opts.depth, opts.exploratory) && opts.siteMap && !opts.signal?.aborted && !envelopeClosed()) {
      events.emit({
        phase: 'runner', type: 'run.start',
        message: 'Running a short closed-loop exploratory pass…',
      });
      const explored = await runExploratoryPhase(browser, opts.siteMap, {
        depth: opts.depth,
        signedIn: Boolean(opts.storageState),
        headless: opts.headless,
        stepTimeoutMs: stepTimeout,
        screenshotsDir,
        storageState: opts.storageState,
        authOrigin: opts.authOrigin,
        deadlineAt: opts.deadlineAt,
        signal: opts.signal,
        llm,
        persona: opts.persona,
        domain: opts.domain,
        siteMap: opts.siteMap,
        context: opts.context,
      });
      flows.push(...explored);
    }

    if (opts.testAuth?.email && opts.testAuth.password && !opts.signal?.aborted) {
      const loginPage = opts.siteMap?.pages.find(page =>
        /\/(login|signin|sign-in|account\/login|auth\/login)(?:\/|$|\?)/i.test(page.url)
        || (page.inputs ?? []).some(input => (input.type || '').toLowerCase() === 'password')
        || (page.forms ?? []).some(form => (form.inputs ?? []).some(input => (input.type || '').toLowerCase() === 'password')),
      );
      const probe = await probeLoginEmailCase({
        targetUrl: plan.startUrl,
        email: opts.testAuth.email,
        password: opts.testAuth.password,
        headless: opts.headless,
        ...(loginPage?.url ? { loginUrl: loginPage.url } : {}),
      }).catch(() => undefined);
      if (probe?.bug) {
        flows.push({
          flowId: 'playbook-login-case-probe',
          name: 'Login email case-insensitivity',
          description: probe.detail,
          kind: 'edge_case',
          startUrl: probe.loginUrl || loginPage?.url || plan.startUrl,
          status: 'failed',
          failureReason: probe.detail,
          steps: [{
            index: 1,
            action: 'Sign in with the provided test email uppercased',
            status: 'failed',
            observation: probe.detail,
            error: 'login-email-case',
          }],
          durationMs: 0,
          assertion: 'failed',
          bugIds: [],
          severityIfFails: 'major',
        });
      }
    }

  } catch (err) {
    if (!opts.signal?.aborted && !isBrowserClosedError(err)) throw err;
  } finally {
    opts.signal?.removeEventListener('abort', stop);
    await browser.close().catch(() => {});
  }

  const finishedAt = new Date().toISOString();
  const result: RunResult = {
    startUrl: plan.startUrl,
    startedAt,
    finishedAt,
    flows,
    bugs: [],                                   // populated by triager phase
    stats: aggregateStats(flows),
    engine_version: ENGINE_VERSION,
    ...signupFields(signup),
    ...signedInRunFields(opts, { expired: envelopeExpired, lost: sessionWatch.lost, unproved: sessionWatch.unproved }),
  };
  const finished = opts.signal?.aborted ? withCancelledOutcome(result) : result;
  if (!unproxiedHosted) return finished;
  return {
    ...finished,
    hostedEgress: UNPROXIED_HOSTED_EGRESS,
    warnings: [...new Set([...(finished.warnings ?? []), UNPROXIED_HOSTED_WARNING])],
  };

}

function emptyCancelledRun(startUrl: string, startedAt: string): RunResult {
  return {
    startUrl,
    startedAt,
    finishedAt: startedAt,
    flows: [],
    bugs: [],
    stats: {
      flowsTotal: 0, flowsPassed: 0, flowsFailed: 0, flowsBlocked: 0, flowsInconclusive: 0,
      stepsTotal: 0, stepsPassed: 0, stepsFailed: 0,
      bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
    },
  };
}

/* ── Single-flow execution ────────────────────────────────────────────── */

interface RunFlowOpts extends RunnerOptions {
  screenshotsDir: string;
  stepTimeoutMs: number;
  events: EventBus;
  signup: SignupLedger;
  runId: string;
}

async function runFlow(
  browser: Browser,
  flow: TestFlow,
  llm: LLM,
  opts: RunFlowOpts,
  flowIndex: number,
  flowsTotal: number,
  signal?: AbortSignal,
): Promise<FlowResult> {

  const events = opts.events;
  const origins = collectOrigins([flow.startUrl]);

  const flowStarted = Date.now();

  // Playwright records one WebM video per BrowserContext. It saves to a temp
  // UUID filename in `screenshotsDir`; we rename it to a predictable basename
  // after context.close() resolves. The video covers the entire flow from the
  // first navigation to the final screenshot — exactly what you'd want to
  // replay when a test fails.
  const context = await openFencedContext(browser, {
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_0) AppleWebKit/537.36 '
      + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 monkeytest.ai',
    viewport: { width: 1280, height: 800 },
    ...(opts.recordVideo === false || opts.storageState ? {} : {
      recordVideo: {
        dir: opts.screenshotsDir,
        size: { width: 1280, height: 800 },
      },
    }),
    storageState: opts.storageState,
    authOrigin: opts.authOrigin,
    egressPin: opts.egressPin,
  });
  await installPageNameHelper(context);

  const onAbort = () => { void context.close().catch(() => {}); };
  if (signal?.aborted){
    await context.close().catch(() => {});
    throw new Error('flow aborted');
  }
  signal?.addEventListener('abort', onAbort, { once: true });

  const page = await context.newPage();
  if (opts.storageState) rememberPageSecrets(page, secretNeedles(opts.storageState), true);
  await installSubmissionGuards(page, { inbox: Boolean(opts.inbox), allow: opts.allowSensitive });
  installDialogPolicy(page);

  // Per-flow buffers. Listeners attribute console, page errors, and network
  // failures to whichever step index is current.
  const evidence = attachStepEvidence(page);

  const steps: StepResult[] = [];
  const traceSteps: TraceStep[] = [];
  let flowFailed = false;
  let firstFailureReason: string | undefined;
  let halted: string | undefined;
  let guardedReason: string | undefined;
  let beforeLast: PageSnap | undefined;
  let playbookBefore: Awaited<ReturnType<typeof observePage>> | undefined;
  let stepBeforeObserve: Awaited<ReturnType<typeof observePage>> | undefined;
  let wizardFilled: Awaited<ReturnType<typeof observePage>> | undefined;
  const flowSuggestions: Suggestion[] = [];
  const authNeg = isAuthNegativeFlowId(flow.id);
  const signupFlow = isSignupFlowId(flow.id);
  const llmFallbacks = { used: 0 };

  const finish = (videoPath?: string, assertion?: FlowAssertion) => {
    if (opts.failOn5xx) {
      const promoted = promoteRecordedSteps(steps, traceSteps, origins);
      if (promoted.changed) {
        steps.splice(0, steps.length, ...promoted.steps);
        traceSteps.splice(0, traceSteps.length, ...promoted.traceSteps);
        if (promoted.failed) {
          flowFailed = true;
          firstFailureReason = firstFailureReason || promoted.failureReason;
        }
      }
    }
    return finaliseFlow(
      flow, steps, flowFailed, firstFailureReason, flowStarted, videoPath, traceSteps,
      assertion ?? (halted ? 'blocked' : undefined),
      flowSuggestions,
    );
  };

  // 1. Initial navigation. Implicit "step 0" — if this fails, the whole
  //    flow is blocked before we even attempt the planned steps. The goto is
  //    part of the trace either way so replay can repeat it without the LLM.
  const navStarted = Date.now();
  const navStartedAt = new Date().toISOString();
  let navOracleError: string | undefined;
  let navStatus: number | undefined;
  try {
    evidence.stepIndex = 0;
    const navResponse = await page.goto(flow.startUrl, { waitUntil: 'domcontentloaded', timeout: opts.stepTimeoutMs });
    navStatus = navResponse?.status();
    await settleSPA(page);
    await waitForSettledLocation(page);
    await observeSignedInPage(page, opts);
    const landed = safePageUrl(page) || '';
    const redirectKind = classifyDocumentRedirect({
      requestedUrl: flow.startUrl,
      landedUrl: landed,
      statuses: navStatus === undefined ? undefined : [navStatus],
    });
    const signedOut = isPageVisitFlow(flow) && redirectKind === 'expected-auth';
    if (signedOut) appendSuggestions(flowSuggestions, [authRedirectSuggestion(flow.startUrl, landed)]);
    const opened = signedOut
      ? authRedirectObservation(flow.startUrl, landed)
      : `Navigated to ${flow.startUrl}.`;
    let nav = opts.strictOracles
      ? await applyPassedOracles(page, evidence, 0, {
        status: 'passed',
        observation: opened,
      })
      : { status: 'passed' as const, observation: opened, error: undefined as string | undefined };
    if (opts.failOn5xx) {
      if (!opts.strictOracles) await flushStepEvents(page);
      nav = outcomeWithSameOrigin5xx(nav, evidence.networkByStep.get(0), origins);
    }
    if (opts.strictOracles) {
      nav = await applyUiDefects(page, nav, {
        pageUrl: safePageUrl(page) || flow.startUrl,
        before: { keys: [], textLen: 0 },
        network: evidence.networkByStep.get(0),
        happyPath: !authNeg,
      });
    }
    appendSuggestions(flowSuggestions, nav.suggestions);
    if (nav.status === 'failed') {
      navOracleError = nav.error || nav.observation;
      throw new Error(navOracleError);
    }
    traceSteps.push(serializeTraceStep({
      index: 0,
      action: `Open ${flow.startUrl}`,
      tool: 'goto',
      locator: { strategy: 'css', target: flow.startUrl },
      urlAfter: page.url(),
      startedAt: navStartedAt,
      durationMs: Date.now() - navStarted,
      status: 'passed',
      observation: opened,
      resolution: 'recorded',
    }));
  } catch (err) {
    const msg = navOracleError || (err instanceof Error ? err.message : String(err));
    const landed = safePageUrl(page) || '';
    const kind = classifyDocumentRedirect({
      requestedUrl: flow.startUrl,
      landedUrl: landed,
      statuses: navStatus === undefined ? undefined : [navStatus],
    });
    const loop = /too many redirects|ERR_TOO_MANY_REDIRECTS|redirect.?loop/i.test(msg);
    if (!navOracleError && !loop && isPageVisitFlow(flow) && kind === 'expected-auth') {
      appendSuggestions(flowSuggestions, [authRedirectSuggestion(flow.startUrl, landed)]);
      traceSteps.push(serializeTraceStep({
        index: 0,
        action: `Open ${flow.startUrl}`,
        tool: 'goto',
        locator: { strategy: 'css', target: flow.startUrl },
        urlAfter: landed,
        startedAt: navStartedAt,
        durationMs: Date.now() - navStarted,
        status: 'passed',
        observation: authRedirectObservation(flow.startUrl, landed),
        resolution: 'recorded',
      }));
    } else {
    const blockingStep: StepResult = {
      index: 0,
      action: `Open ${flow.startUrl}`,
      status: 'failed',
      observation: navOracleError
        ? `Opening ${flow.startUrl} failed: ${msg}.`
        : `Could not load the starting page (${msg}).`,
      tool: 'goto',
      target: flow.startUrl,
      error: msg,
      screenshotPath: await safeShot(page, opts.screenshotsDir, flow.id, 0, 'failed'),
      consoleErrors: evidence.consoleByStep.get(0),
      networkFailures: evidence.networkByStep.get(0),
    };
    steps.push(blockingStep);
    traceSteps.push(serializeTraceStep({
      index: 0,
      action: blockingStep.action,
      tool: 'goto',
      locator: { strategy: 'css', target: flow.startUrl },
      startedAt: navStartedAt,
      durationMs: Date.now() - navStarted,
      status: 'failed',
      observation: blockingStep.observation,
      error: msg,
      screenshotPath: blockingStep.screenshotPath,
      consoleErrors: blockingStep.consoleErrors,
      networkFailures: blockingStep.networkFailures,
      resolution: 'recorded',
    }));
    flowFailed = true;
    firstFailureReason = msg;
    if (blockingStep.screenshotPath){
      events.emit({
        phase: 'runner', type: 'run.screenshot',
        message: `Screenshot captured (step 0 failed)`,
        data: {
          flowId: flow.id, flowIndex, flowsTotal,
          stepIndex: 0, status: 'failed',
          screenshot: basename(blockingStep.screenshotPath),
        },
      });
    }
    // Record the rest as blocked with screenshots too — evidence should be
    // visible for every planned step, even when navigation failed early.
    for (let i = 0; i < flow.steps.length; i++){
      const blocked = blockedStep(i + 1, flow.steps[i], 'Earlier step failed; not attempted.');
      blocked.screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, i + 1, 'blocked');
      steps.push(blocked);
    }
    signal?.removeEventListener('abort', onAbort);
    await context.close().catch(() => {});
    return finish();
    }
  }

  // 2. Walk the planned steps.
  for (let i = 0; i < flow.steps.length; i++){
    const stepIndex = i + 1;
    evidence.stepIndex = stepIndex;
    const step = flow.steps[i];

    opts.onEvent?.({ type: 'step.start', flowId: flow.id, index: stepIndex, step });
    events.emit({
      phase: 'runner', type: 'run.step_start',
      message: `Step ${stepIndex}/${flow.steps.length}: ${truncate(step.action, 90)}`,
      data: {
        flowId: flow.id, flowIndex, flowsTotal,
        stepIndex, stepsTotal: flow.steps.length,
        action: step.action,
        currentUrl: page.url(),
      },
    });

    if (halted){
      const blocked = blockedStep(stepIndex, step, halted);
      blocked.screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'blocked');
      steps.push(blocked);
      opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result: blocked });
      continue;
    }

    if (!playbookBefore && isPlaybookFlowId(flow.id)) {
      playbookBefore = await observePage(page).catch(() => undefined);
      if (flow.id.includes('empty-state')) {
        const policy = submissionPolicy(page);
        if (policy) policy.emptyStateProbe = true;
      }
      await refreshFormActions(page);
    }

    if (flowFailed){
      const blocked = blockedStep(stepIndex, step, 'Earlier step failed; not attempted.');
      blocked.screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'blocked');
      steps.push(blocked);
      opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result: blocked });
      events.emit({
        phase: 'runner', type: 'run.step_complete',
        message: `Step ${stepIndex} blocked (earlier step failed)`,
        data: {
          flowId: flow.id, flowIndex, flowsTotal,
          stepIndex, status: 'blocked',
          screenshot: blocked.screenshotPath ? basename(blocked.screenshotPath) : null,
        },
      });
      continue;
    }

    if (signal?.aborted){
      signal.removeEventListener('abort', onAbort);
      throw new Error('flow aborted');
    }

    const stepStart = Date.now();
    const startedAt = new Date().toISOString();
    const urlBefore = page.url();
    const upcoming = flow.steps.slice(i).map(item => `${item.action}\n${item.expectation || ''}`).join('\n');
    const checkKinds = [flow.outcomeCheck?.kind, ...(flow.outcomeCheck?.also || []).map(item => item.kind)].filter(Boolean).join(' ');
    setStepIntent(page, `${flow.name}\n${flow.description}\n${flow.expectation}\n${checkKinds}\n${upcoming}`);

    if (step.check) {
      const outcome = await runAuthCheck(page, flow, step, evidence, stepIndex, {
        timeoutMs: opts.stepTimeoutMs,
        llm,
        fallbacks: llmFallbacks,
        readMostly: Boolean(opts.storageState),
      });
      const screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, outcome.status);
      const result: StepResult = {
        index: stepIndex,
        action: step.action,
        expectation: step.expectation,
        status: outcome.status,
        observation: outcome.observation,
        tool: outcome.tool,
        target: outcome.target,
        resolution: 'recorded',
        durationMs: Date.now() - stepStart,
        screenshotPath,
        consoleErrors: evidence.consoleByStep.get(stepIndex),
        networkFailures: evidence.networkByStep.get(stepIndex),
        ...(outcome.error ? { error: outcome.error } : {}),
      };
      steps.push(result);
      traceSteps.push(serializeTraceStep({
        index: stepIndex,
        action: step.action,
        expectation: step.expectation,
        tool: outcome.tool,
        value: outcome.value,
        urlBefore,
        urlAfter: safePageUrl(page),
        startedAt,
        durationMs: result.durationMs,
        status: outcome.status,
        observation: outcome.observation,
        error: outcome.error,
        screenshotPath,
        consoleErrors: result.consoleErrors,
        networkFailures: result.networkFailures,
        resolution: 'recorded',
      }));
      opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
      events.emit({
        phase: 'runner', type: 'run.step_complete',
        message: `Step ${stepIndex} ${outcome.status}: ${truncate(outcome.observation, 100)}`,
        data: {
          flowId: flow.id, flowIndex, flowsTotal,
          stepIndex, stepsTotal: flow.steps.length,
          status: outcome.status,
          tool: outcome.tool,
          observation: outcome.observation,
          screenshot: screenshotPath ? basename(screenshotPath) : null,
          currentUrl: page.url(),
          durationMs: result.durationMs,
        },
      });
      if (outcome.status === 'failed') {
        flowFailed = true;
        firstFailureReason = firstFailureReason || outcome.error || outcome.observation;
      }
      continue;
    }

    if (stepAsksToLeaveFormEmpty(step.action)) {
      const cleared = await clearFormFieldsForEmptySubmit(page);
      const status: StepStatus = cleared.ok ? 'passed' : 'skipped';
      const result: StepResult = {
        index: stepIndex,
        action: step.action,
        expectation: step.expectation,
        status,
        observation: emptySubmitClearObservation(cleared),
        tool: 'noop',
        durationMs: Date.now() - stepStart,
        ...(cleared.ok ? {} : { error: 'locator-unresolved' }),
        screenshotPath: await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, status),
      };
      steps.push(result);
      traceSteps.push(serializeTraceStep({
        index: stepIndex,
        action: step.action,
        expectation: step.expectation,
        tool: 'noop',
        urlBefore,
        urlAfter: safePageUrl(page),
        startedAt,
        durationMs: result.durationMs,
        status,
        observation: result.observation,
        error: result.error,
        screenshotPath: result.screenshotPath,
        resolution: 'recorded',
      }));
      opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
      continue;
    }

    if (/^wait for the response$/i.test(step.action.trim())) {
      await page.waitForTimeout(800).catch(() => {});
      await settleSPA(page);
      const result: StepResult = {
        index: stepIndex,
        action: step.action,
        status: 'passed',
        observation: 'Waited briefly for the response.',
        durationMs: Date.now() - stepStart,
      };
      steps.push(result);
      opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
      continue;
    }

    if (isPlaybookFlowId(flow.id)) {
      stepBeforeObserve = await observePage(page).catch(() => undefined);
    }

    if (/^advance the wizard until the target fields are visible$/i.test(step.action.trim())
      || /^advance the wizard until the email field is visible$/i.test(step.action.trim())
      || /^advance the wizard until back and input fields are visible$/i.test(step.action.trim())
      || /^advance the wizard until back and text inputs are visible$/i.test(step.action.trim())
      || /^advance the wizard again and check entered values remain$/i.test(step.action.trim())
      || /^fill visible wizard inputs on this step$/i.test(step.action.trim())
      || /^return to the wizard step and check recorded values$/i.test(step.action.trim())
      || /^continue through remaining wizard steps$/i.test(step.action.trim())
      || /^click the visible back button$/i.test(step.action.trim())
      || /^search a visible list item$/i.test(step.action.trim())
      || /^remove every listed item$/i.test(step.action.trim())
      || /^press enter$/i.test(step.action.trim())) {
      try {
        const observation = await runPlaybookEngineStep(page, step.action, opts.stepTimeoutMs);
        await settleSPA(page);
        const screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'passed');
        const result: StepResult = {
          index: stepIndex,
          action: step.action,
          expectation: step.expectation,
          status: 'passed',
          observation,
          durationMs: Date.now() - stepStart,
          screenshotPath,
          consoleErrors: evidence.consoleByStep.get(stepIndex),
          networkFailures: evidence.networkByStep.get(stepIndex),
        };
        steps.push(result);
        opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
        if (/fill visible wizard inputs/i.test(step.action)) {
          wizardFilled = await observePage(page).catch(() => undefined);
        }
        if (/return to the wizard step|search a visible list item|press enter/i.test(step.action) && isPlaybookFlowId(flow.id)) {
          const after = await observePage(page).catch(() => undefined);
          if (after && (playbookBefore || stepBeforeObserve || wizardFilled)) {
            const findings = deterministicStateFindings({
              before: /wizard step/i.test(step.action) && wizardFilled ? wizardFilled : (playbookBefore || stepBeforeObserve!),
              after,
              actions: [`${step.action} ${step.value || ''}`, `${step.action} passed`],
            }).filter(item => item.category === 'navigation' || item.category === 'interaction' || item.evidence === 'stale-search-clear' || item.evidence === 'wizard-back-state' || /wiped/i.test(item.title));
            if (findings[0]) {
              result.status = 'failed';
              result.observation = `${result.observation} ${findings[0].title}: ${findings[0].observed}`.trim();
              result.error = findings[0].category;
              flowFailed = true;
              firstFailureReason = firstFailureReason || findings[0].category;
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        flowFailed = true;
        firstFailureReason = firstFailureReason || msg;
        steps.push({
          index: stepIndex,
          action: step.action,
          status: 'failed',
          observation: msg,
          error: msg,
          screenshotPath: await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'failed'),
        });
      }
      continue;
    }

    if (/^go back to the previous page$/i.test(step.action.trim()) || /^reload the page$/i.test(step.action.trim()) || stepAsksForBrowserBack(step.action)) {
      const reload = /^reload/i.test(step.action.trim());
      try {
        if (reload) {
          await page.reload({ waitUntil: 'domcontentloaded', timeout: opts.stepTimeoutMs });
          await page.waitForLoadState('networkidle', { timeout: 1_500 }).catch(() => {});
          await page.waitForFunction(() => {
            const text = document.body?.innerText || '';
            return /\b(?:cart|bag|basket)\s*\(?\s*\d+/i.test(text) || text.replace(/\s+/g, '').length > 20;
          }, undefined, { timeout: 1_500 }).catch(() => {});
        }
        else {
          const beforeBack = safePageUrl(page) || '';
          const beforeText = await page.locator('body').innerText().catch(() => '');
          const history = await page.evaluate(() => window.history.length).catch(() => 1);
          if (history <= 1) {
            const back = page.getByRole('button', { name: /^(back|previous|prev)$/i }).first();
            if (await back.count().catch(() => 0)) {
              await back.click({ timeout: opts.stepTimeoutMs });
            } else {
              const blockedObs = 'No in-flow history entry exists for Back. The outcome is inconclusive.';
              const screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'skipped');
              const result: StepResult = {
                index: stepIndex,
                action: step.action,
                expectation: step.expectation,
                status: 'skipped',
                observation: blockedObs,
                error: 'locator-unresolved',
                tool: 'goto',
                durationMs: Date.now() - stepStart,
                screenshotPath,
              };
              steps.push(result);
              opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
              continue;
            }
          } else {
            await page.goBack({ timeout: opts.stepTimeoutMs });
          }
          await settleSPA(page);
          const afterBack = safePageUrl(page) || '';
          const afterText = await page.locator('body').innerText().catch(() => '');
          if (history > 1 && afterBack && beforeBack && afterBack === beforeBack
            && afterText.replace(/\s+/g, ' ').trim() === beforeText.replace(/\s+/g, ' ').trim()) {
            throw new Error(`Browser Back stayed on ${afterBack}.`);
          }
        }
        await settleSPA(page);
        const bodyText = await page.locator('body').innerText().catch(() => '');
        const priorBlocked = steps.some(step => isContactSubmitBlock(step) || isRequestBlockedStep(step));
        const landed = safePageUrl(page) || '';
        if (!reload && /about:blank/i.test(landed)) {
          const blockedObs = 'Back landed on about:blank because this tab had no in-flow history. The outcome is inconclusive.';
          const screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'skipped');
          const result: StepResult = {
            index: stepIndex,
            action: step.action,
            expectation: step.expectation,
            status: 'skipped',
            observation: blockedObs,
            error: 'locator-unresolved',
            tool: 'goto',
            durationMs: Date.now() - stepStart,
            screenshotPath,
          };
          steps.push(result);
          opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
          continue;
        }
        if (!reload && (/chrome-error/i.test(landed) || /\b(something went wrong|application error|uncaught)\b/i.test(bodyText))) {
          throw new Error(`Browser Back landed on a broken page: ${landed}`);
        }
        const guardPage = isGuardBlockPageText(bodyText) || isGuardBlockPageText(landed);
        if (guardPage || (priorBlocked && /\/api\/contact\b/i.test(landed))) {
          const blockedObs = 'Reload landed on a read-only guard block page after a blocked submit. The outcome is inconclusive (request_blocked).';
          const screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'skipped');
          const result: StepResult = {
            index: stepIndex,
            action: step.action,
            expectation: step.expectation,
            status: 'skipped',
            observation: blockedObs,
            error: 'request_blocked',
            tool: 'goto',
            durationMs: Date.now() - stepStart,
            screenshotPath,
            consoleErrors: evidence.consoleByStep.get(stepIndex),
            networkFailures: evidence.networkByStep.get(stepIndex),
          };
          steps.push(result);
          traceSteps.push(serializeTraceStep({
            index: stepIndex,
            action: step.action,
            tool: 'goto',
            locator: { strategy: 'css', target: page.url() },
            urlAfter: safePageUrl(page),
            startedAt,
            durationMs: result.durationMs,
            status: 'skipped',
            observation: blockedObs,
            error: 'request_blocked',
            screenshotPath,
            consoleErrors: result.consoleErrors,
            networkFailures: result.networkFailures,
            resolution: 'recorded',
          }));
          opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
          continue;
        }
        const observation = reload ? 'Reloaded the page.' : 'Went back to the previous page.';
        const screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'passed');
        const result: StepResult = {
          index: stepIndex,
          action: step.action,
          expectation: step.expectation,
          status: 'passed',
          observation,
          tool: 'goto',
          durationMs: Date.now() - stepStart,
          screenshotPath,
          consoleErrors: evidence.consoleByStep.get(stepIndex),
          networkFailures: evidence.networkByStep.get(stepIndex),
        };
        steps.push(result);
        traceSteps.push(serializeTraceStep({
          index: stepIndex,
          action: step.action,
          tool: 'goto',
          locator: { strategy: 'css', target: page.url() },
          urlAfter: safePageUrl(page),
          startedAt,
          durationMs: result.durationMs,
          status: 'passed',
          observation,
          screenshotPath,
          consoleErrors: result.consoleErrors,
          networkFailures: result.networkFailures,
          resolution: 'recorded',
        }));
        opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const priorBlocked = steps.some(step => isContactSubmitBlock(step) || isRequestBlockedStep(step));
        if (priorBlocked || isGuardBlockPageText(msg)) {
          const blockedObs = `Reload was blocked by the read-only guard after a blocked submit. The outcome is inconclusive (request_blocked).`;
          const result: StepResult = {
            index: stepIndex,
            action: step.action,
            status: 'skipped',
            observation: blockedObs,
            error: 'request_blocked',
            screenshotPath: await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'skipped'),
          };
          steps.push(result);
          continue;
        }
        flowFailed = true;
        firstFailureReason = firstFailureReason || msg;
        const result: StepResult = {
          index: stepIndex,
          action: step.action,
          status: 'failed',
          observation: msg,
          error: msg,
          screenshotPath: await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'failed'),
        };
        steps.push(result);
      }
      continue;
    }

    if (/sign in with the provided test email uppercased/i.test(step.action)) {
      const skipped: StepResult = {
        index: stepIndex,
        action: step.action,
        status: 'skipped',
        observation: 'The engine runs the uppercased-email probe after the planned flows. The password is not typed from this step.',
      };
      steps.push(skipped);
      opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result: skipped });
      continue;
    }

    if (step.signupCheck) {
      if (i === flow.steps.length - 1) beforeLast = await snapPage(page);
      const outcome = await runSignupCheck(page, step.signupCheck, {
        ledger: opts.signup,
        inbox: opts.inbox,
        runId: opts.runId,
        timeoutMs: opts.stepTimeoutMs,
        signal,
        submitLabel: undefined,
      });
      const screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, outcome.status);
      const result: StepResult = {
        index: stepIndex,
        action: step.action,
        expectation: step.expectation,
        status: outcome.status,
        observation: outcome.observation,
        tool: outcome.tool,
        target: outcome.target,
        resolution: 'recorded',
        durationMs: Date.now() - stepStart,
        screenshotPath,
        consoleErrors: evidence.consoleByStep.get(stepIndex),
        networkFailures: evidence.networkByStep.get(stepIndex),
        ...(outcome.error ? { error: outcome.error } : {}),
        ...(outcome.phases?.length ? { signupPhases: outcome.phases } : {}),
      };
      steps.push(result);
      traceSteps.push(serializeTraceStep({
        index: stepIndex,
        action: step.action,
        expectation: step.expectation,
        tool: outcome.tool,
        value: outcome.value,
        urlBefore,
        urlAfter: safePageUrl(page),
        startedAt,
        durationMs: result.durationMs,
        status: outcome.status,
        observation: outcome.observation,
        error: outcome.error,
        screenshotPath,
        consoleErrors: result.consoleErrors,
        networkFailures: result.networkFailures,
        resolution: 'recorded',
      }));
      opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
      if (outcome.status === 'failed') {
        flowFailed = true;
        firstFailureReason = firstFailureReason || outcome.error || outcome.observation;
      }
      continue;
    }

    let resolved: ResolvedAction;
    try {
      const skeleton = await skeletonForLLM(page);
      const direct = directActionFromStep(step.action, skeleton, step.value);
      let drafted = direct;
      if (!drafted) {
        if (authNeg && llmFallbacks.used >= 1) {
          throw new Error('auth-negative LLM fallback already used');
        }
        drafted = await resolveAction(llm, flow, step, skeleton, opts.context);
        if (authNeg) llmFallbacks.used += 1;
      }
      resolved = groundFillAction(drafted, skeleton);
      if (stepAsksToSubmitSearch(step.action) && resolved.tool === 'fill') {
        resolved = {
          tool: 'press',
          locator: resolved.locator,
          target: resolved.target,
          value: 'Enter',
          rationale: 'Submit the search with Enter.',
        };
      }
      if (resolved.tool === 'fill' && step.value !== undefined) {
        resolved = { ...resolved, value: step.value, preserveValue: true };
      } else if (resolved.tool === 'fill' && fillAsksToClear(step.action)) {
        resolved = { ...resolved, value: '', preserveValue: true };
      } else if (resolved.tool === 'fill' && requestedMalformedEmail(resolved.value, step.action)) {
        resolved = {
          ...resolved,
          value: resolved.value || 'not-an-email',
          preserveValue: true,
        };
      }
      if (i === flow.steps.length - 1 && !beforeLast) beforeLast = await snapPage(page);
      const blockedSignup = await signupSubmitBlock(page, resolved, {
        inbox: opts.inbox,
        ledger: opts.signup,
      });
      if (blockedSignup) {
        halted = blockedSignup.observation;
        const result: StepResult = {
          index: stepIndex,
          action: step.action,
          expectation: step.expectation,
          status: 'skipped',
          observation: blockedSignup.observation,
          tool: resolved.tool,
          target: resolved.target,
          durationMs: Date.now() - stepStart,
          screenshotPath: await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'skipped'),
        };
        steps.push(result);
        traceSteps.push(serializeTraceStep({
          index: stepIndex,
          action: step.action,
          expectation: step.expectation,
          tool: resolved.tool,
          urlBefore,
          urlAfter: safePageUrl(page),
          startedAt,
          durationMs: result.durationMs,
          status: 'skipped',
          observation: result.observation,
          screenshotPath: result.screenshotPath,
          resolution: 'recorded',
        }));
        opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
        continue;
      }
    } catch (err) {
      // LLM couldn't propose an action. That's a planner/runner integration
      // problem, not a product bug — record it but don't poison the flow.
      const detail = err instanceof Error ? err.message : String(err);
      logModelDetail('runner.resolveAction', detail);
      const result: StepResult = {
        index: stepIndex,
        action: step.action,
        expectation: step.expectation,
        status: 'skipped',
        observation: 'Could not interpret this step automatically.',
        durationMs: Date.now() - stepStart,
        screenshotPath: await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, 'skipped'),
      };
      steps.push(result);
      traceSteps.push(serializeTraceStep({
        index: stepIndex,
        action: step.action,
        expectation: step.expectation,
        tool: 'noop',
        urlBefore,
        urlAfter: safePageUrl(page),
        startedAt,
        durationMs: result.durationMs,
        status: 'skipped',
        observation: result.observation,
        screenshotPath: result.screenshotPath,
        resolution: 'recorded',
      }));
      opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
      events.emit({
        phase: 'runner', type: 'run.step_complete',
        message: `Step ${stepIndex} skipped: could not interpret`,
        data: {
          flowId: flow.id, flowIndex, flowsTotal,
          stepIndex, status: result.status,
          observation: result.observation,
          detail,
          screenshot: result.screenshotPath ? basename(result.screenshotPath) : null,
          currentUrl: page.url(),
        },
      });
      continue;
    }

    if (clickAsksForButton(step.action, resolved)) resolved = { ...resolved, buttonIntent: true };
    const locatedNow = await locateActionTarget(page, resolved);
    const settled = 'reason' in locatedNow ? undefined : locatedNow;
    if (settled) resolved = settled.action;
    const ring = settled && (resolved.tool === 'click' || resolved.tool === 'fill' || resolved.tool === 'press' || resolved.tool === 'wait')
      ? await captureElementRing(settled.locator, resolved.locator === 'css' ? resolved.target : undefined)
      : undefined;
    const locator = await captureLocator(page, resolved);
    const loadingBefore = await snapshotLoading(page);
    const feedbackBefore = await snapshotFeedback(page);
    const executed = settleActionBrowserError(await executeAction(page, resolved, opts.stepTimeoutMs, {
      strictOracles: opts.strictOracles,
      intent: step.action,
      readMostly: Boolean(opts.storageState),
      ...(settled ? { located: settled } : {}),
    }), safePageUrl(page), evidence.networkByStep.get(stepIndex));
    if (executed.resolved) resolved = executed.resolved;
    if (stepLooksLikeSearch(`${step.action} ${resolved.target || ''} ${resolved.value || ''}`)) {
      await settleEmptySearchResults(page);
      const liveText = await page.locator('body').innerText().catch(() => '');
      executed.observation = refreshStaleNoResultsObservation(executed.observation, liveText);
    }
    let exec = opts.strictOracles
      ? await applyPassedOracles(page, evidence, stepIndex, executed)
      : executed;
    if (opts.failOn5xx) {
      if (!opts.strictOracles) await flushStepEvents(page);
      exec = outcomeWithSameOrigin5xx(exec, evidence.networkByStep.get(stepIndex), origins);
    }
    if (opts.strictOracles) {
      exec = await applyUiDefects(page, exec, {
        pageUrl: safePageUrl(page) || urlBefore,
        before: loadingBefore,
        beforeFeedback: feedbackBefore,
        network: evidence.networkByStep.get(stepIndex),
        happyPath: !authNeg,
        edgeCase: flow.kind === 'edge_case',
      });
    }
    if (exec.error === 'sensitive-submit' || exec.error === 'oauth-navigation' || exec.error === 'request_blocked') {
      guardedReason = exec.observation;
    }
    const screenshotPath = await safeShot(page, opts.screenshotsDir, flow.id, stepIndex, exec.status);
    const durationMs = Date.now() - stepStart;

    const result: StepResult = {
      index: stepIndex,
      action: step.action,
      expectation: step.expectation,
      status: exec.status,
      observation: exec.observation,
      tool: resolved.tool,
      target: resolved.target,
      locator,
      resolution: 'recorded',
      durationMs,
      screenshotPath,
      consoleErrors: evidence.consoleByStep.get(stepIndex),
      networkFailures: ensureNetErrorEvidence(
        evidence.networkByStep.get(stepIndex),
        `${exec.error || ''}\n${exec.observation}`,
        urlBefore,
      ),
      ...(exec.error ? { error: exec.error } : {}),
      ...(ring ? { element: ring } : {}),
      ...(exec.suggestions?.length ? { suggestions: exec.suggestions } : {}),
    };
    appendSuggestions(flowSuggestions, exec.suggestions);
    steps.push(result);
    traceSteps.push(serializeTraceStep({
      index: stepIndex,
      action: step.action,
      expectation: step.expectation,
      tool: resolved.tool,
      locator,
      value: resolved.value,
      urlBefore,
      urlAfter: safePageUrl(page),
      startedAt,
      durationMs,
      status: exec.status,
      observation: exec.observation,
      error: exec.error,
      screenshotPath,
      consoleErrors: result.consoleErrors,
      networkFailures: result.networkFailures,
      resolution: 'recorded',
    }));
    opts.onEvent?.({ type: 'step.complete', flowId: flow.id, index: stepIndex, result });
    events.emit({
      phase: 'runner', type: 'run.step_complete',
      message: `Step ${stepIndex} ${exec.status}: ${truncate(exec.observation, 100)}`,
      data: {
        flowId: flow.id, flowIndex, flowsTotal,
        stepIndex, stepsTotal: flow.steps.length,
        status: exec.status,
        tool: resolved.tool,
        observation: exec.observation,
        screenshot: screenshotPath ? basename(screenshotPath) : null,
        currentUrl: page.url(),
        durationMs: result.durationMs,
      },
    });

    if (exec.status === 'failed'){
      flowFailed = true;
      firstFailureReason = firstFailureReason || exec.error || exec.observation;
    }
  }

  // One more beat so a 5xx that lands while the last screenshot is taken is
  // still attributed to that step before the context closes.
  if (opts.failOn5xx) await flushStepEvents(page);

  if (!flowFailed && !halted && isPlaybookFlowId(flow.id) && !steps.some(step => isContactSubmitBlock(step) || isRequestBlockedStep(step))) {
    try {
      let after = await observePage(page, {
        consoleErrors: steps.flatMap(step => (step.consoleErrors || []).map(item => item.message)),
        networkErrors: steps.flatMap(step => (step.networkFailures || []).map(item => `${item.method || 'GET'} ${item.url} ${item.status || ''}`.trim()))
          .filter(line => {
            const url = line.match(/https?:\/\/\S+/)?.[0] || '';
            const status = Number((line.match(/\b(\d{3})\b/) || [])[1] || 0);
            const pageUrl = safePageUrl(page) || flow.startUrl;
            if ((status === 401 || status === 403) && url && isBackgroundPrefetchOrTelemetry(url, pageUrl)) return false;
            return true;
          }),
      });
      after = await refreshStaleNoResultsState(page, after);
      const before = (/search/i.test(flow.id) && stepBeforeObserve) ? stepBeforeObserve : (playbookBefore || stepBeforeObserve || await observePage(page));
      const lastActions = flow.steps.map(step => step.action).join(' ');
      const findings = filterJudgeFindings(deterministicStateFindings({
        before: /wizard/i.test(flow.id) && wizardFilled ? wizardFilled : (/reload/i.test(lastActions) && stepBeforeObserve ? stepBeforeObserve : before),
        after,
        actions: [
          ...flow.steps.map(step => `${step.action} ${step.value || ''}`),
          ...steps.map(step => `${step.action} ${step.status}`),
        ],
        deterministicErrors: steps.filter(step => step.status === 'failed' || step.status === 'skipped').map(step => `${step.status} ${step.error || step.observation}`),
      }), {
        before: (/search/i.test(flow.id) && stepBeforeObserve) ? stepBeforeObserve : (playbookBefore || stepBeforeObserve || before),
        after,
        actions: [
          ...flow.steps.map(step => `${step.action} ${step.value || ''}`),
          ...steps.map(step => `${step.action} ${step.status}`),
        ],
        deterministicErrors: steps.filter(step => step.status === 'failed' || step.status === 'skipped').map(step => `${step.status} ${step.error || step.observation}`),
      });
      if (stepBeforeObserve) {
        findings.push(...deterministicStateFindings({
          before: stepBeforeObserve,
          after,
          actions: [steps[steps.length - 1]?.action || ''],
          deterministicErrors: steps.filter(step => step.status === 'failed').map(step => step.error || step.observation),
        }).filter(item => item.category === 'dead-control'));
      }
      if (findings[0]) {
        const last = [...steps].reverse().find(step => step.index > 0 && step.status === 'passed')
          || [...steps].reverse().find(step => step.index > 0);
        if (last && last.status === 'passed') {
          last.status = 'failed';
          last.observation = `${last.observation} ${findings[0].title}: ${findings[0].observed}`.trim();
          last.error = findings[0].category;
          flowFailed = true;
          firstFailureReason = firstFailureReason || findings[0].category;
        }
      }
    } catch { /* judge is best-effort */ }
  }

  if (opts.strictOracles && !flowFailed && !halted) {
    const last = [...steps].reverse().find(step => step.index > 0 && step.status === 'passed')
      || [...steps].reverse().find(step => step.index > 0 && step.status === 'skipped');
    if (last) {
      const found = await inspectUiDefects(page, {
        pageUrl: safePageUrl(page) || flow.startUrl,
        happyPath: false,
      });
      if (found) {
        last.status = 'failed';
        last.observation = `${last.observation} ${found.observation}`.trim();
        last.error = found.error;
        flowFailed = true;
        firstFailureReason = firstFailureReason || found.error;
        const traced = traceSteps.find(step => step.index === last.index);
        if (traced) {
          traced.status = 'failed';
          traced.observation = last.observation;
          traced.error = last.error;
        }
      }
    }
  }

  const oracleFlow = authNeg || signupFlow || flow.steps.some(step => step.check || step.signupCheck || step.pageCheck);
  let assertion: FlowAssertion | undefined;
  if (halted) {
    assertion = 'blocked';
  } else if (oracleFlow) {
    assertion = oracleAssertion(steps);
  } else if (!flowFailed) {
    const landedNow = safePageUrl(page) || '';
    const networkFailures = steps.flatMap(step => step.networkFailures ?? []);
    let verdict = await evaluateOutcomeCheck(page, flow.outcomeCheck, {
      startUrl: flow.startUrl,
      before: beforeLast,
      beforeAction: beforeLast,
      consoleErrors: steps.flatMap(step => step.consoleErrors ?? []),
      networkFailures,
      guardCaused: Boolean(guardedReason) || steps.some(step => isContactSubmitBlock(step) || isRequestBlockedStep(step)),
      navigationError: [...steps].reverse().find(step => step.status === 'failed' && step.error)?.error,
      lastAction: lastExecutedAction(steps, flow.steps),
      expectation: flow.expectation,
      flowActions: flow.steps.map(step => step.action),
      preSubmitEmail: rememberedTypedEmail(page) || await readLiveEmailValue(page),
    });
    verdict = passSignedOutVisit(verdict, flow, landedNow, navStatus, flowSuggestions);
    const unfinished = steps.some(step => step.index > 0 && (step.status === 'skipped' || step.status === 'blocked'));
    assertion = assertionFromVerdict(verdict, unfinished);
    const index = (steps[steps.length - 1]?.index ?? 0) + 1;
    const status: StepStatus = assertion === 'verified' ? 'passed' : assertion === 'failed' ? 'failed' : 'skipped';
    const result: StepResult = {
      index,
      action: 'Check the expected outcome',
      expectation: flow.expectation,
      status,
      observation: verdict.observation,
      tool: 'assert_text',
      target: flow.outcomeCheck?.kind,
      ...(assertion === 'failed' ? { error: verdict.observation } : {}),
      ...netEvidenceFor(verdict.observation, networkFailures, beforeLast?.url || flow.startUrl),
    };
    steps.push(result);
    traceSteps.push(serializeTraceStep({
      index,
      action: result.action,
      expectation: result.expectation,
      tool: 'assert_text',
      urlBefore: beforeLast?.url,
      urlAfter: safePageUrl(page),
      status,
      observation: verdict.observation,
      error: result.error,
      resolution: 'recorded',
    }));
    if (assertion === 'failed') {
      flowFailed = true;
      firstFailureReason = firstFailureReason || verdict.observation;
    }
  } else {
    assertion = 'unverifiable';
  }

  if (guardedReason) {
    const guarded = applySubmissionGuard(assertion || 'unverifiable', steps, true);
    assertion = guarded.assertion;
    flowFailed = guarded.failed;
    if (!flowFailed) firstFailureReason = undefined;
    for (const step of steps) {
      if (!isOutcomeAssertAction(step.action)) continue;
      const traced = traceSteps.find(item => item.index === step.index);
      if (!traced) continue;
      traced.status = step.status;
      traced.observation = step.observation;
      if (step.error) traced.error = step.error;
      else delete traced.error;
    }
  }

  // Grab the video path before closing — Playwright finalises the file on close.
  let videoPathRaw: string | null = null;
  try {
    videoPathRaw = await page.video()?.path() ?? null;
  } catch { /* page already closed */ }

  await observeSignedInPage(page, opts);
  signal?.removeEventListener('abort', onAbort);
  await context.close().catch(() => {});

  // Rename UUID video file → predictable flow-level basename so we can
  // construct a serve URL without a manifest.
  let videoPath: string | undefined;
  if (opts.recordVideo !== false && videoPathRaw && existsSync(videoPathRaw)){
    const dest = join(opts.screenshotsDir, `flow-${slug(flow.id)}.webm`);
    try {
      renameSync(videoPathRaw, dest);
      videoPath = dest;
    } catch {
      videoPath = videoPathRaw;   // fallback: keep the UUID name
    }
  } else if (opts.recordVideo !== false) {
    // page.video().path() sometimes returns the path before the file exists;
    // scan the dir for any .webm that's newer than the flow start time.
    try {
      const dir = opts.screenshotsDir;
      const candidate = readdirSync(dir)
        .filter(f => f.endsWith('.webm'))
        .map(f => ({ f, mtime: existsSync(join(dir, f)) ? statSync(join(dir, f)).mtimeMs : 0 }))
        .sort((a, b) => b.mtime - a.mtime)[0];
      if (candidate){
        const dest = join(opts.screenshotsDir, `flow-${slug(flow.id)}.webm`);
        renameSync(join(dir, candidate.f), dest);
        videoPath = dest;
      }
    } catch { /* ignore */ }
  }

  return finish(videoPath, assertion);

}

/* ── Helpers ──────────────────────────────────────────────────────────── */


async function safeShot(
  page: Page,
  dir: string,
  flowId: string,
  index: number,
  status: StepStatus,
): Promise<string | undefined> {
  if (captureDisabled(page)) return undefined;

  const filename = `flow-${slug(flowId)}-step-${String(index).padStart(2, '0')}-${status}.png`;
  const fullPath = join(dir, filename);
  try {
    await page.screenshot({ path: fullPath, fullPage: false });
    return fullPath;
  } catch {
    return undefined;
  }

}

function signedInRunFields(opts: RunnerOptions, watch: { expired: boolean; lost: boolean; unproved: boolean }): Partial<RunResult> {
  if (!opts.storageState || !opts.authOrigin) return {};
  const outcome = watch.expired ? 'expired' as const : (watch.lost || watch.unproved) ? 'not_authorized' as const : 'authenticated' as const;
  const detail = watch.expired
    ? 'Our test couldn\'t complete the run because the sign-in envelope expired during the run. Later flows were not started. This is not a verified run.'
    : watch.lost
      ? 'Our test couldn\'t complete the run because the target showed a password field after the session was loaded. The session was not treated as signed in. This is not a verified run.'
      : watch.unproved
        ? 'Our test couldn\'t complete the run because the target did not show the configured post-login URL or selector. This is not a verified run.'
        : 'Signed in for this process only. The session was not written on this result.';
  const auth = publicMetadata({
    mode: 'session',
    outcome,
    policy: opts.authOrigin,
    custody: 'in-memory',
    ...(opts.sessionExpiresAt ? { expiresAt: opts.sessionExpiresAt } : {}),
    detail,
  });
  const derived = outcomeFromAuth(auth);
  return { auth, ...(derived ?? {}) };
}

function blockedStep(index: number, step: TestStep, observation: string): StepResult {
  return {
    index,
    action: step.action,
    expectation: step.expectation,
    status: 'blocked',
    observation,
  };
}

function skippedFlowResult(flow: TestFlow, reason: string): FlowResult {
  return {
    flowId: flow.id,
    name: flow.name,
    description: flow.description,
    kind: flow.kind,
    startUrl: flow.startUrl,
    status: 'blocked',
    failureReason: reason,
    steps: flow.steps.map((s, i) => blockedStep(i + 1, s, reason)),
    durationMs: 0,
    bugIds: [],
  };
}

function errorFlowResult(flow: TestFlow, msg: string, started: number): FlowResult {
  return {
    flowId: flow.id,
    name: flow.name,
    description: flow.description,
    kind: flow.kind,
    startUrl: flow.startUrl,
    status: 'error',
    failureReason: msg,
    steps: flow.steps.map((s, i) => blockedStep(i + 1, s, 'Flow aborted before this step.')),
    durationMs: Date.now() - started,
    bugIds: [],
  };
}

function finaliseFlow(
  flow: TestFlow,
  steps: StepResult[],
  failed: boolean,
  failureReason: string | undefined,
  started: number,
  videoPath: string | undefined,
  traceSteps: TraceStep[],
  assertion?: FlowAssertion,
  suggestions: Suggestion[] = [],
): FlowResult {

  const labelled = steps.map(step => ({ ...step, label: humanStepLabel(step) }));
  const labelledTrace = traceSteps.map(step => ({ ...step, label: step.label || humanStepLabel(step) }));
  const decided = assertion ?? (flow.outcomeCheck ? 'missing' : 'missing');
  const status = decided === 'blocked'
    ? 'blocked' as const
    : resolveFlowStatus(steps, failed, decided);
  const trace = serializeTrace({
    version: 1,
    flowId: flow.id,
    name: flow.name,
    description: flow.description,
    kind: flow.kind,
    startUrl: flow.startUrl,
    expectation: flow.expectation,
    severityIfFails: flow.severityIfFails,
    outcomeCheck: flow.outcomeCheck,
    steps: labelledTrace,
  });

  const reason = status === 'blocked'
    ? failureReason
    : failureReason;
  const contactBlocked = steps.some(isContactSubmitBlock);
  const requestBlocked = !contactBlocked && steps.some(isRequestBlockedStep);
  const failedFlow = status === 'failed';
  return {
    flowId: flow.id,
    name: flow.name,
    description: flow.description,
    kind: flow.kind,
    startUrl: flow.startUrl,
    status: contactBlocked && status !== 'failed'
      ? 'inconclusive' as const
      : requestBlocked && !failedFlow
        ? 'inconclusive' as const
        : status,
    ...(reason ? { failureReason: reason } : {}),
    ...(contactBlocked ? { outcome_reason: 'contact_submit_blocked' as const } : {}),
    ...(requestBlocked && !failedFlow ? { outcome_reason: 'request_blocked' as const } : {}),
    ...(!contactBlocked && !requestBlocked && status === 'inconclusive' && decided === 'missing' ? { outcome_reason: 'no_assertion' as const } : {}),
    ...(!contactBlocked && !requestBlocked && status === 'inconclusive' && decided === 'unverifiable' ? { outcome_reason: 'assertion_unverifiable' as const } : {}),
    assertion: decided,
    severityIfFails: flow.severityIfFails,
    steps: labelled,
    durationMs: Date.now() - started,
    bugIds: [],                                  // populated by triager
    ...(videoPath ? { videoPath } : {}),
    trace,
    ...(suggestions.length ? { suggestions } : {}),
  };

}

function emptyRun(plan: TestPlan, startedAt: string): RunResult {
  return {
    startUrl: plan.startUrl,
    startedAt,
    finishedAt: new Date().toISOString(),
    flows: [],
    bugs: [],
    stats: {
      flowsTotal: 0, flowsPassed: 0, flowsFailed: 0, flowsBlocked: 0, flowsInconclusive: 0,
      stepsTotal: 0, stepsPassed: 0, stepsFailed: 0,
      bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
    },
    engine_version: ENGINE_VERSION,
  };
}

function aggregateStats(flows: FlowResult[]): RunResult['stats'] {
  let stepsTotal = 0, stepsPassed = 0, stepsFailed = 0;
  for (const f of flows){
    for (const s of f.steps){
      stepsTotal++;
      if (s.status === 'passed') stepsPassed++;
      if (s.status === 'failed') stepsFailed++;
    }
  }
  return {
    flowsTotal: flows.length,
    flowsPassed: flows.filter(f => f.status === 'passed').length,
    flowsFailed: flows.filter(f => f.status === 'failed' || f.status === 'error').length,
    flowsBlocked: flows.filter(f => f.status === 'blocked').length,
    flowsInconclusive: flows.filter(f => f.status === 'inconclusive').length,
    stepsTotal, stepsPassed, stepsFailed,
    bugsCritical: 0, bugsMajor: 0, bugsMinor: 0, // filled in by the triager
  };
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function safePageUrl(page: Page): string | undefined {
  try { return page.url(); }
  catch { return undefined; }
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'flow';
}

async function runPlaybookEngineStep(page: Page, action: string, timeoutMs: number): Promise<string> {
  if (/^press enter$/i.test(action.trim())) {
    await page.keyboard.press('Enter');
    return 'Pressed Enter.';
  }
  if (/^search a visible list item$/i.test(action.trim())) {
    const term = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('li, article, [role="listitem"], [class*="card" i], [class*="item" i], tbody tr'));
      for (const node of nodes) {
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        const word = text.split(/[^A-Za-z0-9]+/).find(part => part.length >= 3 && !/^(the|and|for|with|from)$/i.test(part));
        if (word) return word;
      }
      return '';
    }).catch(() => '');
    const search = page.locator('input[type="search"], input[name="q"], input[placeholder*="search" i], input[aria-label*="search" i]').first();
    if (!term || await search.count().catch(() => 0) < 1) return 'No visible list item was available to search.';
    await search.fill(term);
    await search.press('Enter');
    return `Searched for visible item text "${term}".`;
  }
  if (/^click the visible back button$/i.test(action.trim())) {
    const back = page.getByRole('button', { name: /^(back|previous|prev)$/i }).first();
    if (await back.count().catch(() => 0) < 1) return 'No visible Back button was found.';
    await back.click({ timeout: timeoutMs });
    return 'Clicked the visible Back button.';
  }
  if (/^fill visible wizard inputs on this step$/i.test(action.trim())) {
    await fillEmptyWizardFields(page, { force: true });
    return 'Filled the visible wizard inputs on this step.';
  }
  if (/^return to the wizard step and check recorded values$/i.test(action.trim())) {
    const next = page.getByRole('button', { name: /^(continue|next)$/i }).first();
    if (await next.count().catch(() => 0) > 0 && await next.isVisible().catch(() => false)) {
      await next.click({ timeout: timeoutMs });
      await settleSPA(page);
    }
    return 'Returned to the wizard step to compare the recorded values.';
  }
  if (/^remove every listed item$/i.test(action.trim())) {
    let removed = 0;
    for (let i = 0; i < 12; i++) {
      const button = page.getByRole('button', { name: /remove|delete/i }).first();
      if (await button.count().catch(() => 0) < 1) break;
      if (!(await button.isVisible().catch(() => false))) break;
      try {
        await button.click({ timeout: timeoutMs });
      } catch {
        await settleSPA(page);
        const retry = page.getByRole('button', { name: /remove|delete/i }).first();
        if (await retry.count().catch(() => 0) < 1 || !(await retry.isVisible().catch(() => false))) break;
        await retry.click({ timeout: timeoutMs });
      }
      await settleSPA(page);
      removed += 1;
    }
    return removed > 0 ? `Removed ${removed} listed item${removed === 1 ? '' : 's'}.` : 'No listed Remove control remained.';
  }
  const target = /^advance the wizard until the email field is visible$/i.test(action.trim())
    ? 'email'
    : /^advance the wizard until back and input fields are visible$/i.test(action.trim())
      || /^advance the wizard until back and text inputs are visible$/i.test(action.trim())
      || /^advance the wizard again and check entered values remain$/i.test(action.trim())
      ? 'back-inputs'
      : /^continue through remaining wizard steps$/i.test(action.trim())
        ? 'end'
        : 'dates';
  let advanced = 0;
  for (let i = 0; i < 6; i++) {
    const ready = await wizardTargetVisible(page, target);
    if (ready && (target !== 'end' || advanced > 0)) break;
    if (ready && target === 'end') break;
    const next = page.getByRole('button', { name: /^(continue|next|review)$/i }).first();
    if (await next.count().catch(() => 0) < 1 || !(await next.isVisible().catch(() => false))) break;
    if (target !== 'email') await fillEmptyWizardFields(page);
    else await fillEmptyWizardFields(page, { skipEmail: true });
    await next.click({ timeout: timeoutMs });
    await settleSPA(page);
    advanced += 1;
  }
  return advanced > 0 ? `Advanced the wizard ${advanced} step${advanced === 1 ? '' : 's'}.` : 'No further wizard step control was visible.';
}

async function wizardTargetVisible(page: Page, target: 'email' | 'dates' | 'back-inputs' | 'end'): Promise<boolean> {
  return page.evaluate((want) => {
    const shown = (el: Element) => {
      const html = el as HTMLElement;
      const style = window.getComputedStyle(html);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = html.getBoundingClientRect();
      return rect.width >= 2 && rect.height >= 2;
    };
    const email = Array.from(document.querySelectorAll('input[type="email"], input[name*="email" i]')).some(shown);
    const dates = Array.from(document.querySelectorAll('input[type="date"], input[type="datetime-local"]')).filter(shown);
    const back = Array.from(document.querySelectorAll('button, [role="button"], a')).some(el => shown(el) && /^(back|previous|prev)$/i.test((el.textContent || '').trim()));
    const textInputs = Array.from(document.querySelectorAll('input, textarea')).filter(el => {
      const type = ((el as HTMLInputElement).type || el.tagName || '').toLowerCase();
      return shown(el) && (type === 'text' || type === 'email' || type === 'tel' || type === 'textarea' || el.tagName === 'TEXTAREA');
    });
    if (want === 'email') return email;
    if (want === 'back-inputs') return back && textInputs.length > 0;
    if (want === 'end') return !Array.from(document.querySelectorAll('button, [role="button"]')).some(el => shown(el) && /^(continue|next)$/i.test((el.textContent || '').trim()));
    return dates.length >= 2 || email || back;
  }, target).catch(() => false);
}

function lastExecutedAction(steps: StepResult[], planned: TestStep[]): string | undefined {
  const passed = [...steps].reverse().find(step => step.index > 0 && step.status === 'passed');
  if (passed) return `${passed.action} ${passed.observation || ''}`.trim();
  return [...planned].reverse().find(step => step.action)?.action;
}

async function fillEmptyWizardFields(page: Page, opts: { skipEmail?: boolean; force?: boolean } = {}): Promise<void> {
  const fields = page.locator('input:visible, textarea:visible, select:visible');
  const count = await fields.count().catch(() => 0);
  let dateIndex = 0;
  for (let i = 0; i < Math.min(count, 8); i++) {
    const field = fields.nth(i);
    const type = ((await field.getAttribute('type').catch(() => '')) || '').toLowerCase();
    if (opts.skipEmail && type === 'email') continue;
    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'checkbox' || type === 'radio' || type === 'password') continue;
    const value = await field.inputValue().catch(() => '');
    if (!opts.force && value.trim()) continue;
    if (type === 'email') await field.fill('qa@example.test').catch(() => {});
    else if (type === 'date' || type === 'datetime-local') {
      await field.fill(dateIndex === 0 ? '2026-06-10' : '2026-06-14').catch(() => {});
      dateIndex += 1;
    }
    else if (type === 'number') await field.fill('1').catch(() => {});
    else await field.fill(opts.force ? `QA step value ${i + 1}` : 'QA sample').catch(() => {});
  }
}
