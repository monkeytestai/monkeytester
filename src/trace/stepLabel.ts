/**
 * A step the planner left unlabeled still needs a name a report can show.
 * Fill and press steps name the control and the kind of value. A secret
 * is not copied into that sentence.
 */

export function humanStepLabel(step: {
  label?: string;
  action?: string;
  tool?: string;
  target?: string;
  value?: string;
}): string {
  const given = clean(step.label);
  if (given && !isBareVerb(given)) return given;
  const seed = clean(step.action) || clean(step.tool);
  if (isFillOrPress(seed) || isFillOrPress(step.tool)) {
    const composed = composeStepAction(seed || step.tool || '', step.target, step.value);
    if (composed && !isBareVerb(composed)) return clip(composed);
  }
  const action = clean(step.action);
  const target = readableTarget(step.target);
  if (action && target && !action.toLowerCase().includes(target.toLowerCase())) {
    return clip(`${action} (${target})`);
  }
  if (action) return action;
  const verb = verbFor(step.tool);
  if (target) return clip(`${verb} ${target}`);
  return verb;
}

/**
 * Turn a bare `fill` / `press` into a sentence that names the control and
 * the value intent. Quoted secrets on a password or token step are removed.
 */
export function composeStepAction(action: string, target?: string, value?: string): string {
  const text = (action || '').replace(/\s+/g, ' ').trim();
  const named = cleanTarget(target) || quotedTarget(text);
  if (PRESS_ON.test(text) || (FILL_FIELD.test(text) && /\bwith\b/i.test(text))) {
    return redactSecretWording(text);
  }
  if (isBarePress(text)) {
    const key = pressKey(text, value);
    if (named) return `Press ${key} on the "${named}" field`;
    return text;
  }
  if (isBareFill(text)) {
    if (!named) return text;
    return `Fill the "${named}" field with ${valueIntent(named, value)}`;
  }
  const fill = text.match(FILL_FIELD);
  if (fill && !/\bwith\b/i.test(text)) {
    const body = text.replace(/[.]+$/, '');
    return redactSecretWording(`${body} with ${valueIntent(fill[1], value)}`);
  }
  return redactSecretWording(text);
}

export function valueIntent(target: string, value?: string): string {
  const blob = `${target} ${value || ''}`.toLowerCase();
  if (/password|passwd|secret|token|otp|credential|cookie/.test(blob)) return 'a secret (redacted)';
  if (/email/.test(blob)) return 'a sample email';
  if (/\bsearch\b|\bquery\b|^q$/.test(blob)) return 'a search term';
  if (/phone|\btel\b/.test(blob)) return 'a sample phone number';
  if (/\bnumber\b|qty|quantity|amount/.test(blob)) return 'a number';
  if (/\burl\b|website/.test(blob)) return 'a sample URL';
  if (/\bdate\b/.test(blob)) return 'a sample date';
  if (/\bname\b/.test(blob)) return 'a sample name';
  if (/message|comment/.test(blob)) return 'a sample message';
  return 'a sample value';
}

const FILL_FIELD = /\bfill(?:\s+in)?\s+the\s+["“]([^"”]+)["”]\s+field/i;
const PRESS_ON = /\bpress\s+(?:Enter|Return|Tab|Escape|Esc|Space)\s+on\s+(?:the\s+)?["“][^"”]+["”]/i;

function isFillOrPress(value: string | undefined): boolean {
  return /\b(?:fill|press|type)\b/i.test(value || '');
}

function isBareVerb(value: string): boolean {
  return /^(?:fill|press|type|enter|press enter|press return)$/i.test(value.trim());
}

function isBareFill(value: string): boolean {
  return /^(?:please\s+)?(?:fill(?:\s+in)?|type(?:\s+into)?|enter(?:\s+into)?)$/i.test(value);
}

function isBarePress(value: string): boolean {
  return /^(?:please\s+)?press(?:\s+(?:enter|return|tab|escape|esc|space))?$/i.test(value);
}

function pressKey(action: string, value?: string): string {
  const fromAction = action.match(/\b(enter|return|tab|escape|esc|space)\b/i)?.[1];
  const raw = (value || fromAction || 'Enter').trim();
  const key = raw.toLowerCase();
  if (key === 'return' || key === 'enter') return 'Enter';
  if (key === 'esc' || key === 'escape') return 'Escape';
  if (key === 'tab') return 'Tab';
  if (key === 'space') return 'Space';
  return raw.slice(0, 40);
}

function quotedTarget(action: string): string {
  return action.match(/["“]([^"”]+)["”]/)?.[1]?.trim() || '';
}

function cleanTarget(target: string | undefined): string {
  const raw = (target || '').replace(/\s+/g, ' ').trim();
  if (!raw || /^(?:fill|press|click|type|enter)$/i.test(raw)) return '';
  const named = raw.match(/^(?:button|link|searchbox|textbox|text|label|placeholder|role|css)\s*:\s*(.+)$/i);
  return (named ? named[1] : raw).replace(/^["“]|["”]$/g, '').trim();
}

function redactSecretWording(action: string): string {
  if (!/password|passwd|secret|token|otp|credential/i.test(action)) return action;
  return action.replace(/\bwith\s+["“][^"”]+["”]/gi, 'with a secret (redacted)');
}

function readableTarget(target: string | undefined): string {
  const raw = clean(target);
  if (!raw) return '';
  const named = raw.match(/^(?:button|link|searchbox|textbox|text|label|placeholder|role|css)\s*:\s*(.+)$/i);
  if (named) return clean(named[1]);
  return raw;
}

function verbFor(tool: string | undefined): string {
  switch ((tool || '').toLowerCase()) {
    case 'click': return 'Click';
    case 'fill': return 'Fill';
    case 'goto': return 'Open';
    case 'press': return 'Press';
    case 'wait': return 'Wait for';
    case 'assert_text': return 'Check';
    case 'check': return 'Check';
    case 'noop': return 'Skip';
    default: return 'Do';
  }
}

function clean(value: string | undefined): string {
  return clip((value || '').replace(/\s+/g, ' ').trim());
}

function clip(value: string): string {
  return value.length > 160 ? `${value.slice(0, 159)}…` : value;
}
