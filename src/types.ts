/**
 * Public, stable type contracts that flow between phases of the engine and
 * out to consumers (the runner HTTP service, the SaaS server, the CLI).
 *
 * Anything exported from this file is part of the engine's public API — keep
 * it small and intentional. Internal-only types live next to the code that
 * uses them.
 */

import type { AuthPublicMetadata } from './auth/contract.js';
import type { PersonaSummary, QaSuggestion, QaSuggestionSource } from './persona/types.js';

export type { PersonaSummary, QaSuggestion, QaSuggestionSource } from './persona/types.js';

/* ── LLM configuration ────────────────────────────────────────────────── */

export type LLMProvider =
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'mistral'
  | 'groq'
  | 'openai_compatible';

/**
 * Token accounting for a single completed LLM call, tagged with the model
 * that served it. `LLM.lastUsage` only ever holds the most recent call, so
 * hosts that need a per-run total should collect these instead.
 */
export interface LLMUsageEvent {
  /** Provider and model, eg "openai:gpt-4o-mini". */
  provider: string;
  /** Call site, eg "planner.designFlows". */
  label?: string;
  /** Total input tokens billed for this call (provider-reported). */
  inputTokens?: number;
  /** Of `inputTokens`, how many were served from the prompt cache. */
  cachedInputTokens?: number;
  /** Output / completion tokens. */
  outputTokens?: number;
  /** Whether this call wrote new content into the prompt cache. */
  cacheWrite?: boolean;
}

/** Called once per completed LLM call. Must never throw. */
export type LLMUsageSink = (usage: LLMUsageEvent) => void;

export interface LLMConfig {
  provider: LLMProvider;
  model?: string;
  apiKey?: string;
  /**
   * Optional base URL for self-hosted or OpenAI-compatible endpoints
   * (Ollama, LM Studio, vLLM, OpenRouter, Groq, Together, …). Used by the
   * `openai_compatible` provider; ignored by hosted providers.
   */
  baseURL?: string;
  /** Sampling temperature override (default 0.2 — JSON tasks). */
  temperature?: number;
  /**
   * Optional callback invoked after every successful call, so a host can sum
   * token spend across a whole run. Pass the same sink to every phase's config
   * to get a single run-wide total.
   */
  onUsage?: LLMUsageSink;
}

/**
 * Tiered LLM configuration. Each phase can use a different provider/model so
 * teams can mix a cheap model for the chatty crawl phase with a smarter model
 * for planning, and a fast/cheap model again for per-step tool resolution.
 *
 *   - `explorer` — per-page summaries (high call volume; cheap is fine)
 *   - `planner`  — single high-stakes call to design the test flows (use the
 *                  smartest tier you can afford)
 *   - `runner`   — per-step "what tool should I call?" decisions (call volume
 *                  scales with steps; cheap is fine)
 *   - `triager`  — optional LLM polish pass that rewrites bug titles,
 *                  observed/expected wording, and triage notes from the
 *                  evidence the rule-based triager already collected. Cheap
 *                  and resilient (per-bug try/catch with deterministic
 *                  fallback). Set this when you want human-readable bug copy.
 *
 * Omit `runner` and the engine reuses `planner` (back-compat). Omit `triager`
 * and the engine uses the rule-based triager only (zero extra LLM cost).
 */
export interface MonkeyLLMConfig {
  explorer: LLMConfig;
  planner: LLMConfig;
  runner?: LLMConfig;
  triager?: LLMConfig;
}

/* ── SiteMap (output of Explorer) ─────────────────────────────────────── */

/**
 * One control inside a scraped form. Every property is optional because the
 * DOM may only expose some of them. Hosts that only read `SiteMapForm.fields`
 * can ignore this.
 */
export interface SiteMapFormInput {
  /** `name` attribute, when the control has one. */
  name?: string;
  /** Associated label, `aria-label`, or wrapping `<label>` text. */
  label?: string;
  placeholder?: string;
  /** `id` attribute, when the control has one. */
  id?: string;
  /** Input type, or `textarea` / `select` when the control has no type. */
  type?: string;
  /** Nearest preceding text, when the control has no label. */
  preceding?: string;
  /** Nearest heading before the control. */
  heading?: string;
  /** True when the control has the required attribute. Additive. */
  required?: boolean;
  /** `autocomplete` attribute, when the crawl read one. Additive. */
  autocomplete?: string;
  /**
   * Snapshot ref (`e1`, `e2`, …) in DOM order. The runner can target it
   * when role, label, and type selectors are not enough.
   */
  ref?: string;
}

/**
 * A `<form>` scraped from the DOM. Absent fields mean the crawler did not
 * see them. Hosts that do not know this type can ignore `SiteMapPage.forms`.
 */
