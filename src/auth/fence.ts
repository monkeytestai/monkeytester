/**
 * One signed-in fence. Page routes cannot skip it: a later route's
 * continue() and fallback() are turned into this handler. During sign-in,
 * credential-free subresources may load from other origins. Top-level
 * navigation, mutating requests, and anything carrying a credential may not.
 * After sign-in, every off-origin request is still aborted. Service workers
 * are blocked by the browser context.
 */

import type { BrowserContext, Page, Route } from 'playwright';
import type { AuthOriginPolicy } from './contract.js';
import type { EgressPin } from './egress.js';
import { connectionAllowed, subresourceAddressAllowed } from './egress.js';
import { loginAuthApiAllowed, originAllowed, sameSiteUrl, sessionScopeAllowed } from './origins.js';
import { activeNeedles, registerSecrets } from './secrets.js';
import { blockSensitiveRequest } from '../runner/sensitive.js';

export interface FenceState {
  originRejected: boolean;
  credentialLeak: boolean;
  thirdPartyOrigins: string[];
  thirdPartyRequestCount: number;
  thirdPartyDeniedCount: number;
}

const SUBRESOURCE_TYPES = new Set(['script', 'stylesheet', 'image', 'font', 'media']);
const MUTATING = new Set(['POST', 'PUT', 'PATCH']);
const MAX_ORIGINS = 32;

export function emptyFenceState(): FenceState {
  return {
    originRejected: false,
    credentialLeak: false,
    thirdPartyOrigins: [],
    thirdPartyRequestCount: 0,
    thirdPartyDeniedCount: 0,
  };
}

async function deny(route: { abort: (errorCode?: 'blockedbyclient') => Promise<void> }): Promise<void> {
  await route.abort('blockedbyclient').catch(() => {});
}

