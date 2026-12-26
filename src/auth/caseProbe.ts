/**
 * Login email case-insensitivity probe.
 *
 * When test credentials already signed in, try the same password with the
 * email uppercased. A working lowercase login plus a rejected uppercase
 * login is a bug. The password is never returned or logged.
 */

import { establishFormAuth } from './establish.js';
import { createMemorySecretProvider } from './provider.js';
import type { AuthResult } from './establish.js';

export interface CaseProbeResult {
  attempted: boolean;
  lowercaseOk: boolean;
  uppercaseOk: boolean;
  bug: boolean;
  detail: string;
  /** Login page used for the probe. Additive. */
  loginUrl?: string;
}

export async function probeLoginEmailCase(input: {
  targetUrl: string;
  email: string;
  password: string;
  loginUrl?: string;
  headless?: boolean;
}): Promise<CaseProbeResult> {
  const email = input.email.trim();
  if (!email || !input.password) {
    return { attempted: false, lowercaseOk: false, uppercaseOk: false, bug: false, detail: 'No test credentials.' };
  }
  const lower = await signIn(input, email);
  const upperEmail = email.toUpperCase();
  if (upperEmail === email) {
    return {
      attempted: false,
      lowercaseOk: lower.ok,
      uppercaseOk: lower.ok,
      bug: false,
      detail: 'The test email has no letters to change case.',
    };
  }
  const upper = await signIn(input, upperEmail);
  const bug = lower.ok && !upper.ok;
  const upperReason = upper.ok ? 'ok' : (upper.metadata.rejectReason || upper.metadata.outcome);
  const errorShown = !upper.ok && upper.metadata.rejectReason === 'error_text_detected';
  const httpStatus = upper.ok ? undefined : upper.metadata.rejectContext?.httpStatus;
  const httpNote = httpStatus && httpStatus >= 400 ? `, HTTP ${httpStatus}` : '';
  const loginUrl = input.loginUrl || upper.metadata.loginPath || lower.metadata.loginPath;
  return {
    attempted: true,
    lowercaseOk: lower.ok,
    uppercaseOk: upper.ok,
    bug,
    ...(loginUrl ? { loginUrl } : {}),
    detail: bug
      ? `Sign-in succeeded with the provided email and failed when the same email was uppercased (${upperReason}${errorShown ? ', error message shown' : ', no error banner recorded'}${httpNote}).`
      : 'Uppercased email sign-in matched the original result.',
  };
}

async function signIn(
  input: { targetUrl: string; password: string; loginUrl?: string; headless?: boolean },
  email: string,
): Promise<AuthResult> {
  const provider = createMemorySecretProvider({ username: email, password: input.password });
  try {
    return await establishFormAuth({
      targetUrl: input.targetUrl,
      provider,
      headless: input.headless !== false,
      genericProof: true,
      ...(input.loginUrl ? { loginUrl: input.loginUrl } : {}),
    });
  } finally {
    provider.release();
  }
}
