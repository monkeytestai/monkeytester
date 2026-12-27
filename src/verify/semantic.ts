/**
 * Post-replay check for semantic / visual bugs that have no deterministic
 * runtime, network, or locator error. Verify never claims `fixed` for these
 * from a successful click alone.
 */

import { z } from 'zod';
import type { LLM } from '../llm/index.js';
import type { BugReport, TraceStep } from '../types.js';

const SemanticVerdictSchema = z.object({
  stillBroken: z.boolean(),
  detail: z.string().optional(),
}).passthrough();

export const SEMANTIC_NO_LLM_DETAIL =
  'Cannot verify semantic/visual bug deterministically without an LLM.';

export async function judgeSemanticReplay(
  llm: LLM,
  bug: BugReport,
  step: (TraceStep & { pageText?: string }) | undefined,
): Promise<{ outcome: 'still_broken' | 'fixed' | 'blocked'; detail: string }> {
  const pageText = (step && 'pageText' in step ? step.pageText : undefined) || '';
  try {
    const result = await llm.generateJSON({
      label: 'verify.semantic',
      system: `You verify whether a previously reported UI bug is still present after a replay.
Return stillBroken=true only when the original observed defect is still visible in the replayed page text or step observation.
If the original defect is gone, return stillBroken=false.
Do not invent new bugs. Judge only the original claim.`,
      prompt: `Original bug:
Title: ${bug.title}
Observed: ${bug.observed}
Expected: ${bug.expected}

Replay of the failing step:
Action: ${step?.action || '(unknown)'}
Status: ${step?.status || '(unknown)'}
Observation: ${step?.observation || '(none)'}
URL: ${step?.urlAfter || step?.urlBefore || '(unknown)'}

Visible page text after the step:
${pageText || '(no page text captured)'}

Reply with JSON: {"stillBroken":true|false,"detail":"one sentence"}`,
      schema: SemanticVerdictSchema,
    });
    if (result.stillBroken) {
      return {
        outcome: 'still_broken',
        detail: result.detail?.trim() || 'The original semantic/visual failure is still present after replay.',
      };
    }
    return {
      outcome: 'fixed',
      detail: result.detail?.trim() || 'The original semantic/visual failure did not recur.',
    };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return {
      outcome: 'blocked',
      detail: `LLM verification of the semantic/visual bug failed (${why}). This is not a fix.`,
    };
  }
}
