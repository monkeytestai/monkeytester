/**
 * Built-in exploratory-tester personas and domain QA heuristic packs.
 *
 * The registry is a plain object so an OSS host can read the same ids the
 * CLI accepts. Packs describe tours a senior tester runs (SFDIPOT / state,
 * boundaries, empty and error states, reload and back, trust, a11y, hygiene).
 */

import type {
  DomainOverride,
  DomainPack,
  DomainPackId,
  PersonaDefinition,
  PersonaId,
  PersonaSelection,
} from './types.js';
import { DOMAIN_PACK_IDS, PERSONA_IDS } from './types.js';

export const PERSONAS: Record<PersonaId, PersonaDefinition> = {
  'senior-qa': {
    id: 'senior-qa',
    name: 'Senior QA',
    summary: 'Balanced exploratory tester. State, boundaries, empty and error paths, reload and back, trust, and a11y.',
    plannerGuidance:
      'Think like a senior exploratory tester. Prefer journeys that probe state transitions, boundary values, empty and error states, reload and back-button resilience, and unclear feedback. Keep every step on a crawled control.',
    preferredCategories: ['error-handling', 'state-resilience', 'ux-clarity', 'accessibility', 'security-hygiene', 'testability', 'conversion-friction'],
  },
  'ux-skeptic': {
    id: 'ux-skeptic',
    name: 'UX skeptic',
    summary: 'Clarity, feedback, and conversion friction. Asks whether a first-time visitor can finish the job.',
    plannerGuidance:
      'Think like a UX-skeptic tester. Prefer journeys that expose missing feedback, unclear next steps, empty states with no guidance, and conversion friction on crawled forms, search, and primary calls to action.',
    preferredCategories: ['ux-clarity', 'conversion-friction', 'error-handling', 'state-resilience', 'accessibility', 'testability', 'security-hygiene'],
  },
  accessibility: {
    id: 'accessibility',
    name: 'Accessibility',
    summary: 'Keyboard, focus, labels, contrast, and mobile ergonomics on crawled controls.',
    plannerGuidance:
      'Think like an accessibility tester. Prefer journeys that use labelled controls, keyboard-reachable actions, and forms a screen-reader user must complete. Note icon-only buttons and missing labels. Do not invent a control the crawl did not show.',
    preferredCategories: ['accessibility', 'ux-clarity', 'error-handling', 'testability', 'state-resilience', 'conversion-friction', 'security-hygiene'],
  },
  'security-hygiene': {
    id: 'security-hygiene',
    name: 'Security hygiene',
    summary: 'Auth and session surfaces, client exposure, and form safety. Never types a credential or leaves the deny-list.',
    plannerGuidance:
      'Think like a security-hygiene tester. Prefer journeys around crawled login, signup, and account surfaces without typing a credential, signing out, or submitting payment or checkout. Watch for client-side exposure and missing form guardrails.',
    preferredCategories: ['security-hygiene', 'error-handling', 'testability', 'state-resilience', 'ux-clarity', 'accessibility', 'conversion-friction'],
  },
};

export const DOMAIN_PACKS: Record<DomainPackId, DomainPack> = {
  'saas-app': {
    id: 'saas-app',
    name: 'SaaS app',
    summary: 'Workspaces, CRUD, tables, dashboards, settings, and auth surfaces.',
    plannerGuidance:
      'Detected SaaS signals (workspace, dashboard, table, settings, or account). When the budget allows, prefer a crawled create/edit path, a table or list empty state, and a settings view. Do not log out or change credentials.',
  },
  ecommerce: {
    id: 'ecommerce',
    name: 'Ecommerce',
    summary: 'Cart, quantities, pricing, coupons, and product catalogs. Checkout and payment stay on the deny-list.',
    plannerGuidance:
      'Detected shop signals (cart, quantity, price, coupon, or catalog). When the budget allows, prefer a product open, a quantity change, and an invalid coupon on crawled controls. Never plan payment or checkout submit.',
  },
  'forms-onboarding': {
    id: 'forms-onboarding',
    name: 'Forms and onboarding',
    summary: 'Multi-step wizards, validation, and contact or signup flows.',
    plannerGuidance:
      'Detected form or onboarding signals (wizard, validation, contact, or signup). When the budget allows, prefer empty submit, invalid input, and Back on a crawled multi-step form. Do not complete a contact send or account creation unless the engine already owns that flow.',
  },
  'content-directory': {
    id: 'content-directory',
    name: 'Content directory',
    summary: 'Search, filters, pagination, navigation, and docs or marketing pages.',
    plannerGuidance:
      'Detected content or directory signals (search, filter, pagination, or docs). When the budget allows, prefer a crawled search, a filter or Clear round-trip, and a pagination control. Do not invent a search box the crawl did not show.',
  },
};

export function isPersonaId(value: string | undefined): value is PersonaId {
  return !!value && (PERSONA_IDS as readonly string[]).includes(value);
}

export function isDomainPackId(value: string | undefined): value is DomainPackId {
  return !!value && (DOMAIN_PACK_IDS as readonly string[]).includes(value);
}

export function isDomainOverride(value: string | undefined): value is DomainOverride {
  return value === 'auto' || isDomainPackId(value);
}

export function resolvePersona(id?: string): PersonaDefinition {
  if (!id) return PERSONAS['senior-qa'];
  if (!isPersonaId(id)) {
    throw new Error(`Unknown persona "${id}". Use senior-qa, ux-skeptic, accessibility, or security-hygiene.`);
  }
  return PERSONAS[id];
}

export function resolveDomainOverride(value?: string): DomainOverride {
  if (!value) return 'auto';
  if (!isDomainOverride(value)) {
    throw new Error(`Unknown domain "${value}". Use auto, saas-app, ecommerce, forms-onboarding, or content-directory.`);
  }
  return value;
}

export function resolvePersonaSelection(opts: {
  persona?: string;
  domain?: string;
  suggestions?: boolean;
} = {}): PersonaSelection {
  return {
    persona: resolvePersona(opts.persona),
    domainOverride: resolveDomainOverride(opts.domain),
    suggestionsEnabled: opts.suggestions !== false,
  };
}

export function listPersonas(): PersonaDefinition[] {
  return PERSONA_IDS.map(id => PERSONAS[id]);
}

export function listDomainPacks(): DomainPack[] {
  return DOMAIN_PACK_IDS.map(id => DOMAIN_PACKS[id]);
}
