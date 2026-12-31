/**
 * Same-origin login discovery helpers. These never type a password.
 * Cross-origin hrefs are ignored. Trigger labels that log out, sign up,
 * start OAuth, or pay are refused.
 */

import type { Frame, Page } from 'playwright';
import { activateFlutterSemantics } from '../browser/flutterSemantics.js';
import type { AuthOriginPolicy } from './contract.js';
import { sameSiteUrl } from './origins.js';

export const LOGIN_CONTROL_SELECTOR = 'input, button, [role="button"]:not(button), [role="textbox"]:not(input)';

const LOGIN_LABEL = /^(?:log[\s-]*in|sign[\s-]*in|login|signin|account)$/i;
const LOGIN_WORD = /\b(?:log[\s-]*in|sign[\s-]*in|login|signin|account)\b/i;
const LOGOUT_LABEL = /\b(?:log[\s-]*out|sign[\s-]*out|logout|signout)\b/i;
const SIGNUP_ONLY = /^(?:sign[\s-]*up|register|create(?:\s+an?)?\s+account|join(?:\s+now)?)$/i;
const SIGNUP_WORD = /\b(?:sign[\s-]*up|register|create(?:\s+an?)?\s+account)\b/i;
const OAUTH_LABEL = /\b(?:continue with|sign in with|log in with|login with|sign up with)\b|\b(?:google|github|apple|facebook|microsoft|twitter|okta|sso)\b/i;
const PAY_LABEL = /\b(?:checkout|payment|pay now|place order|add to cart|buy now|subscribe)\b/i;
const CONTINUE_LABEL = /^(?:next|continue|proceed|submit|sign[\s-]*in|log[\s-]*in|login|signin)$/i;
const CONTINUE_WORD = /\b(?:next|continue|proceed|submit)\b/i;
const SIGNIN_SWITCH = /^(?:log[\s-]*in|sign[\s-]*in|login|signin|already have an account\??(?:\s*(?:sign|log)[\s-]*in)?)$/i;
const SIGNIN_SWITCH_WORD = /\b(?:already have an account|sign[\s-]*in|log[\s-]*in)\b/i;
const SIGNUP_HEADING = /\b(?:create(?:\s+an?)?\s+account|sign[\s-]*up|register)\b/i;
const SEARCH_NAMES = new Set(['q', 's', 'search', 'query']);

export const COMMON_LOGIN_PATHS = ['/login', '/signin', '/sign-in', '/auth/login', '/account/login', '/users/sign_in'] as const;

export function normalizeLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** True when a control's accessible name is a sign-in trigger we may click. */
export function loginTriggerAllowed(name: string): boolean {
  const text = normalizeLabel(name);
  if (!text) return false;
  if (LOGOUT_LABEL.test(text) || PAY_LABEL.test(text) || OAUTH_LABEL.test(text)) return false;
  if (SIGNUP_ONLY.test(text)) return false;
  if (SIGNUP_WORD.test(text) && !LOGIN_WORD.test(text)) return false;
  return LOGIN_LABEL.test(text) || LOGIN_WORD.test(text);
}

export function continueTriggerAllowed(name: string): boolean {
  const text = normalizeLabel(name);
  if (!text) return false;
  if (LOGOUT_LABEL.test(text) || PAY_LABEL.test(text) || OAUTH_LABEL.test(text) || SIGNUP_ONLY.test(text)) return false;
  return CONTINUE_LABEL.test(text) || CONTINUE_WORD.test(text) || loginTriggerAllowed(text);
}

export function signInSwitchAllowed(name: string): boolean {
  const text = normalizeLabel(name);
  if (!text) return false;
  if (LOGOUT_LABEL.test(text) || OAUTH_LABEL.test(text) || PAY_LABEL.test(text)) return false;
  if (SIGNUP_ONLY.test(text)) return false;
  return SIGNIN_SWITCH.test(text) || SIGNIN_SWITCH_WORD.test(text) || LOGIN_LABEL.test(text);
}

