/**
 * Deterministic sign-in before any model call.
 * Form mode types the password only into a password field whose form posts
 * to an authorized origin. Manual mode never receives the password.
 * Neither mode records a screenshot, video, HAR, or trace. Playwright debug
 * tracing is unset for this phase because it can print typed text.
 */

import type { BrowserContext, Frame, Page } from 'playwright';
import type {
  AuthFieldDescriptor, AuthLoginPathSource, AuthOriginPolicy, AuthPublicMetadata, AuthRejectContext, AuthRejectReason,
  AuthSecretProvider, AuthStorageState, RuntimeAuthProvider,
} from './contract.js';
import { activateFlutterSemantics, CANVAS_LOGIN_DETAIL, pageLooksCanvasRendered } from '../browser/flutterSemantics.js';
import { blockUnroutableEgress } from './browser.js';
import { launchFencedBrowser } from './egress.js';
import { genericLoginProved, loginProved, passwordFieldVisible, readAuthStorageEntries } from './proof.js';
import {
  COMMON_LOGIN_PATHS,
  LOGIN_CONTROL_SELECTOR,
  advanceUsernameStep,
  clickLoginTrigger,
  controlShown,
  fillLoginControl,
  hasLoginSurface,
  isPasswordControl,
  loginControlHasValue,
  switchSignupToSignin,
  usernameAlreadyPresent,
  visiblePasswordCount,
  waitForLoginSurface,
} from './loginDiscover.js';
import { emptyFenceState, installLoginFence, type FenceState } from './fence.js';
import { acceptSessionMaterial, assertSessionBound, loginAuthApiAllowed, policyFrom, resolveLoginUrl, sameSiteUrl, withCanonicalOrigin } from './origins.js';
import { assertPublicSafe, credentialStorageNeedles, redactError, storageContainsSecret } from './redact.js';
import { publicMetadata } from './report.js';
import { activeNeedles, rememberSecrets, withSensitiveSinks } from './secrets.js';

export interface AuthSuccess {
  ok: true;
  setup: false;
  metadata: AuthPublicMetadata;
  storageState: AuthStorageState;
  authOrigin: AuthOriginPolicy;
  /**
   * Pathname the browser was on after sign-in proved. No query or hash.
   * The crawl seeds this path. Additive in 0.7.2-beta.9.
   */
  landedPath?: string;
  toJSON(): { ok: true; setup: false; metadata: AuthPublicMetadata; storageState: { redacted: true } };
}

export interface AuthFailure {
  ok: false;
  setup: boolean;
  metadata: AuthPublicMetadata;
}

export type AuthResult = AuthSuccess | AuthFailure;

const MIN_PASSWORD = 8;

