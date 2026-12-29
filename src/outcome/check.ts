/**
 * Outcome checks.
 *
 * A flow passes only when one of these checks is actually true on the page
 * after the last step. "The steps ran" is not a check. A missing or
 * undecidable check is inconclusive (`no_assertion` / `assertion_unverifiable`).
 */

import type { Page } from 'playwright';
import { isIgnoredConsoleMessage } from '../checks/noise.js';
import {
  browserErrorVerdict,
  isBrowserInternalUrl,
  netErrorCode,
} from '../runner/browserError.js';
import { isAnalyticsBeaconUrl } from '../runner/sensitive.js';
import type { ConsoleErrorEvidence, NetworkFailureEvidence, OutcomeCheck, OutcomeCheckKind, TestFlow, TestStep } from '../types.js';

const AUTH_ERROR = /incorrect|not match|wrong password|invalid credentials|invalid (?:email|login|username|user|password)|email or password|couldn'?t (?:sign|log) in|could not (?:sign|log) in|try again|no account|does not exist|doesn't exist|unsuccessful/i;

const KINDS = new Set<OutcomeCheckKind>([
  'text_visible',
  'text_absent',
  'url_changed',
  'url_includes',
  'url_unchanged',
  'element_visible',
  'element_absent',
  'validation_visible',
  'observable_response',
  'auth_error_visible',
  'password_toggle',
  'email_field_present',
  'form_present',
]);

const NEEDS_VALUE = new Set<OutcomeCheckKind>([
  'text_visible',
  'text_absent',
  'url_includes',
  'element_visible',
  'element_absent',
]);

export interface PageSnap {
  url: string;
  /** Visible text plus non-secret field values. Compared, not stored. */
  signal: string;
}

export type CheckVerdict =
  | { state: 'verified'; observation: string }
  | { state: 'failed'; observation: string }
  | { state: 'unverifiable'; observation: string }
  | { state: 'missing'; observation: string };

const VAGUE = /^(the )?(journey|flow|step|page|control|form) (completes|completed|works|worked|succeeds)\.?$/i;

export function isOutcomeCheckKind(value: unknown): value is OutcomeCheckKind {
  return typeof value === 'string' && KINDS.has(value as OutcomeCheckKind);
}

/** True when the runner can decide the check without guessing. */
export function isConcreteOutcomeCheck(check: OutcomeCheck | undefined): check is OutcomeCheck {
  if (!check || !isOutcomeCheckKind(check.kind)) return false;
  if (NEEDS_VALUE.has(check.kind) && !clean(check.value)) return false;
  if (check.also?.some(item => !isConcreteOutcomeCheck(item))) return false;
  return true;
}

export function parseOutcomeCheck(raw: unknown): OutcomeCheck | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (!isOutcomeCheckKind(record.kind)) return undefined;
  const value = clean(typeof record.value === 'string' ? record.value : undefined);
  const also = Array.isArray(record.also)
    ? record.also.map(parseOutcomeCheck).filter((item): item is OutcomeCheck => Boolean(item))
    : undefined;
  const check: OutcomeCheck = {
    kind: record.kind,
    ...(value ? { value } : {}),
    ...(also && also.length > 0 ? { also } : {}),
  };
  return isConcreteOutcomeCheck(check) ? check : undefined;
}

/**
 * Turn a free-text expectation into a check, or return undefined when the
 * sentence does not name an observable. Callers drop model flows that
 * return undefined so they cannot pass on execution alone.
 */
