/**
 * Stable JSON shape for action traces stored on runs and bugs.
 *
 * `JSON.stringify` already drops `undefined`, but callers (and tests) want a
 * single place that also drops empty strings, rounds durations, and writes
 * locator keys in a fixed order so two captures of the same action compare
 * equal.
 */

import type { BugTrace, FlowTrace, TraceLocator, TraceStep } from '../types.js';

const TRACE_VERSION = 1 as const;

const LOCATOR_KEYS = [
  'role', 'name', 'text', 'testId', 'css', 'placeholder', 'label',
] as const;

/** Password, token, OTP, and other credential fields. Values must not be written to disk. */
const SECRET_FILL = /password|passwd|secret|token|otp|credential/i;

export function isSecretFillStep(step: Pick<TraceStep, 'tool' | 'action' | 'label' | 'locator' | 'observation'>): boolean {
  if (step.tool !== 'fill') return false;
  if (step.observation && /secret \(redacted\)/i.test(step.observation)) return true;
  const blob = [
    step.action,
    step.label,
    step.locator?.target,
    step.locator?.name,
    step.locator?.label,
    step.locator?.placeholder,
    step.locator?.text,
  ].filter(Boolean).join(' ');
  return SECRET_FILL.test(blob);
}

function redactSecretAction(action: string | undefined, value: string | undefined): string | undefined {
  if (!action) return action;
  if (value && action.includes(value)) {
    return action.split(value).join('[redacted]');
  }
  return action.replace(/\bwith\s+"[^"]*"/i, 'with a secret (redacted)');
}

export function serializeLocator(locator: TraceLocator): TraceLocator {
  const out: TraceLocator = {
    strategy: locator.strategy,
    target: locator.target,
  };
  for (const key of LOCATOR_KEYS){
    const value = locator[key];
    if (typeof value === 'string' && value.length > 0){
      out[key] = value;
    }
  }
  return out;
}

export function serializeTraceStep(step: TraceStep): TraceStep {
  const out: TraceStep = {
    index: step.index,
    tool: step.tool,
    status: step.status,
  };
  const secret = isSecretFillStep(step);
  if (step.action) out.action = secret ? redactSecretAction(step.action, step.value) : step.action;
  if (step.label) out.label = step.label;
  if (step.expectation) out.expectation = step.expectation;
  if (step.locator) out.locator = serializeLocator(step.locator);
  // Empty string is a real fill (clear the field). Secret values are omitted.
  if (!secret && step.value !== undefined) out.value = step.value;
  if (step.urlBefore) out.urlBefore = step.urlBefore;
  if (step.urlAfter) out.urlAfter = step.urlAfter;
  if (step.startedAt) out.startedAt = step.startedAt;
  if (typeof step.durationMs === 'number' && Number.isFinite(step.durationMs)){
    out.durationMs = Math.max(0, Math.round(step.durationMs));
  }
  if (step.observation) out.observation = step.observation;
  if (step.error) out.error = step.error;
  if (step.screenshotPath) out.screenshotPath = step.screenshotPath;
  if (step.consoleErrors?.length) out.consoleErrors = step.consoleErrors.map(c => ({ ...c }));
  if (step.networkFailures?.length) out.networkFailures = step.networkFailures.map(n => ({ ...n }));
  if (step.pageText) out.pageText = step.pageText;
  if (step.resolution) out.resolution = step.resolution;
  if (step.sitemapOnly) out.sitemapOnly = true;
  return out;
}

export function serializeTrace(trace: FlowTrace): FlowTrace {
  return {
    version: TRACE_VERSION,
    flowId: trace.flowId,
    name: trace.name,
    startUrl: trace.startUrl,
    ...(trace.description ? { description: trace.description } : {}),
    ...(trace.kind ? { kind: trace.kind } : {}),
    ...(trace.expectation ? { expectation: trace.expectation } : {}),
    ...(trace.severityIfFails ? { severityIfFails: trace.severityIfFails } : {}),
    ...(trace.outcomeCheck ? { outcomeCheck: trace.outcomeCheck } : {}),
    steps: trace.steps.map(serializeTraceStep),
  };
}

/** Inclusive prefix of a flow trace through the step that failed. */
export function bugTracePrefix(trace: FlowTrace, failingIndex: number): BugTrace {
  return {
    version: TRACE_VERSION,
    flowId: trace.flowId,
    startUrl: trace.startUrl,
    steps: trace.steps
      .filter(step => step.index <= failingIndex)
      .map(serializeTraceStep),
  };
}