export async function establishFormAuth(input: {
  targetUrl: string;
  idpOrigins?: string[];
  provider: AuthSecretProvider;
  headless?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  expiresAt?: string;
  custody?: AuthPublicMetadata['custody'];
  /** Path or absolute URL on the target that exists only after a real sign-in. */
  postLoginUrl?: string;
  /** Selector that exists only after a real sign-in. */
  postLoginSelector?: string;
  /** Wins over `MTAI_EGRESS_PROXY`. Required for a public hosted target. */
  egressProxy?: string;
  /** Wins over `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY`, including `false`. Ignored when a proxy is set. */
  allowHostedAuthWithoutProxy?: boolean;
  /** Path or absolute http(s) URL. Resolved against the target origin. Hash-route fragments are kept. */
  loginUrl?: string;
  /**
   * CLI and opt-in demo sign-in may omit a post-login URL. When true, success
   * is generic proof: password gone, login page left or a new session cookie,
   * and no login error banner. Hosted callers leave this unset.
   */
  genericProof?: boolean;
}): Promise<AuthResult> {
  const policyResult = policyFrom(input.targetUrl, input.idpOrigins ?? []);
  if (!policyResult.ok) {
    return failure('form', 'target_rejected', { targetOrigin: 'https://invalid.invalid', idpOrigins: [] }, true, policyResult.detail);
  }
  const policy = policyResult.policy;
  let startUrl = input.targetUrl;
  let loginPathSource: AuthLoginPathSource = 'root';
  if (input.loginUrl && input.loginUrl.trim()) {
    const resolved = resolveLoginUrl(policy.targetOrigin, input.loginUrl);
    if (!resolved.ok) {
      input.provider.release();
      return failure('form', 'target_rejected', policy, true, resolved.detail);
    }
    startUrl = resolved.url;
    loginPathSource = 'loginUrl';
  }
  const taken = input.provider.takeSecrets();
  if (!taken || 'missing' in taken) {
    const name = taken && 'missing' in taken ? taken.missing : 'the password variable';
    input.provider.release();
    return failure('form', 'not_authorized', policy, true, `Environment variable ${name} is unset. Nothing was typed. Env vars are visible to the shell, CI logs, and process listings.`);
  }
  if (taken.password.length < MIN_PASSWORD) {
    input.provider.release();
    return failure('form', 'not_authorized', policy, true, 'The password must be at least 8 characters. It was not typed and it was not saved.');
  }
  const secrets = [taken.password, taken.username].filter(secret => secret.length >= 4);
  if (!input.postLoginUrl && !input.postLoginSelector && !input.genericProof) {
    input.provider.release();
    return failure('form', 'not_authorized', policy, true, 'Sign-in is not treated as success without a post-login URL or selector on the target. Nothing was typed. This is not a verified run.');
  }
  return withSensitiveSinks(secrets, () => withLoginCaptureOff(async () => {
    const credentialBaseline = [...activeNeedles()];
    const launched = await launchFencedBrowser({
      headless: input.headless !== false,
      policy,
      ...(input.egressProxy !== undefined ? { egressProxy: input.egressProxy } : {}),
      ...(input.allowHostedAuthWithoutProxy !== undefined ? { allowHostedAuthWithoutProxy: input.allowHostedAuthWithoutProxy } : {}),
    });
    if (!launched.ok) {
      return failure('form', launched.outcome, policy, true, launched.detail);
    }
    const browser = launched.browser;
    const pin = launched.pin;
    if (!pin) {
      await browser.close().catch(() => {});
      return failure('form', 'target_rejected', policy, true, 'Sign-in could not pin the target. Nothing was typed.');
    }
    let context: BrowserContext | undefined;
    const fence: FenceState = emptyFenceState();
    const onAbort = () => {
      void context?.close().catch(() => {});
      void browser.close().catch(() => {});
    };
    input.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (input.signal?.aborted) {
        return failure('form', 'not_authorized', policy, false, 'Our test couldn\'t complete the run because sign-in was cancelled. The session was not kept. This is not a verified run.');
      }
      let page;
      try {
        context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          serviceWorkers: 'block',
          ...(launched.proxy ? { proxy: launched.proxy } : {}),
        });
        await blockUnroutableEgress(context);
        await installLoginFence(context, policy, fence, pin);
        page = await context.newPage();
      } catch (err) {
        if (input.signal?.aborted) {
          return failure('form', 'not_authorized', policy, false, 'Our test couldn\'t complete the run because sign-in was cancelled. The session was not kept. This is not a verified run.');
        }
        throw err;
      }
      let loginHttpStatus: number | undefined;
      page.on('response', response => {
        const method = response.request().method().toUpperCase();
        if (method === 'POST' || method === 'PUT' || method === 'PATCH') loginHttpStatus = response.status();
      });
      const timeout = input.timeoutMs ?? 20_000;
      const located: { loginPathSource: AuthLoginPathSource; loginPath: string } = { loginPathSource, loginPath: '' };
      const failForm = (
        outcome: Exclude<AuthPublicMetadata['outcome'], 'authenticated'>,
        setup: boolean,
        detail?: string,
        ledger?: FenceState,
        reject?: { rejectReason: AuthRejectReason; rejectContext: AuthRejectContext },
      ) => failure('form', outcome, policy, setup, detail, 'customer-local', ledger, reject, located);
      const openDocument = async (url: string): Promise<AuthFailure | undefined> => {
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
        } catch (err) {
          if (input.signal?.aborted) return failForm('not_authorized', false, 'Our test couldn\'t complete the run because sign-in was cancelled. The session was not kept. This is not a verified run.');
          if (navigationRejected(err, fence, await onPolicy(page, policy))) return failForm('origin_rejected', false, undefined, fence);
          throw redactError(err, secrets);
        }
        located.loginPath = safePath(page);
        if (fence.credentialLeak) return failForm('credential_leak', false, undefined, fence);
        if (fence.originRejected || !(await onPolicy(page, policy))) return failForm('origin_rejected', false, undefined, fence);
        await activateFlutterSemantics(page);
        return undefined;
      };
      const opened = await openDocument(startUrl);
      if (opened) return opened;
      let before: Awaited<ReturnType<typeof classifyPage>> = await classifyPage(page, policy, 'before');
      if (before === 'off') return failForm('origin_rejected', false);
      if (before === 'mfa') return failForm('mfa_required', false);
      const classifyBefore = async () => {
        let next = await classifyPage(page, policy, 'before');
        if ((next === 'in' || next === 'sso') && await hasLoginSurface(page, policy)) next = 'login';
        return next;
      };
      before = await classifyBefore();
      const maybeSwitchSignup = async () => {
        const switched = await switchSignupToSignin(page, policy, timeout);
        if (switched) await waitForLoginSurface(page, policy, timeout);
        return classifyBefore();
      };
      before = await maybeSwitchSignup();
      if (located.loginPathSource === 'root' && before !== 'login') {
        const next = await findLoginLink(page, policy);
        let same = false;
        try { same = Boolean(next) && new URL(next!).href === new URL(page.url()).href; }
        catch { same = false; }
        if (next && !same) {
          located.loginPathSource = 'followed-link';
          const followed = await openDocument(next);
          if (followed) return followed;
          before = await maybeSwitchSignup();
        }
      }
      if (before !== 'login') {
        const clicked = await clickLoginTrigger(page, policy, timeout);
        if (clicked) {
          located.loginPathSource = located.loginPathSource === 'loginUrl' ? 'loginUrl' : 'followed-link';
          await page.waitForLoadState('domcontentloaded', { timeout }).catch(() => {});
          await waitForLoginSurface(page, policy, timeout);
          located.loginPath = safePath(page);
          if (fence.credentialLeak) return failForm('credential_leak', false, undefined, fence);
          if (fence.originRejected || !(await onPolicy(page, policy))) return failForm('origin_rejected', false, undefined, fence);
          before = await maybeSwitchSignup();
        }
      }
      if (before !== 'login' && located.loginPathSource !== 'loginUrl') {
        const origin = policy.targetOrigin;
        for (const path of COMMON_LOGIN_PATHS) {
          let candidate = '';
          try { candidate = new URL(path, origin).href; }
          catch { continue; }
          let here = '';
          try { here = new URL(page.url()).pathname; }
          catch { here = ''; }
          if (here === path) continue;
          let status = 0;
          try {
            const response = await page.goto(candidate, { waitUntil: 'domcontentloaded', timeout: Math.min(timeout, 8_000) });
            status = response?.status() ?? 0;
          } catch (err) {
            if (input.signal?.aborted) return failForm('not_authorized', false, 'Our test couldn\'t complete the run because sign-in was cancelled. The session was not kept. This is not a verified run.');
            if (navigationRejected(err, fence, await onPolicy(page, policy))) return failForm('origin_rejected', false, undefined, fence);
            continue;
          }
          located.loginPath = safePath(page);
          if (fence.credentialLeak) return failForm('credential_leak', false, undefined, fence);
          if (fence.originRejected || !(await onPolicy(page, policy))) return failForm('origin_rejected', false, undefined, fence);
          if (status !== 200) continue;
          await activateFlutterSemantics(page);
          before = await maybeSwitchSignup();
          if (before === 'login') {
            located.loginPathSource = 'followed-link';
            break;
          }
        }
      }
      if (before === 'off') return failForm('origin_rejected', false);
      if (before === 'mfa' || before === 'sso') return failForm('mfa_required', false);
      if (before !== 'login') {
        await activateFlutterSemantics(page);
        const canvas = await pageLooksCanvasRendered(page);
        return failForm('fields_not_found', false, canvas ? CANVAS_LOGIN_DETAIL : undefined, undefined, {
          rejectReason: 'password_field_not_found',
          rejectContext: await rejectContext(page),
        });
      }
      located.loginPath = safePath(page);
      const cookiesBefore = (await context.cookies().catch(() => [])).map(cookie => `${cookie.name}=${cookie.value}`);
      const storageBefore = await readAuthStorageEntries(page);
      if (!(await formPostsToPolicy(page, policy))) {
        return failForm('origin_rejected', false, 'Our test couldn\'t complete the run because the sign-in form posts off the authorized origin. The password was not typed. This is not a verified run.');
      }
      let usernameFilled = false;
      if (await visiblePasswordCount(page, policy) === 0) {
        try {
          const advanced = await advanceUsernameStep(page, policy, taken.username, timeout);
          if (!advanced.ok) {
            return failForm('fields_not_found', false, undefined, fence, {
              rejectReason: advanced.reason,
              rejectContext: await rejectContext(page, undefined, undefined, loginHttpStatus),
            });
          }
          usernameFilled = true;
        } catch (err) {
          if (input.signal?.aborted) return failForm('not_authorized', false, 'Our test couldn\'t complete the run because sign-in was cancelled. The session was not kept. This is not a verified run.');
          if (fence.credentialLeak) return failForm('credential_leak', false, undefined, fence);
          if (navigationRejected(err, fence, true)) return failForm('origin_rejected', false, undefined, fence);
          throw redactError(err, secrets);
        }
        if (fence.credentialLeak) return failForm('credential_leak', false, undefined, fence);
        if (fence.originRejected || !(await onPolicy(page, policy))) return failForm('origin_rejected', false, undefined, fence);
        if (!(await formPostsToPolicy(page, policy))) {
          return failForm('origin_rejected', false, 'Our test couldn\'t complete the run because the sign-in form posts off the authorized origin. The password was not typed. This is not a verified run.');
        }
      }
      const loginPageUrl = page.url();
      let filledField: AuthFieldDescriptor | undefined;
      try {
        const filled = await fillLogin(page, policy, taken.username, taken.password, timeout, usernameFilled);
        if (!filled.ok) {
          return failForm('fields_not_found', false, undefined, fence, {
            rejectReason: filled.reason,
            rejectContext: await rejectContext(page, filled.field, undefined, loginHttpStatus),
          });
        }
        filledField = filled.field;
      } catch (err) {
        if (input.signal?.aborted) return failForm('not_authorized', false, 'Our test couldn\'t complete the run because sign-in was cancelled. The session was not kept. This is not a verified run.');
        if (fence.credentialLeak) return failForm('credential_leak', false, undefined, fence);
        if (navigationRejected(err, fence, true)) return failForm('origin_rejected', false, undefined, fence);
        throw redactError(err, secrets);
      }
      if (fence.credentialLeak) return failForm('credential_leak', false, undefined, fence);
      if (fence.originRejected) return failForm('origin_rejected', false, undefined, fence);
      const after = await classifyPage(page, policy, 'after');
      if (fence.credentialLeak) return failForm('credential_leak', false, undefined, fence);
      if (fence.originRejected || after === 'off') return failForm('origin_rejected', false, undefined, fence);
      if (after === 'mfa') return failForm('mfa_required', false);
      const proved = input.genericProof && !input.postLoginUrl && !input.postLoginSelector
        ? await genericLoginProved(page, policy, loginPageUrl, cookiesBefore, storageBefore)
        : await loginProved(page, policy, input.postLoginUrl, input.postLoginSelector);
      if (after === 'login' && !proved) {
        const errored = await loginErrorText(page);
        return failForm('credentials_rejected', false, undefined, fence, {
          rejectReason: errored ? 'error_text_detected' : 'still_on_login_page',
          rejectContext: await rejectContext(page, filledField, undefined, loginHttpStatus),
        });
      }
      const state = await snapshot(context);
      if (input.signal?.aborted) {
        return failForm('not_authorized', false, 'Our test couldn\'t complete the run because sign-in was cancelled. The session was not kept. This is not a verified run.');
      }
      if (input.expiresAt && Date.parse(input.expiresAt) <= Date.now()) {
        return failForm('expired', false, 'Our test couldn\'t complete the run because the sign-in envelope expired before the browser finished. The session was not kept. This is not a verified run.');
      }
      const signals = sessionSignals(state);
      const material = acceptSessionMaterial(state);
      if (!material.ok) {
        return failForm('credentials_rejected', false, `Our test couldn't complete the run. ${material.detail} This is not a verified run.`, fence, {
          rejectReason: 'session_not_detected',
          rejectContext: await rejectContext(page, filledField, signals, loginHttpStatus),
        });
      }
      if (!proved) {
        const detail = input.genericProof && !input.postLoginUrl && !input.postLoginSelector
          ? 'Our test couldn\'t complete the run because sign-in did not leave the login page, hide the password field, or set a session cookie. The session was not kept. This is not a verified run.'
          : 'Our test couldn\'t complete the run because the target did not show the configured post-login URL or selector. The session was not kept. This is not a verified run.';
        return failForm('credentials_rejected', false, detail, fence, {
          rejectReason: 'post_login_url_mismatch',
          rejectContext: await rejectContext(page, filledField, signals, loginHttpStatus),
        });
      }
      if (storageContainsSecret(state, credentialStorageNeedles({
        secrets,
        baseline: credentialBaseline,
        username: taken.username,
        password: taken.password,
      }))) {
        return failForm('storage_unsafe', false, undefined, fence);
      }
      const boundPolicy = withCanonicalOrigin(policy, page.url());
      const bound = assertSessionBound(state, boundPolicy);
      if (!bound.ok) return failForm('origin_rejected', false, `Our test couldn't complete the run. ${bound.detail} This is not a verified run.`, fence);
      rememberSecrets(state, [...secrets, ...secretValues(state)]);
      return success('form', boundPolicy, state, input.custody ?? 'customer-local', false, input.expiresAt, fence, located, safePath(page));
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
      input.provider.release();
      await context?.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  }));
}