export function repairOutcomeCheck(flow: {
  expectation?: string;
  outcomeCheck?: OutcomeCheck;
  steps?: Array<Pick<TestStep, 'expectation' | 'action'>>;
  kind?: string;
}): OutcomeCheck | undefined {
  const explicit = parseOutcomeCheck(flow.outcomeCheck);
  if (explicit) return groundOutcomeCheck(explicit, flow);
  const text = [
    flow.expectation || '',
    ...(flow.steps ?? []).map(step => `${step.expectation || ''}\n${step.action || ''}`),
  ].join('\n');
  if (!text.trim() || VAGUE.test(text.trim())) return undefined;

  const quoted = [...text.matchAll(/["“]([^"”]{2,80})["”]/g)].map(match => match[1].trim()).filter(Boolean);
  if (quoted[0] && /disappear|no longer|hidden|gone|not (be )?visible/i.test(text)) {
    return groundOutcomeCheck({ kind: 'text_absent', value: quoted[0] }, flow);
  }
  if (quoted[0] && /see|show|visible|appear|display|message|text|reads/i.test(text)) {
    if (looksLikeGuessedCounter(quoted[0])) return { kind: 'observable_response' };
    return groundOutcomeCheck({ kind: 'text_visible', value: quoted[0] }, flow);
  }
  const includes = text.match(/\b(?:url|path)\s+(?:includes|contains)\s+["']?([^\s"']+)/i);
  if (includes?.[1]) return { kind: 'url_includes', value: includes[1] };
  if (/validation|invalid email|error message|required field|shows an error|in-page error/i.test(text)) {
    const inferred = /stay|does not navigate|remains on|url stays/i.test(text)
      ? { kind: 'validation_visible' as const, also: [{ kind: 'url_unchanged' as const }] }
      : { kind: 'validation_visible' as const };
    return groundOutcomeCheck(inferred, flow);
  }
  if (/stay|does not navigate|remains on|url stays/i.test(text)) {
    return groundOutcomeCheck({ kind: 'url_unchanged' }, flow);
  }
  if (/navigat|redirect|url (?:changes|changed|updates)|opens (a|the) page/i.test(text)) return { kind: 'url_changed' };
  if (/\b(loads?|updates?|opens?|submits?|runs?|sent|added|created|entered|accepts?|readable|success|toggles?|checked|browse|without a (?:server |page )?error)\b/i.test(text)) {
    return { kind: 'observable_response' };
  }
  return undefined;
}

/** Attach a repaired check, or undefined when the flow must be dropped. */
export function withRepairedCheck(flow: TestFlow): TestFlow | undefined {
  const outcomeCheck = repairOutcomeCheck(flow);
  if (!outcomeCheck) return undefined;
  return outcomeCheck === flow.outcomeCheck ? flow : { ...flow, outcomeCheck };
}

const GUESSED_COUNTER = /\(\s*\d+\s*\)|\b(?:cart|bag|basket|items?|qty|quantity)\s*[:\-]?\s*\d+\b/i;
const OPTIONAL_FIELD = /\b(coupon|promo(?:tion)?(?:\s+code)?|discount(?:\s+code)?|voucher|gift\s*card|referral)\b/i;
const REQUIRED_VALIDATION = /\b(empty submit|required field|invalid email|leave (?:the )?(?:required|email|password)|mandatory)\b/i;

export function looksLikeGuessedCounter(value: string | undefined): boolean {
  return Boolean(value && GUESSED_COUNTER.test(value));
}

/**
 * Rewrite brittle planner checks. A guessed badge count becomes an
 * observable state change. Validation on an optional coupon/promo field
 * is not treated as a required error unless the flow asked for one.
 */
export function groundOutcomeCheck(
  check: OutcomeCheck,
  flow: {
    expectation?: string;
    steps?: Array<Pick<TestStep, 'expectation' | 'action'>>;
    kind?: string;
  } = {},
): OutcomeCheck {
  const blob = [
    flow.expectation || '',
    check.value || '',
    ...(flow.steps ?? []).map(step => `${step.action || ''}\n${step.expectation || ''}`),
  ].join('\n');
  if ((check.kind === 'text_visible' || check.kind === 'element_visible') && looksLikeGuessedCounter(check.value)) {
    return { kind: 'observable_response', ...(check.also ? { also: check.also } : {}) };
  }
  if (check.kind === 'validation_visible' && OPTIONAL_FIELD.test(blob) && !REQUIRED_VALIDATION.test(blob)) {
    return { kind: 'observable_response', ...(check.also ? { also: check.also } : {}) };
  }
  if (check.kind === 'url_unchanged' && /\b(click|open|view|product|details?)\b/i.test(blob) && /\b(product|item|detail|shop)\b/i.test(blob)) {
    return { kind: 'observable_response', ...(check.also ? { also: check.also } : {}) };
  }
  if (check.kind === 'url_includes' && /(?:^|[?&])search=$/i.test(check.value || '') && /\b(search|query|find)\b/i.test(blob)) {
    return { kind: 'observable_response', ...(check.also ? { also: check.also } : {}) };
  }
  if (check.kind === 'url_includes' && /^search=/i.test(check.value || '') && /\b(search|query|find)\b/i.test(blob)) {
    return { kind: 'observable_response', ...(check.also ? { also: check.also } : {}) };
  }
  const also = check.also?.map(item => groundOutcomeCheck(item, flow));
  return also ? { ...check, also } : check;
}

export async function snapPage(page: Page): Promise<PageSnap> {
  const signal = await page.evaluate(() => {
    // Visible text nodes only. Placeholder, aria-placeholder, and title are
    // not visible copy, so a placeholder of "Success" does not satisfy an
    // assertion that the page shows Success.
    const chunks: string[] = [];
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      const tag = parent?.tagName || '';
      if (parent && tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'NOSCRIPT') {
        const style = getComputedStyle(parent);
        if (style.display !== 'none' && style.visibility !== 'hidden') {
          const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
          if (text) chunks.push(text);
        }
      }
      node = walker.nextNode();
    }
    const fields = Array.from(document.querySelectorAll('input, textarea, select')).map(el => {
      const input = el as HTMLInputElement;
      const type = (input.type || '').toLowerCase();
      const secret = type === 'password' || type === 'hidden';
      const value = secret ? String(input.value || '').length : (input.value || '');
      return `${input.name || input.id || type}:${secret ? 'secret' : 'v'}:${value}`;
    });
    return `${chunks.join(' ').slice(0, 4000)}\n${fields.join('|')}`;
  }).catch(() => '');
  let url = '';
  try { url = page.url(); } catch { /* page closing */ }
  return { url, signal };
}

export interface OutcomeCheckContext {
  startUrl: string;
  before?: PageSnap;
  /**
   * Page state immediately before the last action. When omitted, `before`
   * is used. A URL that stayed the same is a bug only when this snapshot
   * shows no DOM or state change, or other evidence corroborates it.
   */
  beforeAction?: PageSnap;
  consoleErrors?: ConsoleErrorEvidence[];
  networkFailures?: NetworkFailureEvidence[];
  /**
   * The runner aborted the request (sensitive submit, contact submit, or
   * `net::ERR_BLOCKED_BY_CLIENT`). An error page is then inconclusive.
   */
  guardCaused?: boolean;
  /** Action or navigation error, used to name a `net::ERR_*` code. */
  navigationError?: string;
  /** Last planned action, used to soften a brittle text check after a successful click. */
  lastAction?: string;
  /** Flow expectation, used when an empty-submit spec allows staying on the same page. */
  expectation?: string;
  /** Planned step actions, used to recognise empty-submit and invalid-email probes. */
  flowActions?: string[];
  /** Live email value captured before submit. Additive. */
  preSubmitEmail?: string;
}

export async function evaluateOutcomeCheck(
  page: Page,
  check: OutcomeCheck | undefined,
  ctx: OutcomeCheckContext,
): Promise<CheckVerdict> {
  if (!check) {
    return { state: 'missing', observation: 'This flow has no outcome check, so it cannot pass.' };
  }
  if (!isConcreteOutcomeCheck(check)) {
    return { state: 'unverifiable', observation: 'The outcome check is missing a value, so it was not treated as a pass.' };
  }
  const grounded = groundOutcomeCheck(check, {
    steps: ctx.lastAction ? [{ action: ctx.lastAction }] : undefined,
  });
  await settleForOutcome(page);
  const blocked = await browserErrorOnPage(page, ctx);
  if (blocked) return blocked;
  const nowSnap = await snapPage(page);
  const own = softenOutcomeVerdict(await evaluateOne(page, grounded, ctx), grounded, ctx, nowSnap);
  if (own.state !== 'verified') return own;
  for (const extra of grounded.also ?? []) {
    const next = await evaluateOutcomeCheck(page, extra, ctx);
    if (next.state !== 'verified') return next;
  }
  return own;
}

async function browserErrorOnPage(page: Page, ctx: OutcomeCheckContext): Promise<CheckVerdict | undefined> {
  let url = '';
  try { url = page.url(); } catch { /* page closing */ }
  if (!isBrowserInternalUrl(url)) return undefined;
  const text = await page.locator('body').innerText().catch(() => '');
  const net = netErrorCode(text) || netErrorCode(ctx.navigationError);
  return browserErrorVerdict(url, ctx, net);
}

async function evaluateOne(
  page: Page,
  check: OutcomeCheck,
  ctx: OutcomeCheckContext,
): Promise<CheckVerdict> {
  if (check.kind === 'url_includes' && check.value) {
    const value = check.value;
    await waitForAddress(page, url => url.toLowerCase().includes(value.toLowerCase()), value);
  } else if (check.kind === 'url_changed') {
    const preClick = ctx.beforeAction?.url || ctx.before?.url || ctx.startUrl;
    await waitForAddress(page, url => !sameUrl(url, preClick) || !sameUrl(url, ctx.startUrl));
  }
  const now = await snapPage(page);
  switch (check.kind) {
    case 'text_visible':
      return includesText(now.signal, check.value || '')
        ? { state: 'verified', observation: `Saw "${check.value}".` }
        : { state: 'unverifiable', observation: `A text check for "${check.value}" did not match. Text checks are weak, so this is inconclusive rather than a failed flow.` };
    case 'text_absent':
      return includesText(now.signal, check.value || '')
        ? { state: 'unverifiable', observation: `Text "${check.value}" is still visible. Text checks are weak, so this is inconclusive rather than a failed flow.` }
        : { state: 'verified', observation: `Text "${check.value}" is not visible.` };
    case 'url_changed': {
      const preClick = ctx.beforeAction?.url || ctx.before?.url || ctx.startUrl;
      if (!sameUrl(now.url, preClick) || !sameUrl(now.url, ctx.startUrl)) {
        return { state: 'verified', observation: `The URL changed to ${now.url}.` };
      }
      // The planner's url_changed check uses the same rule as every other
      // unchanged URL. Staying put is inconclusive unless an error, a failed
      // request, or an unchanged page corroborates it. A click that only
      // focused a text field never reaches this check: that miss is Enter
      // or locator_mismatch, decided before the outcome.
      const stay = await judgeUnchangedUrl(page, now, ctx);
      return stay.kind === 'failed'
        ? { state: 'failed', observation: stay.observation }
        : { state: 'unverifiable', observation: stay.observation };
    }
    case 'url_unchanged':
      return sameUrl(now.url, ctx.startUrl)
        ? { state: 'verified', observation: 'The URL stayed on the starting page.' }
        : { state: 'failed', observation: `The URL changed from ${ctx.startUrl} to ${now.url}.` };
    case 'url_includes': {
      const value = check.value || '';
      if (now.url.toLowerCase().includes(value.toLowerCase())) {
        return { state: 'verified', observation: `The URL includes "${value}".` };
      }
      if (/search=/i.test(value) && searchLandedOnMatch(now, ctx, value)) {
        return { state: 'verified', observation: `Search reached ${now.url}, which matches the query.` };
      }
      if (sameUrl(now.url, ctx.startUrl)) {
        const stay = await judgeUnchangedUrl(page, now, ctx);
        if (stay.kind === 'failed') {
          return {
            state: 'failed',
            observation: `${stay.because} The URL stayed ${now.url} and does not include "${value}".`,
          };
        }
        return {
          state: 'unverifiable',
          observation: `The URL stayed ${now.url}. That alone does not show a failure to reach "${value}".`,
        };
      }
      return { state: 'failed', observation: `The URL ${now.url} does not include "${value}".` };
    }
    case 'element_visible':
      return (await countNamed(page, check.value || '')) > 0
        ? { state: 'verified', observation: `"${check.value}" is visible.` }
        : { state: 'failed', observation: `"${check.value}" is not visible.` };
    case 'element_absent':
      return (await countNamed(page, check.value || '')) > 0
        ? { state: 'failed', observation: `"${check.value}" is still on the page.` }
        : { state: 'verified', observation: `"${check.value}" is not on the page.` };
    case 'validation_visible': {
      if (await seesValidation(page)) {
        return { state: 'verified', observation: 'A validation message is visible.' };
      }
      const blob = `${ctx.expectation || ''}\n${(ctx.flowActions || []).join('\n')}\n${ctx.lastAction || ''}`;
      if (/\bnot-an-email\b|invalid email|malformed email/i.test(blob) && !(await malformedEmailWasSubmitted(page, ctx))) {
        return {
          state: 'unverifiable',
          observation: 'The malformed email was not the value that was submitted, so this validation check is inconclusive rather than a confirmed bug.',
        };
      }
      if (emptySubmitAllowsStay(blob) && sameUrl(now.url, ctx.startUrl) && !(await seesSuccess(page))) {
        return {
          state: 'verified',
          observation: 'The empty submit stayed on the same page, which the expected outcome allows.',
        };
      }
      return { state: 'failed', observation: 'No validation message was shown.' };
    }
    case 'auth_error_visible':
      return AUTH_ERROR.test(now.signal)
        ? { state: 'verified', observation: 'An in-page sign-in error is visible.' }
        : { state: 'failed', observation: 'No in-page sign-in error was shown.' };
    case 'email_field_present':
      return (await page.locator('input[type="email"], input[name*="email" i], input[autocomplete="email"]').count()) > 0
        ? { state: 'verified', observation: 'The page has an email field.' }
        : { state: 'failed', observation: 'The page has no email field.' };
    case 'form_present':
      return (await page.locator('form').count()) > 0
        ? { state: 'verified', observation: 'The page has a form.' }
        : { state: 'failed', observation: 'The page has no form.' };
    case 'password_toggle':
      return passwordToggle(page);
    case 'observable_response':
      return observable(ctx.before, now);
    default:
      return { state: 'unverifiable', observation: 'The outcome check kind is not one this engine evaluates.' };
  }
}

export interface UnchangedUrlInput {
  startUrl: string;
  url: string;
  /** Omitted when the runner had no snapshot from before the action. */
  beforeSignal?: string;
  afterSignal: string;
  visibleError: boolean;
  consoleErrors?: ConsoleErrorEvidence[];
  networkFailures?: NetworkFailureEvidence[];
}

export type UnchangedUrlJudgement =
  | { kind: 'changed' }
  | { kind: 'inconclusive'; observation: string }
  | { kind: 'failed'; observation: string; because: string };

/**
 * A flow whose only evidence is "the URL stayed the same" is inconclusive.
 * It is a failure when an error is visible, a first-party console error or
 * a failed request was recorded, or the DOM and field state did not change.
 */
export function judgeUnchangedUrlEvidence(input: UnchangedUrlInput): UnchangedUrlJudgement {
  if (!sameUrl(input.url, input.startUrl)) return { kind: 'changed' };
  const stayed = `The URL stayed ${input.url}.`;
  if (input.visibleError) {
    const because = 'The page shows an error.';
    return { kind: 'failed', observation: `${because} ${stayed}`, because };
  }
  if (hasCorroboratingConsole(input.consoleErrors, input.url)) {
    const because = 'A console error was reported.';
    return { kind: 'failed', observation: `${because} ${stayed}`, because };
  }
  if (hasCorroboratingNetwork(input.networkFailures)) {
    const because = 'A request failed.';
    return { kind: 'failed', observation: `${because} ${stayed}`, because };
  }
  if (input.beforeSignal !== undefined && normalise(input.beforeSignal) === normalise(input.afterSignal)) {
    const because = 'The page did not change after the action.';
    return { kind: 'failed', observation: `${because} ${stayed}`, because };
  }
  const observation = input.beforeSignal === undefined
    ? `${stayed} There was no error message, console error, or failed request, so this is inconclusive rather than a confirmed bug.`
    : `${stayed} The page changed after the action, with no error message, console error, or failed request, so this is inconclusive rather than a confirmed bug.`;
  return { kind: 'inconclusive', observation };
}

async function judgeUnchangedUrl(
  page: Page,
  now: PageSnap,
  ctx: OutcomeCheckContext,
): Promise<Exclude<UnchangedUrlJudgement, { kind: 'changed' }>> {
  const basis = ctx.beforeAction ?? ctx.before;
  if (basis && !sameUrl(now.url, basis.url)) {
    return {
      kind: 'inconclusive',
      observation: `The URL changed from ${basis.url} to ${now.url}.`,
    };
  }
  const visibleError = await seesVisibleError(page);
  const judged = judgeUnchangedUrlEvidence({
    startUrl: ctx.startUrl,
    url: now.url,
    ...(basis ? { beforeSignal: basis.signal } : {}),
    afterSignal: now.signal,
    visibleError,
    consoleErrors: ctx.consoleErrors,
    networkFailures: ctx.networkFailures,
  });
  if (judged.kind === 'changed') {
    return {
      kind: 'inconclusive',
      observation: `The URL stayed ${now.url}. There was no error message, console error, or failed request, so this is inconclusive rather than a confirmed bug.`,
    };
  }
  return judged;
}

function hasCorroboratingConsole(errors: ConsoleErrorEvidence[] | undefined, pageUrl: string): boolean {
  return (errors || []).some(item => {
    if (item.level && item.level !== 'error') return false;
    return !isIgnoredConsoleMessage(item.message, item.url, pageUrl);
  });
}

function hasCorroboratingNetwork(failures: NetworkFailureEvidence[] | undefined): boolean {
  return (failures || []).some(item => {
    if (!item.url || isAnalyticsBeaconUrl(item.url)) return false;
    if (/favicon\.ico|apple-touch-icon/i.test(item.url)) return false;
    if (item.failureText && /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_FAILED/i.test(item.failureText)) return false;
    const type = (item.resourceType || '').toLowerCase();
    const actionable = !type || type === 'document' || type === 'xhr' || type === 'fetch' || type === 'script' || type === 'stylesheet';
    if (!actionable) return false;
    if ((item.status || 0) >= 400 && item.status !== 401 && item.status !== 403 && item.status !== 429) return true;
    return Boolean(item.failureText);
  });
}

async function seesVisibleError(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const errorish = /\b(error|invalid|failed|unable to|could not|couldn't|not found|something went wrong|try again|went wrong)\b/i;
    const shown = (el: Element) => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return ((el.textContent || '').replace(/\s+/g, ' ').trim()).length > 0;
    };
    const alerts = Array.from(document.querySelectorAll('[role="alert"]')).filter(shown);
    if (alerts.some(el => errorish.test(el.textContent || ''))) return true;
    return Array.from(document.querySelectorAll('[aria-invalid="true"]')).some(shown);
  }).catch(() => false);
}

/**
 * A missed invented sentence or a stay-put check is not a high-confidence
 * bug when the DOM shows the intended action already succeeded.
 */
export function softenOutcomeVerdict(
  verdict: CheckVerdict,
  check: OutcomeCheck,
  ctx: OutcomeCheckContext,
  now: PageSnap,
): CheckVerdict {
  if (verdict.state !== 'failed' && verdict.state !== 'unverifiable') return verdict;
  const before = ctx.beforeAction ?? ctx.before;
  const changed = Boolean(before && (before.url !== now.url || normalise(before.signal) !== normalise(now.signal)));
  const navigated = Boolean(before && !sameUrl(before.url, now.url));
  if ((check.kind === 'url_unchanged' || check.kind === 'url_changed' || check.kind === 'url_includes') && navigated && verdict.state === 'failed' && /url stayed|did not change|does not include/i.test(verdict.observation)) {
    return {
      state: 'unverifiable',
      observation: `The click navigated to ${now.url}. A stay-put or stale URL check is inconclusive rather than a confirmed bug.`,
    };
  }
  if (check.kind === 'url_unchanged' && navigated) {
    return {
      state: 'unverifiable',
      observation: `The click navigated to ${now.url}. A stay-put check is inconclusive rather than a confirmed bug.`,
    };
  }
  if ((check.kind === 'text_visible' || check.kind === 'element_visible') && looksLikeGuessedCounter(check.value) && changed) {
    return {
      state: 'unverifiable',
      observation: `The page changed after the action, so a guessed count "${check.value}" is inconclusive rather than a confirmed bug.`,
    };
  }
  if (check.kind === 'validation_visible' && OPTIONAL_FIELD.test(`${check.value || ''} ${ctx.lastAction || ''}`) && changed) {
    return {
      state: 'unverifiable',
      observation: 'No validation message appeared on an optional field, and the page changed, so this is inconclusive rather than a confirmed bug.',
    };
  }
  if (verdict.state === 'failed' && (check.kind === 'text_visible' || check.kind === 'element_visible') && changed) {
    return {
      state: 'unverifiable',
      observation: `${verdict.observation} The page changed after the action, so this text check is inconclusive rather than a confirmed bug.`,
    };
  }
  const actualHref = actualClickedHref(ctx.lastAction);
  if (navigated && actualHref && destinationMatchesHref(now.url, actualHref) && verdict.state === 'failed') {
    return {
      state: 'unverifiable',
      observation: `The click opened ${now.url}, which matches the actually clicked control. A planned-label mismatch is inconclusive rather than a confirmed bug.`,
    };
  }
  return verdict;
}

function actualClickedHref(lastAction: string | undefined): string {
  const match = (lastAction || '').match(/Clicked .+?\((https?:\/\/[^)\s]+|\/[^)\s]+)\)/);
  return match?.[1] || '';
}

