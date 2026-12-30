/**
 * Lightweight before/after state judge.
 *
 * Deterministic rules run first. An optional LLM pass may add only
 * high-confidence, user-visible bugs with concrete evidence. Working
 * validation errors, speculative missing features, and guessed item counts
 * are dropped. Findings that duplicate a deterministic oracle are dropped.
 */

import { z } from 'zod';
import type { LLM } from '../llm/index.js';
import type { CompactPageState } from '../explorer/observe.js';
import { visibleTextDiff } from '../explorer/observe.js';
import { applicationContextBlock } from '../context.js';
import { isBackgroundPrefetchOrTelemetry, isThirdPartyClientNoise } from '../checks/party.js';
import { renderedNaNHit } from './nan.js';

export interface StateJudgeInput {
  before: CompactPageState;
  after: CompactPageState;
  actions: string[];
  deterministicErrors?: string[];
  /** Optional application charter. Additive. Never a substitute for observed evidence. */
  context?: string;
}

export interface StateJudgeFinding {
  title: string;
  observed: string;
  expected: string;
  severity: 'critical' | 'major' | 'minor';
  evidence: string;
  category: string;
}

const VALIDATION = /\b(not valid|invalid|incorrect|required|cannot|can't|failed|error|expired|not found|must be|please enter|please fill|fill out this field|try again|unable to|rejected|denied|malformed|valid email|enter a valid)\b/i;
const EMPTY_LIST = /\b(no results|no items|nothing found|0 results|0\s+\w+\s+for|empty|your cart is empty|no matches|did not match)\b/i;
const CART_COUNT = /\b(?:cart|bag|basket)\s*\(?\s*(\d+)\s*\)?/i;
const SUCCESS = /\b(thank you|thanks|success|submitted|confirmed|order placed|booking confirmed|message sent)\b/i;
const PERSIST_TOKEN = /monkeytester persistence probe/i;
const ZERO_STAY = /\b(0\s*nights?|\$0(?:\.00)?|total\s*\$?0(?:\.00)?)\b/i;

const JudgeSchema = z.object({
  bugs: z.array(z.object({
    title: z.string(),
    observed: z.string(),
    expected: z.string(),
    severity: z.enum(['critical', 'major', 'minor']).optional(),
    evidence: z.string(),
    category: z.string().optional(),
    confidence: z.enum(['high', 'medium', 'low']).optional(),
  })).optional(),
}).passthrough();

export function deterministicStateFindings(input: StateJudgeInput): StateJudgeFinding[] {
  const findings: StateJudgeFinding[] = [];
  const actions = input.actions.join('\n').toLowerCase();
  const afterText = `${input.after.visibleText}\n${input.after.alerts.join('\n')}`;
  const beforeText = `${input.before.visibleText}\n${input.before.alerts.join('\n')}`;

  const nanToken = renderedNaNHit(afterText) || numericInfinityHit(afterText, input.after)?.[0];
  if (nanToken) {
    findings.push({
      title: 'Visible total or quantity is not a number',
      observed: `After the actions, the page showed ${nanToken}.`,
      expected: 'Totals and quantities stay numeric.',
      severity: 'critical',
      evidence: nanToken,
      category: 'numeric-corruption',
    });
  }

  const negative = afterText.match(/\b(?:qty|quantity)\s*[:\-]?\s*(-\d+)\b/i);
  if (negative) {
    findings.push({
      title: 'Quantity became negative',
      observed: `The page showed ${negative[0]}.`,
      expected: 'Quantity stays at 0 or above.',
      severity: 'critical',
      evidence: negative[0],
      category: 'numeric-corruption',
    });
  }

  const beforeLog = (input.before.messageLog || '').trim();
  const afterLog = (input.after.messageLog || '').trim();
  if (/\breload\b/.test(actions) && cartStateLost(input.before, input.after) && !VALIDATION.test(afterText)) {
    findings.push({
      title: 'Cart contents lost after reload',
      observed: 'The cart count that was visible before reload was gone afterwards.',
      expected: 'Reload keeps the cart count, or the page explains why it was cleared.',
      severity: 'major',
      evidence: 'cart-reload-persistence',
      category: 'interaction',
    });
  } else if (/\breload\b/.test(actions) && createdStateLostAfterReload(input.before, input.after, input.actions) && !VALIDATION.test(afterText)) {
    findings.push({
      title: 'Created state disappeared after reload',
      observed: 'A value created on the page was gone after reload, with no error message.',
      expected: 'Reload keeps saved user state, or the page explains why it was cleared.',
      severity: 'major',
      evidence: 'reload-persistence',
      category: 'interaction',
    });
  } else if (performedReloadOrBack(actions) && pageHasChat(input.before) && beforeLog.length >= 8 && !afterLog.includes(beforeLog.slice(0, 24)) && !VALIDATION.test(afterText)) {
    findings.push({
      title: 'Chat messages disappeared after reload',
      observed: 'Messages that were visible in the chat log before reload were gone afterwards.',
      expected: 'Reload keeps saved chat messages, especially when a Saved indicator was shown.',
      severity: 'major',
      evidence: beforeLog.slice(0, 80),
      category: 'interaction',
    });
  }

  if (currentStepIsClear(input) && listHadItems(input.before) && restoredListBroken(input.before, input.after)) {
    findings.push({
      title: 'Clear left the list empty',
      observed: 'After Clear/Reset, the page showed an empty or broken list even though items were visible before the search or filter.',
      expected: 'Clear restores the previous results.',
      severity: 'major',
      evidence: 'clear-round-trip',
      category: 'filter-clear',
    });
  }

  if (staleSearchAfterClear(input)) {
    findings.push({
      title: 'Cleared search returned stale results',
      observed: 'Cleared search returned stale results matching the previous search query.',
      expected: 'Clearing the search box restores the unfiltered list.',
      severity: 'major',
      evidence: 'stale-search-clear',
      category: 'filter-clear',
    });
  }

  if (deadControl(input)) {
    findings.push({
      title: 'Primary step control did nothing',
      observed: 'A filled Continue, Next, Submit, or Apply click left the URL, visible text, field values, alerts, and network unchanged, with no validation message.',
      expected: 'A primary step control advances, validates, or otherwise changes the page.',
      severity: 'major',
      evidence: 'dead-control',
      category: 'dead-control',
    });
  }

  if (/\b(qa created item)\b/.test(actions) && !createFillSkipped(input) && createdItemMissing(input, afterText)) {
    findings.push({
      title: 'Created item did not appear',
      observed: 'After creating an item, the new value was not visible and no validation message explained the failure.',
      expected: 'A successful create shows the new item, or the page reports a clear error.',
      severity: 'major',
      evidence: 'QA created item',
      category: 'crud',
    });
  }

  if (/(?:\bgo back\b|\bback to the previous\b|click\s+"(?:back|previous|prev)"|click the visible back button|return to the wizard step)/.test(actions)) {
    // A fresh tab whose first URL is an in-place wizard naturally lands on
    // about:blank after history.back() when the step never called pushState.
    // That is not an app bug.
    if (/about:blank/i.test(input.after.url)) {
      // ignore
    } else if (/chrome-error/i.test(input.after.url) || /\b(uncaught|something went wrong|application error)\b/i.test(afterText)) {
      findings.push({
        title: 'Back broke the multi-step page',
        observed: `After Back, the page landed on ${input.after.url} with a broken or error state.`,
        expected: 'Back returns to the prior step without crashing.',
        severity: 'major',
        evidence: input.after.url,
        category: 'navigation',
      });
    } else if (currentStepIsBack(input.actions) && wizardFormContext(input.before, input.after)) {
      const wiped = wipedWizardLabels(input.before, input.after, input.actions);
      if (wiped.length > 0) {
        findings.push({
          title: 'Back wiped previously entered wizard data',
          observed: `After returning to the same wizard step, these fields were wiped: ${wiped.join(', ')}.`,
          expected: 'Back keeps the prior step and the values already entered.',
          severity: 'major',
          evidence: wiped.join(', ') || 'wizard-back-state',
          category: 'interaction',
        });
      }
    }
  }

  if (/\bnot-an-email\b/.test(actions) && malformedEmailAccepted(input, afterText)) {
    findings.push({
      title: 'Malformed email was accepted',
      observed: 'A malformed email was submitted and the form succeeded without a validation message.',
      expected: 'Invalid email format is rejected with a visible validation error.',
      severity: 'major',
      evidence: 'not-an-email',
      category: 'validation',
    });
  }

  if (/\b(start date|end date|check-in|check-out|2026-06-10)\b/.test(actions) && equalDateAccepted(input, afterText)) {
    findings.push({
      title: 'Equal date range was accepted',
      observed: 'A start and end date that are the same were accepted, producing a zero-length or broken total.',
      expected: 'Equal or inverted dates are rejected, or the total stays a positive numeric amount.',
      severity: 'major',
      evidence: 'equal-date-range',
      category: 'validation',
    });
  }

  if (/\b(remove|empty-state|place order|checkout|confirm)\b/.test(actions) && emptyOrderAccepted(input, afterText)) {
    findings.push({
      title: 'Empty cart or list action succeeded',
      observed: 'After removing items, the primary action succeeded on an empty state.',
      expected: 'An empty cart or list is rejected with a clear message, not accepted as success.',
      severity: 'major',
      evidence: 'empty-state-success',
      category: 'empty-state',
    });
  }

  const discount = discountWentWrong(input.before, input.after, actions);
  if (discount) findings.push(discount);

  const http = (input.after.networkErrors || []).find(item => {
    if (!/\b(5\d\d|403|401)\b/.test(item)) return false;
    const url = item.match(/https?:\/\/\S+/)?.[0] || '';
    const status = Number((item.match(/\b(401|403|5\d\d)\b/) || [])[1]);
    const pageUrl = input.after.url || input.before.url;
    if (url && isThirdPartyClientNoise(url, pageUrl, status)) return false;
    if (url && (status === 401 || status === 403) && isBackgroundPrefetchOrTelemetry(url, pageUrl)) return false;
    if (status === 403 && /read-only guard|mutating-method|request_blocked/i.test(`${item}\n${afterText}`)) return false;
    return /\b(5\d\d|403)\b/.test(item);
  });
  if (http && /\b(click|submit|fill|happy)\b/.test(actions) && !VALIDATION.test(afterText)) {
    findings.push({
      title: 'Happy-path action failed with an HTTP error',
      observed: http,
      expected: 'A happy-path action completes without 403 or 5xx.',
      severity: 'critical',
      evidence: http,
      category: 'http',
    });
  }

  return dedupeFindings(findings, input.deterministicErrors);
}

export function filterJudgeFindings(
  findings: StateJudgeFinding[],
  input: StateJudgeInput,
): StateJudgeFinding[] {
  const afterText = `${input.after.visibleText}\n${input.after.alerts.join('\n')}`;
  return dedupeFindings(findings.filter(finding => {
    const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}`;
    if (VALIDATION.test(afterText) && /\b(invalid|promo|coupon|email|required|validation)\b/i.test(blob)
      && !/\b(silently|accepted|no (?:error|validation|message))\b/i.test(blob)) {
      return false;
    }
    if (/\b(missing feature|should have|would be nice|could add|not implemented)\b/i.test(blob)) return false;
    if (/about:blank/i.test(`${blob}\n${input.after.url}`)) return false;
    if (/\bexactly \d+ items?\b/i.test(blob) && !/\b(NaN|Infinity|negative|total)\b/i.test(blob)) return false;
    if (!finding.evidence.trim() || !finding.observed.trim()) return false;
    if (/\b(401|403)\b/.test(blob) && /youtube|vimeo|google-analytics|googletagmanager|cdn-cgi\/rum|plausible|segment|mixpanel|doubleclick|recaptcha|_rsc=|prefetch/i.test(blob)) {
      return false;
    }
    if (/\b(contact_submit_blocked|request_blocked|inconclusive)\b/i.test(`${blob}\n${(input.deterministicErrors || []).join('\n')}`)) {
      return false;
    }
    if (hallucinatedPersistenceClaim(finding, input)) return false;
    if (searchRelevanceFromTitleOnly(finding, input)) return false;
    if (staleNoResultsClaim(finding, input)) return false;
    if (blamesSkippedStep(finding, input)) return false;
    if (clickLandedOnActualTarget(finding, input)) return false;
    if (navigationClaimContradictedByUrl(finding, input)) return false;
    if (informationalDemoDisclaimer(finding, input)) return false;
    if (uiErrorFromReadOnlyGuard(finding, input)) return false;
    if (backStaleContentHallucination(finding, input)) return false;
    if (fillOnlySearchHallucination(finding, input)) return false;
    if (clickWrongContentHallucination(finding, input)) return false;
    return true;
  }), input.deterministicErrors);
}

export async function judgeStateDelta(llm: LLM | undefined, input: StateJudgeInput): Promise<StateJudgeFinding[]> {
  const deterministic = deterministicStateFindings(input);
  if (!llm) return deterministic;
  try {
    const diff = visibleTextDiff(input.before, input.after);
    const result = await llm.generateJSON({
      label: 'outcome.stateJudge',
      system: `You are a strict QA judge. Report ONLY high-confidence, user-visible bugs with concrete evidence from the before/after state.
Never report a working validation error (for example rejecting an invalid promo code with a clear error message).
Never report speculative missing features.
Never guess exact item counts unless they contradict observed math or state.
Never claim chat, cart, or form persistence disappeared unless the last action was a reload or Back and that feature was actually present before it.
Never report irrelevant search results just because a card title lacks the query substring. Check visible category, tags, description, and metadata, or open a result. Stylized product names whose category or description matches the query are not bugs. Flag search relevance only when results clearly contradict the query (wrong category, error, or garbage).
Never file informational footer copy or explicit demo/sandbox mode disclaimers (for example "Demo shop", "Bug mode", environment notices) as a bug when there is no crash, broken UI, or functional failure.
Trust the recorded after URL. If the URL changed and matches the clicked link href, do not claim the page stayed put or failed to navigate.
If a UI error followed a read-only guard 403 on a mutating request, that outcome is inconclusive, not a site bug.
If nothing is clearly broken, return {"bugs":[]}.${input.context?.trim() ? `\n${applicationContextBlock(input.context)}\nA charter-stated business invariant may explain why an observed DOM, network, or UI state is a defect. Never report a bug from the charter alone.` : ''}`,
      prompt: `Actions:\n${input.actions.join('\n') || '(none)'}

Before:
${JSON.stringify(summarise(input.before))}

After:
${JSON.stringify(summarise(input.after))}

Visible text added: ${diff.added || '(none)'}
Visible text removed: ${diff.removed || '(none)'}
Deterministic errors already recorded: ${(input.deterministicErrors || []).join(' | ') || '(none)'}

Reply with JSON:
{"bugs":[{"title":"...","observed":"...","expected":"...","severity":"critical|major|minor","evidence":"...","category":"...","confidence":"high"}]}`,
      schema: JudgeSchema,
    });
    const model = (result.bugs || [])
      .filter(bug => (bug.confidence || 'high') === 'high')
      .map(bug => ({
        title: bug.title.slice(0, 120),
        observed: bug.observed.slice(0, 400),
        expected: bug.expected.slice(0, 240),
        severity: bug.severity || 'major',
        evidence: bug.evidence.slice(0, 240),
        category: bug.category || 'state-judge',
      }));
    return filterJudgeFindings([...deterministic, ...model], input);
  } catch {
    return deterministic;
  }
}

export function findingsDuplicateOracle(finding: StateJudgeFinding, deterministicErrors: string[] | undefined): boolean {
  const errors = (deterministicErrors || []).join('\n').toLowerCase();
  if (!errors) return false;
  if (finding.category === 'numeric-corruption' && /nan|infinity|numeric-corruption|quantity/.test(errors)) return true;
  if (finding.category === 'http' && /http-5|http-4|5\d\d/.test(errors)) return true;
  return errors.includes(finding.evidence.toLowerCase()) || errors.includes(finding.category);
}

function dedupeFindings(findings: StateJudgeFinding[], deterministicErrors: string[] | undefined): StateJudgeFinding[] {
  const out: StateJudgeFinding[] = [];
  const seen = new Set<string>();
  for (const finding of findings) {
    if (findingsDuplicateOracle(finding, deterministicErrors)) continue;
    const key = `${finding.category}|${finding.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(finding);
  }
  return out;
}

function listHadItems(state: CompactPageState): boolean {
  if (EMPTY_LIST.test(state.visibleText)) return false;
  if (state.counts.some(item => /[1-9]/.test(item))) return true;
  return state.visibleText.split(/\s+/).length > 12;
}

function discountWentWrong(before: CompactPageState, after: CompactPageState, actions: string): StateJudgeFinding | undefined {
  if (!/\b(promo|coupon|code|discount)\b/.test(actions)) return undefined;
  const afterText = `${after.visibleText}\n${after.alerts.join('\n')}`;
  if (VALIDATION.test(afterText)) return undefined;
  const beforeTotal = labeledTotal(before);
  const afterTotal = labeledTotal(after);
  if (afterTotal !== undefined && (!Number.isFinite(afterTotal) || afterTotal < 0)) {
    return {
      title: 'Discount produced a broken total',
      observed: `After applying a code, the labeled total was ${afterTotal}.`,
      expected: 'A discount lowers the total or is rejected with a clear error.',
      severity: 'critical',
      evidence: String(afterTotal),
      category: 'math',
    };
  }
  if (beforeTotal === undefined || afterTotal === undefined) return undefined;
  if (afterTotal > beforeTotal + 0.001) {
    return {
      title: 'Discount increased the total',
      observed: `The labeled total went from ${beforeTotal} to ${afterTotal} after applying a code.`,
      expected: 'A discount lowers the total or is rejected with a clear error.',
      severity: 'critical',
      evidence: `${beforeTotal}->${afterTotal}`,
      category: 'math',
    };
  }
  return undefined;
}

/** Prefer a labeled final Total, then the last money amount in the summary. */
export function labeledTotal(state: CompactPageState): number | undefined {
  const blob = `${state.totals.join(' ')} ${state.visibleText}`;
  const labeled = [...blob.matchAll(/\b(?:grand\s+)?total\b[^0-9$€£-]{0,16}([$€£]?\s*-?\d+(?:[.,]\d{1,2})?|NaN|Infinity)/gi)];
  if (labeled.length > 0) return parseMoney(labeled[labeled.length - 1][1]);
  const amounts = [...blob.matchAll(/[$€£]\s*(-?\d+(?:[.,]\d{1,2})?)/g)];
  if (amounts.length > 0) return parseMoney(amounts[amounts.length - 1][1]);
  return undefined;
}

function parseMoney(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  if (/nan/i.test(raw)) return Number.NaN;
  if (/infinity/i.test(raw)) return Number.POSITIVE_INFINITY;
  const value = Number(raw.replace(/[$€£,\s]/g, ''));
  return Number.isFinite(value) ? value : undefined;
}

function restoredListBroken(before: CompactPageState, after: CompactPageState): boolean {
  const afterText = `${after.visibleText}\n${after.alerts.join('\n')}`;
  if (EMPTY_LIST.test(afterText) && !EMPTY_LIST.test(before.visibleText)) return true;
  const beforeCount = before.itemCount ?? countFromState(before);
  const afterCount = after.itemCount ?? countFromState(after);
  if (beforeCount !== undefined && afterCount !== undefined && beforeCount > 0 && afterCount === 0) return true;
  return false;
}

function countFromState(state: CompactPageState): number | undefined {
  for (const item of state.counts) {
    const match = item.match(/(-?\d+)/);
    if (match) return Number(match[1]);
  }
  return undefined;
}

function currentStepIsClear(input: StateJudgeInput): boolean {
  const current = currentStepText(input.actions);
  if (/\b(clear|reset)\b/.test(current)) return true;
  const search = input.after.inputs.find(item =>
    (item.type || '') === 'search' || /\b(search|query|filter|q)\b/i.test(`${item.label || ''} ${item.name || ''}`),
  );
  const empty = !(search?.value || '').trim();
  return empty && /\b(fill|press enter)\b/.test(current) && !/\bwith\s+["“][^"”]+["”]/.test(current);
}

function currentStepIsBack(actions: string[]): boolean {
  const current = currentStepText(actions);
  return /(?:\bgo back\b|\bback to the previous\b|click\s+"(?:back|previous|prev)"|click the visible back button|return to the wizard step|went back)/.test(current);
}

function currentStepText(actions: string[]): string {
  for (let i = actions.length - 1; i >= 0; i--) {
    const line = (actions[i] || '').toLowerCase();
    if (/\b(click|fill|press|go back|reload|goto|open|return to the wizard)\b/.test(line)) return line;
  }
  return lastActionLine(actions);
}

function wizardFormContext(before: CompactPageState, after: CompactPageState): boolean {
  const inputs = [...before.inputs, ...after.inputs];
  const searchOnly = inputs.length > 0 && inputs.every(item => isSearchField(item));
  if (searchOnly || before.inputs.filter(item => !isSearchField(item)).length < 2) return false;
  const blob = `${before.visibleText} ${after.visibleText} ${before.headings.join(' ')} ${after.headings.join(' ')} ${before.controls.map(item => item.label).join(' ')}`;
  return /\b(wizard|step\s*\d|multi-?step|checkout|continue|next step)\b/i.test(blob)
    || before.inputs.filter(item => !isSearchField(item)).length >= 2;
}

function isSearchField(item: { type?: string; label?: string; name?: string }): boolean {
  return (item.type || '') === 'search' || /\b(search|query|^q$)\b/i.test(`${item.label || ''} ${item.name || ''}`);
}

function currentStepClearedField(actions: string[], label: string): boolean {
  const current = currentStepText(actions);
  if (!/\b(fill|clear|empty)\b/.test(current)) return false;
  if (!/(?:with\s+""|with\s+''|cleared|empty)/.test(current) && !/\bwith\s+$/.test(current)) return false;
  if (!label) return /fill/.test(current);
  return current.includes(label.toLowerCase()) || /fill/.test(current);
}

function wipedWizardLabels(before: CompactPageState, after: CompactPageState, actions: string[] = []): string[] {
  const wiped: string[] = [];
  for (const input of before.inputs) {
    const value = (input.value || '').trim();
    if (value.length < 3) continue;
    const label = (input.label || input.name || '').trim();
    if (currentStepClearedField(actions, label)) continue;
    const match = after.inputs.find(item => (item.label || item.name || '').trim().toLowerCase() === label.toLowerCase());
    if (match) {
      if ((match.value || '').trim() !== value) wiped.push(label || value);
      continue;
    }
    const afterBlob = `${after.visibleText} ${after.inputs.map(item => item.value || '').join(' ')}`;
    if (!afterBlob.includes(value)) wiped.push(label || value);
  }
  return wiped;
}

export function isExplicitEmptySearchResult(text: string, url = ''): boolean {
  if (EMPTY_LIST.test(text)) return true;
  if (/\b0\s+(?:results?|tees?|items?|products?|matches)\b/i.test(text)) return true;
  let decoded = url;
  try { decoded = decodeURIComponent(url); } catch { /* keep */ }
  if (/special:search/i.test(decoded) && /(?:\?|&)search=(?:&|$)/i.test(decoded)) return true;
  if (/\/search\b/i.test(url) && /[?&]q=$/i.test(url)) return true;
  return false;
}

export function cartCountFromText(text: string): number | undefined {
  const match = text.match(CART_COUNT);
  if (!match) return undefined;
  return Number(match[1]);
}

function cartStateLost(before: CompactPageState, after: CompactPageState): boolean {
  const beforeCount = cartCountFromText(`${before.visibleText} ${before.counts.join(' ')}`);
  if (beforeCount === undefined || beforeCount < 1) return false;
  const afterBlob = `${after.visibleText} ${after.counts.join(' ')}`;
  const afterCount = cartCountFromText(afterBlob);
  if (afterCount !== undefined && afterCount >= 1) return false;
  if (CART_COUNT.test(afterBlob) && /[1-9]/.test(afterBlob.match(CART_COUNT)?.[1] || '')) return false;
  return afterCount === 0 || afterCount === undefined;
}

function numericInfinityHit(text: string, state: CompactPageState): RegExpMatchArray | null {
  const labeled = text.match(/(?:[$€£₹]\s*-?Infinity\b|\b(?:total|subtotal|price|qty|quantity|cart|discount|count|amount)\b\s*[:\-]?\s*-?\$?Infinity\b|-?Infinity\s*%)/i);
  if (labeled) return labeled;
  const totals = (state.totals || []).join(' ');
  const fromTotals = totals.match(/-?Infinity\b/);
  if (fromTotals) return fromTotals;
  return null;
}

function lastActionLine(actions: string[]): string {
  return (actions[actions.length - 1] || '').toLowerCase();
}

function performedReloadOrBack(actions: string): boolean {
  return /\b(reload|go back|went back|back to the previous)\b/.test(actions);
}

function pageHasChat(state: CompactPageState): boolean {
  const blob = `${state.visibleText} ${state.headings.join(' ')} ${state.controls.map(item => item.label).join(' ')} ${state.inputs.map(item => `${item.label || ''} ${item.name || ''}`).join(' ')}`;
  return /\b(chat|assistant|conversation|type a message)\b/i.test(blob);
}

function hallucinatedPersistenceClaim(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}\n${finding.category}`;
  if (!/\b(reload|persist|disappeared|vanished|lost after)\b/i.test(blob)) return false;
  const actions = input.actions.join('\n').toLowerCase();
  if (!performedReloadOrBack(actions)) return true;
  if (/\bchat\b/i.test(blob) && !pageHasChat(input.before)) return true;
  if (/\bcart\b/i.test(blob) && cartCountFromText(`${input.before.visibleText} ${input.before.counts.join(' ')}`) === undefined) return true;
  return false;
}

function staleNoResultsClaim(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}`;
  if (!/\b(no results found|no results|0 results|nothing found)\b/i.test(blob)) return false;
  const live = `${input.after.visibleText}\n${input.after.alerts.join('\n')}\n${input.after.headings.join('\n')}`;
  if (/\b(no results found|no results|0 results|nothing found)\b/i.test(live)) return false;
  return /\b(search|query|locator|clear the query)\b/i.test(`${input.actions.join('\n')}\n${blob}`);
}

function searchRelevanceFromTitleOnly(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}`;
  if (!/\b(irrelevant|unrelated|does not match|not related|wrong (?:product|result)|search relevance)\b/i.test(blob)) return false;
  const actions = input.actions.join('\n');
  if (!/\b(search|query|fill the)\b/i.test(actions)) return false;
  const quoted = [...actions.matchAll(/["“]([^"”]{2,40})["”]/g)].map(match => match[1].trim()).filter(Boolean);
  const filled = actions.match(/\b(?:search(?:ed|ing)?|query|fill(?:ed)?)\b[^.\n]{0,40}\b([a-z0-9][\w-]{1,30})\b/i);
  const term = (quoted.find(item => !/^(search|submit|enter|free)$/i.test(item)) || filled?.[1] || '').toLowerCase();
  if (!term) return false;
  const hay = `${input.after.visibleText}\n${input.after.headings.join('\n')}\n${input.after.alerts.join('\n')}`.toLowerCase();
  if (hay.includes(term)) return true;
  return false;
}

function staleSearchAfterClear(input: StateJudgeInput): boolean {
  const actions = input.actions.join('\n').toLowerCase();
  const last = currentStepText(input.actions);
  if (!currentStepIsClear(input)) return false;
  if (!/\b(search|press enter|fill the)\b/.test(actions)) return false;
  // A later filter/category/tab click is a new filter, not a stale clear.
  if (/\bclick\b/.test(last) && !/\b(clear|reset)\b/.test(last)) return false;
  if (/\b(clear|reset)\b/.test(last) === false && !/\b(press enter|fill the)\b/.test(last) && /\bclick\b/.test(actions) && /\bclear\b/.test(actions)) {
    return false;
  }
  const afterText = `${input.after.visibleText}\n${input.after.alerts.join('\n')}`;
  if (isExplicitEmptySearchResult(afterText, input.after.url)) return false;
  if (/\b(fill|type)\b/.test(last) && !currentStepIsClear(input) && (input.after.inputs.some(item => (item.value || '').trim()))) return false;
  const search = input.after.inputs.find(item =>
    (item.type || '') === 'search' || /\b(search|query|filter|q)\b/i.test(`${item.label || ''} ${item.name || ''}`),
  );
  const query = (search?.value || '').trim();
  // A submitted query that correctly returns zero hits is not a stale clear.
  if (query) return false;
  if (!search) return false;
  if (/\bclear filters?\b/.test(actions) && !restoredListBroken(input.before, input.after) && listsMatch(input.before, input.after)) {
    return false;
  }
  // Empty-query submit that landed on a dedicated search page is valid.
  if (!query && /(?:special:search|\/search\b)/i.test(input.after.url) && !/\bclear\b/.test(actions)) {
    return false;
  }
  // Judge Clear from the state immediately after Clear, not a later filter.
  if (/\bclear\b/.test(actions) && !/\b(clear|reset|press enter|fill the)\b/.test(last)) return false;
  const beforeCount = input.before.itemCount ?? countFromState(input.before);
  const afterCount = input.after.itemCount ?? countFromState(input.after);
  if (beforeCount !== undefined && afterCount !== undefined && beforeCount > 0 && afterCount > 0 && afterCount < beforeCount) {
    return true;
  }
  if (listHadItems(input.before) && restoredListBroken(input.before, input.after)) return true;
  return false;
}

function listsMatch(before: CompactPageState, after: CompactPageState): boolean {
  const beforeCount = before.itemCount ?? countFromState(before);
  const afterCount = after.itemCount ?? countFromState(after);
  if (beforeCount !== undefined && afterCount !== undefined) return beforeCount === afterCount;
  return before.visibleText === after.visibleText;
}

function deadControl(input: StateJudgeInput): boolean {
  const actions = input.actions.join('\n');
  if (!/\bclick\s+"(?:continue|next|submit|apply)"/i.test(actions)) return false;
  const filled = input.before.inputs.some(item => (item.value || '').trim().length > 0);
  if (!filled) return false;
  const afterText = `${input.after.visibleText}\n${input.after.alerts.join('\n')}`;
  if (VALIDATION.test(afterText)) return false;
  if (input.before.url !== input.after.url) return false;
  if (input.before.visibleText !== input.after.visibleText) return false;
  if (input.before.alerts.join('\n') !== input.after.alerts.join('\n')) return false;
  const beforeValues = input.before.inputs.map(item => item.value || '').join('\n');
  const afterValues = input.after.inputs.map(item => item.value || '').join('\n');
  if (beforeValues !== afterValues) return false;
  if ((input.after.networkErrors || []).length !== (input.before.networkErrors || []).length) return false;
  return true;
}

function createFillSkipped(input: StateJudgeInput): boolean {
  const blob = `${input.actions.join('\n')}\n${(input.deterministicErrors || []).join('\n')}`.toLowerCase();
  return /\bfill\b/.test(blob) && /\b(skipped|unresolved|could not interpret|locator-unresolved)\b/.test(blob);
}

function createdItemMissing(input: StateJudgeInput, afterText: string): boolean {
  if (VALIDATION.test(afterText)) return false;
  if ((input.after.consoleErrors || []).some(item => /uncaught|pageerror/i.test(item))) return true;
  const values = input.after.inputs.map(item => item.value || '').join(' ');
  return !/qa created item/i.test(`${afterText}\n${input.after.messageLog || ''}\n${values}`);
}

function fillStepSkipped(input: StateJudgeInput): boolean {
  const blob = `${input.actions.join('\n')}\n${(input.deterministicErrors || []).join('\n')}`.toLowerCase();
  return /\bfill\b/.test(blob) && /\b(skipped|unresolved|could not interpret|locator-unresolved|did not change|still empty)\b/.test(blob);
}

function nativeConstraintBlocked(input: StateJudgeInput, afterText: string): boolean {
  if (VALIDATION.test(afterText)) return true;
  if (/please fill out this field|constraint validation|:invalid|validationMessage/i.test(afterText)) return true;
  if (input.after.alerts.some(item => VALIDATION.test(item) || /please fill out this field/i.test(item))) return true;
  return false;
}

function malformedEmailAccepted(input: StateJudgeInput, afterText: string): boolean {
  if (fillStepSkipped(input)) return false;
  if (nativeConstraintBlocked(input, afterText)) return false;
  if (VALIDATION.test(afterText)) return false;
  if (!liveMalformedEmailPresent(input)) return false;
  if (SUCCESS.test(afterText)) return true;
  return false;
}

function liveMalformedEmailPresent(input: StateJudgeInput): boolean {
  const values = [...input.before.inputs, ...input.after.inputs].map(item => (item.value || '').trim());
  if (values.some(value => /\bnot-an-email\b/i.test(value) || (value.length > 0 && !value.includes('@')))) return true;
  const url = `${input.before.url || ''}\n${input.after.url || ''}`;
  if (/\bnot-an-email\b/i.test(url) || /[?&]email=not-an-email\b/i.test(url)) return true;
  const blob = `${input.before.visibleText}\n${afterVisible(input)}\n${input.actions.join('\n')}\n${url}`;
  // If the live fields were rewritten to a valid sample, this probe never ran.
  if (values.some(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) && !/\bnot-an-email\b/i.test(url)) return false;
  return /\bnot-an-email\b/.test(blob);
}

function afterVisible(input: StateJudgeInput): string {
  return `${input.after.visibleText}\n${input.after.alerts.join('\n')}`;
}

function stateBlob(state: CompactPageState): string {
  const fields = state.inputs.map(item => item.value || '').join(' ');
  return `${state.visibleText}\n${state.alerts.join('\n')}\n${fields}`;
}

function isSearchOrFilterInput(input: { type?: string; label?: string; name?: string }): boolean {
  if ((input.type || '').toLowerCase() === 'search') return true;
  return /\b(search|filter|query|find)\b/i.test(`${input.label || ''} ${input.name || ''}`);
}

function latestSavedValues(state: CompactPageState): string[] {
  const values: string[] = [];
  for (const input of state.inputs) {
    if (isSearchOrFilterInput(input)) continue;
    const value = (input.value || '').trim();
    if (value.length >= 3) values.push(value);
  }
  if (PERSIST_TOKEN.test(state.visibleText)) values.push('monkeytester persistence probe');
  return [...new Set(values)];
}

function saveMutationSucceeded(actions: string[]): boolean {
  const lines = actions.map(line => line.toLowerCase());
  const saveLine = (line: string) => /\b(save|create|update|submit|add)\b/.test(line)
    && /\b(click|press|submit|save|create|update)\b/.test(line);
  if (lines.some(line => saveLine(line) && /\bskipped\b/.test(line) && !/\bpassed\b/.test(line))) return false;
  if (lines.some(line => saveLine(line) && /\bpassed\b/.test(line))) return true;
  // Planned reload playbooks name the save click even before statuses are appended.
  const blob = lines.join('\n');
  if (/\bskipped\b/.test(blob) && !/\b(save|create|update|submit).{0,40}passed\b/.test(blob) && !/\bclick\s+"(?:save|create|update|submit|add)[^"]*"\s+passed\b/.test(blob)) {
    return false;
  }
  return /\bclick\s+"(?:save|create|update|submit|add)[^"]*"/.test(blob)
    || /\b(?:save|create|update)(?:\s+the)?\s+(?:form|settings|changes|item|record)\b/.test(blob);
}

function stateContainsValue(state: CompactPageState, value: string): boolean {
  if (!value) return false;
  const needle = value.toLowerCase();
  if (stateBlob(state).toLowerCase().includes(needle)) return true;
  return false;
}

/**
 * Reload persistence compares against the latest saved field values, not an
 * earlier probe token that a later save already replaced.
 */
function createdStateLostAfterReload(before: CompactPageState, after: CompactPageState, actions: string[] = []): boolean {
  if (!saveMutationSucceeded(actions)) return false;
  const latest = latestSavedValues(before);
  if (latest.length > 0 && latest.some(value => stateContainsValue(after, value))) return false;
  const beforeBlob = stateBlob(before);
  const afterBlob = stateBlob(after);
  if (PERSIST_TOKEN.test(beforeBlob) && !PERSIST_TOKEN.test(afterBlob) && latest.some(value => PERSIST_TOKEN.test(value) || value.length >= 3)) {
    if (latest.some(value => stateContainsValue(after, value))) return false;
    return true;
  }
  if (latest.length > 0 && latest.every(value => !stateContainsValue(after, value))) return true;
  return false;
}

function equalDateAccepted(input: StateJudgeInput, afterText: string): boolean {
  if (VALIDATION.test(afterText)) return false;
  if (/\bNaN\b/.test(afterText) || ZERO_STAY.test(afterText)) return true;
  if ((input.after.networkErrors || []).some(item => /\b5\d\d\b/.test(item))) return true;
  return SUCCESS.test(afterText);
}

function emptyOrderAccepted(input: StateJudgeInput, afterText: string): boolean {
  if (!EMPTY_LIST.test(`${input.before.visibleText} ${afterText}`) && (input.before.itemCount ?? 1) > 0) return false;
  if (VALIDATION.test(afterText) || EMPTY_LIST.test(afterText)) return false;
  if ((input.after.networkErrors || []).some(item => /\b5\d\d\b/.test(item))) return true;
  return SUCCESS.test(afterText);
}

function summarise(state: CompactPageState): Record<string, unknown> {
  return {
    url: state.url,
    headings: state.headings.slice(0, 6),
    alerts: state.alerts.slice(0, 4),
    totals: state.totals,
    counts: state.counts,
    text: state.visibleText.slice(0, 800),
    consoleErrors: state.consoleErrors,
    networkErrors: state.networkErrors,
  };
}

function blamesSkippedStep(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const actions = input.actions.join('\n');
  if (!/\bskipped\b/i.test(actions)) return false;
  const last = lastActionLine(input.actions);
  if (!/\bpassed\b/i.test(last)) return false;
  if (input.after.url === input.before.url) return false;
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}`;
  return /stayed on|did not (?:open|navigate|leave)|skipped step|page stayed/i.test(blob);
}

function clickLandedOnActualTarget(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}`;
  if (!/did not open|didn't open|stayed on|wrong (?:card|page|article)|does not match|did not navigate|still on/i.test(blob)) return false;
  const href = clickedHref(input);
  if (!href) return false;
  const landed = landedUrl(input);
  if (sameRecordedUrl(input.before.url, landed)) return false;
  return destinationMatches(landed, href);
}

function navigationClaimContradictedByUrl(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}`;
  if (!/stayed on|did not navigate|didn't navigate|still on|did not leave|url (?:did not|didn't) change|navigation fail|failed to navigate/i.test(blob)) {
    return false;
  }
  const landed = landedUrl(input);
  if (!landed || sameRecordedUrl(input.before.url, landed)) return false;
  const href = clickedHref(input);
  if (href && destinationMatches(landed, href)) return true;
  return Boolean(input.before.url && landed !== input.before.url);
}