export interface SiteMapForm {
  /** Resolved action URL when the browser provided one. */
  action: string;
  /** Lower-case method, usually `"get"` or `"post"`. */
  method?: string;
  /**
   * Flat field tokens, unchanged for existing readers: `name`, then
   * placeholder, then type. Prefer `inputs` when choosing a locator.
   */
  fields: string[];
  /**
   * Label, name, placeholder, and type for each entry in `fields`, when the
   * crawler could read them. Omitted on older sitemaps. Additive.
   */
  inputs?: SiteMapFormInput[];
  /** Visible label of the submit control, when the form had one. */
  submitLabel?: string;
}

/**
 * A button or link scraped from the DOM. Absent when the crawler did not
 * see the attribute. Hosts that do not know this type can ignore
 * `SiteMapPage.controls`.
 */
export interface SiteMapControl {
  kind: 'button' | 'link';
  /** Visible label, trimmed. */
  label: string;
  /** Absolute href for a link, when the browser resolved one. */
  href?: string;
  /** True when the control is disabled. Omitted when it is enabled. */
  disabled?: boolean;
}

export interface SiteMapPage {
  url: string;
  title: string;
  /** What this page appears to do, in plain English. From the LLM. */
  summary: string;
  /** Salient interactive elements the LLM noticed. */
  interactive: SiteMapInteractive[];
  /** Outgoing in-domain links the explorer found on this page. */
  outboundLinks: string[];
  /**
   * Forms scraped from the DOM. Omitted when the page has none.
   * Additive: existing readers can ignore it.
   */
  forms?: SiteMapForm[];
  /**
   * Buttons and links scraped from the DOM. Omitted when the page has none.
   * Additive: existing readers can ignore it. The planner uses this list to
   * exercise fault surfaces without asking the model to invent controls.
   */
  controls?: SiteMapControl[];
  /**
   * Fillable controls scraped from the DOM, including inputs that are not
   * inside a `<form>`. Omitted when the page has none. Additive.
   */
  inputs?: SiteMapFormInput[];
  /**
   * Playwright `document.title` when the crawl captured a real title.
   * Omitted when the only available label is a URL path segment.
   * Additive.
   */
  documentTitle?: string;
  /** Visible h1–h3 text captured from the DOM. Additive. */
  headings?: string[];
  /** Landmark roles or tags observed on the page. Additive. */
  landmarks?: string[];
  /** Whether the page seems to require authentication. */
  authGated: boolean;
  /** Absolute path to the screenshot taken of this page, if requested. */
  screenshotPath?: string;
  /**
   * Model errors for this page. Not site bugs. Omitted when the page
   * summary parsed. Additive in 0.7.0-beta.4.
   */
  warnings?: string[];
  /**
   * True when this URL was listed in a sitemap and no crawled page linked
   * to it. Omitted for the start URL and for links found in the DOM.
   * Additive in 0.7.1-beta.1.
   */
  sitemapOnly?: boolean;
}

export interface SiteMapInteractive {
  kind: 'form' | 'button' | 'link' | 'input' | 'menu';
  label: string;
  /** A best-effort selector the runner can use later. Optional. */
  selector?: string;
}

export interface SiteMap {
  startUrl: string;
  /** Inferred site type — e.g. "saas dashboard", "ecommerce", "blog". */
  siteType: string;
  /** One-paragraph plain-English description of the whole site. */
  summary: string;
  /** Brand / product name if the crawl made it obvious. */
  productName?: string;
  /** Real anonymous-visitor journeys the planner should prefer. */
  publicJourneys?: string[];
  /** Login / signup / OTP surfaces noticed but not entered. */
  authSurfaces?: string[];
  /**
   * User-facing notes when a model response was incomplete and the crawl
   * continued with a fallback. Omitted when every summary parsed. Hosts can
   * show these strings as-is. Technical parser errors are not included.
   */
  warnings?: string[];
  /**
   * Present when a signed-in crawl was refused before any page loaded.
   * No cookies. Omitted on an anonymous crawl. Additive.
   */
  auth?: AuthPublicMetadata;
  pages: SiteMapPage[];
  /**
   * Unique URLs that loaded, including auth-gated pages. A redirect that
   * lands on a URL already in `pages` is not counted again. Failed loads
   * stay in `failedUrls` and are not included. Equals `pages.length`
   * after dedupe. Additive in 0.7.0-beta.4.
   */
  pagesExplored?: number;
  /** Pages the explorer noticed but did not actually visit. */
  pendingUrls: string[];
  /** Pages where the crawler hit auth walls / errors. */
  failedUrls: { url: string; reason: string }[];
  /**
   * The crawl stopped because `signal` aborted. The browser was closed.
   * Omitted when the crawl finished. Additive.
   */
  cancelled?: true;
  /**
   * Set when this crawl launched hosted auth with the unproxied opt-in.
   * Omitted otherwise. Additive.
   */
  hostedEgress?: 'unproxied-opt-in';
}

/* ── TestPlan (output of Planner) ─────────────────────────────────────── */

export type FlowKind =
  | 'happy_path'
  | 'edge_case'
  | 'auth_required'
  | 'destructive'
  | 'accessibility'
  | 'visual';

/**
 * Engine oracle for an auth-negative step. The runner fills the values
 * itself and does not ask the model which control to use, except for at
 * most one fallback step when a control cannot be found.
 */