export async function establishManualAuth(input: {
  targetUrl: string;
  idpOrigins?: string[];
  settle?: (page: Page) => Promise<void>;
  headless?: boolean;
  timeoutMs?: number;
  postLoginUrl?: string;
  postLoginSelector?: string;
  /** Wins over `MTAI_EGRESS_PROXY`. Required for a public hosted target. */
  egressProxy?: string;
  /** Wins over `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY`, including `false`. Ignored when a proxy is set. */
  allowHostedAuthWithoutProxy?: boolean;
}): Promise<AuthResult> {
  const policyResult = policyFrom(input.targetUrl, input.idpOrigins ?? []);
  if (!policyResult.ok) {
    return failure('manual', 'target_rejected', { targetOrigin: 'https://invalid.invalid', idpOrigins: [] }, true, policyResult.detail);
  }
  const policy = policyResult.policy;
  if (!input.settle) {
    return failure('manual', 'not_authorized', policy, true, 'Manual login needs a person at a headed browser. Nothing was typed.');
  }
  if (!input.postLoginUrl && !input.postLoginSelector) {
    return failure('manual', 'not_authorized', policy, true, 'Sign-in is not treated as success without a post-login URL or selector on the target. Nothing was typed. This is not a verified run.');
  }
  return withLoginCaptureOff(async () => {
    const launched = await launchFencedBrowser({
      headless: input.headless === true,
      policy,
      ...(input.egressProxy !== undefined ? { egressProxy: input.egressProxy } : {}),
      ...(input.allowHostedAuthWithoutProxy !== undefined ? { allowHostedAuthWithoutProxy: input.allowHostedAuthWithoutProxy } : {}),
    });
    if (!launched.ok) return failure('manual', launched.outcome, policy, true, launched.detail);
    const browser = launched.browser;
    const pin = launched.pin;
    if (!pin) {
      await browser.close().catch(() => {});
      return failure('manual', 'target_rejected', policy, true, 'Sign-in could not pin the target. Nothing was typed.');
    }
    let context: BrowserContext | undefined;
    const fence: FenceState = emptyFenceState();
    try {
      context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: 'block',
        ...(launched.proxy ? { proxy: launched.proxy } : {}),
      });
      await blockUnroutableEgress(context);
      await installLoginFence(context, policy, fence, pin);
      const page = await context.newPage();
      const timeout = input.timeoutMs ?? 20_000;
      try {
        await page.goto(input.targetUrl, { waitUntil: 'domcontentloaded', timeout });
      } catch (err) {
        if (fence.credentialLeak) return failure('manual', 'credential_leak', policy, false, undefined, 'customer-local', fence);
        if (navigationRejected(err, fence, await onPolicy(page, policy))) return failure('manual', 'origin_rejected', policy, false, undefined, 'customer-local', fence);
        throw redactError(err, []);
      }
      if (fence.credentialLeak) return failure('manual', 'credential_leak', policy, false, undefined, 'customer-local', fence);
      if (fence.originRejected) return failure('manual', 'origin_rejected', policy, false, undefined, 'customer-local', fence);
      await input.settle!(page);
      await page.waitForLoadState('domcontentloaded', { timeout }).catch(() => {});
      if (fence.credentialLeak) return failure('manual', 'credential_leak', policy, false, undefined, 'customer-local', fence);
      if (fence.originRejected) return failure('manual', 'origin_rejected', policy, false, undefined, 'customer-local', fence);
      const after = await classifyPage(page, policy, 'after');
      if (after === 'off') return failure('manual', 'origin_rejected', policy, false);
      if (after === 'mfa' || after === 'login') {
        return failure('manual', 'mfa_required', policy, false, 'Our test couldn\'t complete the run because the headed login is still on a password or second-factor screen. The session was not saved. No one-time-code seed was stored. This is not a verified run.');
      }
      const state = await snapshot(context);
      const material = acceptSessionMaterial(state);
      if (!material.ok) {
        return failure('manual', 'mfa_required', policy, false, `Our test couldn't complete the run. ${material.detail} This is not a verified run.`);
      }
      if (!(await loginProved(page, policy, input.postLoginUrl, input.postLoginSelector))) {
        return failure('manual', 'credentials_rejected', policy, false, 'Our test couldn\'t complete the run because the target did not show the configured post-login URL or selector. The session was not kept. This is not a verified run.');
      }
      const boundPolicy = withCanonicalOrigin(policy, page.url());
      const bound = assertSessionBound(state, boundPolicy);
      if (!bound.ok) return failure('manual', 'origin_rejected', policy, false, `Our test couldn't complete the run. ${bound.detail} This is not a verified run.`);
      rememberSecrets(state, secretValues(state));
      return success('manual', boundPolicy, state, 'customer-local', false, undefined, fence, undefined, safePath(page));
    } finally {
      await context?.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  });
}

