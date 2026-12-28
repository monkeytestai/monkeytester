/**
 * First-party vs third-party script origins.
 *
 * A script is third-party when its host's registrable domain (eTLD+1)
 * differs from the page's. `www` and a subdomain of the same site stay
 * first-party. Ads, analytics, and tag managers do not.
 */

const MULTI_PART_SUFFIX = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'co.jp', 'co.nz', 'com.au', 'net.au',
  'org.au', 'co.za', 'com.br', 'com.mx', 'co.in', 'com.sg', 'com.hk', 'co.kr',
]);

const HTTP_URL = /https?:\/\/[^\s)'"<>]+/gi;

export function registrableDomain(hostname: string): string {
  const host = hostname.replace(/\.$/, '').toLowerCase();
  if (!host || host === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return host;
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_SUFFIX.has(lastTwo) && parts.length >= 3) return parts.slice(-3).join('.');
  return lastTwo;
}

const THIRD_PARTY_EMBED_HOST = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|player\.vimeo\.com|doubleclick\.net|google\.com|recaptcha\.net|hcaptcha\.com|stripe\.com|intercom\.io|intercomcdn\.com|twitter\.com|x\.com|platform\.twitter\.com)$/i;

const ANALYTICS_OR_TELEMETRY = /cdn-cgi\/rum|cdn-cgi\/beacon|google-analytics\.com|analytics\.google\.com|googletagmanager\.com|plausible\.io|segment\.(?:io|com)|mixpanel\.com|hotjar\.|clarity\.ms|posthog\.com|fullstory\.com|amplitude\.com/i;

/**
 * True when a 401/403 (or a video-embed bot challenge) came from another
 * site, analytics, or a third-party player. First-party 4xx/5xx stay bugs.
 */
export function isThirdPartyClientNoise(
  requestUrl: string,
  pageUrl: string,
  status?: number,
): boolean {
  if (!requestUrl) return false;
  if (ANALYTICS_OR_TELEMETRY.test(requestUrl)) {
    return status === undefined || status === 401 || status === 403 || status === 429 || status >= 400;
  }
  let source: URL;
  let page: URL;
  try {
    source = new URL(requestUrl, pageUrl);
    page = new URL(pageUrl);
  } catch {
    return false;
  }
  const thirdParty = registrableDomain(source.hostname) !== registrableDomain(page.hostname)
    || THIRD_PARTY_EMBED_HOST.test(source.hostname);
  if (!thirdParty) return false;
  if (status === undefined) return true;
  return status === 401 || status === 403 || status === 429;
}

/** RSC prefetches, router preloads, auth-page prefetches, and telemetry. */
export function isBackgroundPrefetchOrTelemetry(requestUrl: string, pageUrl: string): boolean {
  if (!requestUrl) return false;
  if (/cdn-cgi\/rum|cdn-cgi\/beacon|[?&]_rsc=|next-router-prefetch|purpose=prefetch/i.test(requestUrl)) return true;
  try {
    const request = new URL(requestUrl, pageUrl);
    const page = new URL(pageUrl);
    if (request.searchParams.has('_rsc')) return true;
    if (request.pathname !== page.pathname && /\/(?:login|log-in|signin|sign-in|signup|sign-up|checkout)\/?$/i.test(request.pathname)) {
      return true;
    }
  } catch { /* keep */ }
  return false;
}

export function isCrossOriginFrameSrc(frameSrc: string, pageUrl: string): boolean {
  if (!frameSrc || frameSrc === 'about:blank' || frameSrc.startsWith('javascript:')) return false;
  try {
    const frame = new URL(frameSrc, pageUrl);
    const page = new URL(pageUrl);
    if (frame.origin === page.origin) return false;
    return true;
  } catch {
    return false;
  }
}

export function isDifferentRegistrableDomain(sourceUrl: string, pageUrl: string): boolean {
  let source: URL;
  let page: URL;
  try {
    source = new URL(sourceUrl);
    page = new URL(pageUrl);
  } catch {
    return false;
  }
  if (source.protocol !== 'http:' && source.protocol !== 'https:') return false;
  if (page.protocol !== 'http:' && page.protocol !== 'https:') return false;
  return registrableDomain(source.hostname) !== registrableDomain(page.hostname);
}

function firstScriptUrl(text: string): string | undefined {
  HTTP_URL.lastIndex = 0;
  const match = text.match(HTTP_URL);
  if (!match) return undefined;
  return match[0].replace(/:\d+:\d+$/, '').replace(/[.,;]+$/, '');
}

/**
 * Script URL for an uncaught error. The stack is preferred. When the stack
 * has no URL, the message is used, because some browsers put the throwing
 * script there instead.
 */
export function scriptUrlFromError(err: { message?: string; stack?: string }): string | undefined {
  return firstScriptUrl(err.stack || '') || firstScriptUrl(err.message || '');
}