export type AuthCheck =
  | 'empty_submit'
  | 'invalid_email'
  | 'wrong_password'
  | 'password_toggle'
  | 'forgot_link'
  | 'signup_link';

/**
 * Deterministic page check. Set on engine steps whose flow id is `check-*`.
 * The runner records `tool: 'check'` and does not ask a model.
 */
export type PageCheck = 'console' | 'http' | 'axe' | 'mobile' | 'meta';

/**
 * Machine-checkable outcome of a flow. The runner evaluates this after the
 * last step. A flow with no concrete check is not `passed`.
 * Additive in 0.7.0-beta.3.
 */
export type OutcomeCheckKind =
  | 'text_visible'
  | 'text_absent'
  | 'url_changed'
  | 'url_includes'
  | 'url_unchanged'
  | 'element_visible'
  | 'element_absent'
  | 'validation_visible'
  | 'observable_response'
  | 'auth_error_visible'
  | 'password_toggle'
  | 'email_field_present'
  | 'form_present';

export interface OutcomeCheck {
  kind: OutcomeCheckKind;
  /**
   * Visible text, URL fragment, or accessible name.
   * Required for text_*, url_includes, and element_*.
   */
  value?: string;
  /** Further checks that must also hold. Additive. */
  also?: OutcomeCheck[];
}

/**
 * Engine sign-up step. The runner performs it. It never asks the model to
 * invent an email address. Additive in 0.7.0-beta.3.
 */
export type SignupCheck = 'empty_submit' | 'invalid_email' | 'password_mismatch' | 'inbox_verify';

/**
 * Whether the runner verified the flow's outcome. Absent on runs saved
 * before 0.7.0-beta.3; those keep the previous step-derived status.
 * `verified` is the only value that may accompany status `passed`.
 */
export type FlowAssertion = 'verified' | 'failed' | 'missing' | 'unverifiable' | 'blocked';

/**
 * Throwaway mailbox for the single sign-up attempt in a run.
 * The npm package does not ship a provider. Callers pass their own.
 * `release` is optional. Additive in 0.7.0-beta.3.
 */
export interface InboxProvider {
  allocate(opts: { runId: string; purpose: 'signup' | 'reset' }): Promise<{ address: string; expiresAt?: string }>;
  waitFor(opts: {
    address: string;
    sinceMs: number;
    timeoutMs: number;
    kind: 'otp' | 'link' | 'any';
    signal?: AbortSignal;
  }): Promise<{
    received: boolean;
    otp?: string;
    links?: string[];
    subject?: string;
    from?: string;
    receivedAt?: string;
    text?: string;
    html?: string;
  }>;
  release?(opts: { address: string }): Promise<void>;
}

export interface TestStep {
  /** Human-readable instruction the runner / agent should perform. */
  action: string;
  /** What the user expects to see / what the test is asserting. */
  expectation?: string;
  /**
   * Exact string to type. When set, the runner does not rewrite it into a
   * sample email or password. Omitted on model-authored steps.
   */
  value?: string;
  /**
   * Set on engine auth-negative steps (`auth-neg-*`). Omitted on other flows.
   */
  check?: AuthCheck;
  /**
   * Set on engine page-check steps (`check-*`). The runner uses `tool: 'check'`.
   */
  pageCheck?: PageCheck;
  /** Absolute URL a page-check step loads. Omitted on model steps. */
  url?: string;
  /**
   * Set on engine sign-up steps (`signup-val-*`, `signup-inbox`).
   * Omitted on other flows. Additive in 0.7.0-beta.3.
   */
  signupCheck?: SignupCheck;
  /**
   * Human-readable step name. Derived from `action` and `target` when the
   * planner omits one. Additive in 0.7.0-beta.4.
   */
  label?: string;
  /**
   * The page-check URL was discovered only from a sitemap. A 404 on that
   * URL is minor. Omitted for DOM links. Additive in 0.7.1-beta.1.
   */
  sitemapOnly?: boolean;
}

export interface TestFlow {
  id: string;
  name: string;
  description: string;
  kind: FlowKind;
  /** Suggested starting URL — usually one from the SiteMap. */
  startUrl: string;
  steps: TestStep[];
  /** Single-sentence success criterion for the whole flow. */
  expectation: string;
  /**
   * What the runner checks after the last step. Required for a model flow
   * to be kept. Omitted on plans saved before 0.7.0-beta.3. Additive.
   */
  outcomeCheck?: OutcomeCheck;
  /** Estimated risk if this fails for a real user. */
  severityIfFails: 'critical' | 'major' | 'minor';
}

