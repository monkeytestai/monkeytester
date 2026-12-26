/**
 * Attach persona metadata and advisory suggestions to a finished run.
 * Never mutates `bugs`, `stats`, or the verdict.
 */

import type { LLM } from '../llm/index.js';
import type { RunResult, SiteMap } from '../types.js';
import { personaSummary } from './prompt.js';
import { resolvePersonaSelection } from './registry.js';
import { buildAdvisorySuggestions } from './suggestions.js';
import type { DomainOverride, PersonaId } from './types.js';

export interface AttachPersonaOptions {
  siteMap?: SiteMap;
  persona?: PersonaId | string;
  domain?: DomainOverride | string;
  suggestions?: boolean;
  llm?: LLM;
  timeoutMs?: number;
  /** Optional application charter. Additive. */
  context?: string;
}

export async function attachPersonaAndSuggestions(
  run: RunResult,
  opts: AttachPersonaOptions = {},
): Promise<RunResult> {
  const selection = resolvePersonaSelection({
    persona: opts.persona,
    domain: opts.domain,
    suggestions: opts.suggestions,
  });
  const persona = personaSummary(opts.siteMap ?? siteFromRun(run), {
    persona: selection.persona.id,
    domain: selection.domainOverride,
    context: opts.context,
  });
  if (!selection.suggestionsEnabled) {
    const { qaSuggestions: _dropped, ...rest } = run;
    return { ...rest, persona };
  }
  const synthesised = await buildAdvisorySuggestions({
    run,
    siteMap: opts.siteMap,
    persona: selection.persona.id,
    domain: selection.domainOverride,
    llm: opts.llm,
    timeoutMs: opts.timeoutMs,
    context: opts.context,
  });
  return {
    ...run,
    persona,
    qaSuggestionSource: synthesised.source,
    ...(synthesised.suggestions.length ? { qaSuggestions: synthesised.suggestions } : {}),
  };
}

function siteFromRun(run: RunResult): SiteMap {
  return {
    startUrl: run.startUrl,
    siteType: 'unknown',
    summary: '',
    pages: run.flows.map(flow => ({
      url: flow.startUrl,
      title: '',
      summary: flow.description,
      interactive: [],
      outboundLinks: [],
      authGated: false,
    })),
    pendingUrls: [],
    failedUrls: [],
  };
}

/** Blocking CLI exit. Advisory suggestions are ignored. */
export function blockingBugExitCode(run: Pick<RunResult, 'bugs'>): 0 | 1 {
  return run.bugs.some(bug => bug.severity !== 'minor') ? 1 : 0;
}