/** Accept a session the host already holds. Does not write a file and does not mean hosted sign-in is live. */
export async function establishWithRuntimeProvider(
  provider: RuntimeAuthProvider,
  targetUrl: string,
  idpOrigins: string[] = [],
): Promise<AuthResult> {
  const policyResult = policyFrom(targetUrl, idpOrigins);
  if (!policyResult.ok) {
    return failure('session', 'target_rejected', { targetOrigin: 'https://invalid.invalid', idpOrigins: [] }, true, policyResult.detail, 'in-memory');
  }
  const opened = await provider.open(policyResult.policy);
  if (!opened.ok) {
    return failure('session', opened.outcome, policyResult.policy, opened.outcome === 'not_authorized', undefined, 'in-memory');
  }
  const bound = assertSessionBound(opened.storageState, policyResult.policy);
  if (!bound.ok) {
    return failure('session', 'origin_rejected', policyResult.policy, false, `Our test couldn't complete the run. ${bound.detail} This is not a verified run.`, 'in-memory');
  }
  return success('session', policyResult.policy, opened.storageState, 'in-memory', true);
}

function ledgerInput(ledger?: FenceState) {
  if (!ledger || (ledger.thirdPartyRequestCount === 0 && ledger.thirdPartyDeniedCount === 0)) return {};
  return {
    ...(ledger.thirdPartyOrigins.length ? { thirdPartyOrigins: [...ledger.thirdPartyOrigins] } : {}),
    thirdPartyRequestCount: ledger.thirdPartyRequestCount,
    thirdPartyDeniedCount: ledger.thirdPartyDeniedCount,
  };
}