function landedUrl(input: StateJudgeInput): string {
  const observed = observationDestination(input);
  if (observed && !sameRecordedUrl(input.before.url, observed)
    && (!input.after.url || sameRecordedUrl(input.before.url, input.after.url))) {
    return observed;
  }
  return input.after.url || observed;
}

function observationDestination(input: StateJudgeInput): string {
  const blob = `${input.actions.join('\n')}\n${(input.deterministicErrors || []).join('\n')}`;
  return blob.match(/Actual: "[^"]+" \((https?:\/\/[^)\s]+|\/[^)\s]+)\)/)?.[1]
    || blob.match(/Clicked .+?\((https?:\/\/[^)\s]+|\/[^)\s]+)\)/)?.[1]
    || blob.match(/\b(?:urlAfter|landed on|navigated to|opened)\s+(https?:\/\/\S+)/i)?.[1]
    || '';
}

function backStaleContentHallucination(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}`;
  if (!/stale content|still shows|still displays|previous page|article body|← all articles|all articles/i.test(blob)) return false;
  if (!currentStepIsBack(input.actions) && !/\b(go back|went back|back to the previous)\b/i.test(input.actions.join('\n'))) return false;
  if (sameRecordedUrl(input.before.url, input.after.url)) return false;
  const beforeText = `${input.before.visibleText}\n${input.before.headings.join('\n')}`.replace(/\s+/g, ' ').trim();
  const afterText = `${input.after.visibleText}\n${input.after.headings.join('\n')}`.replace(/\s+/g, ' ').trim();
  if (!afterText || afterText === beforeText) return false;
  const markers = claimedStaleMarkers(blob);
  if (markers.length === 0) return true;
  return markers.every(marker => !afterText.toLowerCase().includes(marker.toLowerCase()));
}

function fillOnlySearchHallucination(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const current = currentStepText(input.actions);
  if (!/\bfill\b/.test(current)) return false;
  if (/\b(enter|submit|press)\b/.test(current)) return false;
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}`;
  return /enter (?:was |had been )?pressed|pressed enter|search (?:was )?submitted|search did nothing|did not search|submit(?:ted)? the search/i.test(blob);
}

