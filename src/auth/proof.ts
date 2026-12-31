/**
 * A stored jar is not a signed-in session until the target shows the
 * configured post-login URL or selector. A password field later in the
 * run means that session is gone.
 */

import type { BrowserContext, Page } from 'playwright';
import type { AuthOriginPolicy, AuthStorageState } from './contract.js';
import { launchFencedBrowser } from './egress.js';
import { originAllowed, sameSiteUrl, sessionScopeAllowed } from './origins.js';
import { openFencedContext } from './browser.js';

const provedJars = new WeakSet<object>();

export function markSessionProved(state: object): void {
  provedJars.add(state);
}

export function sessionAlreadyProved(state: object | undefined): boolean {
  return Boolean(state && provedJars.has(state));
}

/**
 * CLI and opt-in demo sign-in may omit a post-login URL. Success is then
 * generic: the password field is gone, the page left the login URL or a new
 * session cookie appeared, and no login error banner is showing.
 */
export async function genericLoginProved(
  page: Page,
  policy: AuthOriginPolicy,
  loginUrl: string,
  cookiesBefore: string[],
  storageBefore: string[] = [],
): Promise<boolean> {
  let pageUrl: URL;
  try { pageUrl = new URL(page.url()); }
  catch { return false; }
  if (!sessionScopeAllowed(pageUrl, policy) && !sameSiteUrl(pageUrl, policy) && !originAllowed(pageUrl, policy)) return false;
  if (await passwordFieldVisible(page)) return false;
  if (await loginErrorVisible(page)) return false;
  const moved = normalisePath(pageUrl) !== normalisePath(safeUrl(loginUrl));
  const cookies = await page.context().cookies().catch(() => []);
  const now = cookies.map(cookie => `${cookie.name}=${cookie.value}`);
  const cookieGrew = now.some(cookie => !cookiesBefore.includes(cookie) && !/csrf|xsrf/i.test(cookie.split('=')[0] || ''));
  const storageNow = await readAuthStorageEntries(page);
  const storageGrew = storageNow.some(entry => !storageBefore.includes(entry));
  return moved || cookieGrew || storageGrew;
}

export async function readAuthStorageEntries(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const entries: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i) || '';
        if (!name || /csrf|xsrf/i.test(name)) continue;
        entries.push(`local:${name}=${localStorage.getItem(name) || ''}`);
      }
    } catch { /* storage may be blocked */ }
    try {
      for (let i = 0; i < sessionStorage.length; i++) {
        const name = sessionStorage.key(i) || '';
        if (!name || /csrf|xsrf/i.test(name)) continue;
        entries.push(`session:${name}=${sessionStorage.getItem(name) || ''}`);
      }
    } catch { /* storage may be blocked */ }
    return entries;
  }).catch(() => [] as string[]);
}

async function loginErrorVisible(page: Page): Promise<boolean> {
  const text = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('[role="alert"], [role="status"], .error, [class*="error"]'));
    return nodes.map(node => (node.textContent || '').replace(/\s+/g, ' ').trim()).join(' ');
  }).catch(() => '');
  return /\b(invalid|incorrect|wrong password|could not sign|couldn't sign|login failed|sign[- ]in failed)\b/i.test(text);
}

function normalisePath(url: URL | undefined): string {
  if (!url) return '';
  return `${url.origin}${url.pathname.replace(/\/+$/, '') || '/'}`;
}

function safeUrl(value: string): URL | undefined {
  try { return new URL(value); }
  catch { return undefined; }
}

export async function loginProved(
  page: Page,
  policy: AuthOriginPolicy,
  postLoginUrl?: string,
  postLoginSelector?: string,
): Promise<boolean> {
  let pageUrl: URL;
  try { pageUrl = new URL(page.url()); }
  catch { return false; }
  if (!sessionScopeAllowed(pageUrl, policy) && !sameSiteUrl(pageUrl, policy) && !originAllowed(pageUrl, policy)) return false;
  if (postLoginUrl) {
    let want: URL;
    try { want = new URL(postLoginUrl, policy.targetOrigin); }
    catch { return false; }
    if (!sameSiteUrl(want, policy) && want.origin !== pageUrl.origin) return false;
    const wanted = want.pathname.replace(/\/+$/, '') || '/';
    const got = pageUrl.pathname.replace(/\/+$/, '') || '/';
    if (got !== wanted && !got.startsWith(`${wanted}/`)) return false;
  }
  if (postLoginSelector) {
    const count = await page.locator(postLoginSelector).count().catch(() => 0);
    if (count < 1) return false;
  }
  return Boolean(postLoginUrl || postLoginSelector);
}