function success(
  mode: AuthPublicMetadata['mode'],
  policy: AuthOriginPolicy,
  storageState: AuthStorageState,
  custody: AuthPublicMetadata['custody'],
  sessionReused = false,
  expiresAt?: string,
  ledger?: FenceState,
  trail?: { loginPathSource: AuthLoginPathSource; loginPath: string },
  landedPath?: string,
): AuthSuccess {
  const safeTrail = trail ? sanitizeTrail(trail) : undefined;
  const metadata = publicMetadata({
    mode,
    outcome: 'authenticated',
    policy,
    custody,
    sessionReused,
    ...(expiresAt ? { expiresAt } : {}),
    ...ledgerInput(ledger),
    ...(safeTrail ?? {}),
  });
  assertPublicSafe(metadata, secretValues(storageState));
  const path = (landedPath || '').split('?')[0]?.split('#')[0] || '';
  const pathLeaked = path && activeNeedles().some(secret => secret.trim().length >= 4 && path.toLowerCase().includes(secret.trim().toLowerCase()));
  return {
    ok: true,
    setup: false,
    metadata,
    storageState,
    authOrigin: policy,
    ...(path.startsWith('/') && !pathLeaked ? { landedPath: path } : {}),
    toJSON: () => ({ ok: true as const, setup: false as const, metadata, storageState: { redacted: true as const } }),
  };
}

function failure(
  mode: AuthPublicMetadata['mode'],
  outcome: Exclude<AuthPublicMetadata['outcome'], 'authenticated'>,
  policy: { targetOrigin: string; idpOrigins: string[] },
  setup: boolean,
  detail?: string,
  custody: AuthPublicMetadata['custody'] = 'customer-local',
  ledger?: FenceState,
  reject?: { rejectReason: AuthRejectReason; rejectContext: AuthRejectContext },
  trail?: { loginPathSource: AuthLoginPathSource; loginPath: string },
): AuthFailure {
  const safeTrail = trail ? sanitizeTrail(trail) : undefined;
  const safeReject = reject
    ? { rejectReason: reject.rejectReason, rejectContext: scrubRejectContext({ ...reject.rejectContext, ...(safeTrail ?? {}) }) }
    : undefined;
  if (safeReject) console.debug(formatRejectDebug(safeReject.rejectReason, safeReject.rejectContext));
  return { ok: false, setup, metadata: publicMetadata({ mode, outcome, policy, custody, detail, ...ledgerInput(ledger), ...(safeTrail ?? {}), ...safeReject }) };
}

function sanitizeTrail(trail: { loginPathSource: AuthLoginPathSource; loginPath: string }): {
  loginPathSource: AuthLoginPathSource;
  loginPath?: string;
} {
  const raw = (trail.loginPath || '').split('?')[0]?.split('#')[0] || '';
  const lower = raw.toLowerCase();
  const leaked = activeNeedles().some(secret => secret.trim().length >= 4 && lower.includes(secret.trim().toLowerCase()));
  return {
    loginPathSource: trail.loginPathSource,
    ...(!leaked && raw ? { loginPath: raw } : {}),
  };
}

/** Debug line. Only tag, type, name, id, path, login path source, and session signals. No typed values. */
export function formatRejectDebug(reason: AuthRejectReason, context: AuthRejectContext): string {
  const safe = scrubRejectContext(context);
  return `[monkeytester] auth reject ${reason} ${JSON.stringify(safe)}`;
}

function scrubRejectContext(context: AuthRejectContext): AuthRejectContext {
  const clean = (value: string) => {
    const lower = value.toLowerCase();
    if (activeNeedles().some(secret => secret.trim().length >= 4 && lower.includes(secret.trim().toLowerCase()))) return '';
    return value;
  };
  const path = (context.path || '').split('?')[0]?.split('#')[0] || '';
  const loginPath = clean((context.loginPath || '').split('?')[0]?.split('#')[0] || '');
  const source = context.loginPathSource;
  const loginPathSource = source === 'loginUrl' || source === 'root' || source === 'followed-link' ? source : undefined;
  return {
    ...(context.field ? {
      field: {
        tag: clean(context.field.tag),
        type: clean(context.field.type),
        name: clean(context.field.name),
        id: clean(context.field.id),
      },
    } : {}),
    ...(path ? { path } : {}),
    ...(loginPathSource ? { loginPathSource } : {}),
    ...(loginPath ? { loginPath } : {}),
    ...(context.sessionSignals ? { sessionSignals: [...context.sessionSignals] } : {}),
    ...(typeof context.httpStatus === 'number' ? { httpStatus: context.httpStatus } : {}),
  };
}

function frameOnPolicy(frame: { url(): string }, policy: AuthOriginPolicy): boolean {
  try { return sameSiteUrl(new URL(frame.url()), policy); }
  catch { return false; }
}

const SEARCH_NAMES = new Set(['q', 's', 'search', 'query']);
const MIN_USERNAME_SCORE = 40;
const SCORE_GAP = 15;

interface LoginCandidate {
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
  inSearch: boolean;
  inChrome: boolean;
  formIndex: number;
  container: string;
  visible: boolean;
  enabled: boolean;
  top: number;
}