function frameOnPolicy(frame: Frame, policy: AuthOriginPolicy): boolean {
  try { return sameSiteUrl(new URL(frame.url()), policy); }
  catch { return false; }
}

const PASSWORD_HINT = /password|passwd/i;

function fieldHints(field: { name: string; id: string; ariaLabel: string; label: string; placeholder: string; text: string }): string {
  return `${field.name} ${field.id} ${field.ariaLabel} ${field.label} ${field.placeholder} ${field.text}`;
}

export function isPasswordControl(field: {
  tag: string;
  type: string;
  role: string;
  name: string;
  id: string;
  ariaLabel: string;
  label: string;
  placeholder: string;
  text: string;
}): boolean {
  if (field.tag === 'input' && field.type === 'password') return true;
  if (field.role === 'textbox' && PASSWORD_HINT.test(fieldHints(field))) return true;
  return false;
}

function isUsernameControl(field: { tag: string; role: string }): boolean {
  return field.tag === 'input' || field.role === 'textbox';
}

/** Visible, enabled, non-aria-hidden, non-zero-size. Offscreen honeypots fail. */
export async function controlShown(locator: ReturnType<Frame['locator']>): Promise<boolean> {
  return locator.evaluate(el => {
    const node = el as HTMLElement;
    if (node.closest('[aria-hidden="true"]')) return false;
    if (node.getAttribute('aria-hidden') === 'true') return false;
    const flutterEdit = Boolean(node.closest('flt-text-editing-host'));
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (!flutterEdit && Number(style.opacity) === 0) return false;
    const box = node.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    if (box.right < 0 || box.bottom < 0 || box.left < -40 || box.top < -40) return false;
    return true;
  }).catch(() => false);
}

export async function visiblePasswordCount(page: Page, policy: AuthOriginPolicy): Promise<number> {
  await activateFlutterSemantics(page);
  let count = 0;
  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const fields = await surfaceFields(frame);
    const visible = fields.filter(field => field.visible && field.enabled && isPasswordControl(field));
    const inputs = visible.filter(field => field.tag === 'input' && field.type === 'password');
    count += (inputs.length ? inputs : visible).length;
  }
  return count;
}

interface SurfaceField {
  index: number;
  tag: string;
  type: string;
  name: string;
  id: string;
  autocomplete: string;
  role: string;
  placeholder: string;
  ariaLabel: string;
  label: string;
  text: string;
  inSearch: boolean;
  visible: boolean;
  enabled: boolean;
}

