/**
 * Controls a signed-in plan must not exercise.
 *
 * Logout ends the session. Credential and password changes, account
 * deletion, payment, and checkout submits are destructive. The deny-list
 * matches both the visible label and the path, so a harmless label on
 * `/logout` or `/checkout` is still refused. Ordinary shop, help, and
 * account views (profile, order history, settings) are not in this list.
 */

const UNSAFE_LABEL = /\b(?:log[\s-]*out|sign[\s-]*out|logout|signout|change[\s-]*password|update[\s-]*password|reset[\s-]*password|new[\s-]*password|change[\s-]*email|update[\s-]*email|change[\s-]*username|update[\s-]*username|change[\s-]*credentials?|update[\s-]*credentials?|delete[\s-]*account|close[\s-]*account|deactivate[\s-]*account|remove[\s-]*account|pay\s+now|place\s+order|submit\s+payment|complete\s+(?:purchase|order|payment|checkout)|proceed\s+to\s+checkout|checkout)\b/i;

const BARE_UNSAFE_LABEL = /^(?:password|passwords|credentials?|checkout|payment|pay|delete|logout|log out|sign out)$/i;

const UNSAFE_SEGMENT = /^(?:log-?out|sign-?out|password|passwords|credentials?|change-password|reset-password|update-password|delete-account|close-account|deactivate|deactivate-account|checkout|payment|payments|pay|place-order)$/i;

const AREA_SEGMENT = /^(?:account|accounts|my-account|profile|orders|order-history|order_history|settings|preferences)$/i;

export function isUnsafeSignedInAction(text: string): boolean {
  if (UNSAFE_LABEL.test(text)) return true;
  if (BARE_UNSAFE_LABEL.test(text.trim())) return true;
  return pathsIn(text).some(isUnsafeSignedInPath);
}

export function isUnsafeSignedInPath(value: string): boolean {
  const path = pathnameOf(value);
  if (!path) return false;
  return path.split('/').filter(Boolean).some(segment => {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* keep the raw segment */ }
    return UNSAFE_SEGMENT.test(decoded);
  });
}

export function isUnsafeSignedInControl(label: string, href?: string): boolean {
  if (isUnsafeSignedInAction(label)) return true;
  if (href && isUnsafeSignedInPath(href)) return true;
  return false;
}

export function isSignedInAreaPath(value: string): boolean {
  if (isUnsafeSignedInPath(value)) return false;
  const path = pathnameOf(value);
  if (!path || path === '/') return false;
  return path.split('/').filter(Boolean).some(segment => {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* keep the raw segment */ }
    return AREA_SEGMENT.test(decoded);
  });
}

export function signedInFlowIsUnsafe(flow: {
  name: string;
  description: string;
  startUrl: string;
  steps: Array<{ action: string; url?: string }>;
}): boolean {
  if (isUnsafeSignedInPath(flow.startUrl)) return true;
  const blob = [
    flow.name,
    flow.description,
    flow.startUrl,
    ...flow.steps.map(step => `${step.action} ${step.url || ''}`),
  ].join('\n');
  return isUnsafeSignedInAction(blob);
}

export function formHasPassword(form: { fields?: string[]; inputs?: Array<{ type?: string; name?: string }> }): boolean {
  if ((form.inputs || []).some(input => (input.type || '').toLowerCase() === 'password')) return true;
  return (form.fields || []).some(field => field.toLowerCase() === 'password');
}

function pathsIn(text: string): string[] {
  const found: string[] = [];
  const urls = text.match(/https?:\/\/[^\s)'"<>]+/gi) || [];
  found.push(...urls);
  const paths = text.match(/(?:^|[\s"'`(])(\/[A-Za-z0-9._~%/-]+)/g) || [];
  for (const raw of paths) {
    const path = raw.trim().replace(/^[\s"'`(]/, '');
    if (path.startsWith('/')) found.push(path.split(/[?#]/)[0]);
  }
  return found;
}

function pathnameOf(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed, 'https://signed-in.invalid');
    const path = url.pathname || '/';
    return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  } catch {
    if (!trimmed.startsWith('/')) return '';
    const path = trimmed.split(/[?#]/)[0];
    return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  }
}
