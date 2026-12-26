/**
 * Auto-detect domain QA packs from crawl and DOM signals.
 * Zero config. A manual `--domain` override replaces detection.
 */

import type { SiteMap, SiteMapPage } from '../types.js';
import { DOMAIN_PACKS, isDomainPackId } from './registry.js';
import type { DomainOverride, DomainPackId } from './types.js';
import { DOMAIN_PACK_IDS } from './types.js';

const SAAS = /\b(workspace|dashboard|settings|organization|organisation|tenant|project|admin|crud|kanban|members?|billing settings|api keys?)\b/i;
const ECOM = /\b(cart|basket|quantity|qty|coupon|promo|voucher|sku|catalog|catalogue|product|shop|store|price|add to (?:cart|bag)|wishlist)\b/i;
const FORMS = /\b(wizard|onboarding|sign[\s-]?up|signup|register|contact|get in touch|enquiry|inquiry|feedback|multi[- ]step|step\s*\d|next step|validation)\b/i;
const CONTENT = /\b(search|filter|pagination|page\s*\d|docs?|documentation|blog|article|directory|catalog of|knowledge base|faq|help center)\b/i;

export function pageSignalText(page: SiteMapPage): string {
  const controls = (page.controls ?? []).map(control => `${control.label} ${control.href || ''}`).join(' ');
  const forms = (page.forms ?? []).map(form => `${form.action} ${form.fields.join(' ')} ${form.submitLabel || ''}`).join(' ');
  const inputs = (page.inputs ?? []).map(input => `${input.label || ''} ${input.name || ''} ${input.placeholder || ''} ${input.type || ''}`).join(' ');
  const interactive = page.interactive.map(item => item.label).join(' ');
  return [page.url, page.title, page.summary, controls, forms, inputs, interactive, page.outboundLinks.join(' ')].join(' ');
}

export function siteSignalText(siteMap: SiteMap): string {
  return [
    siteMap.startUrl,
    siteMap.siteType,
    siteMap.summary,
    siteMap.productName || '',
    (siteMap.publicJourneys || []).join(' '),
    (siteMap.authSurfaces || []).join(' '),
    ...siteMap.pages.map(pageSignalText),
  ].join('\n');
}

function scorePack(id: DomainPackId, text: string, siteMap: SiteMap): number {
  let score = 0;
  if (id === 'saas-app') {
    if (SAAS.test(text)) score += 2;
    if (/\b(table|dashboard|settings)\b/i.test(text)) score += 1;
    if ((siteMap.authSurfaces || []).length > 0) score += 1;
    if (/saas|dashboard|app/i.test(siteMap.siteType)) score += 1;
  }
  if (id === 'ecommerce') {
    if (ECOM.test(text)) score += 2;
    if (/\b(cart|quantity|coupon|product)\b/i.test(text)) score += 1;
    if (/e-?commerce|shop|store/i.test(siteMap.siteType)) score += 2;
  }
  if (id === 'forms-onboarding') {
    if (FORMS.test(text)) score += 2;
    const formCount = siteMap.pages.reduce((n, page) => n + (page.forms?.length ?? 0), 0);
    if (formCount > 0) score += 2;
    if (siteMap.pages.some(page => (page.forms ?? []).some(form => (form.inputs?.length ?? form.fields.length) >= 3))) score += 1;
  }
  if (id === 'content-directory') {
    if (CONTENT.test(text)) score += 2;
    if (siteMap.pages.some(page => (page.controls ?? []).some(control => /search|filter|next|previous|page\s*\d/i.test(control.label)))) score += 1;
    if (/blog|docs|content|marketing|directory/i.test(siteMap.siteType)) score += 1;
    if (siteMap.pages.length >= 4) score += 1;
  }
  return score;
}

/**
 * Detect domain packs from observed crawl signals.
 * A manual override other than `auto` returns that pack only.
 */
export function detectDomains(siteMap: SiteMap, override: DomainOverride = 'auto', context?: string): DomainPackId[] {
  if (override !== 'auto') {
    if (!isDomainPackId(override)) return [];
    return [override];
  }
  const text = [siteSignalText(siteMap), context?.trim() || ''].filter(Boolean).join('\n');
  const scored = DOMAIN_PACK_IDS
    .map(id => ({ id, score: scorePack(id, text, siteMap) }))
    .filter(row => row.score >= 2)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  if (scored.length > 0) return scored.map(row => row.id);
  if (siteMap.pages.some(page => (page.forms?.length ?? 0) > 0)) return ['forms-onboarding'];
  if (siteMap.pages.length > 0) return ['content-directory'];
  return [];
}

export function domainPlannerGuidance(domains: readonly string[]): string {
  return domains
    .filter(isDomainPackId)
    .map(id => DOMAIN_PACKS[id].plannerGuidance)
    .join(' ');
}
