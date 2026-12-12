/**
 * Signed-in page record.
 *
 * The crawl still scrapes the DOM after the page has had a chance to paint.
 * What it stores is the structure: control kinds, labels, and path-only
 * hrefs. The document title, headings, and body text stay out of the site
 * map and out of the model prompt. Those strings can name the customer.
 * Screenshots stay off for the same reason.
 *
 * A page with buttons is not "no visible content". The old record dropped
 * the scraped controls and left the planner with an empty page.
 */

import type { SiteMapControl, SiteMapForm, SiteMapFormInput, SiteMapInteractive, SiteMapPage } from '../types.js';
import { signedInPageUrl } from './queue.js';

export interface SignedInSkeleton {
  forms?: SiteMapForm[];
  inputs?: SiteMapFormInput[];
  controls?: SiteMapControl[];
  links?: Array<{ url: string; text?: string }>;
  /** Ignored. A signed-in title can contain the customer's name. */
  title?: string;
  /** Ignored. Body text is not stored and not sent to the model. */
  visibleText?: string;
  /** Ignored. Headings are body text. */
  headings?: string[];
}

export function signedInPageRecord(
  url: string,
  skeleton: SignedInSkeleton,
  opts: { authGated: boolean; fromSitemap?: boolean; outboundLinks?: string[] },
): SiteMapPage {
  const pageUrl = signedInPageUrl(url);
  const forms = (skeleton.forms ?? [])
    .filter(form => form.action || form.fields.length > 0 || form.submitLabel)
    .map(stripForm);
  const inputs = (skeleton.inputs ?? []).map(stripInput);
  const controls = (skeleton.controls ?? [])
    .filter(control => control.label.trim())
    .map(stripControl);
  const outbound = (opts.outboundLinks ?? [])
    .map(link => signedInPageUrl(link))
    .filter((link, index, all) => link && all.indexOf(link) === index);
  const interactive = interactiveFromStructure(controls, forms, inputs);
  return {
    url: pageUrl,
    title: pathTitle(pageUrl),
    summary: signedInSummary(pageUrl, controls, interactive),
    interactive,
    outboundLinks: outbound,
    ...(forms.length ? { forms } : {}),
    ...(inputs.length ? { inputs } : {}),
    ...(controls.length ? { controls } : {}),
    authGated: opts.authGated,
    ...(opts.fromSitemap ? { sitemapOnly: true } : {}),
  };
}

export function signedInSummary(
  url: string,
  controls: Array<{ label: string }>,
  interactive: SiteMapInteractive[] = [],
): string {
  const path = pathOf(url);
  const listed = controls.map(control => control.label.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const names = listed.length > 0 ? listed : interactive.map(item => item.label.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const unique = uniqueLabels(names);
  const labels = unique.slice(0, 8);
  if (names.length === 0) {
    return `Signed-in page ${path}. No interactive controls were in the DOM after the page settled.`;
  }
  const shown = labels.map(label => `"${label}"`).join(', ');
  const more = unique.length > labels.length ? `, …` : '';
  return `Signed-in page ${path}. ${names.length} control${names.length === 1 ? '' : 's'}, including ${shown}${more}.`;
}

function interactiveFromStructure(
  controls: SiteMapControl[],
  forms: SiteMapForm[],
  inputs: SiteMapFormInput[],
): SiteMapInteractive[] {
  const items: SiteMapInteractive[] = [];
  const push = (kind: SiteMapInteractive['kind'], label: string) => {
    const text = label.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!text || items.length >= 10) return;
    if (items.some(item => item.kind === kind && item.label === text)) return;
    items.push({ kind, label: text });
  };
  for (const control of controls) {
    if (control.kind === 'button' || control.kind === 'link') push(control.kind, control.label);
  }
  for (const form of forms) {
    push('form', form.submitLabel || form.fields.slice(0, 3).join(', ') || 'form');
  }
  for (const input of inputs) {
    const type = (input.type || '').toLowerCase();
    if (type === 'password' || type === 'hidden') continue;
    push('input', input.label || input.name || input.placeholder || input.type || 'input');
  }
  return items;
}

function stripControl(control: SiteMapControl): SiteMapControl {
  return {
    kind: control.kind,
    label: control.label.replace(/\s+/g, ' ').trim().slice(0, 80),
    ...(control.href ? { href: signedInPageUrl(control.href) } : {}),
    ...(control.disabled ? { disabled: true } : {}),
  };
}

function stripForm(form: SiteMapForm): SiteMapForm {
  return {
    ...form,
    ...(form.action ? { action: signedInPageUrl(form.action) } : {}),
    ...(form.inputs ? { inputs: form.inputs.map(stripInput) } : {}),
  };
}

function stripInput(input: SiteMapFormInput): SiteMapFormInput {
  const type = (input.type || '').toLowerCase();
  return {
    ...input,
    ...(type === 'password' ? { type: 'password' } : {}),
  };
}

function pathTitle(url: string): string {
  const path = pathOf(url);
  if (path === '/') return 'Home';
  const last = path.split('/').filter(Boolean).pop() || 'Home';
  const words = last.replace(/[-_]+/g, ' ').trim();
  if (!words) return 'Home';
  return words.replace(/\b\w/g, letter => letter.toUpperCase());
}

function pathOf(url: string): string {
  try {
    const path = new URL(url).pathname || '/';
    return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  } catch {
    return url || '/';
  }
}

function uniqueLabels(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const label = value.replace(/\s+/g, ' ').trim();
    const key = label.toLowerCase();
    if (!label || seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}
