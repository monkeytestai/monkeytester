/**
 * Exploratory-tester persona and advisory QA suggestion contracts.
 *
 * Advisory suggestions are never bugs. They do not enter `bugs`, `stats`,
 * the verdict, or the process exit code. Style notes already stored on
 * `RunResult.suggestions` stay a separate list.
 */

export type PersonaId = 'senior-qa' | 'ux-skeptic' | 'accessibility' | 'security-hygiene';

export type DomainPackId = 'saas-app' | 'ecommerce' | 'forms-onboarding' | 'content-directory';

export type DomainOverride = 'auto' | DomainPackId;

export type QaSuggestionCategory =
  | 'ux-clarity'
  | 'error-handling'
  | 'state-resilience'
  | 'accessibility'
  | 'security-hygiene'
  | 'testability'
  | 'conversion-friction';

export type QaSuggestionPriority = 'high' | 'medium' | 'low';

export interface PersonaSummary {
  id: PersonaId;
  name: string;
  detectedDomains: string[];
}

export interface QaSuggestion {
  id: string;
  title: string;
  category: QaSuggestionCategory;
  priority: QaSuggestionPriority;
  domain: string;
  pageUrl: string;
  evidence: string;
  recommendation: string;
  whyItMatters: string;
  /** Stable heuristic id used to collapse the same theme across pages. Additive. */
  ruleId?: string;
}

export type QaSuggestionSourceKind = 'llm+deterministic' | 'deterministic' | 'deterministic-fallback';

export interface QaSuggestionSource {
  source: QaSuggestionSourceKind;
  /** Short machine reason when the LLM pass was skipped or fell back. Never a secret. */
  reason?: string;
}

export interface PersonaDefinition {
  id: PersonaId;
  name: string;
  summary: string;
  /** Extra planner / exploratory guidance. Additive. Does not change budgets. */
  plannerGuidance: string;
  /** Categories this persona ranks first when scores tie. */
  preferredCategories: QaSuggestionCategory[];
}

export interface DomainPack {
  id: DomainPackId;
  name: string;
  summary: string;
  plannerGuidance: string;
}

export interface PersonaSelection {
  persona: PersonaDefinition;
  domainOverride: DomainOverride;
  suggestionsEnabled: boolean;
}

export const PERSONA_IDS: readonly PersonaId[] = [
  'senior-qa',
  'ux-skeptic',
  'accessibility',
  'security-hygiene',
];

export const DOMAIN_PACK_IDS: readonly DomainPackId[] = [
  'saas-app',
  'ecommerce',
  'forms-onboarding',
  'content-directory',
];

export const QA_SUGGESTION_CATEGORIES: readonly QaSuggestionCategory[] = [
  'ux-clarity',
  'error-handling',
  'state-resilience',
  'accessibility',
  'security-hygiene',
  'testability',
  'conversion-friction',
];

export const QA_SUGGESTION_PRIORITIES: readonly QaSuggestionPriority[] = [
  'high',
  'medium',
  'low',
];

export const MAX_QA_SUGGESTIONS = 5;
