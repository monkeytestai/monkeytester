/**
 * Keep known secrets out of logs, prompts, and saved plans/runs.
 * Signed-in page text can still contain private application data.
 * That data is not claimed to be scrubbed.
 */

import { activeNeedles, attachedSecrets, scrubString, secretVariants } from './secrets.js';

export { attachedSecrets };

const FORBIDDEN_KEYS = new Set([
  'storagestate',
  'cookies',
  'cookie',
  'setcookie',
  'localstorage',
  'password',
  'passwd',
  'authorization',
  'proxyauthorization',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'otp',
  'otpseed',
  'secret',
  'clientsecret',
  'sessiontoken',
]);

const pageSecrets = new WeakMap<object, string[]>();
const noCapture = new WeakSet<object>();

function normalKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

export function persistReplacer(key: string, value: unknown): unknown {
  if (key && FORBIDDEN_KEYS.has(normalKey(key))) return undefined;
  if (typeof value === 'string') return scrubString(value);
  return value;
}

export function stringifyPersisted(value: unknown): string {
  return JSON.stringify(value, persistReplacer, 2);
}

export function redactSecrets(text: string, secrets: string[]): string {
  return scrubString(text, secrets.filter(secret => secret.length >= 4));
}

export function redactError(err: unknown, secrets: string[]): Error {
  const raw = err instanceof Error ? err.message : String(err);
  const error = new Error(redactSecrets(raw, secrets));
  if (err instanceof Error && err.stack) error.stack = redactSecrets(err.stack, secrets);
  return error;
}

export function assertPublicSafe(value: unknown, secrets: string[]): void {
  const json = JSON.stringify(value) ?? '';
  const needles = [...secrets, ...activeNeedles()].filter(secret => secret.length >= 4);
  for (const secret of needles) {
    if (json.includes(secret)) {
      throw new Error('Refusing to expose auth output that contains a secret.');
    }
  }
}

function sameSecret(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/**
 * Needles to look for in browser storage. The username is exempt, including
 * its encodings, unless that same value is also the password or another
 * secret. Comparison is trimmed and case-insensitive. `baseline` is the
 * needle list from before the login response, so a new session cookie is
 * not treated as a credential.
 */
export function credentialStorageNeedles(input: {
  secrets: string[];
  baseline: string[];
  username: string;
  password: string;
}): string[] {
  const userKey = input.username.trim().toLowerCase();
  const shaped = new Set(userKey ? secretVariants(input.username).map(value => value.trim().toLowerCase()) : []);
  if (userKey) shaped.add(userKey);
  const passwordKey = input.password.trim().toLowerCase();
  const known = new Set([
    ...secretVariants(input.username),
    ...secretVariants(input.password),
  ].map(value => value.trim().toLowerCase()));
  const extras = input.baseline.filter(secret => !known.has(secret.trim().toLowerCase()));
  const collide = (userKey && passwordKey === userKey)
    || extras.some(secret => userKey && sameSecret(secret, input.username))
    || input.secrets.filter(secret => userKey && sameSecret(secret, input.username)).length > 1;
  const pool = [...input.secrets, ...input.baseline, ...extras];
  return pool.filter(secret => {
    const key = secret.trim().toLowerCase();
    return key.length >= 8 && (collide || !shaped.has(key));
  });
}

function valueHasSecret(value: string, needles: string[]): boolean {
  const haystack = value.toLowerCase();
  return needles.some(secret => {
    const needle = secret.trim().toLowerCase();
    return needle.length >= 8 && haystack.includes(needle);
  });
}

export function storageContainsSecret(
  state: { cookies?: Array<{ value?: string }>; origins?: Array<{ localStorage?: Array<{ value?: string }>; sessionStorage?: Array<{ value?: string }> }> },
  secrets: string[],
): boolean {
  const needles = secrets.filter(secret => secret.trim().length >= 8);
  if (needles.length === 0) return false;
  for (const cookie of state.cookies || []) {
    if (valueHasSecret(cookie.value || '', needles)) return true;
  }
  for (const origin of state.origins || []) {
    for (const item of [...(origin.localStorage || []), ...(origin.sessionStorage || [])]) {
      if (valueHasSecret(item.value || '', needles)) return true;
    }
  }
  return false;
}

export function secretNeedles(
  state?: { cookies?: Array<{ value?: string }>; origins?: Array<{ localStorage?: Array<{ value?: string }>; sessionStorage?: Array<{ value?: string }> }> },
  extra: string[] = [],
): string[] {
  const values = [...extra];
  for (const cookie of state?.cookies || []) if (cookie.value) values.push(cookie.value);
  for (const origin of state?.origins || []) {
    for (const item of origin.localStorage || []) if (item.value) values.push(item.value);
    for (const item of origin.sessionStorage || []) if (item.value) values.push(item.value);
  }
  return [...new Set(values.filter(value => value.length >= 8))];
}

export function rememberPageSecrets(page: object, secrets: string[], forceNoCapture = false): void {
  const needles = secrets.filter(secret => secret.length >= 4);
  if (needles.length) pageSecrets.set(page, needles);
  if (forceNoCapture || needles.length) noCapture.add(page);
}

export function secretsFor(page: object): string[] {
  return pageSecrets.get(page) || [];
}

export function captureDisabled(page: object): boolean {
  return noCapture.has(page);
}

export function redactValue<T>(value: T, secrets: string[]): T {
  const needles = [...secrets.filter(secret => secret.length >= 4), ...activeNeedles()];
  if (needles.length === 0) return value;
  return walkRedacted(value, needles) as T;
}

function walkRedacted(value: unknown, secrets: string[]): unknown {
  if (typeof value === 'string') return redactSecrets(value, secrets);
  if (Array.isArray(value)) return value.map(item => walkRedacted(item, secrets));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (secrets.some(secret => secret.length >= 4 && key.includes(secret))) continue;
      if (key && FORBIDDEN_KEYS.has(normalKey(key))) continue;
      out[key] = walkRedacted(inner, secrets);
    }
    return out;
  }
  return value;
}