async function loginCandidates(frame: Frame): Promise<LoginCandidate[]> {
  return frame.locator(LOGIN_CONTROL_SELECTOR).evaluateAll(elements => elements.map((el, index) => {
    const input = el as HTMLInputElement;
    const form = input.form ?? el.closest('form');
    const action = form?.getAttribute('action') || '';
    const formRole = form?.getAttribute('role') || '';
    const formIndex = form ? Array.from(document.forms).indexOf(form as HTMLFormElement) : -1;
    let container = formIndex >= 0 ? `form:${formIndex}` : '';
    if (!container) {
      let node = el.parentElement;
      let depth = 0;
      while (node && node !== document.body && depth < 6) {
        if (node.querySelector('input[type="password"], [role="textbox"]')) {
          container = node.id ? `id:${node.id}` : `tag:${node.tagName.toLowerCase()}:${depth}`;
          break;
        }
        node = node.parentElement;
        depth += 1;
      }
    }
    const labelEl = input.labels && input.labels.length ? input.labels[0] : el.closest('label');
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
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
      inSearch: formRole === 'search' || Boolean(el.closest('[role="search"]')) || /(?:^|\/)search(?:\/|$|\?)/i.test(action),
      inChrome: Boolean(el.closest('header, nav')),
      formIndex,
      container,
      visible: !hidden,
      enabled: !input.disabled && !input.readOnly && el.getAttribute('aria-disabled') !== 'true',
      top: box.top,
    };
  }));
}

function searchControl(field: LoginCandidate): boolean {
  if (field.type === 'search' || field.role === 'search' || field.inSearch) return true;
  const name = field.name.toLowerCase();
  const id = field.id.toLowerCase();
  return SEARCH_NAMES.has(name) || SEARCH_NAMES.has(id);
}

function sameContainer(field: LoginCandidate, password: LoginCandidate): boolean {
  if (field.formIndex >= 0 && field.formIndex === password.formIndex) return true;
  return Boolean(field.container) && field.container === password.container;
}

function usernameScore(field: LoginCandidate, password: LoginCandidate, submit?: LoginCandidate): number {
  const usernameLike = field.tag === 'input' || field.role === 'textbox';
  if (!field.visible || !usernameLike || searchControl(field)) return -1;
  if (field.inChrome && !sameContainer(field, password)) return -1;
  if (isPasswordControl({ ...field, text: field.ariaLabel || field.label || field.placeholder })) return -1;
  if (['hidden', 'password', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'range', 'color'].includes(field.type)) return -1;
  if (!sameContainer(field, password)) return -1;
  let score = 0;
  if (field.type === 'email') score += 50;
  if (field.autocomplete === 'username' || field.autocomplete === 'email') score += 40;
  const hints = `${field.name} ${field.id} ${field.ariaLabel} ${field.label} ${field.placeholder}`;
  if (/email/i.test(hints)) score += 30;
  else if (/user|login/i.test(hints)) score += 25;
  else if (/phone|tel/i.test(hints) || field.type === 'tel') score += 20;
  if (field.role === 'textbox' && /email|user|login/i.test(hints)) score += 15;
  if (field.formIndex >= 0 && field.formIndex === password.formIndex) score += 20;
  if (Math.abs(field.top - password.top) < 240) score += 10;
  if (submit && Math.abs(field.top - submit.top) < 280) score += 6;
  return score;
}

function descriptor(field: LoginCandidate): AuthFieldDescriptor {
  return { tag: field.tag, type: field.type, name: field.name, id: field.id };
}

async function valueStuck(locator: ReturnType<Frame['locator']>, expected: string, password: boolean): Promise<boolean> {
  return locator.evaluate((el, args) => {
    const input = el as HTMLInputElement;
    if (input.disabled || input.readOnly) return false;
    if (input.value !== args.expected) return false;
    return !args.password || input.value.length === args.expected.length;
  }, { expected, password }).catch(() => false);
}

async function fillLogin(
  page: Page,
  policy: AuthOriginPolicy,
  username: string,
  password: string,
  timeout: number,
  usernameFilled = false,
): Promise<{ ok: true; field: AuthFieldDescriptor } | { ok: false; reason: AuthRejectReason; field?: AuthFieldDescriptor }> {
  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const fields = await loginCandidates(frame);
    const passwordFields = fields.filter(field => field.visible && field.enabled && isPasswordControl({
      ...field,
      text: field.ariaLabel || field.label || field.placeholder,
    }));
    const passwordInputs = passwordFields.filter(field => field.tag === 'input' && field.type === 'password');
    const passwords = passwordInputs.length ? passwordInputs : passwordFields;
    if (!passwords.length) continue;
    if (passwords.length > 1) return { ok: false, reason: 'password_field_not_found', field: descriptor(passwords[0]!) };
    const pass = passwords[0]!;
    const submits = fields.filter(field =>
      sameContainer(field, pass)
      && field.visible
      && field.enabled
      && (
        (field.tag === 'button' && (field.type === 'submit' || field.type === ''))
        || (field.tag === 'input' && field.type === 'submit')
        || (field.role === 'button' && field.tag !== 'input')
      ));
    const submit = submits.sort((a, b) => Math.abs(a.top - pass.top) - Math.abs(b.top - pass.top))[0];
    const rankedAll = fields
      .map(field => ({ field, score: usernameScore(field, pass, submit) }))
      .filter(item => item.score >= MIN_USERNAME_SCORE)
      .sort((a, b) => b.score - a.score);
    const rankedInputs = rankedAll.filter(item => item.field.tag === 'input');
    const ranked = rankedInputs.length ? rankedInputs : rankedAll;
    const skipUsername = usernameFilled && (!ranked.length || await usernameAlreadyPresent(page, policy, username));
    if (!skipUsername) {
      if (!ranked.length) return { ok: false, reason: 'username_field_not_found', field: descriptor(pass) };
      if (ranked.length > 1 && ranked[0]!.score - ranked[1]!.score < SCORE_GAP) {
        return { ok: false, reason: 'username_field_not_found', field: descriptor(ranked[0]!.field) };
      }
    }
    if (!submit) return { ok: false, reason: 'submit_not_found', field: descriptor(skipUsername ? pass : ranked[0]!.field) };
    const chosen = skipUsername ? pass : ranked[0]!.field;
    if (!chosen.enabled || !pass.enabled || !submit.enabled) {
      return { ok: false, reason: 'field_not_interactable', field: descriptor(chosen) };
    }
    const controls = frame.locator(LOGIN_CONTROL_SELECTOR);
    try {
      if (!skipUsername && !(await fillLoginControl(frame, chosen.index, username, timeout))) {
        return { ok: false, reason: 'field_not_interactable', field: descriptor(chosen) };
      }
      if (!(await fillLoginControl(frame, pass.index, password, timeout))) {
        return { ok: false, reason: 'field_not_interactable', field: descriptor(chosen) };
      }
    } catch {
      return { ok: false, reason: 'field_not_interactable', field: descriptor(chosen) };
    }
    const usernameStuck = skipUsername
      || await loginControlHasValue(frame, chosen.index, username)
      || await valueStuck(controls.nth(chosen.index), username, false);
    const passwordStuck = await loginControlHasValue(frame, pass.index, password)
      || await valueStuck(controls.nth(pass.index), password, true);
    if (!usernameStuck || !passwordStuck) {
      return { ok: false, reason: 'field_not_interactable', field: descriptor(chosen) };
    }
    const startUrl = page.url();
    const budget = Math.min(timeout, 5_000);
    await controls.nth(submit.index).click({ timeout });
    const started = Date.now();
    let networkIdle = false;
    const idleDone = page.waitForLoadState('networkidle', { timeout: budget }).then(() => { networkIdle = true; }).catch(() => {});
    while (Date.now() - started < budget) {
      const moved = page.url() !== startUrl;
      const passwordGone = !(await passwordFieldVisible(page));
      if (moved && passwordGone) break;
      if (moved && networkIdle) break;
      if (!moved && passwordGone && networkIdle) break;
      if (networkIdle && Date.now() - started > 800) break;
      await page.waitForTimeout(100);
    }
    await idleDone;
    await page.waitForLoadState('domcontentloaded', { timeout }).catch(() => {});
    return { ok: true, field: descriptor(chosen) };
  }
  return { ok: false, reason: 'password_field_not_found' };
}

