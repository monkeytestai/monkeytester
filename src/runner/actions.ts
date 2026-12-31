/**
 * Translate a plan step into a Playwright action, execute it, and capture a
 * stable locator (role, name, text, test id, CSS fallback) for later replay.
 */

import type { Locator, Page } from 'playwright';
import { activateFlutterSemantics } from '../browser/flutterSemantics.js';
import { z } from 'zod';
import { clipText, coerceEnum, coerceToString, unwrapModelObject } from '../llm/coerce.js';
import type { LLM } from '../llm/index.js';
import type {
  TestFlow,
  TestStep,
  StepStatus,
  TraceLocator,
  TraceLocatorStrategy,
} from '../types.js';
import { isAutomationFault } from '../automation/signatures.js';
import {
  bareControlName,
  impliedType,
  locateActionTarget,
  nameIsSubmitControl,
  pageFn,
  wordingAsksForSubmit,
  type LocateHit,
} from './locate.js';
import {
  authRedirectObservation,
  authRedirectSuggestion,
  classifyDocumentRedirect,
  waitForSettledLocation,
} from '../explorer/authRedirect.js';
import { MODEL_CREDENTIAL_RULE } from '../auth/contract.js';
import { redactValue, secretsFor } from '../auth/redact.js';
import { absorbPageSecrets } from '../auth/secrets.js';
import { blockSensitiveClick, contactAbortOutcome, isOauthNavigation, refreshFormActions, submissionPolicy } from './sensitive.js';
import { applicationContextBlock } from '../context.js';
import { isMalformedEmailValue, readLiveEmailValue, rememberTypedEmail } from './malformedEmail.js';

const ACTION_TOOLS = ['click', 'fill', 'goto', 'wait', 'assert_text', 'press', 'noop'] as const;
const ACTION_LOCATORS = ['css', 'role', 'text', 'placeholder', 'label', 'testid'] as const;

const TOOL_ALIASES: Record<string, typeof ACTION_TOOLS[number]> = {
  type: 'fill',
  input: 'fill',
  fill_in: 'fill',
  navigate: 'goto',
  open: 'goto',
  visit: 'goto',
  assert: 'assert_text',
  asserttext: 'assert_text',
  check_text: 'assert_text',
  keypress: 'press',
  key: 'press',
  none: 'noop',
  skip: 'noop',
  tap: 'click',
  wait_for: 'wait',
};

const LOCATOR_ALIASES: Record<string, typeof ACTION_LOCATORS[number]> = {
  css_selector: 'css',
  selector: 'css',
  visible_text: 'text',
  test_id: 'testid',
  data_testid: 'testid',
  aria_label: 'label',
};

function coerceActionInput(value: unknown): unknown {
  const unwrapped = unwrapModelObject(value, ['tool', 'action', 'target', 'selector']);
  if (!unwrapped || typeof unwrapped !== 'object' || Array.isArray(unwrapped)) return unwrapped;
  const record = unwrapped as Record<string, unknown>;
  const tool = coerceEnum(record.tool ?? record.action, ACTION_TOOLS, TOOL_ALIASES);
  const locator = coerceEnum(record.locator ?? record.strategy, ACTION_LOCATORS, LOCATOR_ALIASES);
  const target = coerceToString(record.target ?? record.selector ?? record.url ?? record.element);
  const rawFilled = record.value ?? record.input ?? record.key;
  // Empty string is a real fill value (clear the field). coerceToString
  // drops "", so keep it here instead of falling through to a sample.
  const filled = rawFilled === '' ? '' : coerceToString(rawFilled);
  const rationale = coerceToString(record.rationale ?? record.reason);
  return {
    ...(tool ? { tool } : {}),
    ...(locator ? { locator } : {}),
    ...(target ? { target } : {}),
    ...(filled !== undefined ? { value: filled } : {}),
    ...(rationale ? { rationale: clipText(rationale, 400) } : {}),
  };
}

/** True when the fill is an explicit malformed-email probe, not a happy-path sample. */
export function requestedMalformedEmail(value: string | undefined, intent?: string): boolean {
  const given = (value || '').trim();
  const blob = `${intent || ''} ${given}`;
  if (/\bnot-an-email\b/i.test(blob)) return true;
  if (!given) return false;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(given)) return false;
  return /\b(invalid|malformed|bad)\b.{0,24}\bemail\b|\bemail\b.{0,24}\b(invalid|malformed)\b/i.test(intent || '');
}

/** Step wording that asks to clear a field or leave it empty. */
export function fillAsksToClear(text: string | undefined): boolean {
  const blob = (text || '').replace(/\s+/g, ' ').trim();
  if (!blob) return false;
  if (/\bwith\s+["“]\s*["”]/.test(blob)) return true;
  return /\b(clear(?:\s+the)?(?:\s+(?:["“][^"”]+["”]|\w+)){0,4}\s+(?:field|input|box)|leave(?:\s+(?:the\s+)?(?:["“][^"”]+["”]|\w+)){0,4}\s+(?:empty|blank)|empty string|pass(?:es|ing)?\s+(?:an?\s+)?empty)\b/i.test(blob);
}

export const ActionSchema = z.preprocess(coerceActionInput, z.object({
  tool: z.enum(ACTION_TOOLS),
  /** CSS selector, URL (for goto), test id, or text snippet (for assert_text). */
  target: z.string().optional(),
  /** Value to type (for fill) or key chord (for press). */
  value: z.string().optional(),
  /**
   * Locator strategy hint. Role / text / label / testid survive DOM reshuffles
   * better than a raw CSS selector.
   */
  locator: z.enum(ACTION_LOCATORS).optional(),
  /** One-sentence explanation, useful for the report timeline. */
  rationale: z.string().optional(),
}));

export type ResolvedAction = z.infer<typeof ActionSchema> & {
  /**
   * When true, `value` is typed as given. Auth-negative checks use this so
   * an invalid email is not rewritten into `qa@example.com`.
   */
  preserveValue?: boolean;
  /**
   * The step asked for a button or a Search/Submit/Go control. Set when a
   * click resolves, so a later retarget onto a text field still knows.
   * Internal. Not part of the public step result.
   */
  buttonIntent?: boolean;
};

export interface PageSkeletonForLLM {
  url: string;
  title: string;
  headings: string[];
  buttons: string[];
  links: { text: string; href: string }[];
  inputs: {
    label?: string;
    placeholder?: string;
    name?: string;
    id?: string;
    type?: string;
    preceding?: string;
    heading?: string;
  }[];
}

/**
 * Execute a step whose wording names a control that is already on screen.
 *
 * `Click "Save order"` and `Fill the "email" field` do not need a model.
 * A step that does not quote a visible label returns null and the caller
 * falls through to `resolveAction`.
 */
