/**
 * Signed-in console evidence.
 *
 * The message text is kept so a failure can be read. The source is the
 * pathname only, so a query token is not stored. Known secrets are replaced
 * in both.
 */

import { redactSecrets } from '../auth/redact.js';
import type { ConsoleErrorEvidence } from '../types.js';

export interface SignedInConsoleReport {
  message: string;
  pathname?: string;
}

export function reportSignedInConsole(
  message: string,
  sourceUrl: string | undefined,
  secrets: string[] = [],
): SignedInConsoleReport {
  let text = redactSecrets(message || '', secrets).replace(/\s+/g, ' ').trim();
  text = text.replace(/https?:\/\/[^\s)'"<>]+/gi, raw => stripUrlQuery(raw));
  if (text.length > 500) text = `${text.slice(0, 499)}…`;
  return {
    message: text,
    pathname: sourcePathname(sourceUrl, secrets),
  };
}

export function signedInConsoleEvidence(
  message: string,
  sourceUrl: string | undefined,
  level: ConsoleErrorEvidence['level'],
  secrets: string[] = [],
  lineNumber?: number,
): ConsoleErrorEvidence {
  const reported = reportSignedInConsole(message, sourceUrl, secrets);
  return {
    message: reported.message || 'console error',
    level,
    ...(reported.pathname ? { url: reported.pathname } : {}),
    ...(typeof lineNumber === 'number' ? { lineNumber } : {}),
  };
}

/** Host kept, query and hash removed, for same-process first-party checks. */
export function partySourceUrl(sourceUrl: string | undefined): string | undefined {
  if (!sourceUrl) return undefined;
  try {
    const url = new URL(sourceUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return undefined;
  }
}

export function sourcePathname(sourceUrl: string | undefined, secrets: string[] = []): string | undefined {
  if (!sourceUrl) return undefined;
  try {
    const url = new URL(sourceUrl, 'https://signed-in.invalid');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    let path = url.pathname || '/';
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    path = redactSecrets(path, secrets);
    if (!path.startsWith('/')) return undefined;
    return path;
  } catch {
    return undefined;
  }
}

/**
 * A signed-in network failure. The host and path stay so `beacon.min.js`
 * can be read. The query string is removed and known secrets are redacted.
 * This is never the placeholder "omitted while signed in".
 */
export function reportSignedInNetwork(
  url: string,
  failureText: string | undefined,
  secrets: string[] = [],
): { url: string; failureText?: string } {
  let shown = url || '';
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    shown = parsed.href;
  } catch {
    shown = (url || '').split('#')[0].split('?')[0];
  }
  shown = redactSecrets(shown, secrets);
  const text = failureText
    ? redactSecrets(failureText, secrets).replace(/\s+/g, ' ').trim().slice(0, 300)
    : '';
  return {
    url: shown || '/',
    ...(text ? { failureText: text } : {}),
  };
}

function stripUrlQuery(raw: string): string {
  const trimmed = raw.replace(/[.,;]+$/, '');
  try {
    const url = new URL(trimmed);
    return `${url.origin}${url.pathname}`;
  } catch {
    return raw;
  }
}
