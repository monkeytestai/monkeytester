/**
 * Sign in with CLI/env test credentials or with demo credentials printed
 * on a login page. Passwords stay in memory and are never logged.
 */

import { chromium, type Page } from 'playwright';
import { establishFormAuth, type AuthResult } from './establish.js';
import { createMemorySecretProvider } from './provider.js';
import {
  commonLoginPaths,
  demoLoginAllowed,
  extractDemoCredentials,
  type DemoCredentials,
} from './demoCredentials.js';

export interface DemoSignIn {
  result: AuthResult;
  credentials: DemoCredentials;
}

export async function signInWithMemoryCredentials(input: {
  targetUrl: string;
  email: string;
  password: string;
  loginUrl?: string;
  headless?: boolean;
  postLoginUrl?: string;
  postLoginSelector?: string;
}): Promise<AuthResult> {
  const provider = createMemorySecretProvider({ username: input.email, password: input.password });
  try {
    return await establishFormAuth({
      targetUrl: input.targetUrl,
      provider,
      headless: input.headless !== false,
      ...(input.loginUrl ? { loginUrl: input.loginUrl } : {}),
      ...(input.postLoginUrl ? { postLoginUrl: input.postLoginUrl } : {}),
      ...(input.postLoginSelector ? { postLoginSelector: input.postLoginSelector } : {}),
      ...(!input.postLoginUrl && !input.postLoginSelector ? { genericProof: true } : {}),
    });
  } finally {
    provider.release();
  }
}

export async function readVisiblePageText(url: string, headless = true): Promise<string> {
  const browser = await chromium.launch({ headless });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    return await pageVisibleText(page);
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function discoverDemoCredentials(url: string, headless = true): Promise<DemoCredentials | undefined> {
  const found = await discoverDemoLogin(url, headless);
  return found?.credentials;
}

export async function discoverDemoLogin(
  url: string,
  headless = true,
): Promise<{ credentials: DemoCredentials; loginUrl: string } | undefined> {
  const browser = await chromium.launch({ headless });
  try {
    const page = await browser.newPage();
    const candidates = await loginCandidates(page, url);
    for (const candidate of candidates) {
      try {
        await page.goto(candidate, { waitUntil: 'domcontentloaded', timeout: 12_000 });
      } catch {
        continue;
      }
      const text = await pageVisibleText(page);
      const credentials = extractDemoCredentials(text);
      if (credentials) return { credentials, loginUrl: candidate };
    }
    return undefined;
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function signInWithDemoCredentials(input: {
  targetUrl: string;
  optedIn: boolean;
  headless?: boolean;
  loginUrl?: string;
}): Promise<AuthResult | undefined> {
  const signed = await signInWithDemoCredentialsDetailed(input);
  return signed?.result;
}

export async function signInWithDemoCredentialsDetailed(input: {
  targetUrl: string;
  optedIn: boolean;
  headless?: boolean;
  loginUrl?: string;
}): Promise<DemoSignIn | undefined> {
  if (!demoLoginAllowed(input.targetUrl, input.optedIn)) return undefined;
  const found = input.loginUrl
    ? await discoverDemoLogin(input.loginUrl, input.headless !== false)
    : await discoverDemoLogin(input.targetUrl, input.headless !== false);
  if (!found) return undefined;
  const result = await signInWithMemoryCredentials({
    targetUrl: input.targetUrl,
    email: found.credentials.email,
    password: found.credentials.password,
    loginUrl: found.loginUrl,
    headless: input.headless,
  });
  return { result, credentials: found.credentials };
}

async function loginCandidates(page: Page, startUrl: string): Promise<string[]> {
  const urls: string[] = [];
  const push = (value: string) => {
    if (!value || urls.includes(value)) return;
    urls.push(value);
  };
  push(startUrl);
  try {
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 12_000 });
    const discovered = await page.evaluate(() => {
      const hrefs = Array.from(document.querySelectorAll('a[href]'))
        .map(anchor => (anchor as HTMLAnchorElement).href)
        .filter(href => /\/(login|signin|sign-in|account\/login|auth\/login|users\/sign_in)(?:\/|$|\?)/i.test(href));
      const password = Boolean(document.querySelector('input[type="password"]'));
      return { hrefs, password, here: location.href };
    }).catch(() => ({ hrefs: [] as string[], password: false, here: startUrl }));
    if (discovered.password) push(discovered.here);
    for (const href of discovered.hrefs) {
      try {
        if (new URL(href).origin === new URL(startUrl).origin) push(href);
      } catch { /* skip unparseable hrefs */ }
    }
  } catch { /* start URL may still have sibling login paths */ }
  try {
    const origin = new URL(startUrl).origin;
    for (const path of commonLoginPaths()) push(`${origin}${path}`);
  } catch { /* keep discovered URLs only */ }
  return urls;
}

async function pageVisibleText(page: Page): Promise<string> {
  return page.evaluate(() => (document.body?.innerText || '').trim()).catch(() => '');
}