export interface TestPlan {
  startUrl: string;
  siteType: string;
  flows: TestFlow[];
  /** Free-form notes from the planner — caveats, scoping decisions, etc. */
  notes?: string;
  /**
   * Flows the reconciler dropped because they named a page or control the
   * crawl did not see. Omitted when nothing was dropped. Additive.
   */
  droppedFlows?: { id: string; name: string; reason: string }[];
  /** Wall time of the planner model calls, in milliseconds. Additive. */
  plannerLatencyMs?: number;
  /**
   * True when the model plan was discarded and the grounded plan was used.
   * Omitted when the model plan was kept, including a login wall that
   * correctly returned no journeys. Additive in 0.7.0-beta.4.
   */
  plannerFallback?: boolean;
  /**
   * Why `plannerFallback` is set. Safe to show next to the flag.
   * Omitted when the model plan was kept. Additive in 0.7.0-beta.4.
   */
  plannerFallbackReason?: string;
  /** Public sign-in metadata. No cookies or passwords. Omitted on anonymous plans. */
  auth?: AuthPublicMetadata;
}

/* ── Run results (output of Runner) ───────────────────────────────────── */

/**
 * Outcome of a single step within a flow execution.
 *
 * `passed`  — the step ran and the assertion (or implicit "didn't crash")
 *             succeeded.
 * `failed`  — the step ran but produced a clear bug — selector missing,
 *             page error, network failure on a critical request, etc.
 * `blocked` — the step couldn't be attempted because a previous step failed
 *             (we still record it so the timeline reads cleanly).
 * `skipped` — the planner asked us to do something we can't safely automate
 *             (real signups, payments, …).
 */
export type StepStatus = 'passed' | 'failed' | 'blocked' | 'skipped';

export interface StepResult {
  /** 1-indexed position of this step in the flow. */
  index: number;
  /** Verbatim instruction from the plan. */
  action: string;
  /** Optional expectation from the plan. */
  expectation?: string;
  status: StepStatus;
  /** Plain-English description of what actually happened. */
  observation: string;
  /** Absolute path to the screenshot taken AFTER attempting this step. */
  screenshotPath?: string;
  /** Concrete tool the runner used: 'goto' | 'click' | 'fill' | … */
  tool?: string;
  /** Selector (or URL/value) the tool acted on, for the report timeline. */
  target?: string;
  /** Stable locator captured for replay (role, name, test id, CSS fallback). */
  locator?: TraceLocator;
  /**
   * `recorded` — the action came from the trace (or the original LLM resolution).
   * `healed` — the recorded locator missed and the LLM re-resolved the step.
   */
  resolution?: TraceResolution;
  /** Wall-clock duration in milliseconds. */
  durationMs?: number;
  /** Console errors that fired while this step was executing. */
  consoleErrors?: ConsoleErrorEvidence[];
  /** Failed network requests recorded during this step. */
  networkFailures?: NetworkFailureEvidence[];
  /**
   * Visible page text captured after the step. Used by verify to re-check
   * semantic / visual bugs. Omitted when capture was skipped. Additive.
   */
  pageText?: string;
  /** Raw error message when status === 'failed'. */
  error?: string;
  /**
   * Failing or acted-on element, when a box or selector was cheap to read.
   * Omitted when capture was skipped. Same shape as `BugReport.element`.
   */
  element?: BugElement;
  /**
   * Rank for this step when it should not inherit the flow severity.
   * Omitted when the flow severity applies.
   */
  severity?: 'critical' | 'major' | 'minor';
  /**
   * Style notes found while this step ran. Not bugs. Triage copies them
   * onto `RunResult.suggestions`. Omitted when there are none.
   * Additive in 0.7.0-beta.4.
   */
  suggestions?: Suggestion[];
  /**
   * Sign-up phases in order, for example "filled", "submitted",
   * "inbox allocated", "waiting", "mail received" or "timeout",
   * "link followed". Additive in 0.7.0-beta.4.
   */
  signupPhases?: string[];
  /**
   * Human-readable name. Always set on steps this engine records.
   * Additive in 0.7.0-beta.4.
   */
  label?: string;
  /**
   * axe-core rules that failed on this step, one entry per rule.
   * Triage rolls these up by `id` across pages. Additive in 0.7.0-beta.4.
   */
  axeRules?: AxeRuleFinding[];
}

export type FlowStatus = 'passed' | 'failed' | 'blocked' | 'error' | 'inconclusive';

/**
 * Run-level outcome. Wire names match the SaaS `audit_run` columns.
 *
 * `bugs_found` — one or more confirmed site bugs.
 * `clean` — at least one journey actually ran and no confirmed bugs.
 * `inconclusive` — we reached the site, but did not finish a real check
 * (every step skipped, or the only failures were ours).
 * `could_not_test` — nothing was tested: no pages, no flows, or the site
 * was unreachable, blocked, or not a URL.
 */
export type RunOutcome = 'bugs_found' | 'clean' | 'inconclusive' | 'could_not_test';

/**
 * Short machine code for `outcome_reason`. The first seven are the SaaS
 * examples. `automation_error`, `not_attempted`, and `nothing_tested` are
 * additive codes for cases those examples do not name.
 *
 * `login_required` is the only login signal. It is set when:
 *   - a step or page shows a real login wall (a password field or a login
 *     form), or
 *   - every crawled page was auth-gated (`public_screens === 0`) and the
 *     run visited at least one page.
 * On a login-only site it is set even when `outcome` is `clean` or
 * `bugs_found`: the auth checks ran, and deeper journeys need an account.
 * A flow the planner skipped because it was marked `auth_required`, when
 * public pages exist and no wall was seen, stays `not_attempted`.
 */