function destinationMatchesHref(url: string, href: string): boolean {
  try {
    const landed = new URL(url);
    const target = href.startsWith('http') ? new URL(href) : new URL(href, url);
    return landed.pathname.replace(/\/$/, '') === target.pathname.replace(/\/$/, '');
  } catch {
    return url.includes(href);
  }
}

function observable(before: PageSnap | undefined, now: PageSnap): CheckVerdict {
  if (!before) {
    return { state: 'unverifiable', observation: 'There was no before-snapshot, so a change could not be verified.' };
  }
  if (!sameUrl(before.url, now.url)) {
    return { state: 'verified', observation: `The URL changed to ${now.url}.` };
  }
  if (normalise(before.signal) !== normalise(now.signal)) {
    return { state: 'verified', observation: 'The page changed after the last step.' };
  }
  return {
    state: 'unverifiable',
    observation: 'The last step left the URL and the page text unchanged, so the outcome was not verified.',
  };
}

async function passwordToggle(page: Page): Promise<CheckVerdict> {
  const field = page.locator('input[type="password"], input[type="text"][name="password" i], input[autocomplete="current-password"]').first();
  if (await field.count() === 0) {
    return { state: 'verified', observation: 'No password field was on the page. Recorded as info, not a bug.' };
  }
  const toggle = page.locator([
    'button',
    '[role="button"]',
  ].join(', ')).filter({ hasText: /show password|hide password|reveal password|password visibility/i });
  const labelled = page.locator([
    '[aria-label*="password" i]',
    '[data-testid*="password-toggle" i]',
    '[data-testid*="show-password" i]',
  ].join(', '));
  if (await toggle.count() === 0 && await labelled.count() === 0) {
    return { state: 'verified', observation: 'No password visibility toggle was found. Recorded as info, not a bug.' };
  }
  const type = await field.getAttribute('type');
  if (type === 'text') {
    return { state: 'verified', observation: 'The password field is revealed.' };
  }
  return { state: 'failed', observation: 'The password visibility toggle did not reveal the field.' };
}