function clickWrongContentHallucination(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}`;
  if (!/still shows|still displays|wrong (?:heading|page|content)|showed ["“]|stale content/i.test(blob)) return false;
  const current = currentStepText(input.actions);
  if (!/\bclick\b/.test(current)) return false;
  if (sameRecordedUrl(input.before.url, input.after.url)) return false;
  const afterText = `${input.after.visibleText}\n${input.after.headings.join('\n')}`.replace(/\s+/g, ' ').trim();
  const beforeText = `${input.before.visibleText}\n${input.before.headings.join('\n')}`.replace(/\s+/g, ' ').trim();
  if (!afterText || afterText === beforeText) return false;
  const clicked = current.match(/["“]([^"”]{2,80})["”]/)?.[1] || '';
  if (clicked && !afterText.toLowerCase().includes(clicked.toLowerCase()) && !input.after.url.toLowerCase().includes(clicked.toLowerCase().replace(/\s+/g, '-'))) {
    return false;
  }
  const markers = claimedStaleMarkers(blob).filter(marker => !clicked || marker.toLowerCase() !== clicked.toLowerCase());
  if (markers.length === 0) return false;
  return markers.every(marker => !afterText.toLowerCase().includes(marker.toLowerCase()));
}

function claimedStaleMarkers(blob: string): string[] {
  const quoted = [...blob.matchAll(/["“]([^"”]{3,80})["”]/g)].map(match => match[1].trim());
  const extras = ['← All articles', 'All articles'].filter(item => blob.toLowerCase().includes(item.toLowerCase()));
  return [...quoted, ...extras];
}

function informationalDemoDisclaimer(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}`;
  const page = `${input.after.visibleText}\n${input.after.alerts.join('\n')}`;
  const disclaimer = /demo shop|bug mode|sandbox mode|demo (?:site|environment|notice)|trying a website/i;
  if (!disclaimer.test(blob) && !disclaimer.test(page)) return false;
  if (/\b(crash|pageerror|uncaught|NaN|Infinity|5\d\d|broken link|did not navigate|stayed on)\b/i.test(blob)) return false;
  return /debug|disclaimer|leaked|footer|demo shop|bug mode|sandbox|informational|environment/i.test(blob);
}