export async function passwordFieldVisible(page: Page): Promise<boolean> {
  const fields = page.locator('input[type="password"], [role="textbox"]');
  const count = await fields.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const field = fields.nth(i);
    const shown = await field.evaluate(el => {
      const node = el as HTMLElement;
      if (node.closest('[aria-hidden="true"]') || node.getAttribute('aria-hidden') === 'true') return false;
      const type = (node.getAttribute('type') || '').toLowerCase();
      const passwordInput = node.tagName === 'INPUT' && type === 'password';
      const passwordTextbox = node.getAttribute('role') === 'textbox'
        && /password|passwd/i.test(`${node.getAttribute('aria-label') || ''} ${node.getAttribute('placeholder') || ''} ${node.textContent || ''}`);
      if (!passwordInput && !passwordTextbox) return false;
      const flutterEdit = Boolean(node.closest('flt-text-editing-host'));
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || (!flutterEdit && Number(style.opacity) === 0)) return false;
      const box = node.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return false;
      if (box.right < 0 || box.bottom < 0 || box.left < -40 || box.top < -40) return false;
      return true;
    }).catch(() => false);
    if (shown) return true;
  }
  return false;
}

export interface SessionWatch {
  lost: boolean;
  unproved: boolean;
}

export async function observeSignedInPage(page: Page, opts: {
  storageState?: unknown;
  authOrigin?: AuthOriginPolicy;
  postLoginUrl?: string;
  postLoginSelector?: string;
  sessionWatch?: SessionWatch;
}): Promise<void> {
  if (!opts.storageState || !opts.authOrigin || !opts.sessionWatch) return;
  // The post-login URL is checked once, when the session is bound.
  // Later pages are allowed to leave that path. A password field, or a
  // missing post-login selector, means the session is no longer proved.
  if (await passwordFieldVisible(page)) opts.sessionWatch.lost = true;
  if (opts.postLoginSelector) {
    const count = await page.locator(opts.postLoginSelector).count().catch(() => 0);
    if (count < 1) opts.sessionWatch.unproved = true;
  }
}

/** Open the target once and require the post-login check. No page text is returned. */
const PROOF_MISSED = 'Our test couldn\'t complete the run because the target did not show the configured post-login URL or selector. The saved session was not applied. This is not a verified run.';

export async function proveStoredSession(input: {
  targetUrl: string;
  policy: AuthOriginPolicy;
  storageState: AuthStorageState;
  postLoginUrl?: string;
  postLoginSelector?: string;
  egressProxy?: string;
  allowHostedAuthWithoutProxy?: boolean;
}): Promise<{ ok: true; landedPath?: string } | { ok: false; outcome: 'target_rejected' | 'egress_proxy_required' | 'credentials_rejected'; detail: string }> {
  if (sessionAlreadyProved(input.storageState)) return { ok: true };
  const launched = await launchFencedBrowser({
    headless: true,
    policy: input.policy,
    ...(input.egressProxy !== undefined ? { egressProxy: input.egressProxy } : {}),
    ...(input.allowHostedAuthWithoutProxy !== undefined ? { allowHostedAuthWithoutProxy: input.allowHostedAuthWithoutProxy } : {}),
  });
  if (!launched.ok) return { ok: false, outcome: launched.outcome, detail: launched.detail };
  if (!launched.pin) {
    await launched.browser.close().catch(() => {});
    return { ok: false, outcome: 'target_rejected', detail: 'Sign-in could not pin the target. Nothing was opened.' };
  }
  let context: BrowserContext | undefined;
  try {
    context = await openFencedContext(launched.browser, {
      storageState: input.storageState,
      authOrigin: input.policy,
      egressPin: launched.pin,
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    let openUrl = input.targetUrl;
    if (input.postLoginUrl) {
      try { openUrl = new URL(input.postLoginUrl, input.policy.targetOrigin).href; }
      catch { return { ok: false, outcome: 'credentials_rejected', detail: PROOF_MISSED }; }
    }
    await page.goto(openUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
    if (await passwordFieldVisible(page)) return { ok: false, outcome: 'credentials_rejected', detail: PROOF_MISSED };
    const proved = await loginProved(page, input.policy, input.postLoginUrl, input.postLoginSelector);
    if (proved) markSessionProved(input.storageState);
    let landedPath = '';
    try { landedPath = new URL(page.url()).pathname || '/'; }
    catch { landedPath = ''; }
    return proved
      ? { ok: true, ...(landedPath.startsWith('/') ? { landedPath } : {}) }
      : { ok: false, outcome: 'credentials_rejected', detail: PROOF_MISSED };
  } finally {
    await context?.close().catch(() => {});
    await launched.browser.close().catch(() => {});
  }
}