async function surfaceFields(frame: Frame): Promise<SurfaceField[]> {
  return frame.locator(LOGIN_CONTROL_SELECTOR).evaluateAll(elements => elements.map((el, index) => {
    const input = el as HTMLInputElement;
    const form = input.form ?? el.closest('form');
    const formRole = form?.getAttribute('role') || '';
    const action = form?.getAttribute('action') || '';
    const labelEl = input.labels && input.labels.length ? input.labels[0] : el.closest('label');
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const flutterEdit = Boolean(el.closest('flt-text-editing-host'));
    const hidden = Boolean(el.closest('[aria-hidden="true"]'))
      || el.getAttribute('aria-hidden') === 'true'
      || style.display === 'none'
      || style.visibility === 'hidden'
      || style.visibility === 'collapse'
      || (!flutterEdit && Number(style.opacity) === 0)
      || box.width <= 0
      || box.height <= 0
      || box.right < 0
      || box.bottom < 0
      || box.left < -40
      || box.top < -40;
    const ariaDisabled = el.getAttribute('aria-disabled') === 'true';
    return {
      index,
      tag: el.tagName.toLowerCase(),
      type: (el.getAttribute('type') || (el.tagName === 'BUTTON' ? 'submit' : (el.getAttribute('role') === 'textbox' && /password|passwd/i.test(`${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`) ? 'password' : 'text'))).toLowerCase(),
      name: el.getAttribute('name') || '',
      id: el.id || '',
      autocomplete: (el.getAttribute('autocomplete') || '').toLowerCase(),
      role: el.getAttribute('role') || '',
      placeholder: el.getAttribute('placeholder') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      label: (labelEl?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      text: ((el as HTMLElement).innerText || el.getAttribute('value') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      inSearch: formRole === 'search' || Boolean(el.closest('[role="search"]')) || /(?:^|\/)search(?:\/|$|\?)/i.test(action),
      visible: !hidden,
      enabled: !input.disabled && !input.readOnly && !ariaDisabled,
    };
  })).catch(() => [] as SurfaceField[]);
}

function searchControl(field: SurfaceField): boolean {
  if (field.type === 'search' || field.role === 'search' || field.inSearch) return true;
  return SEARCH_NAMES.has(field.name.toLowerCase()) || SEARCH_NAMES.has(field.id.toLowerCase());
}

function usernameScore(field: SurfaceField): number {
  if (!field.visible || !field.enabled || !isUsernameControl(field) || searchControl(field)) return -1;
  if (isPasswordControl(field)) return -1;
  if (['hidden', 'password', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'range', 'color'].includes(field.type)) return -1;
  let score = 0;
  if (field.type === 'email') score += 50;
  if (field.autocomplete === 'username' || field.autocomplete === 'email') score += 40;
  const hints = `${field.name} ${field.id} ${field.ariaLabel} ${field.label} ${field.placeholder}`;
  if (/email/i.test(hints)) score += 30;
  else if (/user|login/i.test(hints)) score += 25;
  else if (/phone|tel/i.test(hints) || field.type === 'tel') score += 20;
  return score;
}

function accessibleName(field: SurfaceField): string {
  return normalizeLabel(field.ariaLabel || field.text || field.label || field.placeholder);
}

export async function hasUsernameStep(page: Page, policy: AuthOriginPolicy): Promise<boolean> {
  await activateFlutterSemantics(page);
  if (await visiblePasswordCount(page, policy) > 0) return false;
  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const fields = await surfaceFields(frame);
    const users = fields.filter(field => usernameScore(field) >= 40);
    const continues = fields.filter(field => field.visible && field.enabled && continueTriggerAllowed(accessibleName(field)));
    if (users.length && continues.length) return true;
  }
  return false;
}

export async function hasLoginSurface(page: Page, policy: AuthOriginPolicy): Promise<boolean> {
  await activateFlutterSemantics(page);
  if (await visiblePasswordCount(page, policy) > 0) return true;
  return hasUsernameStep(page, policy);
}

export async function looksLikeSignup(page: Page, policy: AuthOriginPolicy): Promise<boolean> {
  const passwords = await visiblePasswordCount(page, policy);
  if (passwords > 1) return true;
  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const snapshot = await frame.evaluate(() => {
      const heading = Array.from(document.querySelectorAll('h1, h2, h3, [role="heading"]'))
        .map(node => (node.textContent || '').replace(/\s+/g, ' ').trim())
        .join(' ');
      const selected = Array.from(document.querySelectorAll('[aria-selected="true"], [aria-current="page"], .active, [data-state="active"]'))
        .map(node => (node.textContent || '').replace(/\s+/g, ' ').trim())
        .join(' ');
      return { heading, selected, text: (document.body?.innerText || '').slice(0, 400) };
    }).catch(() => ({ heading: '', selected: '', text: '' }));
    if (SIGNUP_HEADING.test(snapshot.heading) || SIGNUP_HEADING.test(snapshot.selected)) return true;
    const fields = await surfaceFields(frame);
    if (fields.some(field => field.visible && /confirm|repeat|retype/i.test(`${field.name} ${field.id} ${field.label} ${field.placeholder}`))) {
      return true;
    }
    if (fields.some(field => field.visible && SIGNUP_ONLY.test(accessibleName(field)))) return true;
  }
  return false;
}

const SWITCH_SELECTOR = 'button, [role="button"], [role="tab"], a[href], [role="link"]';

