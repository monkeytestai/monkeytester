/**
 * Additive planner and exploratory guidance from the active persona and
 * detected domain packs. Does not replace playbook selection or budgets.
 */

import type { SiteMap } from '../types.js';
import { detectDomains, domainPlannerGuidance } from './domains.js';
import { resolvePersonaSelection } from './registry.js';
import type { DomainOverride, PersonaId, PersonaSummary } from './types.js';

export interface PersonaPromptOptions {
  persona?: PersonaId | string;
  domain?: DomainOverride | string;
}

export function personaSummary(
  siteMap: SiteMap | undefined,
  opts: PersonaPromptOptions = {},
): PersonaSummary {
  const selection = resolvePersonaSelection(opts);
  const detectedDomains = siteMap
    ? detectDomains(siteMap, selection.domainOverride)
    : (selection.domainOverride === 'auto' ? [] : [selection.domainOverride]);
  return {
    id: selection.persona.id,
    name: selection.persona.name,
    detectedDomains,
  };
}

export function personaPlannerGuidance(
  siteMap: SiteMap | undefined,
  opts: PersonaPromptOptions = {},
): string {
  const selection = resolvePersonaSelection(opts);
  const domains = siteMap
    ? detectDomains(siteMap, selection.domainOverride)
    : (selection.domainOverride === 'auto' ? [] : [selection.domainOverride]);
  const domainText = domainPlannerGuidance(domains);
  return [
    `Active exploratory persona: ${selection.persona.name} (${selection.persona.id}). ${selection.persona.plannerGuidance}`,
    domainText,
    'This guidance is additive. Keep the existing playbook probes, deny-list, and flow budget.',
  ].filter(Boolean).join(' ');
}