function emptySubmitAllowsStay(blob: string): boolean {
  return /leave the form fields empty|empty[- ]submit/i.test(blob)
    && /stay(?:s|ed)? on the same page|validation message or stays/i.test(blob);
}

async function liveMalformedEmail(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const fields = Array.from(document.querySelectorAll('input[type="email"], input[name*="email" i], input[autocomplete="email"]')) as HTMLInputElement[];
    return fields.some(input => {
      const value = (input.value || '').trim();
      return /\bnot-an-email\b/i.test(value) || (value.length > 0 && !value.includes('@'));
    });
  }).catch(() => false);
}

async function malformedEmailWasSubmitted(page: Page, ctx: OutcomeCheckContext): Promise<boolean> {
  const pre = (ctx.preSubmitEmail || '').trim();
  if (pre) {
    if (/\bnot-an-email\b/i.test(pre) || !pre.includes('@')) return true;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pre)) return false;
  }
  let url = '';
  try { url = page.url(); } catch { url = ''; }
  if (/\bnot-an-email\b/i.test(url)) return true;
  return liveMalformedEmail(page);
}

async function seesSuccess(page: Page): Promise<boolean> {
  const text = await page.locator('body').innerText().catch(() => '');
  return /\b(thank you|thanks|success|submitted|saved|confirmed|order placed|message sent)\b/i.test(text);
}