async function clickSignInSwitch(page: Page, policy: AuthOriginPolicy, timeout: number): Promise<boolean> {
  let best: { frame: Frame; index: number; score: number } | undefined;
  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const candidates = await frame.locator(SWITCH_SELECTOR).evaluateAll(elements => elements.map((el, index) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const hidden = Boolean(el.closest('[aria-hidden="true"]'))
        || el.getAttribute('aria-hidden') === 'true'
        || style.display === 'none'
        || style.visibility === 'hidden'
        || Number(style.opacity) === 0
        || box.width <= 0
        || box.height <= 0
        || box.left < -40
        || box.top < -40;
      const disabled = (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true';
      const inAuth = Boolean(el.closest('form, [role="dialog"], [role="alertdialog"], dialog, main, [data-auth], .modal, .drawer, [role="tablist"]'));
      const type = (el.getAttribute('type') || (el.tagName === 'BUTTON' ? 'submit' : '')).toLowerCase();
      const submitsForm = (el.tagName === 'BUTTON' || el.tagName === 'INPUT') && type === 'submit' && el.getAttribute('role') !== 'tab';
      return {
        index,
        text: ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('value') || '').replace(/\s+/g, ' ').trim().slice(0, 160),
        visible: !hidden,
        enabled: !disabled,
        inAuth,
        submitsForm,
      };
    })).catch(() => [] as Array<{ index: number; text: string; visible: boolean; enabled: boolean; inAuth: boolean; submitsForm: boolean }>);
    for (const candidate of candidates) {
      if (!candidate.visible || !candidate.enabled || candidate.submitsForm || !signInSwitchAllowed(candidate.text)) continue;
      let score = candidate.inAuth ? 40 : 10;
      if (LOGIN_LABEL.test(candidate.text) || SIGNIN_SWITCH.test(candidate.text)) score += 20;
      if (!best || score > best.score) best = { frame, index: candidate.index, score };
    }
  }
  if (!best) return false;
  try {
    await best.frame.locator(SWITCH_SELECTOR).nth(best.index).click({ timeout });
    return true;
  } catch {
    return false;
  }
}

export async function clickLoginTrigger(page: Page, policy: AuthOriginPolicy, timeout: number): Promise<boolean> {
  let best: { frame: Frame; index: number; score: number; order: number } | undefined;
  let order = 0;
  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const fields = await surfaceFields(frame);
    for (const field of fields) {
      const current = order;
      order += 1;
      if (!field.visible || !field.enabled) continue;
      const isButton = field.tag === 'button' || field.role === 'button' || (field.tag === 'input' && (field.type === 'button' || field.type === 'submit'));
      if (!isButton) continue;
      const name = accessibleName(field);
      if (!loginTriggerAllowed(name)) continue;
      let score = 20;
      if (LOGIN_LABEL.test(name)) score += 40;
      if (/^(?:log[\s-]*in|sign[\s-]*in|login|signin)$/i.test(name)) score += 10;
      if (!best || score > best.score || (score === best.score && current < best.order)) {
        best = { frame, index: field.index, score, order: current };
      }
    }
  }
  if (!best) return false;
  try {
    await best.frame.locator(LOGIN_CONTROL_SELECTOR).nth(best.index).click({ timeout });
    return true;
  } catch {
    return false;
  }
}

export async function switchSignupToSignin(page: Page, policy: AuthOriginPolicy, timeout: number): Promise<boolean> {
  if (!(await looksLikeSignup(page, policy))) return false;
  return clickSignInSwitch(page, policy, timeout);
}