export type OutcomeReason =
  | 'login_required'
  | 'blocked_by_bot_protection'
  | 'site_unreachable'
  | 'invalid_url'
  | 'llm_error'
  | 'all_flows_skipped'
  | 'timeout'
  | 'automation_error'
  | 'not_attempted'
  | 'nothing_tested'
  /**
   * The flow finished its steps but had no outcome check to evaluate.
   * Additive in 0.7.0-beta.3. Never paired with flow status `passed`.
   */
  | 'no_assertion'
  /**
   * An outcome check was present but could not be decided (missing value,
   * no before/after signal, or an ambiguous page). Additive in 0.7.0-beta.3.
   * Never paired with flow status `passed`.
   */
  | 'assertion_unverifiable'
  /**
   * A page check was not started because the run's wall clock was already
   * spent. Not "couldn't confirm". Additive in 0.7.0-beta.4.
   */
  | 'budget_exhausted'
  /**
   * A contact, enquiry, feedback, support, quote, or get-in-touch submit
   * was not sent. Inconclusive, and not a site bug. Additive in 0.7.2-beta.1.
   * There is no allow flag for this reason.
   */
  | 'contact_submit_blocked'
  /**
   * A sensitive submit, OAuth navigation, or other blocked network request
   * left the browser on an error page. Inconclusive, and not a site bug.
   * Contact submits keep `contact_submit_blocked`. Additive in 0.7.2-beta.2.
   */
  | 'request_blocked'
  /**
   * Existing-account sign-in did not finish. Not a pass and not "no bugs".
   * `login_required` is unchanged. Additive.
   */
  | 'auth_mfa_required'
  | 'auth_expired'
  | 'auth_origin_rejected'
  | 'auth_rejected'
  | 'auth_not_authorized'
  | 'auth_target_rejected'
  | 'auth_storage_unsafe'
  | 'auth_egress_proxy_required'
  | 'auth_credential_leak'
  /**
   * Sign-in fields were not confidently identified, or they would not take
   * input, so that scenario was skipped. Not a rejected password.
   * Additive. `outcome` stays `could_not_test`.
   */
  | 'auth_fields_not_found'
  /**
   * The caller aborted the run. The browser was closed. Not a verified run.
   * Additive. `outcome` stays `could_not_test`.
   */
  | 'cancelled';

/**
 * Phase 3 signup result. Reserved in 0.7.0-beta.1 and left unset.
 * `blocked` means the form asked for something the engine will not do.
 */
export type SignupStatus = 'verified' | 'unverified' | 'not_tested' | 'blocked';

/**
 * Why a signup was not verified. Reserved in 0.7.0-beta.1 and left unset.
 */
export type SignupReason =
  | 'no_inbox'
  | 'captcha'
  | 'phone'
  | 'payment'
  | 'timeout'
  | 'cap_reached'
  | 'no_signup_form'
  /**
   * Filling started and failed before submit (a hidden field, a locator
   * timeout). Not a site bug. Additive in 0.7.0-beta.4.
   */
  | 'automation_error';

export interface FlowResult {
  flowId: string;
  name: string;
  description: string;
  kind: FlowKind;
  startUrl: string;
  status: FlowStatus;
  /** Why the flow as a whole failed, if it did. */
  failureReason?: string;
  /**
   * Machine code when this flow did not produce a confirmed bug: skipped,
   * blocked, errored, or inconclusive. Omitted on a flow that passed or
   * that failed with a real site bug. `login_required` is set only when a
   * login wall was actually observed. The run-level field of the same name
   * is also set on `clean` and `bugs_found` when `public_screens` is 0.
   */
  outcome_reason?: OutcomeReason;
  /** Human sentence for this flow, including what to do next. */
  outcome_detail?: string;
  steps: StepResult[];
  /**
   * Copied from the plan so triage can rank a bug. Omitted on runs saved
   * before 0.7.0-beta.2.
   */
  severityIfFails?: 'critical' | 'major' | 'minor';
  /** Wall-clock duration in milliseconds. */
  durationMs: number;
  /**
   * Outcome check result. `verified` is required for status `passed` on
   * runs produced by 0.7.0-beta.3. Omitted on older runs. Additive.
   */
  assertion?: FlowAssertion;
  /** BugReport ids that were produced from this flow. */
  bugIds: string[];
  /**
   * Absolute path to the WebM screen recording for this flow. Playwright
   * records the entire browser context from first navigation to context.close().
   * The file is renamed to a predictable name after the flow finishes so the
   * server can serve it without a manifest.
   */
  videoPath?: string;
  /**
   * Resolved actions for this flow, in order, including the opening navigation.
   * `monkeytest rerun` replays this trace without calling the LLM.
   * Absent on runs recorded before trace capture existed.
   */
  trace?: FlowTrace;
  /**
   * Style notes for this flow that are not attached to a step (for example
   * a third-party error during the opening navigation). Not bugs.
   * Additive in 0.7.0-beta.4.
   */
  suggestions?: Suggestion[];
}

