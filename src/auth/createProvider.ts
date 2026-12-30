/**
 * In-memory provider the server calls after it pins AUTH_PROVIDER_CONTRACT.
 * One open per provider. No disk, no OTP seed, no allowSensitive, no reuse.
 * Hosted targets are public https only. Loopback sign-in stays on the local CLI.
 */

import type { AuthStorageState } from './contract.js';
import { AUTH_PROVIDER_CONTRACT } from './contract.js';
import { bindAuthProvider } from './bind.js';
import type { AuthResult } from './establish.js';
import { establishFormAuth } from './establish.js';
import { prepareEgress } from './egress.js';
import { checkHostedTarget, policyFrom, resolveLoginUrl } from './origins.js';
import { createMemorySecretProvider } from './provider.js';
import { publicMetadata } from './report.js';

const REFUSED = ['otp', 'otp_seed', 'totp_seed', 'auth_otp', 'auth_reuse', 'auth_secret_handle', 'allowSensitive'] as const;

export interface HostedCredentialsInput {
  mode: 'hosted_credentials';
  targetOrigin: string;
  username: string;
  password: string;
  /** Envelope expiry. The server uses 120 seconds. */
  expiresAt: string;
  /** Path or absolute URL on the target that is visible only after sign-in. */
  postLoginUrl?: string;
  /** Selector that is visible only after sign-in. */
  postLoginSelector?: string;
  /** Wins over `MTAI_EGRESS_PROXY`. Required for a public hosted target. */
  egressProxy?: string;
  /** Wins over `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY`, including `false`. Ignored when a proxy is set. */
  allowHostedAuthWithoutProxy?: boolean;
  /**
   * Path (`/login`) or absolute http(s) URL of the sign-in page.
   * Resolved against `targetOrigin`. The www/apex twin matches. Hash-route fragments are kept.
   */
  loginUrl?: string;
}

export interface LocalSessionInput {
  mode: 'local_session';
  targetOrigin: string;
  storageState: AuthStorageState;
  expiresAt: string;
  postLoginUrl?: string;
  postLoginSelector?: string;
  /** Wins over `MTAI_EGRESS_PROXY`. Required for a public hosted target. */
  egressProxy?: string;
  /** Wins over `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY`, including `false`. Ignored when a proxy is set. */
  allowHostedAuthWithoutProxy?: boolean;
  /**
   * Accepted and checked the same way as hosted credentials. A saved session
   * is not navigated to this URL. A cross-origin value is still `target_rejected`.
   */
  loginUrl?: string;
}

export interface AuthProvider {
  readonly contract: typeof AUTH_PROVIDER_CONTRACT;
  /** Sign in or accept the jar once. A second call does not reuse the secret. */
  open(): Promise<AuthResult>;
  /** Drop this provider's references. Does not sign the website out. */
  release(): void;
  toJSON(): { contract: typeof AUTH_PROVIDER_CONTRACT; redacted: true; released: boolean };
}

interface CopiedInput {
  refused?: string;
  mode: string;
  target: string;
  expiresAt: string;
  postLoginUrl: string;
  postLoginSelector: string;
  username: string;
  password: string;
  storage?: AuthStorageState;
  egressProxy?: string;
  allowHostedAuthWithoutProxy?: boolean;
  loginUrl: string;
}

/** Copy the fields this provider needs. The original record is not retained. */
function copyInput(input: HostedCredentialsInput | LocalSessionInput | Record<string, unknown>): CopiedInput {
  const source = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  return {
    refused: REFUSED.find(key => source[key] != null && source[key] !== false),
    mode: typeof source.mode === 'string' ? source.mode : '',
    target: typeof source.targetOrigin === 'string' ? source.targetOrigin : '',
    expiresAt: typeof source.expiresAt === 'string' ? source.expiresAt : '',
    postLoginUrl: typeof source.postLoginUrl === 'string' ? source.postLoginUrl : '',
    postLoginSelector: typeof source.postLoginSelector === 'string' ? source.postLoginSelector : '',
    username: typeof source.username === 'string' ? source.username : '',
    password: typeof source.password === 'string' ? source.password : '',
    storage: copyStorage(source.storageState),
    ...(typeof source.egressProxy === 'string' ? { egressProxy: source.egressProxy } : {}),
    ...(source.allowHostedAuthWithoutProxy === true || source.allowHostedAuthWithoutProxy === false
      ? { allowHostedAuthWithoutProxy: source.allowHostedAuthWithoutProxy === true }
      : {}),
    loginUrl: typeof source.loginUrl === 'string' ? source.loginUrl : '',
  };
}

export function createAuthProvider(input: HostedCredentialsInput | LocalSessionInput | Record<string, unknown>): AuthProvider {
  return buildProvider(copyInput(input));
}