export async function advanceUsernameStep(
  page: Page,
  policy: AuthOriginPolicy,
  username: string,
  timeout: number,
): Promise<{ ok: true } | { ok: false; reason: 'username_field_not_found' | 'submit_not_found' | 'field_not_interactable' | 'password_field_not_found' }> {
  if (await visiblePasswordCount(page, policy) > 0) return { ok: true };
  if (!(await hasUsernameStep(page, policy))) return { ok: false, reason: 'password_field_not_found' };

  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const fields = await surfaceFields(frame);
    const ranked = fields
      .map(field => ({ field, score: usernameScore(field) }))
      .filter(item => item.score >= 40)
      .sort((a, b) => b.score - a.score);
    if (!ranked.length) continue;
    if (ranked.length > 1 && ranked[0]!.score - ranked[1]!.score < 15) {
      return { ok: false, reason: 'username_field_not_found' };
    }
    const continues = fields.filter(field => field.visible && field.enabled && continueTriggerAllowed(accessibleName(field)));
    if (!continues.length) return { ok: false, reason: 'submit_not_found' };
    const chosen = ranked[0]!.field;
    const submit = continues.sort((a, b) => a.index - b.index)[0]!;
    const controls = frame.locator(LOGIN_CONTROL_SELECTOR);
    if (!(await fillLoginControl(frame, chosen.index, username, timeout))) {
      return { ok: false, reason: 'field_not_interactable' };
    }
    if (!(await loginControlHasValue(frame, chosen.index, username))) {
      return { ok: false, reason: 'field_not_interactable' };
    }
    try {
      await controls.nth(submit.index).click({ timeout });
    } catch {
      return { ok: false, reason: 'submit_not_found' };
    }
    const budget = Math.min(timeout, 8_000);
    const started = Date.now();
    while (Date.now() - started < budget) {
      if (await visiblePasswordCount(page, policy) > 0) return { ok: true };
      await page.waitForTimeout(100);
    }
    return { ok: false, reason: 'password_field_not_found' };
  }
  return { ok: false, reason: 'password_field_not_found' };
}

export async function waitForLoginSurface(page: Page, policy: AuthOriginPolicy, timeout: number): Promise<boolean> {
  const budget = Math.min(timeout, 8_000);
  const started = Date.now();
  while (Date.now() - started < budget) {
    await activateFlutterSemantics(page);
    if (await hasLoginSurface(page, policy)) return true;
    await page.waitForTimeout(100);
  }
  await activateFlutterSemantics(page);
  return hasLoginSurface(page, policy);
}

/** Fill a login control, including a Flutter semantics textbox that materializes an `<input>`. */
export async function fillLoginControl(frame: Frame, index: number, value: string, timeout: number): Promise<boolean> {
  const control = frame.locator(LOGIN_CONTROL_SELECTOR).nth(index);
  const tag = await control.evaluate(el => el.tagName.toLowerCase()).catch(() => '');
  try {
    if (tag === 'input' || tag === 'textarea') {
      await control.fill(value, { timeout });
      return true;
    }
    await control.click({ timeout, force: true });
    const input = await waitForFlutterEditingInput(frame, timeout);
    if (!input) return false;
    await input.fill(value, { timeout });
    return true;
  } catch {
    return false;
  }
}

export async function loginControlHasValue(frame: Frame, index: number, expected: string): Promise<boolean> {
  const control = frame.locator(LOGIN_CONTROL_SELECTOR).nth(index);
  const direct = await control.evaluate((el, value) => (el as HTMLInputElement).value === value, expected).catch(() => false);
  if (direct) return true;
  return frame.locator('flt-text-editing-host input, input:focus').evaluateAll((elements, value) => {
    return elements.some(el => (el as HTMLInputElement).value === value);
  }, expected).catch(() => false);
}

async function waitForFlutterEditingInput(frame: Frame, timeout: number) {
  const budget = Math.min(timeout, 1_800);
  const started = Date.now();
  while (Date.now() - started < budget) {
    const focused = frame.locator('flt-text-editing-host input, input:focus').first();
    if (await focused.count().catch(() => 0)) return focused;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const fallback = frame.locator('flt-text-editing-host input, input[type="password"], input[type="email"], input[type="text"]').first();
  if (await fallback.count().catch(() => 0)) return fallback;
  return undefined;
}

export async function usernameAlreadyPresent(page: Page, policy: AuthOriginPolicy, username: string): Promise<boolean> {
  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const found = await frame.locator('input').evaluateAll((elements, expected) => {
      return elements.some(el => {
        const input = el as HTMLInputElement;
        if (input.type === 'password' || input.type === 'hidden') return false;
        return input.value === expected;
      });
    }, username).catch(() => false);
    if (found) return true;
  }
  return false;
}
