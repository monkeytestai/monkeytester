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

export interface StateJudgeInput {
  before: CompactPageState;
  after: CompactPageState;
  actions: string[];
  deterministicErrors?: string[];
}

export interface StateJudgeFinding {
  title: string;
  observed: string;
  expected: string;
  severity: 'critical' | 'major' | 'minor';
  evidence: string;
  category: string;
}

const VALIDATION = /\b(not valid|invalid|incorrect|required|cannot|can't|failed|error|expired|not found|must be|please enter|try again|unable to|rejected|denied|malformed)\b/i;
const EMPTY_LIST = /\b(no results|no items|nothing found|0 results|empty|your cart is empty)\b/i;
const PERSIST_TOKEN = /monkeytester persistence probe/i;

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

  const nan = afterText.match(/\$?\bNaN\b/) || afterText.match(/\bInfinity\b/);
  if (nan) {
    findings.push({
      title: 'Visible total or quantity is not a number',
      observed: `After the actions, the page showed ${nan[0]}.`,
      expected: 'Totals and quantities stay numeric.',
      severity: 'critical',
      evidence: nan[0],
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

  if (/\breload\b/.test(actions) && PERSIST_TOKEN.test(beforeText) && !PERSIST_TOKEN.test(afterText) && !VALIDATION.test(afterText)) {
    findings.push({
      title: 'Created state disappeared after reload',
      observed: 'A value created on the page was gone after reload, with no error message.',
      expected: 'Reload keeps saved user state, or the page explains why it was cleared.',
      severity: 'major',
      evidence: 'reload-persistence',
      category: 'state-persistence',
    });
  }

  if (/\b(clear|reset)\b/.test(actions) && listHadItems(input.before) && EMPTY_LIST.test(afterText) && !EMPTY_LIST.test(beforeText)) {
    findings.push({
      title: 'Clear left the list empty',
      observed: 'After Clear/Reset, the page showed an empty list even though items were visible before the search or filter.',
      expected: 'Clear restores the previous results.',
      severity: 'major',
      evidence: 'clear-round-trip',
      category: 'filter-clear',
    });
  }

  if (/\b(go back|back to the previous)\b/.test(actions)) {
    if (/chrome-error|about:blank/i.test(input.after.url) || /\b(uncaught|something went wrong|application error)\b/i.test(afterText)) {
      findings.push({
        title: 'Back broke the multi-step page',
        observed: `After Back, the page landed on ${input.after.url} with a broken or error state.`,
        expected: 'Back returns to the prior step without crashing.',
        severity: 'major',
        evidence: input.after.url,
        category: 'navigation',
      });
    }
  }

  if (/\bnot-an-email\b/.test(actions) && !VALIDATION.test(afterText) && input.after.url !== input.before.url) {
    findings.push({
      title: 'Malformed email was accepted',
      observed: 'A malformed email was submitted and the page navigated on without a validation message.',
      expected: 'Invalid email format is rejected with a visible validation error.',
      severity: 'major',
      evidence: 'not-an-email',
      category: 'validation',
    });
  }

  const discount = discountWentWrong(input.before, input.after, actions);
  if (discount) findings.push(discount);

  const http = (input.after.networkErrors || []).find(item => /\b(5\d\d|403)\b/.test(item));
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
    if (/\bexactly \d+ items?\b/i.test(blob) && !/\b(NaN|Infinity|negative|total)\b/i.test(blob)) return false;
    if (!finding.evidence.trim() || !finding.observed.trim()) return false;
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
If nothing is clearly broken, return {"bugs":[]}.`,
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
  const beforeTotal = firstMoney(before);
  const afterTotal = firstMoney(after);
  if (beforeTotal === undefined || afterTotal === undefined) return undefined;
  if (afterTotal > beforeTotal + 0.001) {
    return {
      title: 'Discount increased the total',
      observed: `The visible total went from ${beforeTotal} to ${afterTotal} after applying a code.`,
      expected: 'A discount lowers the total or is rejected with a clear error.',
      severity: 'critical',
      evidence: `${beforeTotal}->${afterTotal}`,
      category: 'math',
    };
  }
  return undefined;
}

function firstMoney(state: CompactPageState): number | undefined {
  const blob = `${state.totals.join(' ')} ${state.visibleText}`;
  const match = blob.match(/(?:total|subtotal|amount)[^0-9-]{0,12}(-?\d+(?:[.,]\d{1,2})?)/i)
    || blob.match(/[$€£]\s*(-?\d+(?:[.,]\d{1,2})?)/);
  if (!match) return undefined;
  const value = Number(match[1].replace(',', '.'));
  return Number.isFinite(value) ? value : undefined;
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