function secretInUrl(url: URL): boolean {
  return /(?:^|[?&#])(?:password|passwd|pwd|otp|totp|access_token|refresh_token|id_token)=/i.test(`${url.search}${url.hash}`);
}

function textHasCredential(text: string): boolean {
  if (!text) return false;
  if (/(?:^|[?&#\s])(?:password|passwd|pwd|otp|totp|access_token|refresh_token|id_token)=/i.test(text)) return true;
  return activeNeedles().some(needle => needle.length >= 4 && text.includes(needle));
}

function requestHasCredential(url: URL, headers: Record<string, string>, body: string | null): boolean {
  if (secretInUrl(url) || textHasCredential(`${url.pathname}${url.search}${url.hash}`)) return true;
  if (body && textHasCredential(body)) return true;
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (key === 'cookie' || key === 'proxy-authorization') continue;
    if (textHasCredential(value) || textHasCredential(name)) return true;
  }
  return false;
}

function uncredentialedHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (key === 'cookie' || key === 'authorization' || key === 'proxy-authorization') continue;
    out[name] = value;
  }
  return out;
}

function isMainFrameDocument(request: { resourceType(): string; frame(): { page(): Page | null } | null }): boolean {
  if (request.resourceType() !== 'document') return false;
  const frame = request.frame();
  const page = frame?.page();
  if (!frame || !page) return true;
  return frame === page.mainFrame();
}

function isAllowedSubresource(type: string, method: string, mainDocument: boolean): boolean {
  if (mainDocument) return false;
  if (MUTATING.has(method)) return false;
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (SUBRESOURCE_TYPES.has(type)) return true;
  if (type === 'xhr' || type === 'fetch') return true;
  if (type === 'document') return true;
  return false;
}

function rememberOrigin(state: FenceState, url: URL): void {
  const origin = url.origin;
  if (!origin || origin === 'null') return;
  if (state.thirdPartyOrigins.includes(origin) || state.thirdPartyOrigins.length >= MAX_ORIGINS) return;
  state.thirdPartyOrigins.push(origin);
}

async function allowRequest(
  url: URL,
  policy: AuthOriginPolicy,
  pin: EgressPin,
  onReject?: () => void,
  sameSite = false,
  loginPhase = false,
): Promise<boolean> {
  const allowed = sessionScopeAllowed(url, policy)
    || (loginPhase && loginAuthApiAllowed(url))
    || (sameSite && sameSiteUrl(url, policy));
  if (!allowed || secretInUrl(url) || !(await connectionAllowed(url, policy, pin, sameSite || loginPhase, loginPhase))) {
    onReject?.();
    return false;
  }
  return true;
}

function rememberSetCookie(headers: Array<{ name: string; value: string }>): void {
  const values: string[] = [];
  for (const header of headers) {
    if (header.name.toLowerCase() !== 'set-cookie') continue;
    const pair = header.value.split(';', 1)[0] ?? '';
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const value = pair.slice(eq + 1).trim();
    if (value) values.push(value);
  }
  registerSecrets(values);
}

async function safeFulfill(
  route: Route,
  policy: AuthOriginPolicy,
  pin: EgressPin,
  onReject?: () => void,
  sameSite = false,
  loginPhase = false,
): Promise<void> {
  let url: URL;
  try { url = new URL(route.request().url()); }
  catch {
    onReject?.();
    await deny(route);
    return;
  }
  if (!(await allowRequest(url, policy, pin, onReject, sameSite, loginPhase))) {
    await deny(route);
    return;
  }
  let response: import('playwright').APIResponse;
  try {
    response = await route.fetch({ maxRedirects: 0 });
  } catch {
    await deny(route);
    return;
  }
  const status = response.status();
  if (status >= 300 && status < 400) {
    const location = response.headers()['location'];
    let next: URL | undefined;
    if (location) {
      try { next = new URL(location, url); } catch { next = undefined; }
    }
    if (!next || !(await allowRequest(next, policy, pin, onReject, true, false))) {
      onReject?.();
      await deny(route);
      return;
    }
  }
  rememberSetCookie(response.headersArray());
  await route.fulfill({ response }).catch(async () => { await deny(route); });
}

async function fulfillSubresource(route: Route, pin: EgressPin, state: FenceState): Promise<void> {
  const current = new URL(route.request().url());
  let response: import('playwright').APIResponse;
  try {
    response = await route.fetch({
      maxRedirects: 0,
      headers: uncredentialedHeaders(route.request().headers()),
    });
  } catch {
    state.thirdPartyDeniedCount += 1;
    await deny(route);
    return;
  }
  const status = response.status();
  if (status >= 300 && status < 400) {
    const location = response.headers()['location'];
    let next: URL | undefined;
    if (location) {
      try { next = new URL(location, current); } catch { next = undefined; }
    }
    if (!next || secretInUrl(next) || textHasCredential(`${next.pathname}${next.search}${next.hash}`) || !(await subresourceAddressAllowed(next, pin))) {
      state.thirdPartyDeniedCount += 1;
      await deny(route);
      return;
    }
  }
  state.thirdPartyRequestCount += 1;
  rememberOrigin(state, current);
  await route.fulfill({ response }).catch(async () => { await deny(route); });
}

async function dispatchAuth(route: Route, policy: AuthOriginPolicy, pin: EgressPin, state: FenceState): Promise<void> {
  const request = route.request();
  let url: URL;
  try { url = new URL(request.url()); }
  catch {
    state.originRejected = true;
    await deny(route);
    return;
  }
  const method = request.method().toUpperCase();
  const headers = request.headers();
  const body = request.postData();
  const credential = requestHasCredential(url, headers, body);
  const onOrigin = originAllowed(url, policy);
  const mainDocument = isMainFrameDocument(request);

  if (onOrigin) {
    if (secretInUrl(url) || !(await connectionAllowed(url, policy, pin))) {
      state.originRejected = true;
      await deny(route);
      return;
    }
    const page = request.frame()?.page();
    if (page && await blockSensitiveRequest(route, page)) return;
    await safeFulfill(route, policy, pin, undefined, false, true);
    return;
  }

  // www, apex, and same-site subdomains stay in scope for login navigation
  // and form posts. Multi-tenant public suffixes stay isolated.
  const siteNavigation = mainDocument && (method === 'GET' || method === 'HEAD') && sameSiteUrl(url, policy);
  const siteWrite = MUTATING.has(method) && sameSiteUrl(url, policy);
  if (siteNavigation || siteWrite) {
    if (secretInUrl(url) || !(await connectionAllowed(url, policy, pin, true, true))) {
      state.originRejected = true;
      await deny(route);
      return;
    }
    const page = request.frame()?.page();
    if (page && await blockSensitiveRequest(route, page)) return;
    await safeFulfill(route, policy, pin, undefined, true, true);
    return;
  }

  // HTTPS fetch/XHR auth API calls (Supabase, Firebase, custom backends)
  // may carry credentials during sign-in. HTTP non-loopback stays denied.
  const authApi = !mainDocument && (request.resourceType() === 'xhr' || request.resourceType() === 'fetch');
  if (authApi && loginAuthApiAllowed(url)) {
    if (secretInUrl(url) || !(await connectionAllowed(url, policy, pin, true, true))) {
      if (credential && MUTATING.has(method)) state.credentialLeak = true;
      else state.originRejected = true;
      await deny(route);
      return;
    }
    const page = request.frame()?.page();
    if (page && await blockSensitiveRequest(route, page)) return;
    await safeFulfill(route, policy, pin, undefined, true, true);
    return;
  }

  if (MUTATING.has(method)) {
    if (credential) state.credentialLeak = true;
    state.originRejected = true;
    await deny(route);
    return;
  }
  if (mainDocument) {
    state.originRejected = true;
    await deny(route);
    return;
  }
  if (credential) {
    state.thirdPartyDeniedCount += 1;
    await deny(route);
    return;
  }
  if (!isAllowedSubresource(request.resourceType(), method, mainDocument)) {
    state.thirdPartyDeniedCount += 1;
    await deny(route);
    return;
  }
  if (!(await subresourceAddressAllowed(url, pin))) {
    state.thirdPartyDeniedCount += 1;
    await deny(route);
    return;
  }
  await fulfillSubresource(route, pin, state);
}

function wrapRoute(route: Route, policy: AuthOriginPolicy, pin: EgressPin, state?: FenceState): Route {
  return new Proxy(route, {
    get(target, prop, receiver) {
      if (prop === 'continue' || prop === 'fallback') {
        return async (overrides?: { url?: string }) => {
          if (overrides?.url) {
            try {
              const next = new URL(overrides.url, target.request().url());
              if (state) {
                if (!originAllowed(next, policy) && !sameSiteUrl(next, policy) && !loginAuthApiAllowed(next)) {
                  state.originRejected = true;
                  await deny(target);
                  return;
                }
              } else if (!(await allowRequest(next, policy, pin, undefined, true))) {
                await deny(target);
                return;
              }
            } catch {
              if (state) state.originRejected = true;
              await deny(target);
              return;
            }
          }
          if (state) await dispatchAuth(target, policy, pin, state);
          else await safeFulfill(target, policy, pin, undefined, true);
        };
      }
      if (prop === 'fetch') {
        return (options?: Parameters<Route['fetch']>[0]) => target.fetch({ ...options, maxRedirects: 0 });
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function socketAllowed(raw: string, policy: AuthOriginPolicy, pin: EgressPin): Promise<boolean> {
  let url: URL;
  try { url = new URL(raw); }
  catch { return false; }
  return allowRequest(url, policy, pin);
}

function patchPage(page: Page, policy: AuthOriginPolicy, pin: EgressPin, state?: FenceState): void {
  const originalRoute = page.route.bind(page);
  page.route = (async (url, handler, options) => {
    return originalRoute(url, async (route, request) => {
      if (state) {
        const current = route.request().url();
        let parsed: URL;
        try { parsed = new URL(current); }
        catch {
          state.originRejected = true;
          await deny(route);
          return;
        }
        if (!originAllowed(parsed, policy)) {
          await dispatchAuth(route, policy, pin, state);
          return;
        }
      } else {
        let parsed: URL;
        try { parsed = new URL(route.request().url()); }
        catch {
          await deny(route);
          return;
        }
        if (!(await allowRequest(parsed, policy, pin, undefined, true))) {
          await deny(route);
          return;
        }
      }
      await handler(wrapRoute(route, policy, pin, state), request);
    }, options);
  }) as typeof page.route;

  const originalSocket = page.routeWebSocket.bind(page);
  page.routeWebSocket = ((url, handler) => {
    return originalSocket(url, async ws => {
      if (!(await socketAllowed(ws.url(), policy, pin))) {
        void ws.close();
        return;
      }
      await handler(ws);
    });
  }) as typeof page.routeWebSocket;
}

async function installFence(
  context: BrowserContext,
  policy: AuthOriginPolicy,
  pin: EgressPin,
  state?: FenceState,
): Promise<void> {
  const originalRoute = context.route.bind(context);
  const originalSocket = context.routeWebSocket.bind(context);
  context.on('page', page => patchPage(page, policy, pin, state));

  context.route = (async (url, handler) => {
    return originalRoute(url, async (route, request) => {
      if (state) {
        let parsed: URL;
        try { parsed = new URL(route.request().url()); }
        catch {
          state.originRejected = true;
          await deny(route);
          return;
        }
        if (!originAllowed(parsed, policy)) {
          await dispatchAuth(route, policy, pin, state);
          return;
        }
      } else {
        let parsed: URL;
        try { parsed = new URL(route.request().url()); }
        catch {
          await deny(route);
          return;
        }
        if (!(await allowRequest(parsed, policy, pin, undefined, true))) {
          await deny(route);
          return;
        }
      }
      await handler(wrapRoute(route, policy, pin, state), request);
    });
  }) as typeof context.route;

  await originalRoute('**/*', async route => {
    if (state) {
      await dispatchAuth(route, policy, pin, state);
      return;
    }
    let parsed: URL;
    try { parsed = new URL(route.request().url()); }
    catch {
      await deny(route);
      return;
    }
    if (!(await allowRequest(parsed, policy, pin, undefined, true))) {
      await deny(route);
      return;
    }
    const page = route.request().frame()?.page();
    if (page && await blockSensitiveRequest(route, page)) return;
    await safeFulfill(route, policy, pin, undefined, true);
  });

  await originalSocket(/.*/, async ws => {
    if (!(await socketAllowed(ws.url(), policy, pin))) {
      void ws.close();
      return;
    }
    ws.connectToServer();
  });
}

export async function installLoginFence(
  context: BrowserContext,
  policy: AuthOriginPolicy,
  state: FenceState,
  pin: EgressPin,
): Promise<void> {
  await installFence(context, policy, pin, state);
}

export async function installSessionFence(
  context: BrowserContext,
  policy: AuthOriginPolicy,
  pin: EgressPin,
): Promise<void> {
  await installFence(context, policy, pin);
}