export interface RunResult {
  startUrl: string;
  startedAt: string;            // ISO timestamp
  finishedAt: string;
  flows: FlowResult[];
  bugs: BugReport[];
  /**
   * SaaS outcome. `bugs_found | clean | inconclusive | could_not_test`.
   * Omitted on runs saved before 0.6.0. `triage()` always sets it.
   */
  outcome?: RunOutcome;
  /**
   * Short machine code. See `OutcomeReason`. Omitted for `clean` and
   * `bugs_found` unless the site is login-only, in which case the value is
   * `login_required` even when those checks passed or found bugs.
   */
  outcome_reason?: OutcomeReason;
  /**
   * One or two sentences that agree with `bugs.length`, plus a next step.
   * When the cause is the runner, the sentence says "Our test couldn't complete".
   * On a login-only site the sentence says deeper journeys need an account.
   */
  outcome_detail?: string;
  /**
   * Crawled pages that are not auth-gated. `0` means every visited page was
   * a login, signup, reset, or other auth wall. Omitted when the run did
   * not crawl (a stored plan re-run, for example).
   * This is a page count, not a screenshot count. Signed-in capture is off,
   * so `screenshot_count` can be 0 while this is greater than 0.
   */
  public_screens?: number;
  /**
   * Screenshots written for crawled pages. `0` when capture is off, including
   * every signed-in crawl. Not the same number as `public_screens`.
   * Additive in 0.7.2-beta.9.
   */
  screenshot_count?: number;
  /** Engine that produced this run, for example `0.7.0-beta.1`. */
  engine_version?: string;
  /**
   * Phase 3. Whether an account was created. Unset in 0.7.0-beta.1.
   * Never set from a guessed signup.
   */
  signup_attempted?: boolean;
  /** Phase 3. Whether the inbox provider confirmed the address. Unset in 0.7.0-beta.1. */
  signup_verified?: boolean;
  /** Phase 3. Unset in 0.7.0-beta.1. */
  signup_status?: SignupStatus;
  /** Phase 3. Unset in 0.7.0-beta.1. */
  signup_reason?: SignupReason;
  /**
   * True once sign-up filling has begun. Omitted until then.
   * Additive in 0.7.0-beta.4.
   */
  signup_started?: boolean;
  /**
   * Same count as `SiteMap.pagesExplored` for this run. Unique loaded
   * URLs, including auth-gated pages, excluding failed loads and redirect
   * duplicates. Additive in 0.7.0-beta.4.
   */
  pagesExplored?: number;
  /** Aggregate stats for quick UI rendering. */
  stats: {
    flowsTotal: number;
    flowsPassed: number;
    flowsFailed: number;
    /** Login / credential flows that were not executed. */
    flowsBlocked: number;
    /** Flows where every step was skipped, or the only failures were ours. */
    flowsInconclusive?: number;
    stepsTotal: number;
    stepsPassed: number;
    stepsFailed: number;
    bugsCritical: number;
    bugsMajor: number;
    bugsMinor: number;
  };
  /**
   * Low-severity style notes (missing autocomplete, missing viewport or
   * description, overflow on a desktop-only page) and informational
   * third-party page errors. Not bugs. Omitted from `bugs`, `stats`, and
   * the verdict. Group by `pageUrl` for a per-page list. Additive in
   * 0.7.0-beta.4.
   */
  suggestions?: Suggestion[];
  /**
   * Active exploratory-tester persona and the domain packs detected from
   * the crawl. Additive. Does not affect bugs, stats, or the verdict.
   */
  persona?: PersonaSummary;
  /**
   * Advisory QA suggestions from the exploratory-tester persona. At most 5.
   * Never mixed into `bugs`, never counted in `stats`, and never a reason
   * for a non-zero exit code. Distinct from style-note `suggestions`.
   * Additive.
   */
  qaSuggestions?: QaSuggestion[];
  /**
   * Whether advisory suggestions came from the LLM synthesis pass plus
   * deterministic heuristics, or from the deterministic list alone.
   * Additive. Never a secret.
   */
  qaSuggestionSource?: QaSuggestionSource;
  /**
   * Compact metadata for an optional application charter. Omitted when
   * neither `--context` nor `--context-file` was supplied. Additive.
   * Never a secret store: only source, size, truncation, and a short excerpt.
   */
  applicationContext?: {
    supplied: true;
    source: 'context' | 'context-file' | 'context+context-file';
    bytes: number;
    truncated?: boolean;
    excerpt: string;
  };
  /**
   * Model errors and other engine warnings that are not site bugs.
   * Includes explorer summary failures. Additive in 0.7.0-beta.4.
   */
  warnings?: string[];
  /**
   * Resolved LLM provider and model ids used for this run.
   * Never includes API keys. Additive.
   */
  llm?: {
    provider: string;
    explorer: string;
    planner: string;
    runner: string;
  };
  /**
   * Set when hosted auth ran with `allowHostedAuthWithoutProxy` or
   * `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY` and no proxy was configured.
   * Omitted when a proxy was used or the run was not hosted. Additive.
   */
  hostedEgress?: 'unproxied-opt-in';
  /** Public sign-in metadata. Absent on anonymous runs. Never a password or cookie jar. */
  auth?: AuthPublicMetadata;
}

