import { describe, expect, it } from 'vitest';
import { bugFailureKind, replayShowsOriginalSignal } from '../src/verify/signals.js';
import type { BugReport, TraceStep } from '../src/types.js';

describe('bugFailureKind', () => {
  it('classifies page errors, HTTP failures, and semantic display bugs', () => {
    expect(bugFailureKind(bug({
      errorSignal: 'page-error',
      error: 'pageerror',
      observed: 'Uncaught page error: Cannot read properties of undefined',
    }))).toBe('pageerror');

    expect(bugFailureKind(bug({
      errorSignal: 'http-5xx',
      error: 'http-500',
      observed: 'POST /api/note returned HTTP 500.',
    }))).toBe('http');

    expect(bugFailureKind(bug({
      errorSignal: 'http-4xx',
      error: 'http-404',
      observed: 'Document GET /missing returned HTTP 404.',
    }))).toBe('http');

    expect(bugFailureKind(bug({
      errorSignal: 'numeric-corruption',
      error: 'numeric-corruption',
      observed: 'After the actions, the page showed Total NaN.',
    }))).toBe('semantic');

    expect(bugFailureKind(bug({
      errorSignal: 'element-disabled',
      error: 'element-disabled',
      observed: 'The Place order button is disabled.',
    }))).toBe('runtime');
  });
});

describe('replayShowsOriginalSignal', () => {
  it('matches a replayed page error from console evidence even when the click passed', () => {
    const step: TraceStep = {
      index: 1,
      tool: 'click',
      status: 'passed',
      observation: 'Clicked Admin Keys.',
      consoleErrors: [{ message: 'Cannot read properties of undefined (reading "keys")', level: 'error' }],
    };
    expect(replayShowsOriginalSignal('pageerror', step).matched).toBe(true);
  });

  it('matches HTTP 404 and 500 responses on the replayed step', () => {
    expect(replayShowsOriginalSignal('http', {
      index: 1,
      tool: 'click',
      status: 'passed',
      networkFailures: [{ url: 'http://127.0.0.1/missing', method: 'GET', status: 404, resourceType: 'document' }],
    }).matched).toBe(true);
    expect(replayShowsOriginalSignal('http', {
      index: 2,
      tool: 'click',
      status: 'passed',
      networkFailures: [{ url: 'http://127.0.0.1/api/note', method: 'POST', status: 500, resourceType: 'fetch' }],
    }).matched).toBe(true);
  });
});

function bug( partial: { errorSignal: string; error: string; observed: string }): BugReport {
  return {
    id: 'bug-1',
    fingerprint: 'abc',
    fingerprintParts: {
      version: 2,
      category: 'interaction',
      location: 'http://127.0.0.1/',
      role: 'button',
      name: 'go',
      errorSignal: partial.errorSignal,
    },
    title: 'Fixture bug',
    severity: 'major',
    affectedFlow: 'Fixture',
    reproSteps: ['Open /', 'Click'],
    observed: partial.observed,
    expected: 'The action succeeds.',
    evidence: { screenshots: [], consoleErrors: [], networkFailures: [] },
    triageNotes: 'fixture',
    trace: {
      version: 1,
      flowId: 'fixture',
      startUrl: 'http://127.0.0.1/',
      steps: [{
        index: 1,
        tool: 'click',
        status: 'failed',
        error: partial.error,
        observation: partial.observed,
      }],
    },
  };
}