export function directActionFromStep(
  action: string,
  skeleton: PageSkeletonForLLM,
  explicitValue?: string,
): ResolvedAction | null {
  if (stepAsksForBrowserBack(action)) {
    return {
      tool: 'press',
      value: 'Alt+ArrowLeft',
      rationale: 'Browser back uses history navigation.',
    };
  }

  if (stepAsksToSubmitSearch(action)) {
    const search = skeleton.inputs.find(item =>
      (item.type || '').toLowerCase() === 'search'
      || /\b(search|query|^q$)\b/i.test(`${item.label || ''} ${item.name || ''} ${item.placeholder || ''}`),
    );
    if (search) {
      const filled = fillActionForInput(search, undefined, 'Submit the search with Enter.');
      return {
        tool: 'press',
        locator: filled.locator,
        target: filled.target,
        value: 'Enter',
        rationale: 'Submit the search with Enter on the filled search field.',
      };
    }
    const button = skeleton.buttons.find(label => /^(search|submit|go|find)$/i.test(label.trim()));
    if (button) return clickAction('button', button);
    return {
      tool: 'press',
      value: 'Enter',
      rationale: 'Submit the search with Enter.',
    };
  }

  const keyed = action.match(/\bpress\s+(Enter|Return|Tab|Escape|Esc|Space)\s+on\s+(?:the\s+)?["“]([^"”]+)["”]\s+field/i);
  if (keyed) {
    const key = pressKeyName(keyed[1]);
    const field = keyed[2].trim();
    const input = findInput(skeleton.inputs, field);
    if (!input) return null;
    const filled = fillActionForInput(input, undefined, `Press ${key} on "${field}".`);
    return {
      tool: 'press',
      locator: filled.locator,
      target: filled.target,
      value: key,
      rationale: `Press ${key} on the "${field}" field.`,
    };
  }

  const fill = action.match(/\bfill(?:\s+in)?\s+the\s+["“]([^"”]+)["”]\s+field/i);
  if (fill) {
    const field = fill[1].trim();
    const inline = action.match(/\bwith\s+["“]([^"”]*)["”]/i)?.[1];
    const cleared = fillAsksToClear(action);
    const value = explicitValue ?? inline ?? (cleared ? '' : undefined);
    const nameHint = action.match(/\bname\s*=\s*["“']([^"”']+)["”']/i)?.[1]?.trim();
    const typeHint = action.match(/input\[type=(?:"|')?([a-z0-9-]+)/i)?.[1]?.toLowerCase();
    const typed = typeHint
      ? skeleton.inputs.filter(item => (item.type || '').toLowerCase() === typeHint)
      : [];
    const input = (nameHint && findInput(skeleton.inputs, nameHint))
      || findInput(skeleton.inputs, field)
      || (typed.length === 1 ? typed[0] : undefined);
    if (!input) return null;
    const preserve = value !== undefined || cleared || requestedMalformedEmail(value, action);
    return fillActionForInput(input, value, `Field "${field}" is on the page.`, preserve);
  }

  const quoted = action.match(/(?:click|press|tap)(?:ing)?\s+(?:the\s+)?["“]([^"”]+)["”]/i);
  const plain = action.match(/^(?:please\s+)?(?:click|press|tap)\s+(?:the\s+)?(.+?)(?:\s+(?:button|link))?[.!]?\s*$/i);
  const label = (quoted?.[1] || (plain && matchesControl(skeleton, plain[1].trim()) ? plain[1].trim() : '')).trim();
  if (!label) return null;

  const wantsLink = /\blink\b/i.test(action) && !/\bbutton\b/i.test(action);
  const button = findText(skeleton.buttons, label);
  const link = skeleton.links.find(item => item.text.trim().toLowerCase() === label.toLowerCase());
  if (wantsLink && link) {
    return clickAction('link', link.text);
  }
  if (button && !wantsLink) return clickAction('button', button);
  if (link) return clickAction('link', link.text);
  if (button) return clickAction('button', button);
  return null;
}

/**
 * A click whose job is to press a button or submit. The bare target
 * (`Search`), a role prefix (`button:Search`, `textbox:Find`), a quoted
 * label, or the step description can all name it. Search, Submit, Go, and
 * Find count. The resolved element decides what happens: a text field is
 * never clicked as if it were that button.
 */
export function clickAsksForButton(text: string | undefined, action?: ResolvedAction): boolean {
  if (action?.buttonIntent) return true;
  const target = action?.target || '';
  if (/^button\s*:/i.test(target)) return true;
  if (nameIsSubmitControl(bareControlName(target))) return true;
  if (wordingAsksForSubmit(text)) return true;
  return wordingAsksForSubmit(action?.rationale);
}

function pressKeyName(raw: string): string {
  const key = raw.toLowerCase();
  if (key === 'return' || key === 'enter') return 'Enter';
  if (key === 'esc' || key === 'escape') return 'Escape';
  if (key === 'tab') return 'Tab';
  if (key === 'space') return 'Space';
  return raw;
}

/** Headless Linux Chromium ignores Alt/Meta+ArrowLeft as browser Back. */
export function isBrowserBackShortcut(raw: string | undefined): boolean {
  const key = (raw || '').replace(/\s+/g, '').toLowerCase();
  if (!key) return false;
  return /^(alt|meta|cmd|command|control|ctrl)\+(arrowleft|left)$/.test(key)
    || key === 'browserback'
    || key === 'goback';
}

export function stepAsksToSubmitSearch(text: string | undefined): boolean {
  const value = (text || '').replace(/\s+/g, ' ').trim();
  return /^(?:please\s+)?submit(?:\s+the)?\s+search[.!]?$/i.test(value);
}

export function stepAsksForBrowserBack(text: string | undefined): boolean {
  const value = text || '';
  if (!value.trim()) return false;
  if (isBrowserBackShortcut(value)) return true;
  if (/\b(?:alt|meta|cmd|command|control|ctrl)\s*\+\s*(?:arrow)?left\b/i.test(value)) return true;
  return /\b(?:browser back|history back|go back(?: to the previous page)?|navigate back)\b/i.test(value);
}

const CLICK_INTENT_STOP = new Set([
  'the', 'a', 'an', 'card', 'link', 'button', 'item', 'article', 'post', 'page',
  'click', 'open', 'tap', 'press', 'this', 'that', 'visible', 'first', 'next',
]);

export function intendedClickLabel(intent: string | undefined, action?: ResolvedAction): string {
  const quoted = (intent || '').match(/["“]([^"”]{2,80})["”]/)?.[1]?.trim();
  if (quoted) return quoted;
  const named = (intent || '').match(/\b(?:click|open|tap)\s+(?:the\s+)?(.+?)(?:\s+(?:card|link|button|article))?[.!]?\s*$/i)?.[1]?.trim();
  const cleaned = (named || '').replace(/^(?:button|link|card|article)\s+/i, '').replace(/^["“]|["”]$/g, '').trim();
  if (cleaned && cleaned.length >= 3 && !looksLikeCssSelector(cleaned)) return cleaned;
  const target = (action?.target || '').replace(/^(?:role\s*:\s*)?(?:button|link|text)\s*:\s*/i, '').trim();
  if (target && !looksLikeCssSelector(target)) return target;
  return '';
}

export function clickTargetMatchesIntent(
  actual: { text?: string; aria?: string; href?: string },
  intended: string,
): boolean {
  const needle = intended.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!needle) return true;
  const hay = `${actual.text || ''} ${actual.aria || ''} ${actual.href || ''}`.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!hay) return true;
  if (hay.includes(needle) || (actual.text || '').toLowerCase().includes(needle)) return true;
  const tokens = needle.split(/[^a-z0-9]+/).filter(token => token.length > 3 && !CLICK_INTENT_STOP.has(token));
  if (tokens.length === 0) return true;
  const hits = tokens.filter(token => hay.includes(token));
  return hits.length >= Math.ceil(tokens.length / 2);
}

function looksLikeCssSelector(value: string): boolean {
  return /[.#\[]/.test(value) || /:nth-|:first-|:last-|>/.test(value);
}

function clickAction(role: 'button' | 'link', label: string): ResolvedAction {
  return {
    tool: 'click',
    locator: 'role',
    target: `${role}:${label}`,
    rationale: `${role} "${label}" is on the page.`,
  };
}

function matchesControl(skeleton: PageSkeletonForLLM, label: string): boolean {
  return Boolean(findText(skeleton.buttons, label) || skeleton.links.some(link => link.text.trim().toLowerCase() === label.toLowerCase()));
}

function findText(values: string[], label: string): string | undefined {
  const needle = label.trim().toLowerCase();
  return values.find(value => value.trim().toLowerCase() === needle);
}

/**
 * A model often answers `placeholder:Email` for a box whose only identity is
 * its label or `name`. Prefer those. Placeholder remains when it is all the
 * page exposed.
 */
export function groundFillAction(
  action: ResolvedAction,
  skeleton: PageSkeletonForLLM,
): ResolvedAction {
  if (action.tool !== 'fill') return action;
  if (action.locator === 'role' || action.locator === 'testid') return action;
  const wanted = (action.target || '').trim();
  if (!wanted) return action;
  if (action.locator === 'css' && (inputByNameSelector(skeleton.inputs, wanted) || /[[\]#.=]/.test(wanted))) {
    const known = inputByNameSelector(skeleton.inputs, wanted);
    if (!known) return action;
    const value = action.preserveValue || requestedMalformedEmail(action.value)
      ? (action.value ?? '')
      : valueForInput(known, action.value);
    return action.value === value ? action : { ...action, value };
  }

  const placeholderOnly = action.locator === 'placeholder'
    ? findInput(skeleton.inputs, wanted, 'placeholder')
    : undefined;
  if (placeholderOnly && !placeholderOnly.label && !placeholderOnly.name) {
    const value = action.preserveValue || requestedMalformedEmail(action.value)
      ? (action.value ?? '')
      : valueForInput(placeholderOnly, action.value);
    return value === action.value ? action : { ...action, value };
  }

  const input = placeholderOnly || findInput(skeleton.inputs, wanted);
  if (!input) return action;
  if (!input.label && !input.name && !input.id && !input.placeholder && !input.type && !input.preceding) return action;

  const preserve = Boolean(action.preserveValue || requestedMalformedEmail(action.value));
  const grounded = fillActionForInput(input, action.value, action.rationale, preserve);
  const withValue = action.value === grounded.value && Boolean(action.preserveValue) === Boolean(grounded.preserveValue)
    ? action
    : { ...action, value: grounded.value, ...(preserve ? { preserveValue: true as const } : {}) };
  if (action.locator === grounded.locator && action.target === grounded.target) return withValue;
  const inventedPlaceholder = action.locator === 'placeholder';
  const labelMiss = action.locator === 'label' && !(input.label && sameField(input.label, wanted) && action.target === input.label);
  const bareCss = !action.locator || (action.locator === 'css' && !/[[\]#.=]/.test(wanted));
  if (!inventedPlaceholder && !labelMiss && !bareCss) return withValue;
  return {
    ...withValue,
    locator: grounded.locator,
    target: grounded.target,
    rationale: grounded.rationale,
  };
}

function fillActionForInput(
  input: PageSkeletonForLLM['inputs'][number],
  value: string | undefined,
  rationale?: string,
  preserve = false,
): ResolvedAction {
  const sample = preserve ? (value ?? '') : valueForInput(input, value);
  const preserved = preserve ? { preserveValue: true as const } : {};
  if (input.label) {
    return {
      tool: 'fill',
      locator: 'label',
      target: input.label,
      value: sample,
      rationale: rationale || `Label "${input.label}" is on the page.`,
      ...preserved,
    };
  }
  if (input.name) {
    return {
      tool: 'fill',
      locator: 'css',
      target: nameSelector(input.name),
      value: sample,
      rationale: rationale || `Input name "${input.name}" is on the page.`,
      ...preserved,
    };
  }
  if (input.id) {
    return {
      tool: 'fill',
      locator: 'css',
      target: `#${input.id.replace(/\\/g, '\\\\')}`,
      value: sample,
      rationale: rationale || `Input id "${input.id}" is on the page.`,
      ...preserved,
    };
  }
  if (input.placeholder) {
    return {
      tool: 'fill',
      locator: 'placeholder',
      target: input.placeholder,
      value: sample,
      rationale: rationale || `Placeholder "${input.placeholder}" is on the page.`,
      ...preserved,
    };
  }
  if (input.type && input.type !== 'text') {
    const target = input.type === 'textarea' || input.type === 'select'
      ? input.type
      : `input[type="${input.type}"]`;
    return {
      tool: 'fill',
      locator: 'css',
      target,
      value: sample,
      rationale: rationale || `Input type "${input.type}" is on the page.`,
      ...preserved,
    };
  }
  return {
    tool: 'fill',
    locator: 'placeholder',
    target: input.placeholder || '',
    value: sample,
    rationale: rationale || `Placeholder "${input.placeholder}" is on the page.`,
    ...preserved,
  };
}

function findInput(
  inputs: PageSkeletonForLLM['inputs'],
  wanted: string,
  only?: 'label' | 'name' | 'placeholder',
): PageSkeletonForLLM['inputs'][number] | undefined {
  const keys = only ? [only] : (['name', 'label', 'placeholder', 'id', 'preceding'] as const);
  const exact = inputs.find(input => keys.some(key => sameField(input[key], wanted)));
  if (exact || only) return exact;
  const loose = inputs.filter(input => looseField(input, wanted));
  return loose.length === 1 ? loose[0] : undefined;
}

function looseField(input: PageSkeletonForLLM['inputs'][number], wanted: string): boolean {
  const implied = impliedType(wanted);
  const type = (input.type || '').toLowerCase();
  if (implied === 'number' && (type === 'number' || type === 'range')) return true;
  if (implied === 'text' && (type === 'text' || type === 'textarea' || type === 'email' || type === 'search' || type === 'tel' || type === 'url' || type === 'password')) return true;
  if (implied && implied !== 'text' && implied !== 'number' && type === implied) return true;
  const wantedTokens = wanted.toLowerCase().split(/[^a-z0-9]+/).filter(token => token.length > 1 && !['input', 'inputs', 'field', 'fields', 'box', 'the', 'control', 'element'].includes(token));
  if (wantedTokens.length === 0) return false;
  const hay = `${input.label || ''} ${input.name || ''} ${input.placeholder || ''} ${input.preceding || ''} ${input.heading || ''} ${input.type || ''}`.toLowerCase();
  return wantedTokens.every(token => hay.includes(token));
}

function inputByNameSelector(
  inputs: PageSkeletonForLLM['inputs'],
  target: string,
): PageSkeletonForLLM['inputs'][number] | undefined {
  return inputs.find(input => input.name && nameSelector(input.name) === target);
}

function sameField(value: string | undefined, wanted: string): boolean {
  return Boolean(value && value.trim().toLowerCase() === wanted.trim().toLowerCase());
}

function nameSelector(name: string): string {
  return `[name="${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
}

function sampleFieldValue(input: { label?: string; placeholder?: string; name?: string; type?: string }): string {
  return valueForInput(input);
}

/**
 * A value Playwright can type into this control.
 *
 * `input[type=number]` and `tel` always get digits. `555-0100` is not a
 * number, and Playwright throws "Cannot type text into input" if it is
 * typed into a number field. A caller-supplied value is kept when it
 * already matches the type, and rewritten when it does not.
 */
export function valueForInput(
  input: { label?: string; placeholder?: string; name?: string; type?: string },
  proposed?: string | null,
): string {
  const type = (input.type || '').toLowerCase();
  const blob = `${type} ${input.name || ''} ${input.label || ''} ${input.placeholder || ''}`.toLowerCase();
  // Fall back to a sample only when the caller omitted a value. An explicit
  // empty string clears the field for empty-submit validation.
  if (proposed === undefined || proposed === null) {
    return sampleForMissingValue(type, blob);
  }
  if (proposed.trim() === '') return '';
  const given = proposed.trim();

  if (type === 'number' || type === 'range') {
    return numericText(given, blob.includes('phone') || blob.includes('tel') ? '5550100' : '1');
  }
  if (type === 'tel') return numericText(given, '5550100');
  if (type === 'email' || (type !== 'number' && blob.includes('email'))) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(given)) return given;
    return 'qa@example.com';
  }
  if (type === 'url' || blob.includes('url') || blob.includes('website')) {
    if (/^https?:\/\//i.test(given)) return given;
    return 'https://example.com';
  }
  if (type === 'date' || (type !== 'datetime-local' && /\bdate\b/.test(blob))) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(given)) return given;
    return '2026-01-15';
  }
  if (type === 'datetime-local') {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(given)) return given;
    return '2026-01-15T09:00';
  }
  if (type === 'time') {
    if (/^\d{2}:\d{2}/.test(given)) return given;
    return '09:00';
  }
  if (type === 'month') return /^\d{4}-\d{2}$/.test(given) ? given : '2026-01';
  if (type === 'week') return /^\d{4}-W\d{2}$/.test(given) ? given : '2026-W03';
  if (type === 'color') return /^#[0-9a-f]{6}$/i.test(given) ? given : '#336699';
  if (type === 'password') return given.length >= 8 ? given : 'Test-password-1';
  if (type === 'search' || blob.includes('search')) return given;
  if (blob.includes('phone') || blob.includes('tel')) return numericText(given, '5550100');
  if (blob.includes('qty') || blob.includes('quantity') || blob.includes('amount')) return numericText(given, '1');
  if (blob.includes('message') || blob.includes('comment') || type === 'textarea') return given;
  if (blob.includes('name')) return given;
  return given;
}

function sampleForMissingValue(type: string, blob: string): string {
  if (type === 'number' || type === 'range') {
    return blob.includes('phone') || blob.includes('tel') ? '5550100' : '1';
  }
  if (type === 'tel') return '5550100';
  if (type === 'email' || (type !== 'number' && blob.includes('email'))) return 'qa@example.com';
  if (type === 'url' || blob.includes('url') || blob.includes('website')) return 'https://example.com';
  if (type === 'date' || (type !== 'datetime-local' && /\bdate\b/.test(blob))) return '2026-01-15';
  if (type === 'datetime-local') return '2026-01-15T09:00';
  if (type === 'time') return '09:00';
  if (type === 'month') return '2026-01';
  if (type === 'week') return '2026-W03';
  if (type === 'color') return '#336699';
  if (type === 'password') return 'Test-password-1';
  if (type === 'search' || blob.includes('search')) return 'banana';
  if (blob.includes('phone') || blob.includes('tel')) return '5550100';
  if (blob.includes('qty') || blob.includes('quantity') || blob.includes('amount')) return '1';
  if (blob.includes('message') || blob.includes('comment') || type === 'textarea') return 'Hello from monkeytest';
  if (blob.includes('name')) return 'Test User';
  return 'test';
}

/** Digits only. `555-0100` becomes `5550100`. A non-numeric word becomes `fallback`. */
export function numericText(proposed: string | undefined, fallback: string): string {
  if (proposed) {
    const trimmed = proposed.trim();
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
    const digits = trimmed.replace(/\D/g, '');
    if (digits) return digits;
  }
  return fallback;
}

export async function resolveAction(
  llm: LLM,
  flow: TestFlow,
  step: TestStep,
  skeleton: PageSkeletonForLLM,
  context?: string,
): Promise<ResolvedAction> {

  const prompt = `
You are translating a single natural-language test step into a concrete browser
action that a Playwright agent can execute.

You MUST reply with a JSON object, no prose, no markdown.

Schema:
  tool:     "click" | "fill" | "goto" | "wait" | "assert_text" | "press" | "noop"
  target:   string                — CSS selector, role-like description, or URL/text (see examples)
  value:    string (optional)     — value to type for "fill", or key for "press" (e.g. "Enter")
  locator:  "css" | "role" | "text" | "placeholder" | "label" | "testid" (optional, default "css")
  rationale: string (optional)    — one short sentence explaining your choice

Tool semantics:
  click         — click the element identified by target+locator
  fill          — type \`value\` into the element identified by target+locator
  goto          — navigate to URL in target
  wait          — wait for selector in target to appear (use sparingly)
  assert_text   — observe whether the page contains the text in target. Missing text is not a bug by itself.
  press         — press a key (target = optional selector, value = key like "Enter")
  noop          — only use this when the step is impossible (e.g. asks for real signup)

Locator guidance:
  - Prefer "testid", "role", "label", "placeholder", or "text" when CSS selectors aren't obvious.
  - For testid: target is the data-testid value.
  - For role: target like "button:Sign in" or "link:Pricing" or "textbox:Email".
  - For text: target is the visible text.
  - For label: target is the form label text.
  - For placeholder: target is the input placeholder text.
  - If the control is not in the skeleton, use "noop" rather than guessing a selector.
  - Never invent selectors, search boxes, or exact page titles. Use only elements visible in the skeleton.
  - Do not turn page-title expectations into bugs; exploratory users observe what loaded.
  - If the step asks to log in, enter OTP, or create an account, use "noop".
  - ${MODEL_CREDENTIAL_RULE}
  - "tool" and "locator" are exact lowercase strings from the lists above, not objects.
  - "target" and "value" are strings. Omit a key instead of sending null.

Context:
  Flow:           ${flow.name} (${flow.kind})
  Flow goal:      ${flow.expectation}
  Step:           ${step.action}
  Expectation:    ${step.expectation || '(none stated)'}
  Current URL:    ${skeleton.url}
  Page title:     ${skeleton.title}
${context?.trim() ? `\n${applicationContextBlock(context)}\n` : ''}
Visible page skeleton (top of body):
  Headings: ${skeleton.headings.slice(0, 8).join(' | ') || '(none)'}
  Buttons:  ${skeleton.buttons.slice(0, 12).join(' | ') || '(none)'}
  Links:    ${skeleton.links.slice(0, 12).map(l => l.text).join(' | ') || '(none)'}
  Inputs:   ${skeleton.inputs.slice(0, 12).map(i => `${i.label || i.placeholder || i.name || i.type}`).join(' | ') || '(none)'}

Reply with JSON only.`;

  const raw = await llm.generateJSON({
    label: 'runner.resolveAction',
    prompt,
    schema: ActionSchema,
  });
  return ActionSchema.parse(raw);

}

export interface ActionOutcome {
  status: StepStatus;
  observation: string;
  error?: string;
  /** Set when a fallback locator replaced the model's target. */
  resolved?: ResolvedAction;
  element?: import('../types.js').BugElement;
  /** Informational notes. Not a failure. Additive in 0.7.0-beta.4. */
  suggestions?: import('../types.js').Suggestion[];
}

function isPasswordFill(
  meta: { type?: string; name?: string; label?: string; placeholder?: string } | undefined,
  action: ResolvedAction,
): boolean {
  const blob = `${meta?.type || ''} ${meta?.name || ''} ${meta?.label || ''} ${meta?.placeholder || ''} ${action.target || ''}`.toLowerCase();
  return (meta?.type || '').toLowerCase() === 'password' || /\bpassword\b/.test(blob);
}

export async function executeAction(
  page: Page,
  action: ResolvedAction,
  timeoutMs: number,
  options?: { strictOracles?: boolean; located?: LocateHit; intent?: string; readMostly?: boolean },
): Promise<ActionOutcome> {

  try {

    switch (action.tool){

      case 'click': {
        await refreshFormActions(page);
        const located = await elementFor(page, action, options?.located);
        if ('reason' in located) return miss(located.reason);
        const locator = located.locator;
        const acted = located.action;
        const disabled = await disabledOutcome(locator, acted, options?.strictOracles);
        if (disabled) return disabled;
        const label = await controlLabel(locator);
        const identity = await clickedIdentity(locator);
        const intended = intendedClickLabel(options?.intent, acted);
        if (identity.href && intended && !clickTargetMatchesIntent(identity, intended)) {
          return {
            status: 'skipped',
            observation: `Resolved element "${identity.text || identity.aria || describeTarget(acted)}"${identity.href ? ` (${identity.href})` : ''} does not match the intended "${intended}". The step is inconclusive.`,
            error: 'locator-unresolved',
            resolved: acted,
          };
        }
        const field = await readTextField(locator);
        if (field?.textLike && (acted.buttonIntent || clickAsksForButton(options?.intent, action) || clickAsksForButton(options?.intent, acted))) {
          if (!field.inForm) {
            return {
              status: 'failed',
              observation: `The step asked for a button, but the only match is a text field that is not in a form (${describeTarget(acted)}). Recorded locator no longer matches.`,
              error: 'locator_mismatch',
            };
          }
          const blocked = await blockSensitiveClick(
            page,
            `${label.text}\n${acted.target || ''}\n${options?.intent || ''}`,
            { ...label, locator },
          );
          if (blocked) return guardSkip(blocked, 'sensitive-submit');
          const prior = submissionPolicy(page)?.blocked;
          await submitTextField(page, locator, field, timeoutMs);
          await settleSPA(page).catch(() => {});
          const guarded = guardAfterNavigation(page, prior);
          if (guarded) return guarded;
          return done(
            'passed',
            `The button was absent and the input was submitted via Enter. Pressed Enter on ${describeTarget(acted)}.`,
            acted,
          );
        }
        const visible = await locator.isVisible().catch(() => false);
        if (!visible) {
          return miss(`The match for ${describeTarget(acted)} is not visible, so it was not clicked.`);
        }
        const blocked = await blockSensitiveClick(page, `${label.text}\n${acted.target || ''}\n${acted.value || ''}`, { ...label, locator });
        if (blocked) return guardSkip(blocked, 'sensitive-submit');
        const prior = submissionPolicy(page)?.blocked;
        const beforeUrl = safePageUrl(page);
        const href = identity.href || await linkHref(locator);
        const destination = navigationPath(beforeUrl, href);
        await locator.click({ timeout: timeoutMs });
        const moved = await waitForClickEffect(page, beforeUrl, destination, timeoutMs);
        await settleSPA(page).catch(() => {});
        const guarded = guardAfterNavigation(page, prior);
        if (guarded) return guarded;
        const clicked = identity.text || identity.aria || describeTarget(acted);
        if (destination && !moved) {
          return {
            status: 'skipped',
            observation: `Clicked ${describeTarget(acted)} ("${clicked}"${href ? `, ${href}` : ''}), but that visible control did not open ${destination}. The URL stayed ${safePageUrl(page)}.`,
            error: 'locator-unresolved',
            resolved: acted,
          };
        }
        return done('passed', `Clicked ${describeTarget(acted)}. Actual: "${clicked}"${href ? ` (${href})` : ''}.`, acted);
      }

      case 'fill': {
        const located = await elementFor(page, action, options?.located);
        if ('reason' in located) return miss(located.reason);
        const locator = located.locator;
        const acted = located.action;
        const disabled = await disabledOutcome(locator, acted, options?.strictOracles);
        if (disabled) return disabled;
        const meta = await readFillTarget(locator);
        if (options?.readMostly && isPasswordFill(meta, action)) {
          return {
            status: 'skipped',
            observation: 'Signed-in runs do not type into password fields.',
            error: 'read-mostly',
          };
        }
        if (meta?.type === 'checkbox' || meta?.type === 'radio') {
          await locator.check({ timeout: timeoutMs });
          return done('passed', `Checked ${describeTarget(acted)}.`, acted);
        }
        const clear = action.value === '' || fillAsksToClear(options?.intent);
        const malformed = requestedMalformedEmail(action.value, options?.intent);
        const safeValue = clear
          ? ''
          : meta && !action.preserveValue && !malformed
            ? valueForInput(meta, action.value)
            : (action.value ?? '');
        const numeric = meta?.type === 'number' || meta?.type === 'tel' || meta?.type === 'range';
        const beforeValue = await readInputValue(locator);
        await fillWithFallback(page, locator, safeValue, timeoutMs, numeric);
        const afterValue = await readInputValue(locator);
        if (malformed && afterValue !== undefined && afterValue.trim() !== safeValue.trim()) {
          return {
            status: 'skipped',
            observation: `The malformed email ${JSON.stringify(safeValue.trim())} was requested, but the field contains ${JSON.stringify((afterValue || '').trim())}. The outcome is inconclusive.`,
            error: 'locator-unresolved',
            resolved: acted,
          };
        }
        if (safeValue.trim() && afterValue !== undefined && !afterValue.trim()) {
          return {
            status: 'skipped',
            observation: `Fill did not change ${describeTarget(acted)}. The field is still empty, so this is an automation error, not a pass.`,
            error: 'automation_error',
            resolved: acted,
          };
        }
        if (safeValue.trim() && beforeValue !== undefined && afterValue !== undefined
          && afterValue.trim() === beforeValue.trim() && afterValue.trim() !== safeValue.trim()) {
          return {
            status: 'skipped',
            observation: `Fill did not change ${describeTarget(acted)}. The value stayed ${JSON.stringify(afterValue.trim() || '')}, so this is an automation error, not a pass.`,
            error: 'automation_error',
            resolved: acted,
          };
        }
        const liveEmail = await readLiveEmailValue(page);
        if (liveEmail) rememberTypedEmail(page, liveEmail);
        else if (isMalformedEmailValue(safeValue) || /email/i.test(`${meta?.type || ''} ${meta?.name || ''} ${acted.target || ''}`)) {
          rememberTypedEmail(page, safeValue);
        }
        const typed = isPasswordFill(meta, acted)
          ? 'a secret (redacted)'
          : `"${truncate(safeValue, 40)}"`;
        return done('passed', `Typed ${typed} into ${describeTarget(acted)}.`, acted);
      }

      case 'goto': {
        const url = action.target || '';
        if (!/^https?:\/\//.test(url)){
          return { status: 'failed', observation: `Refused to navigate to non-http URL "${url}".`, error: 'invalid_url' };
        }
        const prior = submissionPolicy(page)?.blocked;
        let response;
        try {
          response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        } catch (err) {
          await waitForSettledLocation(page).catch(() => {});
          const landed = safePageUrl(page);
          const kind = classifyDocumentRedirect({
            requestedUrl: url,
            landedUrl: landed,
            statuses: response?.status() === undefined ? undefined : [response.status()],
          });
          const message = err instanceof Error ? err.message : String(err);
          const loop = /too many redirects|ERR_TOO_MANY_REDIRECTS|redirect.?loop/i.test(message);
          if (!loop && kind === 'expected-auth') {
            return {
              status: 'passed',
              observation: authRedirectObservation(url, landed),
              suggestions: [authRedirectSuggestion(url, landed)],
            };
          }
          throw err;
        }
        await settleSPA(page).catch(() => {});
        await waitForSettledLocation(page);
        const guarded = guardAfterNavigation(page, prior);
        if (guarded) return guarded;
        const landed = safePageUrl(page);
        const kind = classifyDocumentRedirect({
          requestedUrl: url,
          landedUrl: landed,
          statuses: response?.status() === undefined ? undefined : [response.status()],
        });
        if (kind === 'expected-auth') {
          return {
            status: 'passed',
            observation: authRedirectObservation(url, landed),
            suggestions: [authRedirectSuggestion(url, landed)],
          };
        }
        return { status: 'passed', observation: `Navigated to ${url}.` };
      }

      case 'wait': {
        const located = await elementFor(page, action, options?.located);
        if ('reason' in located) return miss(located.reason);
        await located.locator.waitFor({ state: 'visible', timeout: Math.min(timeoutMs, 1_000) });
        return done('passed', `Confirmed ${describeTarget(located.action)} is visible.`, located.action);
      }

      case 'assert_text': {
        const text = action.target || '';
        if (!text) return { status: 'skipped', observation: 'No text supplied for observation.' };
        const found = await page.evaluate((needle) => {
          const chunks: string[] = [];
          const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node) {
            const parent = node.parentElement;
            const tag = parent?.tagName || '';
            if (parent && tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'NOSCRIPT') {
              const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
              if (text) chunks.push(text);
            }
            node = walker.nextNode();
          }
          return chunks.join(' ').toLowerCase().includes(needle.toLowerCase());
        }, text).catch(() => false);
        if (found){
          return { status: 'passed', observation: `Observed "${truncate(text, 60)}" on the page.` };
        }
        const guessed = /\(\s*\d+\s*\)|\b(?:cart|bag|basket|items?)\s*[:\-]?\s*\d+\b/i.test(text);
        return {
          status: 'skipped',
          observation: guessed
            ? `Did not observe the guessed count "${truncate(text, 60)}". Treated as an exploratory observation, not a product bug.`
            : `Did not observe "${truncate(text, 60)}" on the page. Treated as an exploratory observation, not a product bug.`,
        };
      }

      case 'press': {
        await refreshFormActions(page);
        const key = action.value || 'Enter';
        if (isBrowserBackShortcut(key) || stepAsksForBrowserBack(options?.intent) || stepAsksForBrowserBack(action.rationale)) {
          return performBrowserBack(page, timeoutMs);
        }
        if (action.target){
          const located = await elementFor(page, action, options?.located);
          if ('reason' in located) return miss(located.reason);
          const disabled = await disabledOutcome(located.locator, located.action, options?.strictOracles);
          if (disabled) return disabled;
          const label = await controlLabel(located.locator);
          const blocked = key === 'Enter'
            ? await blockSensitiveClick(page, `${label.text}\n${located.action.target || ''}`, { ...label, locator: located.locator })
            : undefined;
          if (blocked) return guardSkip(blocked, 'sensitive-submit');
          const prior = submissionPolicy(page)?.blocked;
          await located.locator.press(key, { timeout: timeoutMs });
          await settleSPA(page).catch(() => {});
          const guarded = guardAfterNavigation(page, prior);
          if (guarded) return guarded;
        } else {
          const blocked = key === 'Enter' ? await blockSensitiveClick(page, await submitLabels(page)) : undefined;
          if (blocked) return guardSkip(blocked, 'sensitive-submit');
          const prior = submissionPolicy(page)?.blocked;
          await page.keyboard.press(key);
          await settleSPA(page).catch(() => {});
          const guarded = guardAfterNavigation(page, prior);
          if (guarded) return guarded;
        }
        return { status: 'passed', observation: `Pressed ${key}${action.target ? ` on ${describeTarget(action)}` : ''}.` };
      }

      case 'noop': {
        return {
          status: 'skipped',
          observation: action.rationale || 'Step intentionally skipped — not safe to automate.',
        };
      }

    }

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const guarded = /ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(msg)
      ? (guardAfterNavigation(page) || guardSkip('The browser blocked that request. The outcome is inconclusive.', isOauthNavigation(safePageUrl(page)) ? 'oauth-navigation' : 'sensitive-submit'))
      : guardAfterNavigation(page, submissionPolicy(page)?.blocked);
    if (guarded) return guarded;
    if (isAutomationFault(msg) || isSoftAutomationMiss(msg)){
      return {
        status: 'skipped',
        observation: `Our test couldn't complete ${action.tool} on ${describeTarget(action)} (${truncate(msg, 180)}). Treated as inconclusive rather than a product bug.`,
        error: msg,
      };
    }
    return {
      status: 'failed',
      observation: `${capitalise(action.tool)} on ${describeTarget(action)} failed: ${truncate(msg, 160)}`,
      error: msg,
    };
  }

  return { status: 'skipped', observation: 'Unknown tool — skipped.' };

}

export function buildLocator(page: Page, action: ResolvedAction): Locator {
  const target = action.target || '';
  const strategy = action.locator || 'css';

  switch (strategy){
    case 'role': {
      // target is "role:label" e.g. "button:Sign in"
      const m = target.match(/^([a-z]+)\s*:\s*(.+)$/i);
      if (m){
        return page.getByRole(m[1] as Parameters<Page['getByRole']>[0], { name: new RegExp(escapeRegex(m[2]), 'i') });
      }
      return page.getByRole(target as Parameters<Page['getByRole']>[0]);
    }
    case 'text':
      return page.getByText(target, { exact: false });
    case 'placeholder':
      return page.getByPlaceholder(target);
    case 'label':
      return page.getByLabel(target);
    case 'testid':
      return page.getByTestId(target);
    case 'css':
    default:
      return page.locator(target);
  }

}

/**
 * Read role / accessible name / text / test id / CSS off the element the
 * action is about to hit. Replay tries these in stability order and does not
 * need the original LLM call.
 */
export async function captureLocator(page: Page, action: ResolvedAction): Promise<TraceLocator> {
  const strategy = (action.locator || 'css') as TraceLocatorStrategy;
  const base: TraceLocator = {
    strategy,
    target: action.target || '',
  };

  if (strategy === 'role'){
    const m = (action.target || '').match(/^([a-z]+)\s*:\s*(.+)$/i);
    if (m){
      base.role = m[1].toLowerCase();
      base.name = m[2].trim();
    }
  } else if (strategy === 'text'){
    base.text = action.target;
  } else if (strategy === 'label'){
    base.label = action.target;
    base.name = action.target;
  } else if (strategy === 'placeholder'){
    base.placeholder = action.target;
    base.name = action.target;
  } else if (strategy === 'testid'){
    base.testId = action.target;
  } else if (strategy === 'css'){
    base.css = action.target;
  }

  if (action.tool === 'goto' || action.tool === 'noop' || action.tool === 'assert_text'){
    return base;
  }
  if (!action.target) return base;

  try {
    const locator = buildLocator(page, action);
    const count = await locator.count();
    if (count === 0) return base;
    const info = await locator.first().evaluate(readElementIdentity);
    return {
      ...base,
      ...(info.role ? { role: info.role } : {}),
      ...(info.name ? { name: info.name } : {}),
      ...(info.text ? { text: info.text } : {}),
      ...(info.testId ? { testId: info.testId } : {}),
      ...(info.css ? { css: info.css } : {}),
      ...(info.placeholder ? { placeholder: info.placeholder } : {}),
      ...(info.label ? { label: info.label } : {}),
    };
  } catch {
    return base;
  }
}

/**
 * Replay prefers a test id to find the element, then reads it again. If that
 * read happens after the page has gone to a browser error, only the test id
 * remains. The fingerprint uses role and name, so keep those from the
 * recording (or from the read taken before the action).
 */
export function mergeLocatorIdentity(
  captured: TraceLocator | undefined,
  recorded: TraceLocator | undefined,
): TraceLocator | undefined {
  if (!captured) return recorded;
  if (!recorded) return captured;
  return {
    ...recorded,
    ...captured,
    role: captured.role || recorded.role,
    name: captured.name || recorded.name,
    label: captured.label || recorded.label,
    text: captured.text || recorded.text,
    placeholder: captured.placeholder || recorded.placeholder,
    css: captured.css || recorded.css,
    testId: captured.testId || recorded.testId,
  };
}

export async function skeletonForLLM(page: Page): Promise<PageSkeletonForLLM> {
  await absorbPageSecrets(page);

  const url = page.url();
  const title = await page.title().catch(() => '');

  const collected = await page.evaluate(pageFn(() => {

    function txt(el: Element): string {
      return (el.textContent || '').trim().replace(/\s+/g, ' ');
    }

    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .map(txt).filter(Boolean).slice(0, 12);

    function isShown(el: Element): boolean {
      const html = el as HTMLElement;
      if (html.hidden) return false;
      const style = window.getComputedStyle(html);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = html.getBoundingClientRect();
      return rect.width >= 1 && rect.height >= 1;
    }

    const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]'))
      .filter(isShown)
      .map(b => {
        const aria = (b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
        if (aria) return aria;
        const title = (b.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
        if (title) return title;
        return txt(b) || (b as HTMLInputElement).value || '';
      })
      .filter(Boolean).slice(0, 25);

    const links = Array.from(document.querySelectorAll('a[href]'))
      .slice(0, 25)
      .map(a => ({
        text: txt(a),
        href: (a as HTMLAnchorElement).href,
      }))
      .filter(l => l.text);

    function fieldLabel(el: Element): string {
      const control = el as HTMLInputElement;
      if (control.id) {
        const byFor = document.querySelector(`label[for="${CSS.escape(control.id)}"]`);
        if (byFor) {
          const text = txt(byFor);
          if (text) return text.slice(0, 80);
        }
      }
      const aria = control.getAttribute('aria-label');
      if (aria && aria.trim()) return aria.trim().replace(/\s+/g, ' ').slice(0, 80);
      const labelledBy = control.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy.split(/\s+/).map(id => {
          const node = document.getElementById(id);
          return node ? txt(node) : '';
        }).filter(Boolean).join(' ').trim();
        if (text) return text.slice(0, 80);
      }
      const parent = control.closest('label');
      if (parent) {
        const clone = parent.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('input, textarea, select').forEach(node => node.remove());
        const text = txt(clone);
        if (text) return text.slice(0, 80);
      }
      return '';
    }

    function nearestContext(el: Element): { preceding: string; heading: string } {
      const chunks: string[] = [];
      let node = el.previousElementSibling;
      let hops = 0;
      while (node && hops < 4) {
        const text = txt(node);
        if (text) chunks.unshift(text.slice(0, 80));
        node = node.previousElementSibling;
        hops += 1;
      }
      let heading = '';
      let parent: Element | null = el.parentElement;
      let depth = 0;
      while (parent && depth < 6 && !heading) {
        let sib = parent.previousElementSibling;
        let sibHops = 0;
        while (sib && sibHops < 4 && !heading) {
          if (/^h[1-6]$/i.test(sib.tagName)) heading = txt(sib).slice(0, 80);
          sib = sib.previousElementSibling;
          sibHops += 1;
        }
        parent = parent.parentElement;
        depth += 1;
      }
      return {
        preceding: chunks.join(' ').replace(/\s+/g, ' ').trim().slice(0, 80),
        heading,
      };
    }

    const inputs = Array.from(document.querySelectorAll('input, textarea, select'))
      .slice(0, 25)
      .map(el => {
        const i = el as HTMLInputElement;
        const label = fieldLabel(i);
        const ctx = nearestContext(i);
        const type = i.type || i.tagName.toLowerCase();
        if (type === 'hidden') return undefined;
        return {
          label: label || undefined,
          placeholder: i.placeholder || undefined,
          name: i.name || undefined,
          id: i.id || undefined,
          type,
          preceding: ctx.preceding || undefined,
          heading: ctx.heading || undefined,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    return { headings, buttons, links, inputs };

  }));

  return redactValue({
    url,
    title,
    ...collected,
  }, secretsFor(page));

}

function navigationPath(fromUrl: string, href: string): string {
  if (!href) return '';
  let target: URL;
  let from: URL;
  try {
    from = new URL(fromUrl);
    target = new URL(href, fromUrl);
  } catch {
    return '';
  }
  if (target.origin !== from.origin) return '';
  const path = trimPath(target.pathname);
  if (!path || path === trimPath(from.pathname)) return '';
  return path;
}

function trimPath(path: string): string {
  if (path.length > 1 && path.endsWith('/')) return path.slice(0, -1);
  return path || '/';
}

function urlHasPath(url: string, path: string): boolean {
  try {
    const current = trimPath(new URL(url).pathname);
    return current === path || current.startsWith(`${path}/`);
  } catch {
    return false;
  }
}

async function linkHref(locator: Locator): Promise<string> {
  return locator.evaluate(el => {
    const link = el.closest('a[href]') || (el.tagName === 'A' ? el : null);
    return link ? (link as HTMLAnchorElement).href : '';
  }).catch(() => '');
}

/**
 * A client-side router updates the URL after the click event returns.
 * A link to another path waits for that path. Any other click waits briefly
 * for the URL or the visible text to change, then returns.
 */
async function waitForClickEffect(page: Page, beforeUrl: string, destination: string, timeoutMs: number): Promise<boolean> {
  const limit = destination ? Math.min(Math.max(timeoutMs, 1_000), 4_000) : 1_500;
  const beforeText = destination
    ? ''
    : await page.evaluate(() => (document.body?.innerText || '').slice(0, 500)).catch(() => '');
  await page.waitForFunction((expect: { beforeUrl: string; beforeText: string; path: string }) => {
    const path = location.pathname.length > 1 && location.pathname.endsWith('/')
      ? location.pathname.slice(0, -1)
      : (location.pathname || '/');
    if (expect.path && (path === expect.path || path.startsWith(`${expect.path}/`))) return true;
    if (location.href !== expect.beforeUrl) return true;
    if (!expect.path && (document.body?.innerText || '').slice(0, 500) !== expect.beforeText) return true;
    return false;
  }, { beforeUrl, beforeText, path: destination }, { timeout: limit }).catch(() => {});
  if (!destination) return true;
  if (!urlHasPath(safePageUrl(page), destination)) {
    await page.waitForURL(url => urlHasPath(typeof url === 'string' ? url : url.toString(), destination), {
      timeout: 1_000,
      waitUntil: 'commit',
    }).catch(() => {});
  }
  await page.waitForLoadState('domcontentloaded', { timeout: 1_000 }).catch(() => {});
  await page.waitForLoadState('load', { timeout: 800 }).catch(() => {});
  return destination ? urlHasPath(safePageUrl(page), destination) : safePageUrl(page) !== beforeUrl;
}

export async function settleSPA(page: Page): Promise<void> {
  await activateFlutterSemantics(page).catch(() => {});
  const ready = await page.evaluate(() => {
    const text = (document.body?.innerText || '').replace(/\s+/g, '');
    return text.length > 20 || Boolean(document.querySelector('form, button, a, input, [role="button"], [role="textbox"]'));
  }).catch(() => true);
  if (ready) return;
  await page.waitForLoadState('networkidle', { timeout: 400 }).catch(() => {});
  await activateFlutterSemantics(page).catch(() => {});
  await page.waitForFunction(
    () => (document.body?.innerText || '').replace(/\s+/g, '').length > 20
      || Boolean(document.querySelector('form, button, [role="button"], [role="textbox"]')),
    undefined,
    { timeout: 800 },
  ).catch(() => {});
}

export function describeTarget(action: ResolvedAction): string {
  if (!action.target) return '(no target)';
  const prefix = action.locator && action.locator !== 'css' ? `${action.locator}:` : '';
  return `${prefix}${truncate(action.target, 60)}`;
}

/**
 * A disabled control is a product bug. Playwright would otherwise wait until
 * the control becomes enabled and the runner would record a soft timeout skip.
 * A missing element throws immediately (`isDisabled` defaults to no wait) and
 * falls through to the real action.
 */
/**
 * A disabled control is not clicked or filled. Strict oracles record it as
 * a product bug. Otherwise the step stops immediately instead of waiting
 * for the control to become enabled.
 */
async function disabledOutcome(
  locator: Locator,
  action: ResolvedAction,
  strict: boolean | undefined,
): Promise<ActionOutcome | undefined> {
  let disabled = false;
  try {
    disabled = await locator.isDisabled();
  } catch {
    return undefined;
  }
  if (!disabled) return undefined;
  if (await illustrativeDisabledPreview(locator)) {
    return {
      status: 'skipped',
      observation: 'The disabled control is an illustrative preview, so the step is inconclusive.',
      error: 'locator-unresolved',
    };
  }
  if (strict) return failIfDisabled(locator, action);
  return {
    status: 'skipped',
    observation: `The only match for ${describeTarget(action)} is disabled, so it was not used.`,
    error: 'locator-unresolved',
  };
}

async function illustrativeDisabledPreview(locator: Locator): Promise<boolean> {
  return locator.evaluate(el => {
    if (el.closest('pre, code, figure, [class*="preview" i], [class*="sample" i], [data-preview]')) return true;
    const page = `${location.href} ${document.title}`;
    return /astro\.build|\/docs\//i.test(page) && Boolean(document.querySelector('pre, code'));
  }).catch(() => false);
}

async function failIfDisabled(locator: Locator, action: ResolvedAction): Promise<ActionOutcome | undefined> {
  try {
    if (await locator.first().isDisabled()) {
      return {
        status: 'failed',
        observation: `${capitalise(action.tool)} on ${describeTarget(action)} failed: control is disabled.`,
        error: 'element-disabled',
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function elementFor(
  page: Page,
  action: ResolvedAction,
  located: LocateHit | undefined,
): Promise<LocateHit | { reason: string }> {
  if (located) return located;
  return locateActionTarget(page, action);
}

function miss(reason: string): ActionOutcome {
  return { status: 'skipped', observation: reason, error: 'locator-unresolved' };
}

function guardSkip(observation: string, error: 'sensitive-submit' | 'oauth-navigation'): ActionOutcome {
  return { status: 'skipped', observation, error };
}

function guardAfterNavigation(page: Page, prior?: string): ActionOutcome | undefined {
  const contact = contactAbortOutcome(page, prior);
  if (contact) return contact;
  const policy = submissionPolicy(page);
  const url = safePageUrl(page);
  const fresh = policy?.blocked && policy.blocked !== prior ? policy.blocked : undefined;
  if ((fresh && fresh.startsWith('oauth')) || isOauthNavigation(url)) {
    return guardSkip(
      fresh
        ? `Blocked ${fresh}. The outcome is inconclusive.`
        : `Navigation to ${url} is an OAuth page. The outcome is inconclusive.`,
      'oauth-navigation',
    );
  }
  if (fresh) return guardSkip(`Blocked ${fresh}. The outcome is inconclusive.`, 'sensitive-submit');
  return undefined;
}

function safePageUrl(page: Page): string {
  try { return page.url(); } catch { return ''; }
}

interface TextFieldHit {
  textLike: boolean;
  inForm: boolean;
  multiline: boolean;
}

/**
 * A click aimed at a button can land on the text field that would have
 * submitted. Single-line fields submit on Enter. A textarea or select does
 * not, so those use `requestSubmit`.
 */
async function readTextField(locator: Locator): Promise<TextFieldHit | undefined> {
  return locator.evaluate(el => {
    const tag = el.tagName.toLowerCase();
    const type = ((el as HTMLInputElement).type || '').toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    const textType = type === '' || type === 'text' || type === 'search' || type === 'email'
      || type === 'tel' || type === 'url' || type === 'number' || type === 'password';
    const textLike = tag === 'textarea'
      || tag === 'select'
      || role === 'combobox'
      || role === 'searchbox'
      || role === 'textbox'
      || (tag === 'input' && textType);
    const multiline = tag === 'textarea' || tag === 'select' || role === 'combobox';
    return {
      textLike,
      inForm: Boolean((el as HTMLInputElement).form),
      multiline,
    };
  }).catch(() => undefined);
}

async function submitTextField(page: Page, locator: Locator, field: TextFieldHit, timeoutMs: number): Promise<void> {
  if (!field.multiline) {
    await locator.press('Enter', { timeout: timeoutMs });
    return;
  }
  await locator.evaluate(el => {
    const form = (el as HTMLTextAreaElement).form;
    if (form) form.requestSubmit();
  });
  await page.waitForLoadState('domcontentloaded', { timeout: Math.min(timeoutMs, 2_000) }).catch(() => {});
}

async function clickedIdentity(locator: Locator): Promise<{ text: string; aria: string; href: string }> {
  try {
    return await locator.first().evaluate(el => {
      const html = el as HTMLElement;
      const link = html.closest('a[href]') || (html.tagName === 'A' ? html : null);
      return {
        text: (html.innerText || html.getAttribute('aria-label') || (el as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim(),
        aria: (html.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
        href: link ? (link as HTMLAnchorElement).href : '',
      };
    });
  } catch {
    return { text: '', aria: '', href: '' };
  }
}

async function performBrowserBack(page: Page, timeoutMs: number): Promise<ActionOutcome> {
  const before = safePageUrl(page);
  const beforeText = await page.locator('body').innerText().catch(() => '');
  const history = await page.evaluate(() => window.history.length).catch(() => 1);
  try {
    await page.goBack({ timeout: timeoutMs, waitUntil: 'domcontentloaded' });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: 'failed',
      observation: `Browser Back failed: ${message}`,
      error: 'navigation',
    };
  }
  await settleSPA(page).catch(() => {});
  const after = safePageUrl(page);
  const afterText = await page.locator('body').innerText().catch(() => '');
  if (after && before && after === before) {
    if (history <= 1) {
      return {
        status: 'skipped',
        observation: 'Browser Back had no prior history entry. The outcome is inconclusive.',
        error: 'locator-unresolved',
      };
    }
    if (afterText.replace(/\s+/g, ' ').trim() === beforeText.replace(/\s+/g, ' ').trim()) {
      return {
        status: 'failed',
        observation: `Browser Back stayed on ${after}.`,
        error: 'navigation',
      };
    }
  }
  const body = await page.locator('body').innerText().catch(() => '');
  if (/chrome-error/i.test(after) || /\b(something went wrong|application error|uncaught)\b/i.test(body)) {
    return {
      status: 'failed',
      observation: `Browser Back landed on a broken page: ${after || body.slice(0, 80)}.`,
      error: 'navigation',
    };
  }
  return { status: 'passed', observation: `Went back to ${after || 'the previous page'}.` };
}

async function controlLabel(locator: Locator): Promise<{ text: string; tag?: string; inForm?: boolean }> {
  try {
    const info = await locator.first().evaluate(el => {
      const html = el as HTMLElement;
      return {
        text: (html.innerText || html.getAttribute('aria-label') || (el as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim(),
        tag: el.tagName.toLowerCase(),
        inForm: Boolean(el.closest('form')),
      };
    });
    return info;
  } catch {
    return { text: '' };
  }
}

async function submitLabels(page: Page): Promise<string> {
  return page.evaluate(() => {
    return Array.from(document.querySelectorAll('button, input[type="submit"], [role="button"]'))
      .map(el => ((el as HTMLElement).innerText || el.getAttribute('aria-label') || (el as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  }).catch(() => '');
}

async function readInputValue(locator: Locator): Promise<string | undefined> {
  try {
    if (await locator.count() < 1) return undefined;
    return await locator.inputValue();
  } catch {
    return undefined;
  }
}

function done(status: StepStatus, observation: string, acted: ResolvedAction): ActionOutcome {
  return { status, observation, ...(acted ? { resolved: acted } : {}) };
}

/**
 * `input[type=number]` accepts digits via `fill`. When the browser rejects
 * that write, click the control and type the same digits.
 */
async function fillWithFallback(
  page: Page,
  locator: Locator,
  value: string,
  timeoutMs: number,
  numeric: boolean,
): Promise<void> {
  const fillTimeout = numeric ? Math.min(timeoutMs, 2_000) : timeoutMs;
  try {
    await locator.fill(value, { timeout: fillTimeout });
    if (!numeric) return;
    const actual = await locator.inputValue().catch(() => '');
    if (actual === value) return;
    throw new Error(`fill did not set number value (got "${actual}")`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!numeric || !isFillRejection(msg)) throw err;
  }
  await locator.click({ timeout: Math.min(timeoutMs, 2_000) });
  await locator.press('Control+A').catch(() => {});
  try {
    await locator.pressSequentially(value, { timeout: Math.min(timeoutMs, 3_000) });
  } catch {
    await page.keyboard.insertText(value);
  }
}

function isFillRejection(msg: string): boolean {
  const lower = msg.toLowerCase();
  return lower.includes('cannot type text')
    || lower.includes('not an <input')
    || lower.includes('not editable')
    || lower.includes('fill did not set')
    || (lower.includes('timeout') && lower.includes('locator.fill'));
}

function isSoftAutomationMiss(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (lower.includes('timeout') && (
    lower.includes('waiting for locator')
    || lower.includes('locator.fill')
    || lower.includes('locator.click')
    || lower.includes('locator.press')
    || lower.includes('locator.waitfor')
  )) || lower.includes('waiting for getby');
}

async function readFillTarget(locator: Locator): Promise<{ type?: string; label?: string; name?: string; placeholder?: string } | undefined> {
  try {
    if (await locator.count() < 1) return undefined;
    return await locator.first().evaluate(el => {
      const input = el as HTMLInputElement;
      const type = (input.type || el.getAttribute('type') || '').toLowerCase();
      return {
        type: type || el.tagName.toLowerCase(),
        label: (el.getAttribute('aria-label') || '').trim() || undefined,
        name: input.name || undefined,
        placeholder: input.placeholder || undefined,
      };
    });
  } catch {
    return undefined;
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function capitalise(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ElementIdentity {
  role?: string;
  name?: string;
  text?: string;
  testId?: string;
  css?: string;
  placeholder?: string;
  label?: string;
}

/**
 * Runs in the page. Kept as a function declaration so Playwright can serialize
 * it into `locator.evaluate` without closing over Node state.
 */
function readElementIdentity(el: Element): ElementIdentity {
  function clean(value: string | null | undefined): string | undefined {
    const text = (value || '').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 160) : undefined;
  }

  function implicitRole(node: Element): string | undefined {
    const explicit = node.getAttribute('role');
    if (explicit) return explicit.toLowerCase();
    const tag = node.tagName.toLowerCase();
    if (tag === 'a' && node.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'input'){
      const type = (node.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'image') return 'button';
      if (['email', 'password', 'search', 'tel', 'url', 'text', 'number', ''].includes(type)) return 'textbox';
    }
    return undefined;
  }

  const html = el as HTMLElement;
  const testId = html.getAttribute('data-testid') || undefined;
  const placeholder = html.getAttribute('placeholder') || undefined;
  const text = clean(html.innerText || html.textContent);
  let label: string | undefined;
  const id = html.getAttribute('id');
  if (id){
    const labelEl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
    label = clean(labelEl?.textContent);
  }
  if (!label){
    const wrapped = html.closest('label');
    if (wrapped && wrapped !== html) label = clean(wrapped.textContent);
  }

  let name = clean(html.getAttribute('aria-label')) || label || clean(placeholder) || text;
  const labelledBy = html.getAttribute('aria-labelledby');
  if (labelledBy){
    const combined = labelledBy.split(/\s+/)
      .map(part => document.getElementById(part)?.textContent || '')
      .join(' ');
    name = clean(combined) || name;
  }

  let css: string | undefined;
  if (testId) css = `[data-testid="${CSS.escape(testId)}"]`;
  else if (id) css = `#${CSS.escape(id)}`;
  else {
    const parts: string[] = [];
    let node: Element | null = html;
    let depth = 0;
    while (node && node.tagName.toLowerCase() !== 'html' && depth < 4){
      const tag = node.tagName.toLowerCase();
      const parentEl: HTMLElement | null = node.parentElement;
      if (!parentEl) break;
      const siblings = Array.from(parentEl.children).filter(child => child.tagName === node!.tagName);
      const index = siblings.indexOf(node) + 1;
      parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${index})` : tag);
      node = parentEl;
      depth++;
    }
    css = parts.join(' > ') || undefined;
  }

  return {
    role: implicitRole(html),
    name,
    text,
    testId,
    css,
    placeholder: placeholder || undefined,
    label,
  };
}