/**
 * A note a report can show without counting it as a bug or a failure.
 * `severity` is always `info`.
 */
export type SuggestionKind =
  | 'autocomplete'
  | 'viewport'
  | 'description'
  | 'overflow'
  | 'third-party-error'
  | 'unattributed-error'
  | 'auth-redirect'
  /**
   * A console line that was not filed as a bug (third-party or automation).
   * The detail keeps the message and the script pathname so it can be audited.
   * Additive.
   */
  | 'ignored-console';

export interface Suggestion {
  /** Page the note is about. */
  pageUrl: string;
  /** Short label, for example "Missing autocomplete". */
  title: string;
  /** What was observed. */
  detail: string;
  kind: SuggestionKind;
  severity: 'info';
}

/* ── BugReport (output of Triager) ────────────────────────────────────── */

export interface ConsoleErrorEvidence {
  message: string;
  level: 'error' | 'warning';
  url?: string;
  lineNumber?: number;
}

export interface NetworkFailureEvidence {
  url: string;
  method: string;
  status?: number;
  failureText?: string;
  /** Playwright resource type (`document`, `xhr`, `fetch`, …) when the response was observed. */
  resourceType?: string;
}

/* ── Action traces (replay) and v2 fingerprints ───────────────────────── */

export type TraceTool = 'click' | 'fill' | 'goto' | 'wait' | 'assert_text' | 'press' | 'noop' | 'check';

export type TraceLocatorStrategy = 'role' | 'text' | 'placeholder' | 'label' | 'testid' | 'css';

export type TraceResolution = 'recorded' | 'healed';

/**
 * Everything replay needs to find the same element without asking the LLM.
 * Strategies are tried in stability order: test id, role+name, label,
 * placeholder, text, then the CSS fallback.
 */
export interface TraceLocator {
  strategy: TraceLocatorStrategy;
  /** Primary target recorded with `strategy` (accessible name, text, selector, URL, test id). */
  target: string;
  role?: string;
  name?: string;
  text?: string;
  testId?: string;
  /** Last-resort CSS selector captured from the live element. */
  css?: string;
  placeholder?: string;
  label?: string;
}

export interface TraceStep {
  /** 0 is the opening navigation; planned steps start at 1. */
  index: number;
  /** Natural-language instruction from the plan, when this step came from one. */
  action?: string;
  expectation?: string;
  tool: TraceTool;
  locator?: TraceLocator;
  /** Value typed (fill) or key pressed (press). */
  value?: string;
  /** Human-readable name. Omitted on traces recorded before 0.7.0-beta.4. */
  label?: string;
  /** Page URL before the action. */
  urlBefore?: string;
  /** Page URL after the action. */
  urlAfter?: string;
  /** ISO timestamp when the step started. */
  startedAt?: string;
  durationMs?: number;
  status: StepStatus;
  observation?: string;
  error?: string;
  screenshotPath?: string;
  consoleErrors?: ConsoleErrorEvidence[];
  networkFailures?: NetworkFailureEvidence[];
  /**
   * Visible page text captured after the step. Used by verify to re-check
   * semantic / visual bugs. Omitted when capture was skipped. Additive.
   */
  pageText?: string;
  /** Absent or `recorded` on the original capture. `healed` is a replay annotation. */
  resolution?: TraceResolution;
  /**
   * Page-check URL came only from a sitemap. Replay uses it so a 404 stays
   * minor. Omitted otherwise. Additive in 0.7.1-beta.1.
   */
  sitemapOnly?: boolean;
}

export interface FlowTrace {
  version: 1;
  flowId: string;
  name: string;
  description?: string;
  kind?: FlowKind;
  startUrl: string;
  expectation?: string;
  /** Plan severity, so a replay can rank a bug the same way. Additive. */
  severityIfFails?: 'critical' | 'major' | 'minor';
  /** Outcome check to re-evaluate on replay. Omitted on older traces. Additive. */
  outcomeCheck?: OutcomeCheck;
  steps: TraceStep[];
}

/** Prefix of a flow trace through the failing step, stored on the bug itself. */
export interface BugTrace {
  version: 1;
  flowId: string;
  startUrl: string;
  steps: TraceStep[];
}

/**
 * Inputs to a v2 fingerprint. Stored beside the hash so diff and verify can
 * recompute it, and so a human can see why two bugs did or did not match.
 */
