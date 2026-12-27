/**
 * Classify a stored bug's original failure and decide whether a replay
 * reproduced the same deterministic signal.
 *
 * Playwright can report a click as successful even when the page threw,
 * logged a console error, or returned HTTP >= 400. Verify re-checks those
 * captured signals so an unpatched runtime bug cannot be marked fixed.
 */

import type { BugReport, ConsoleErrorEvidence, NetworkFailureEvidence, TraceStep } from '../types.js';

export type BugFailureKind = 'pageerror' | 'console' | 'http' | 'runtime' | 'semantic';

const RUNTIME_SIGNALS = new Set([
  'element-disabled',
  'element-not-actionable',
  'element-detached',
  'not-editable',
  'timeout',
  'target-not-found',
  'navigation-failed',
  'assertion-failed',
  'locator-mismatch',
  'ambiguous-target',
  'invalid-url',
]);

const SEMANTIC_ERRORS = /numeric-corruption|state-judge|visual|semantic|displayed/i;

export function bugFailureKind(bug: BugReport): BugFailureKind {
  const failing = bug.trace?.steps[bug.trace.steps.length - 1];
  const signal = (bug.fingerprintParts?.errorSignal || '').toLowerCase();
  const blob = [
    signal,
    failing?.error,
    failing?.observation,
    bug.observed,
    bug.title,
    bug.triageNotes,
  ].filter(Boolean).join('\n').toLowerCase();

  if (
    signal === 'page-error'
    || /\bpageerror\b/.test(blob)
    || /\bpage error\b/.test(blob)
    || /\buncaught\b/.test(blob)
  ) return 'pageerror';

  if (
    signal.startsWith('console')
    || /\bconsole-error\b/.test(blob)
    || /\bconsole error\b/.test(blob)
  ) return 'console';

  if (
    signal === 'http-4xx'
    || signal === 'http-5xx'
    || /\bhttp-[45]\d\d\b/.test(blob)
    || /returned http [45]\d\d/.test(blob)
    || /\bbroken links?\b/.test(blob)
    || /\bfailed requests?\b/.test(blob)
    || /net::err_/.test(blob)
    || hasHttpEvidence(bug.evidence.networkFailures)
    || hasHttpEvidence(failing?.networkFailures)
  ) return 'http';

  if (RUNTIME_SIGNALS.has(signal)) return 'runtime';
  if (failing?.error && !SEMANTIC_ERRORS.test(failing.error) && looksDeterministicError(failing.error)) {
    return 'runtime';
  }

  return 'semantic';
}

export function replayShowsOriginalSignal(
  kind: BugFailureKind,
  step: Pick<TraceStep, 'error' | 'observation' | 'consoleErrors' | 'networkFailures'> | undefined,
): { matched: boolean; detail: string } {
  if (!step) return { matched: false, detail: '' };
  const error = `${step.error || ''} ${step.observation || ''}`.toLowerCase();

  if (kind === 'pageerror') {
    const hit = firstConsoleError(step.consoleErrors) || (/\bpageerror\b|uncaught page error/.test(error) ? (step.error || step.observation || 'pageerror') : '');
    if (hit || step.error === 'pageerror') {
      return {
        matched: true,
        detail: step.observation || `Uncaught page error: ${hit || 'pageerror'}`,
      };
    }
  }

  if (kind === 'console' || kind === 'pageerror') {
    const hit = firstConsoleError(step.consoleErrors);
    if (hit) {
      return {
        matched: true,
        detail: step.observation || `Console error: ${hit}`,
      };
    }
  }

  if (kind === 'http') {
    const network = (step.networkFailures || []).find(item => isHttpFailure(item));
    if (network) {
      const status = network.status ? ` HTTP ${network.status}` : '';
      const failure = network.failureText ? ` ${network.failureText}` : '';
      return {
        matched: true,
        detail: step.observation || `${network.method} ${network.url} failed${status}${failure}.`.trim(),
      };
    }
    if (/\bhttp-[45]\d\d\b/.test(error) || /returned http [45]\d\d/.test(error) || /net::err_/.test(error)) {
      return { matched: true, detail: step.observation || step.error || 'The original HTTP failure recurred.' };
    }
  }

  return { matched: false, detail: '' };
}

function hasHttpEvidence(items: NetworkFailureEvidence[] | undefined): boolean {
  return Boolean(items?.some(item => isHttpFailure(item)));
}

function isHttpFailure(item: NetworkFailureEvidence): boolean {
  if ((item.status ?? 0) >= 400) return true;
  return Boolean(item.failureText);
}

function firstConsoleError(items: ConsoleErrorEvidence[] | undefined): string | undefined {
  return items?.find(item => item.level === 'error')?.message;
}

function looksDeterministicError(error: string): boolean {
  const raw = error.toLowerCase();
  return raw.includes('pageerror')
    || raw.includes('http-')
    || raw.includes('timeout')
    || raw.includes('locator')
    || raw.includes('disabled')
    || raw.includes('net::err_')
    || raw.includes('element-')
    || raw.includes('navigation');
}