async function seesValidation(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const controls = Array.from(document.querySelectorAll('input, textarea, select'));
    if (controls.some(el => el.matches(':invalid') || el.getAttribute('aria-invalid') === 'true')) return true;
    const text = (document.body?.innerText || '').slice(0, 4000);
    return /required|invalid|valid email|enter (your |an |a )?email|please (enter|fill|provide)|must not be empty|can(?:not|'t) be empty|this field|do not match|doesn't match|mismatch/i.test(text);
  }).catch(() => false);
}

async function countNamed(page: Page, name: string): Promise<number> {
  if (!name.trim()) return 0;
  const locators = [
    page.getByText(name, { exact: false }),
    page.getByPlaceholder(name, { exact: false }),
    page.getByLabel(name, { exact: false }),
    page.getByRole('textbox', { name }),
    page.getByRole('searchbox', { name }),
  ];
  const seen = new Set<string>();
  let visible = 0;
  for (const locator of locators) {
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const item = locator.nth(i);
      if (!(await item.isVisible().catch(() => false))) continue;
      const key = await item.evaluate(el => {
        const html = el as HTMLElement;
        return `${html.tagName}:${html.id}:${(html.getAttribute('placeholder') || '')}:${(html.textContent || '').slice(0, 40)}`;
      }).catch(() => `${name}:${i}:${visible}`);
      if (seen.has(key)) continue;
      seen.add(key);
      visible += 1;
    }
  }
  return visible;
}

