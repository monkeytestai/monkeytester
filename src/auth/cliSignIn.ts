/**
 * Sign in with CLI/env test credentials or with demo credentials printed
 * on a login page. Passwords stay in memory and are never logged.
 */

import { chromium } from 'playwright';
import { establishFormAuth, type AuthResult } from './establish.js';
import { createMemorySecretProvider } from './provider.js';
import {
  demoLoginAllowed,
  extractDemoCredentials,
  type DemoCredentials,
} from './demoCredentials.js';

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
    return await page.evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' ').trim()).catch(() => '');
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function discoverDemoCredentials(url: string, headless = true): Promise<DemoCredentials | undefined> {
  const text = await readVisiblePageText(url, headless);
  return extractDemoCredentials(text);
}

export async function signInWithDemoCredentials(input: {
  targetUrl: string;
  optedIn: boolean;
  headless?: boolean;
  loginUrl?: string;
}): Promise<AuthResult | undefined> {
  if (!demoLoginAllowed(input.targetUrl, input.optedIn)) return undefined;
  const found = await discoverDemoCredentials(input.loginUrl || input.targetUrl, input.headless !== false);
  if (!found) return undefined;
  return signInWithMemoryCredentials({
    targetUrl: input.targetUrl,
    email: found.email,
    password: found.password,
    loginUrl: input.loginUrl,
    headless: input.headless,
  });
}
