/**
 * MCP `run_test` auth wiring.
 *
 * Secrets are read only from environment variable NAMES or from
 * `.monkeytest/auth/session.json`. Raw passwords and account names are
 * refused and never logged.
 */

import { resolve } from 'node:path';
import { McpToolError } from './errors.js';
import { assertEnvName } from '../auth/provider.js';
import { defaultSessionPath } from '../auth/sessionFile.js';
import { resolveAuthInvocation, type AuthResolution } from '../auth/resolve.js';
import type { AuthBindInput } from '../auth/bind.js';

const SECRET_ARG = /^(?:password|passwd|username|user|email|secret|token|api[_-]?key)$/i;

export interface McpAuthArgs {
  useSession?: boolean;
  usernameEnv?: string;
  passwordEnv?: string;
  loginUrl?: string;
  postLoginUrl?: string;
  postLoginSelector?: string;
}

export function assertMcpAuthArgs(raw: Record<string, unknown> | McpAuthArgs): void {
  for (const key of Object.keys(raw || {})) {
    if (SECRET_ARG.test(key)) {
      throw new McpToolError(
        'bad_args',
        'Do not pass a password or account name in MCP arguments. Use usernameEnv / passwordEnv (environment variable names) or useSession.',
      );
    }
  }
  const args = raw as McpAuthArgs;
  if (args.usernameEnv) {
    const err = assertEnvName(args.usernameEnv);
    if (err) throw new McpToolError('bad_args', err);
  }
  if (args.passwordEnv) {
    const err = assertEnvName(args.passwordEnv);
    if (err) throw new McpToolError('bad_args', err);
  }
  if ((args.usernameEnv && !args.passwordEnv) || (!args.usernameEnv && args.passwordEnv)) {
    throw new McpToolError('bad_args', 'Form login needs both usernameEnv and passwordEnv.');
  }
}

export async function resolveMcpAuth(input: {
  url: string;
  projectDir: string;
  args: McpAuthArgs;
  env?: NodeJS.ProcessEnv;
}): Promise<AuthResolution> {
  assertMcpAuthArgs(input.args);
  const wants = Boolean(input.args.useSession || input.args.usernameEnv || input.args.passwordEnv);
  if (!wants) return { kind: 'anonymous' };
  const monkeyDir = resolve(input.projectDir, '.monkeytest');
  return resolveAuthInvocation({
    targetUrl: input.url,
    usernameEnv: input.args.usernameEnv,
    passwordEnv: input.args.passwordEnv,
    useSession: Boolean(input.args.useSession),
    saveSession: false,
    sessionPath: input.args.useSession ? defaultSessionPath(monkeyDir) : undefined,
    manual: false,
    priorAuthenticated: false,
    env: input.env ?? process.env,
    headless: true,
    ...(input.args.loginUrl ? { loginUrl: input.args.loginUrl } : {}),
    ...(input.args.postLoginUrl ? { postLoginUrl: input.args.postLoginUrl } : {}),
    ...(input.args.postLoginSelector ? { postLoginSelector: input.args.postLoginSelector } : {}),
  });
}

export function authBindFromResolution(
  url: string,
  resolution: Extract<AuthResolution, { kind: 'ready' }>,
  args: McpAuthArgs,
): AuthBindInput {
  return {
    targetOrigin: resolution.result.authOrigin.targetOrigin || url,
    idpOrigins: resolution.result.authOrigin.idpOrigins,
    ...(resolution.result.authOrigin.canonicalOrigin
      ? { canonicalOrigin: resolution.result.authOrigin.canonicalOrigin }
      : {}),
    storageState: resolution.result.storageState,
    ...(resolution.result.metadata.expiresAt ? { expiresAt: resolution.result.metadata.expiresAt } : {}),
    ...(args.postLoginUrl ? { postLoginUrl: args.postLoginUrl } : {}),
    ...(args.postLoginSelector ? { postLoginSelector: args.postLoginSelector } : {}),
  };
}