function uiErrorFromReadOnlyGuard(finding: StateJudgeFinding, input: StateJudgeInput): boolean {
  const blob = `${finding.title}\n${finding.observed}\n${finding.expected}\n${finding.evidence}\n${(input.deterministicErrors || []).join('\n')}\n${(input.after.networkErrors || []).join('\n')}\n${input.after.visibleText}`;
  if (!/read-only guard|mutating-method|request_blocked/i.test(blob)) return false;
  return /\b(403|refresh failed|failed before a response|ui error|error message)\b/i.test(blob);
}

function clickedHref(input: StateJudgeInput): string {
  const blob = input.actions.join('\n');
  return blob.match(/Clicked .+?\((https?:\/\/[^)\s]+|\/[^)\s]+)\)/)?.[1]
    || blob.match(/Actual: "[^"]+" \((https?:\/\/[^)\s]+|\/[^)\s]+)\)/)?.[1]
    || '';
}

function destinationMatches(url: string, href: string): boolean {
  try {
    const landed = new URL(url);
    const target = href.startsWith('http') ? new URL(href) : new URL(href, url);
    const landedPath = landed.pathname.replace(/\/$/, '') || '/';
    const targetPath = target.pathname.replace(/\/$/, '') || '/';
    return landed.origin === target.origin && landedPath === targetPath;
  } catch {
    return url.includes(href);
  }
}

function sameRecordedUrl(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin
      && (left.pathname.replace(/\/$/, '') || '/') === (right.pathname.replace(/\/$/, '') || '/')
      && left.search === right.search;
  } catch {
    return a === b;
  }
}