function buildProvider(copied: CopiedInput): AuthProvider {
  const refused = copied.refused;
  const mode = copied.mode;
  const target = copied.target;
  const expiresAt = copied.expiresAt;
  const postLoginUrl = copied.postLoginUrl;
  const postLoginSelector = copied.postLoginSelector;
  let username = copied.username;
  let password = copied.password;
  let storage = copied.storage;
  const egressProxy = copied.egressProxy;
  const allowHostedAuthWithoutProxy = copied.allowHostedAuthWithoutProxy;
  let loginUrl = copied.loginUrl.trim();
  copied.username = '';
  copied.loginUrl = '';
  copied.password = '';
  copied.storage = undefined;
  copied.egressProxy = undefined;
  let used = false;
  let released = false;
  const abort = new AbortController();

  const fail = (outcome: 'not_authorized' | 'target_rejected' | 'expired' | 'origin_rejected', setup: boolean, detail: string): AuthResult => ({
    ok: false,
    setup,
    metadata: publicMetadata({
      mode: 'session',
      outcome,
      policy: hostedPolicy(target),
      custody: 'in-memory',
      ...(expiresAt ? { expiresAt } : {}),
      detail,
    }),
  });

  return {
    contract: AUTH_PROVIDER_CONTRACT,
    async open() {
      if (released || used || abort.signal.aborted) {
        return fail('not_authorized', false, 'Our test couldn\'t complete the run because this provider was already used or released. A rerun needs a new createAuthProvider call and a new secret. This is not a verified run.');
      }
      used = true;
      if (refused) {
        return fail('not_authorized', true, `Field ${refused} is not accepted. Nothing was stored. This is not a verified run.`);
      }
      const hosted = checkHostedTarget(target);
      if (!hosted.ok) return fail('target_rejected', true, hosted.detail);
      const expiresMs = Date.parse(expiresAt);
      if (!expiresAt || Number.isNaN(expiresMs)) {
        return fail('not_authorized', true, 'Hosted sign-in requires an expiresAt instant. Nothing was submitted.');
      }
      if (expiresMs <= Date.now()) {
        return fail('expired', false, 'Our test couldn\'t complete the run because the sign-in envelope expired. It was not applied. This is not a verified run and it does not mean the site has no bugs.');
      }
      if (loginUrl) {
        const resolved = resolveLoginUrl(hosted.parsed.origin, loginUrl);
        loginUrl = '';
        if (!resolved.ok) return fail('target_rejected', true, resolved.detail);
        loginUrl = resolved.url;
      }
      if (mode === 'local_session') {
        if (!storage) return fail('not_authorized', true, 'local_session requires a storageState for the exact target host. Nothing was stored.');
        const copied = storage;
        storage = undefined;
        return bindAuthProvider({
          targetOrigin: target,
          storageState: copied,
          expiresAt,
          ...(postLoginUrl ? { postLoginUrl } : {}),
          ...(postLoginSelector ? { postLoginSelector } : {}),
          ...(egressProxy !== undefined ? { egressProxy } : {}),
          ...(allowHostedAuthWithoutProxy !== undefined ? { allowHostedAuthWithoutProxy } : {}),
        });
      }
      if (mode !== 'hosted_credentials') {
        return fail('not_authorized', true, 'mode must be hosted_credentials or local_session. Nothing was stored.');
      }
      const policy = policyFrom(target, []);
      if (!policy.ok) return fail('target_rejected', true, policy.detail);
      const pinned = await prepareEgress(policy.policy);
      if (!pinned.ok) return fail('target_rejected', true, pinned.detail);
      const secret = createMemorySecretProvider({ username, password });
      username = '';
      password = '';
      const result = await establishFormAuth({
        targetUrl: target,
        provider: secret,
        headless: true,
        signal: abort.signal,
        expiresAt,
        custody: 'in-memory',
        ...(postLoginUrl ? { postLoginUrl } : {}),
        ...(postLoginSelector ? { postLoginSelector } : {}),
        ...(egressProxy !== undefined ? { egressProxy } : {}),
        ...(allowHostedAuthWithoutProxy !== undefined ? { allowHostedAuthWithoutProxy } : {}),
        ...(loginUrl ? { loginUrl } : {}),
        ...(!postLoginUrl && !postLoginSelector ? { genericProof: true } : {}),
      });
      if (abort.signal.aborted || released) {
        return fail('not_authorized', false, 'Our test couldn\'t complete the run because sign-in was cancelled. The session was not kept. This is not a verified run.');
      }
      if (Date.parse(expiresAt) <= Date.now()) {
        return fail('expired', false, 'Our test couldn\'t complete the run because the sign-in envelope expired. The session was not kept. This is not a verified run.');
      }
      return result;
    },
    release() {
      released = true;
      abort.abort();
      username = '';
      password = '';
      storage = undefined;
      loginUrl = '';
    },
    toJSON() {
      return { contract: AUTH_PROVIDER_CONTRACT, redacted: true as const, released };
    },
  };
}

function hostedPolicy(target: unknown): { targetOrigin: string; idpOrigins: string[] } {
  if (typeof target !== 'string') return { targetOrigin: 'https://invalid.invalid', idpOrigins: [] };
  const policy = policyFrom(target, []);
  return policy.ok ? policy.policy : { targetOrigin: 'https://invalid.invalid', idpOrigins: [] };
}

function isStorage(value: unknown): value is AuthStorageState {
  if (!value || typeof value !== 'object') return false;
  const record = value as { cookies?: unknown; origins?: unknown };
  return Array.isArray(record.cookies) && Array.isArray(record.origins);
}

function copyStorage(value: unknown): AuthStorageState | undefined {
  if (!isStorage(value)) return undefined;
  return JSON.parse(JSON.stringify(value)) as AuthStorageState;
}