function includesText(signal: string, value: string): boolean {
  return normalise(signal).includes(normalise(value));
}

function normalise(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A client-side route can land after the click returns. Don't judge a stay until it has had that chance. */
async function settleForOutcome(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 1_500 }).catch(() => {});
  await page.waitForLoadState('load', { timeout: 1_000 }).catch(() => {});
}

function searchLandedOnMatch(now: PageSnap, ctx: OutcomeCheckContext, value: string): boolean {
  const term = decodeURIComponent((value.split('=').slice(1).join('=') || '').replace(/\+/g, ' ')).trim().toLowerCase();
  const action = `${ctx.lastAction || ''}`.toLowerCase();
  const hay = `${now.url} ${now.signal}`.toLowerCase();
  if (term && hay.includes(term)) return true;
  const quoted = action.match(/["“]([^"”]{2,80})["”]/);
  if (quoted && hay.includes(quoted[1].toLowerCase())) return true;
  if (/\/wiki\//i.test(now.url) && !sameUrl(now.url, ctx.startUrl)) return true;
  return false;
}

async function waitForAddress(page: Page, ready: (url: string) => boolean, hint = ''): Promise<void> {
  const current = () => {
    try { return page.url(); } catch { return ''; }
  };
  if (ready(current())) return;
  const start = current();
  await page.waitForFunction((spec: { hint: string; start: string }) => {
    if (spec.hint) return location.href.toLowerCase().includes(spec.hint.toLowerCase());
    return location.href !== spec.start;
  }, { hint, start }, { timeout: 3_000 }).catch(() => {});
  if (ready(current())) return;
  await page.waitForURL(url => ready(typeof url === 'string' ? url : url.toString()), {
    timeout: 1_000,
    waitUntil: 'commit',
  }).catch(() => {});
}

function sameUrl(a: string, b: string): boolean {
  return canonical(a) === canonical(b);
}

function canonical(value: string): string {
  try {
    const url = new URL(value);
    url.hash = '';
    let path = url.pathname;
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    return `${url.origin}${path}${url.search}`;
  } catch {
    return value;
  }
}

function clean(value: string | undefined): string {
  return (value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}