export interface FingerprintParts {
  version: 2;
  /** Oracle that failed. Never an LLM tool name. */
  category: string;
  /** URL template; numeric ids, uuids, and timestamps replaced. */
  location: string;
  /** Accessible role, or empty when the failure is not element-scoped. */
  role: string;
  /** Normalised accessible name. */
  name: string;
  /** Coarse error class. Numbers, ids, and timestamps removed. */
  errorSignal: string;
}

export interface BugEvidence {
  screenshots: string[];
  consoleErrors: ConsoleErrorEvidence[];
  networkFailures: NetworkFailureEvidence[];
  /** A trimmed DOM snapshot at the point of failure, if available. */
  domSnapshot?: string;
}

/** Viewport box for drawing a ring on the step screenshot. CSS pixels. */
export interface BugElementBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The element a bug is about. Both fields are optional: a selector without
 * a box, or a box without a selector, is still useful. Omitted entirely
 * when neither could be captured without delaying the step.
 */
export interface BugElement {
  selector?: string;
  bounding_box?: BugElementBox;
}

export interface BugReport {
  id: string;
  /**
   * Legacy identity. sha1 of action text + tool + a small error code, 16 hex
   * chars. New triage still writes this exact algorithm so bugs already
   * stored by a host (and compared as strings) keep matching. The stable
   * identity is `fingerprintV2`.
   */
  fingerprint: string;
  /**
   * Stable identity: sha1 of `category | location | role | name | errorSignal`.
   * The LLM tool name and raw error text are not inputs. Absent on bugs
   * written before this field existed. See `fingerprintParts`.
   */
  fingerprintV2?: string;
  /** Present on bugs triaged with the v2 scheme. */
  fingerprintParts?: FingerprintParts;
  /**
   * Resolved actions from the start of the flow through the failing step,
   * plus that step's screenshot / console / network evidence when captured.
   */
  trace?: BugTrace;
  title: string;
  severity: 'critical' | 'major' | 'minor';
  affectedFlow: string;
  reproSteps: string[];
  observed: string;
  expected: string;
  evidence: BugEvidence;
  /** 1–3 sentence explanation from the triager LLM. */
  triageNotes: string;
  /**
   * One-line user impact, for example "Shoppers can't add to cart".
   * The triager model supplies it when polish returns one. Otherwise the
   * engine writes a short line from the failure kind and the element.
   * Omitted on bugs saved before 0.6.1.
   */
  impact?: string;
  /**
   * URL of the page where the step failed. Omitted on bugs saved before 0.6.1.
   */
  page_url?: string;
  /**
   * 0-based index of the failing step in its flow.
   * `StepResult.index` and `TraceStep.index` stay 1-based for planned steps
   * (`0` on a trace is still the opening navigation). Omitted before 0.6.1.
   */
  step_index?: number;
  /**
   * Journey id. This is `FlowResult.flowId` and `BugTrace.flowId`, not a
   * new identifier. `affectedFlow` remains the human name. Omitted before 0.6.1.
   */
  flow_id?: string;
  /**
   * Element to ring on the screenshot. Captured with `boundingBox()` on the
   * locator the runner already resolved, with a short timeout. A miss omits
   * the field and does not fail the step. Omitted before 0.6.1.
   */
  element?: BugElement;
  /**
   * Pages where this same axe rule failed. One bug per rule, not per page.
   * Omitted on bugs that are not rolled-up axe findings. Additive in 0.7.0-beta.4.
   */
  affectedPages?: string[];
  /**
   * Flows that hit the same HTTP failure (method + path + status).
   * Omitted when the bug was seen in only the flow named by `flow_id`.
   * Additive in 0.7.0-beta.4.
   */
  seenInFlows?: SeenInFlow[];
}

/** A flow that contributed to a deduped bug. */
export interface SeenInFlow {
  flowId: string;
  name: string;
}

/** One axe-core rule on one page, before triage rolls rules up. */
export interface AxeRuleFinding {
  id: string;
  impact: string;
  help: string;
  pageUrl?: string;
}

/* ── Live event stream (yielded by Monkey.run) ────────────────────────── */

export type MonkeyEvent =
  | { type: 'explore.start'; url: string }
  | { type: 'explore.page'; page: SiteMapPage }
  | { type: 'explore.complete'; siteMap: SiteMap }
  | { type: 'plan.start' }
  | { type: 'plan.complete'; plan: TestPlan }
  | { type: 'flow.start'; flow: TestFlow }
  | { type: 'step.start'; flowId: string; index: number; step: TestStep }
  | { type: 'step.screenshot'; flowId: string; index: number; path: string }
  | { type: 'step.console_error'; flowId: string; index: number; error: ConsoleErrorEvidence }
  | { type: 'step.network_failure'; flowId: string; index: number; failure: NetworkFailureEvidence }
  | { type: 'step.complete'; flowId: string; index: number; ok: boolean; details?: string }
  | { type: 'flow.complete'; flowId: string; ok: boolean }
  | { type: 'bug.discovered'; bug: BugReport }
  | { type: 'run.complete'; bugs: BugReport[] }
  | { type: 'error'; phase: string; message: string };