async function formPostsToPolicy(page: Page, policy: AuthOriginPolicy): Promise<boolean> {
  for (const frame of page.frames()) {
    if (!frameOnPolicy(frame, policy)) continue;
    const form = frame.locator('form').filter({ has: frame.locator('input[type="password"], input[type="email"], input[autocomplete="username"], input[autocomplete="email"]') }).first();
    if (!(await form.count())) continue;
    const action = await form.getAttribute('action');
    if (!action || action === '#') return true;
    try { return sameSiteUrl(new URL(action, frame.url()), policy); }
    catch { return false; }
  }
  return true;
}

const LOGIN_LABEL = /^(?:log[\s-]*in|sign[\s-]*in|login|signin|account)$/i;
const LOGIN_WORD = /\b(?:log[\s-]*in|sign[\s-]*in|login|signin|account)\b/i;

function labelHit(value: string): 'exact' | 'word' | 'none' {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return 'none';
  if (LOGIN_LABEL.test(text)) return 'exact';
  if (LOGIN_WORD.test(text)) return 'word';
  return 'none';
}

function pathRank(pathname: string): number {
  const path = pathname.replace(/\/+$/, '').toLowerCase() || '/';
  if (path === '/login' || path === '/signin' || path === '/account/login') return 100;
  if (path === '/sign-in' || path === '/log-in' || path === '/account/signin' || path === '/account/sign-in') return 80;
  if (/(?:^|\/)(?:login|signin|sign-in|log-in)(?:\/|$)/.test(path)) return 60;
  if (/(?:^|\/)account(?:\/|$)/.test(path)) return 15;
  return 0;
}

function loginLinkScore(pathname: string, text: string, aria: string): number {
  const textHit = labelHit(text);
  const ariaHit = labelHit(aria);
  const rank = pathRank(pathname);
  if (textHit === 'none' && ariaHit === 'none' && rank === 0) return -1;
  let score = rank;
  if (textHit === 'exact' || ariaHit === 'exact') score += 40;
  else if (textHit === 'word' || ariaHit === 'word') score += 20;
  if (/^(?:log[\s-]*in|sign[\s-]*in|login|signin)$/i.test(text.replace(/\s+/g, ' ').trim())
    || /^(?:log[\s-]*in|sign[\s-]*in|login|signin)$/i.test(aria.replace(/\s+/g, ' ').trim())) {
    score += 10;
  }
  return score;
}

/** One same-origin anchor or role=link. Never an off-origin href. Buttons are handled separately. */
async function findLoginLink(page: Page, policy: AuthOriginPolicy): Promise<string | undefined> {
  let best: { url: string; score: number; index: number } | undefined;
  let index = 0;
  for (const frame of page.frames()) {
    let frameUrl: URL;
    try { frameUrl = new URL(frame.url()); }
    catch { continue; }
    if (!sameSiteUrl(frameUrl, policy)) continue;
    const links = await frame.locator('a[href], [role="link"][href]').evaluateAll(elements => elements.map(el => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const hidden = style.display === 'none' || style.visibility === 'hidden' || box.width <= 0 || box.height <= 0;
      return {
        href: el.getAttribute('href') || '',
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160),
        aria: (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 160),
        visible: !hidden,
      };
    })).catch(() => [] as Array<{ href: string; text: string; aria: string; visible: boolean }>);
    for (const link of links) {
      const order = index;
      index += 1;
      if (!link.visible || !link.href || link.href.trim().startsWith('#')) continue;
      let url: URL;
      try { url = new URL(link.href, frameUrl); }
      catch { continue; }
      url.hash = '';
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
      if (!sameSiteUrl(url, policy)) continue;
      const score = loginLinkScore(url.pathname, link.text, link.aria);
      if (score < 0) continue;
      if (!best || score > best.score || (score === best.score && order < best.index)) {
        best = { url: url.href, score, index: order };
      }
    }
  }
  return best?.url;
}

