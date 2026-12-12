/**
 * Failed sign-in becomes `could_not_test` with an auth reason.
 * That is not a verified run and it does not say the site has no bugs.
 */

import type { AuthLoginPathSource, AuthOutcome, AuthPublicMetadata, AuthRejectContext, AuthRejectReason, AuthStatus } from './contract.js';
import type { OutcomeReason, RunOutcome, RunResult } from '../types.js';

const DETAILS: Record<Exclude<AuthOutcome, 'authenticated'>, { reason: OutcomeReason; detail: string }> = {
  mfa_required: {
    reason: 'auth_mfa_required',
    detail: 'Our test couldn\'t complete the run because the site asked for a second factor or SSO. Form login stopped. Use a fresh manual login in a headed browser. No one-time-code seed was stored. This is not a verified run.',
  },
  expired: {
    reason: 'auth_expired',
    detail: 'Our test couldn\'t complete the run because the saved sign-in expired. It was not loaded. This is not a verified run and it does not mean the site has no bugs. Sign in again.',
  },
  origin_rejected: {
    reason: 'auth_origin_rejected',
    detail: 'Our test couldn\'t complete the run because sign-in left the authorized origin or the session is bound to a different origin. Credentials were not sent to that other origin. This is not a verified run.',
  },
  credentials_rejected: {
    reason: 'auth_rejected',
    detail: 'Our test couldn\'t complete the run because the sign-in form did not accept the supplied credentials. The password was not saved. This is not a verified run.',
  },
  fields_not_found: {
    reason: 'auth_fields_not_found',
    detail: 'Our test couldn\'t complete the run because the sign-in fields could not be identified or filled, so that scenario was skipped. Nothing was submitted. This is not a rejected login and not a verified run.',
  },
  not_authorized: {
    reason: 'auth_not_authorized',
    detail: 'Our test couldn\'t complete the run because this attempt was not authorized to reuse a sign-in. Pass --use-session or a new --password-env / --password-stdin. This is not a verified run.',
  },
  target_rejected: {
    reason: 'auth_target_rejected',
    detail: 'Our test couldn\'t complete the run because the target is not an authorized https origin. Nothing was submitted. This is not a verified run.',
  },
  storage_unsafe: {
    reason: 'auth_storage_unsafe',
    detail: 'Our test couldn\'t complete the run because the sign-in response put the password into browser storage. That session was discarded and was not saved. This is not a verified run.',
  },
  egress_proxy_required: {
    reason: 'auth_egress_proxy_required',
    detail: 'Our test couldn\'t complete the run because hosted sign-in has no egress proxy. Nothing was opened. Set egressProxy or MTAI_EGRESS_PROXY. This is not a verified run.',
  },
  credential_leak: {
    reason: 'auth_credential_leak',
    detail: 'Our test couldn\'t complete the run because a request to another origin included a credential. That request was blocked. This is not a verified run.',
  },
};

export function authStatus(outcome: AuthOutcome): AuthStatus {
  switch (outcome) {
    case 'authenticated': return 'authenticated';
    case 'origin_rejected':
    case 'target_rejected': return 'unsafe_origin';
    case 'mfa_required': return 'mfa_required';
    case 'expired': return 'expired';
    case 'not_authorized': return 'auth_required';
    case 'credentials_rejected': return 'credentials_rejected';
    case 'fields_not_found': return 'fields_not_found';
    case 'storage_unsafe': return 'storage_unsafe';
    case 'egress_proxy_required': return 'egress_proxy_required';
    case 'credential_leak': return 'credential_leak';
  }
}

export function outcomeFromAuth(auth: AuthPublicMetadata | undefined): {
  outcome: RunOutcome;
  outcome_reason: OutcomeReason;
  outcome_detail: string;
} | undefined {
  if (!auth || auth.outcome === 'authenticated') return undefined;
  const mapped = DETAILS[auth.outcome];
  return {
    outcome: 'could_not_test',
    outcome_reason: mapped.reason,
    outcome_detail: auth.detail || mapped.detail,
  };
}

export function authBlockedRun(startUrl: string, auth: AuthPublicMetadata): RunResult {
  const startedAt = new Date().toISOString();
  const derived = outcomeFromAuth(auth);
  return {
    startUrl,
    startedAt,
    finishedAt: startedAt,
    flows: [],
    bugs: [],
    auth,
    ...(derived ?? {}),
    stats: {
      flowsTotal: 0, flowsPassed: 0, flowsFailed: 0, flowsBlocked: 0, flowsInconclusive: 0,
      stepsTotal: 0, stepsPassed: 0, stepsFailed: 0,
      bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
    },
  };
}

export function publicMetadata(input: {
  mode: AuthPublicMetadata['mode'];
  outcome: AuthOutcome;
  policy: { targetOrigin: string; idpOrigins: string[] };
  custody?: AuthPublicMetadata['custody'];
  sessionReused?: boolean;
  expiresAt?: string;
  detail?: string;
  thirdPartyOrigins?: string[];
  thirdPartyRequestCount?: number;
  thirdPartyDeniedCount?: number;
  rejectReason?: AuthRejectReason;
  rejectContext?: AuthRejectContext;
  loginPathSource?: AuthLoginPathSource;
  loginPath?: string;
}): AuthPublicMetadata {
  const fallback = input.outcome === 'authenticated'
    ? 'Signed in for this process only. The session was not uploaded. Reports can contain private application data and are not scrubbed of that data. Screenshots and video are off. The hosted product does not hold this session.'
    : DETAILS[input.outcome].detail;
  return {
    schema: 1,
    mode: input.mode,
    outcome: input.outcome,
    status: authStatus(input.outcome),
    targetOrigin: input.policy.targetOrigin,
    idpOrigins: [...input.policy.idpOrigins],
    sessionReused: Boolean(input.sessionReused),
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    loginCapture: 'disabled',
    runCapture: 'disabled',
    sessionEstablished: input.outcome === 'authenticated',
    visibility: 'private',
    privateDataScrubbed: false,
    custody: input.custody ?? 'customer-local',
    hostedProduct: false,
    interaction: 'read-mostly',
    detail: input.detail || fallback,
    ...(input.thirdPartyOrigins && input.thirdPartyOrigins.length > 0 ? { thirdPartyOrigins: input.thirdPartyOrigins } : {}),
    ...(input.thirdPartyRequestCount ? { thirdPartyRequestCount: input.thirdPartyRequestCount } : {}),
    ...(input.thirdPartyDeniedCount ? { thirdPartyDeniedCount: input.thirdPartyDeniedCount } : {}),
    ...(input.loginPathSource ? { loginPathSource: input.loginPathSource } : {}),
    ...(input.loginPath ? { loginPath: input.loginPath } : {}),
    ...(input.rejectReason ? { rejectReason: input.rejectReason } : {}),
    ...(input.rejectContext ? { rejectContext: input.rejectContext } : {}),
  };
}

export function authProcessExit(outcome: AuthOutcome, setup: boolean): number {
  if (outcome === 'authenticated') return 0;
  return setup ? 2 : 1;
}

export function decideRerunAuth(
  priorAuthenticated: boolean,
  request: { useSession: boolean; freshSecret: boolean; manual: boolean },
): 'anonymous' | 'proceed' | 'not_authorized' {
  if (!priorAuthenticated && !request.useSession && !request.freshSecret && !request.manual) return 'anonymous';
  if (priorAuthenticated && !request.useSession && !request.freshSecret && !request.manual) return 'not_authorized';
  return 'proceed';
}
