/**
 * Detect demo credentials that a login page itself prints, and resolve
 * CLI / env test credentials. Passwords are never written to logs, plans,
 * or public metadata.
 */

import { isLoopbackHost } from './origins.js';

export interface DemoCredentials {
  email: string;
  password: string;
}

export interface ResolvedCliAuth {
  email?: string;
  password?: string;
  source: 'flag' | 'env' | 'none';
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

/**
 * Extract an explicitly printed demo account from visible page text.
 * Requires a demo/sample/test cue next to an email and a password token.
 */
export function extractDemoCredentials(text: string): DemoCredentials | undefined {
  const raw = text || '';
  const blob = raw.replace(/\s+/g, ' ').trim();
  if (!blob) return undefined;
  if (!hasDemoCue(blob)) return undefined;

  const paired = blob.match(
    /\b(?:demo|sample|test)(?:\s+(?:account|login|credentials?|user))?\s*[:\-]?\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\s*[\/|,]\s*(\S{4,64})/i,
  );
  if (paired) return cleanPair(paired[1], paired[2]);

  const labelled = blob.match(
    /\b(?:email|username|user)\s*[:\-]\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}).{0,80}\b(?:password|passwd|pwd)\s*[:\-]\s*(\S{4,64})/i,
  );
  if (labelled) return cleanPair(labelled[1], labelled[2]);

  const twoLine = raw.match(
    /\b(?:email|username|user)\s*[:\-]\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\s*[\r\n]+\s*(?:password|passwd|pwd)\s*[:\-]\s*(\S{4,64})/i,
  );
  if (twoLine) return cleanPair(twoLine[1], twoLine[2]);

  const email = blob.match(EMAIL);
  const password = blob.match(/\b(?:password|passwd|pwd)\s*[:\-]\s*(\S{4,64})/i);
  if (email && password) return cleanPair(email[0], password[1]);
  return undefined;
}

function hasDemoCue(blob: string): boolean {
  return /\b(demo|sample|test)\b/i.test(blob)
    && (
      /\b(demo|sample|test)\s+(account|login|credentials?|user|sign[- ]?in)\b/i.test(blob)
      || /\b(use|try)\s+(the\s+)?(demo|sample|test)\b/i.test(blob)
      || /\b(?:email|username|user)\s*[:\-]/i.test(blob)
    );
}

/** Same-origin login paths a generic app commonly uses. Not fixture-specific. */
export function commonLoginPaths(): string[] {
  return ['/login', '/signin', '/sign-in', '/account/login', '/auth/login', '/users/sign_in'];
}

export function isLocalOrTestTarget(url: string): boolean {
  try {
    const parsed = new URL(url);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function demoLoginAllowed(url: string, optedIn: boolean): boolean {
  if (!optedIn) return false;
  if (isLocalOrTestTarget(url)) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function resolveCliAuthSecrets(input: {
  authEmail?: string;
  authPassword?: string;
  env?: NodeJS.ProcessEnv;
}): ResolvedCliAuth {
  const env = input.env ?? process.env;
  const flagEmail = trim(input.authEmail);
  const flagPassword = trim(input.authPassword);
  if (flagEmail || flagPassword) {
    return { email: flagEmail, password: flagPassword, source: 'flag' };
  }
  const envEmail = trim(env.MONKEYTEST_AUTH_EMAIL);
  const envPassword = trim(env.MONKEYTEST_AUTH_PASSWORD);
  if (envEmail || envPassword) {
    return { email: envEmail, password: envPassword, source: 'env' };
  }
  return { source: 'none' };
}

export function credentialsComplete(auth: ResolvedCliAuth): auth is ResolvedCliAuth & { email: string; password: string } {
  return Boolean(auth.email && auth.password);
}

/** Public description of how credentials were supplied. Never includes the secret. */
export function describeAuthSource(auth: ResolvedCliAuth): string {
  if (auth.source === 'flag') return 'command-line test credentials (password redacted)';
  if (auth.source === 'env') return 'MONKEYTEST_AUTH_EMAIL / MONKEYTEST_AUTH_PASSWORD (password redacted)';
  return 'no test credentials';
}

export function redactCredentialText(text: string, secrets: Array<string | undefined>): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('[redacted]');
  }
  return out;
}

function cleanPair(email: string, password: string): DemoCredentials | undefined {
  const cleanEmail = email.trim();
  const cleanPassword = password.replace(/[.,;:]+$/, '').trim();
  if (!EMAIL.test(cleanEmail) || cleanPassword.length < 4) return undefined;
  if (/^(password|passwd|secret|demo)$/i.test(cleanPassword) && cleanPassword.length < 6) return undefined;
  return { email: cleanEmail, password: cleanPassword };
}

function trim(value: string | undefined): string | undefined {
  const next = (value || '').trim();
  return next ? next : undefined;
}