async function classifyPage(page: Page, policy: AuthOriginPolicy, phase: 'before' | 'after'): Promise<'off' | 'mfa' | 'sso' | 'login' | 'in'> {
  if (!(await onPolicy(page, policy))) return 'off';
  await activateFlutterSemantics(page);
  let otp = 0;
  let passwords = 0;
  let text = '';
  for (const frame of page.frames()) {
    let frameUrl: URL;
    try { frameUrl = new URL(frame.url()); }
    catch { continue; }
    if (!sameSiteUrl(frameUrl, policy)) continue;
    otp += await frame.locator('input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="totp" i], input[name*="mfa" i]').count();
    const fields = frame.locator('input[type="password"], [role="textbox"]');
    const count = await fields.count();
    for (let i = 0; i < count; i++) {
      const field = fields.nth(i);
      if (!(await controlShown(field))) continue;
      const passwordLike = await field.evaluate(el => {
        const type = (el.getAttribute('type') || '').toLowerCase();
        if (el.tagName === 'INPUT' && type === 'password') return true;
        const hint = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''} ${el.textContent || ''}`;
        return el.getAttribute('role') === 'textbox' && /password|passwd/i.test(hint);
      }).catch(() => false);
      if (passwordLike) passwords += 1;
    }
    text += `\n${await frame.locator('body').innerText().catch(() => '')}`;
  }
  if (otp > 0 || /\b(verification code|authenticator app|two-factor|2-step verification|one-time code|enter the code)\b/i.test(text)) return 'mfa';
  if (passwords > 0) return 'login';
  if (phase === 'before' && /\b(continue with|sign in with|log in with|single sign-on|\bsso\b)\b/i.test(text)) return 'sso';
  return 'in';
}

async function onPolicy(page: Page, policy: AuthOriginPolicy): Promise<boolean> {
  try { return sameSiteUrl(new URL(page.url()), policy); }
  catch { return false; }
}

function safePath(page: Page): string {
  try { return new URL(page.url()).pathname || '/'; }
  catch { return ''; }
}

async function rejectContext(
  page: Page,
  field?: AuthFieldDescriptor,
  sessionSignalsFound?: AuthRejectContext['sessionSignals'],
  httpStatus?: number,
): Promise<AuthRejectContext> {
  return {
    ...(field ? { field } : {}),
    path: safePath(page),
    ...(sessionSignalsFound ? { sessionSignals: sessionSignalsFound } : {}),
    ...(httpStatus ? { httpStatus } : {}),
  };
}

function sessionSignals(state: AuthStorageState): NonNullable<AuthRejectContext['sessionSignals']> {
  const signals: NonNullable<AuthRejectContext['sessionSignals']> = [];
  if (state.cookies.some(cookie => cookie.value && !/csrf|xsrf/i.test(cookie.name))) signals.push('cookie');
  if (state.origins.some(origin => origin.localStorage.some(item => item.value && !/csrf|xsrf/i.test(item.name)))) signals.push('localStorage');
  if (state.origins.some(origin => (origin.sessionStorage || []).some(item => item.value && !/csrf|xsrf/i.test(item.name)))) signals.push('sessionStorage');
  return signals;
}

async function loginErrorText(page: Page): Promise<boolean> {
  const blocks = await page.locator('[role="alert"], form:has(input[type="password"])').allInnerTexts().catch(() => []);
  return blocks.some(text => /\b(invalid credentials|wrong (?:email|password|username)|incorrect password|login failed|sign-in failed|could not sign in)\b/i.test(text));
}

async function snapshot(context: BrowserContext): Promise<AuthStorageState> {
  const raw = await context.storageState();
  const sessionByOrigin = new Map<string, Array<{ name: string; value: string }>>();
  for (const page of context.pages()) {
    const read = await page.evaluate(() => {
      const items: Array<{ name: string; value: string }> = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const name = sessionStorage.key(i) || '';
        if (!name) continue;
        items.push({ name, value: sessionStorage.getItem(name) || '' });
      }
      return { origin: location.origin, items };
    }).catch(() => undefined);
    if (read && read.items.length) sessionByOrigin.set(read.origin, read.items);
  }
  const origins = raw.origins.map(origin => ({
    origin: origin.origin,
    localStorage: origin.localStorage.map(item => ({ name: item.name, value: item.value })),
    ...(sessionByOrigin.has(origin.origin) ? { sessionStorage: sessionByOrigin.get(origin.origin) } : {}),
  }));
  for (const [origin, sessionStorage] of sessionByOrigin) {
    if (!origins.some(entry => entry.origin === origin)) {
      origins.push({ origin, localStorage: [], sessionStorage });
    }
  }
  return {
    cookies: raw.cookies.map(cookie => ({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path,
      expires: cookie.expires,
      httpOnly: cookie.httpOnly,
      secure: cookie.secure,
      sameSite: cookie.sameSite === 'Strict' || cookie.sameSite === 'None' ? cookie.sameSite : 'Lax',
    })),
    origins,
  };
}

function secretValues(state: AuthStorageState): string[] {
  return [
    ...state.cookies.map(cookie => cookie.value),
    ...state.origins.flatMap(origin => origin.localStorage.map(item => item.value)),
    ...state.origins.flatMap(origin => (origin.sessionStorage || []).map(item => item.value)),
  ].filter(value => value.length >= 8);
}

function navigationRejected(err: unknown, fence: { originRejected: boolean }, onOrigin: boolean): boolean {
  if (fence.originRejected || !onOrigin) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_BLOCKED/.test(message);
}

async function withLoginCaptureOff<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { DEBUG: process.env.DEBUG, PWDEBUG: process.env.PWDEBUG };
  delete process.env.DEBUG;
  delete process.env.PWDEBUG;
  try { return await fn(); }
  finally {
    if (saved.DEBUG === undefined) delete process.env.DEBUG;
    else process.env.DEBUG = saved.DEBUG;
    if (saved.PWDEBUG === undefined) delete process.env.PWDEBUG;
    else process.env.PWDEBUG = saved.PWDEBUG;
  }
}
