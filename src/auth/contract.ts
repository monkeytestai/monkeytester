/**
 * Public auth ABI for existing-account target testing.
 *
 * Server, client, and admin import this from `@monkeytestai/monkeytester`.
 * `ACCEPTED_ENGINE_CONTRACT` is owned by the server and is intentionally
 * unset until that server pins `AUTH_PROVIDER_CONTRACT.id`. This package
 * does not read that pin and does not claim the hosted product can sign in.
 *
 * The contract text for humans is `docs/reference/auth-contract.md`.
 */

export type AuthMode = 'manual' | 'form' | 'session';

export type AuthOutcome =
  | 'authenticated'
  | 'mfa_required'
  | 'expired'
  | 'origin_rejected'
  | 'credentials_rejected'
  | 'fields_not_found'
  | 'not_authorized'
  | 'target_rejected'
  | 'storage_unsafe'
  | 'egress_proxy_required'
  | 'credential_leak';

/**
 * Coarse status a host can switch on.
 * `unsafe_origin`, `mfa_required`, `expired`, and `auth_required` are not passes.
 */
export type AuthStatus =
  | 'authenticated'
  | 'unsafe_origin'
  | 'mfa_required'
  | 'expired'
  | 'auth_required'
  | 'credentials_rejected'
  | 'fields_not_found'
  | 'storage_unsafe'
  | 'egress_proxy_required'
  | 'credential_leak';

export type AuthCustody = 'customer-local' | 'in-memory';

/** Why form sign-in stopped. No secret values. Additive. */
export type AuthRejectReason =
  | 'username_field_not_found'
  | 'password_field_not_found'
  | 'submit_not_found'
  | 'field_not_interactable'
  | 'still_on_login_page'
  | 'post_login_url_mismatch'
  | 'session_not_detected'
  | 'error_text_detected';

/** A control the login filler selected. Values are never included. */
export interface AuthFieldDescriptor {
  tag: string;
  type: string;
  name: string;
  id: string;
}

/** How the sign-in page was chosen. The page itself is a path, with no query string. */
export type AuthLoginPathSource = 'loginUrl' | 'root' | 'followed-link';

export interface AuthRejectContext {
  field?: AuthFieldDescriptor;
  /** Path only. No query string. */
  path?: string;
  /** How that path was chosen. Additive. */
  loginPathSource?: AuthLoginPathSource;
  /** Pathname of the sign-in page. No query string. Additive. */
  loginPath?: string;
  sessionSignals?: Array<'cookie' | 'localStorage' | 'sessionStorage'>;
  /** HTTP status of the sign-in request, when one was observed. Additive. */
  httpStatus?: number;
}

export type AuthSecretSource = 'env' | 'stdin' | 'manual' | 'memory';

/**
 * Safe to store on a plan, run, log line, or report.
 * Passwords, cookies, and storage state are not fields here.
 * `privateDataScrubbed` is always false.
 */
export interface AuthPublicMetadata {
  schema: 1;
  mode: AuthMode;
  outcome: AuthOutcome;
  status: AuthStatus;
  /** Exact origin, `scheme://host[:port]`. */
  targetOrigin: string;
  idpOrigins: string[];
  sessionReused: boolean;
  expiresAt?: string;
  loginCapture: 'disabled';
  /** Screenshots, video, and HAR stay off while a session is bound. */
  runCapture: 'disabled';
  visibility: 'private';
  privateDataScrubbed: false;
  custody: AuthCustody;
  hostedProduct: false;
  interaction: 'read-mostly';
  detail: string;
  /**
   * Origins of credential-free subresources loaded during sign-in.
   * Origins only, never a URL or query string. Omitted when none loaded.
   * Additive.
   */
  thirdPartyOrigins?: string[];
  /** How many of those subresource requests were allowed. Additive. */
  thirdPartyRequestCount?: number;
  /** How many third-party subresources were aborted without failing sign-in. Additive. */
  thirdPartyDeniedCount?: number;
  /** Stable code for a rejected form sign-in. Omitted on success. Additive. */
  rejectReason?: AuthRejectReason;
  /** Field descriptor, path, and session signals for that rejection. Additive. */
  rejectContext?: AuthRejectContext;
  /**
   * How the sign-in page was chosen. `loginPath` is that page's pathname,
   * with no query string. Omitted when sign-in never chose a page. Additive.
   */
  loginPathSource?: AuthLoginPathSource;
  /** Pathname only. No query string. Additive. */
  loginPath?: string;
  /**
   * True only when `status` is `authenticated`: the session was established.
   * This is not a site-test pass. A host that stores `auth.passed` for
   * "the site had no bugs" must keep that separate. Sign-in success is
   * `status === "authenticated"` together with this field. Additive in
   * 0.7.2-beta.9.
   */
  sessionEstablished?: boolean;
}

export interface AuthCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
}

export interface AuthStorageOrigin {
  origin: string;
  localStorage: Array<{ name: string; value: string }>;
  /** Present when the page kept auth state in sessionStorage. Playwright does not restore it on its own. */
  sessionStorage?: Array<{ name: string; value: string }>;
}

/** Bearer secret. Memory or a chmod-600 session file only. Never a plan or run. */
export interface AuthStorageState {
  cookies: AuthCookie[];
  origins: AuthStorageOrigin[];
}

export interface AuthOriginPolicy {
  targetOrigin: string;
  idpOrigins: string[];
  /**
   * Origin the browser landed on after a same-site login redirect, such as
   * apex → www. Additive. Post-login requests to this origin stay in scope.
   */
  canonicalOrigin?: string;
}

export interface AuthSecretProvider {
  readonly source: AuthSecretSource;
  describe(): string;
  takeSecrets(): { username: string; password: string } | { missing: string } | undefined;
  release(): void;
  toJSON(): { source: AuthSecretSource; redacted: true; usernameEnv?: string; passwordEnv?: string };
}

/**
 * Repeatable in-memory session holder. `open(policy)` may be called again
 * until `close()`. This is not `createAuthProvider`. That function returns
 * a different object whose `open()` takes no arguments and is consumed on
 * the first call, including a failed attempt. `close` here does not sign
 * the website out.
 */
export interface RuntimeAuthProvider {
  open(request: AuthOriginPolicy): Promise<
    | { ok: true; storageState: AuthStorageState }
    | { ok: false; outcome: Exclude<AuthOutcome, 'authenticated'> }
  >;
  close(): void;
  toJSON(): { source: 'memory-session'; redacted: true; held: boolean };
}

/**
 * Pin value. The server compares this export with `===` after it sets
 * `ACCEPTED_ENGINE_CONTRACT`. Until that pin is set, the server must not
 * claim it can sign in. This package does not read the pin.
 */
export const AUTH_PROVIDER_CONTRACT = 'monkeytester.auth.provider.v1' as const;

export const AUTH_PROVIDER_CONTRACT_ID = AUTH_PROVIDER_CONTRACT;

/** Descriptor of the provider this package actually implements. Not the pin. */
export const AUTH_PROVIDER_ABI = Object.freeze({
  id: AUTH_PROVIDER_CONTRACT,
  schema: 1 as const,
  create: 'createAuthProvider' as const,
  open: 'once' as const,
  modes: ['hosted_credentials', 'local_session'] as const,
  handoff: 'in-memory' as const,
  bindBefore: ['explore', 'plan', 'replay'] as const,
  rerun: 'requires-new-provider' as const,
  allowSensitive: 'not-granted' as const,
  egress: 'exact-origin-all-requests' as const,
  captureWhenAuthenticated: 'disabled' as const,
  hostedTarget: 'https-public-pinned' as const,
  /**
   * `createAuthProvider` rejects loopback. Loopback http is only the local
   * CLI and `establishFormAuth` when the named host is itself loopback.
   * There is no `localFixtureTarget: loopback-allowed` flag.
   */
  providerLoopback: 'rejected' as const,
  hostedDns: 'preflight-plus-per-request-recheck' as const,
  hostedEgress: 'deny-nonpublic-recheck' as const,
  /**
   * A public hosted target requires `egressProxy` or `MTAI_EGRESS_PROXY`.
   * Loopback CLI targets do not. Playwright's fetch ignores HTTPS_PROXY.
   */
  hostedProxy: 'explicit-required' as const,
  /**
   * Callers may opt out with `allowHostedAuthWithoutProxy` or
   * `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY`. `hostedProxy` stays
   * `explicit-required` so existing readers keep that value.
   */
  hostedProxyOptOut: 'explicit' as const,
  /**
   * Sign-in may load credential-free third-party scripts, styles, images,
   * fonts, media, and GET/HEAD fetch or XHR. Cross-origin navigation,
   * mutating requests, and credential material stay blocked.
   */
  authSubresources: 'third-party-allowed' as const,
  /**
   * `loginUrl` is optional. A path or absolute http(s) URL is resolved
   * against the target origin, including the www/apex twin. When it is
   * omitted, one same-origin login link may be opened with `page.goto`,
   * a same-origin sign-in button may be clicked, and a short list of
   * common same-origin login paths may be tried.
   */
  authLoginUrl: true as const,
  /**
   * During sign-in, HTTPS fetch/XHR auth API calls may leave the page
   * origin. Same-site subdomains stay in scope. Plain http on a
   * non-loopback host is still refused. Additive.
   */
  authCredentialDestinations: 'https-auth-api' as const,
  /** `RuntimeAuthProvider.open` may repeat until `close`. That is not `createAuthProvider`. */
  runtimeSession: 'repeatable-until-close' as const,
  hostedProduct: false as const,
});

export const MODEL_CREDENTIAL_RULE =
  'Never ask for, invent, or include a password, one-time code, cookie, or session token. If a step needs one, skip it.';

export function signedInPlanRules(signedIn: boolean): string {
  if (!signedIn) return '';
  return 'A customer session is already signed in. Plan safe journeys inside the signed-in area, including /account, profile, order history, and settings, when the crawl shows those controls. Do not ask for, invent, or repeat a password, OTP, cookie, or token. Do not plan logout, credential changes, password changes, payment, checkout submits, account deletion, or a new sign-up. Paths such as /logout, /password, /checkout, and /payment are out. The engine drops those by label and by path. Do not skip a page only because it needs the session that is already signed in, and do not return an empty flow list when the crawl lists a usable control.';
}
