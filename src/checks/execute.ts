/**
 * Run the reserved page checks in one browser pass.
 *
 * Each crawled URL is opened once. Every check type records its own step
 * with `tool: 'check'`. A failure on one page does not skip the other pages.
 * When `deadlineAt` has passed, the remaining pages are skipped. That is
 * not a timeout error.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { APIResponse, Browser, Page, Response } from 'playwright';
import { openFencedContext } from '../auth/browser.js';
import type { AuthOriginPolicy, AuthStorageState } from '../auth/contract.js';
import { captureDisabled, secretsFor } from '../auth/redact.js';
import { partySourceUrl, reportSignedInConsole, reportSignedInNetwork } from './consoleReport.js';
import type {
  ConsoleErrorEvidence,
  FlowResult,
  NetworkFailureEvidence,
  PageCheck,
  StepResult,
  Suggestion,
  AxeRuleFinding,
  TestFlow,
  TraceStep,
} from '../types.js';
import { scriptUrlFromError } from './party.js';
import { resolveFlowStatus } from '../runner/flowStatus.js';
import { serializeTrace, serializeTraceStep } from '../trace/serialize.js';
import { isPageCheck, pageCheckSpec } from './plan.js';
import { consoleEvidence, judgeConsole, type ConsoleHit } from './console.js';
import { shouldRunPageLevelChecks } from './html.js';
import {
  BROKEN_LINK_CAP,
  isBrokenStatus,
  isReportableRequest,
  linkEvidence,
  requestEvidence,
  linksToProbe,
  splitSampledLinks,
  sitemapDocumentSeverity,
  type ObservedRequest,
  type SampledAnchor,
} from './http.js';
import {
  DOCUMENT_PROBE_TIMEOUT_MS,
  findBrokenVisibleImages,
  isDocumentAssetUrl,
} from './assets.js';
import { axeBugSeverity, readMissingLoginAutocomplete, runAxe } from './axe.js';
import { judgeMeta, readMetaInPage } from './meta.js';
import { judgeMobile, MOBILE_VIEWPORT, readMobileInPage } from './mobile.js';
import { settlePageCheck } from './ready.js';

export interface CheckStepOutcome {
  status: 'passed' | 'failed' | 'skipped';
  observation: string;
  error?: string;
  severity?: 'critical' | 'major' | 'minor';
  consoleErrors?: ConsoleErrorEvidence[];
  networkFailures?: NetworkFailureEvidence[];
  /** Style notes. The step can still pass. Not bugs. */
  suggestions?: Suggestion[];
  /** Every serious or critical axe rule on this page. Triage rolls them up. */
  axeRules?: AxeRuleFinding[];
}

export interface AxeFindingInput {
  pageUrl: string;
  serious: { impact: string; id: string; help: string }[];
  autocomplete: string[];
  info: string[];
}

interface Collected {
  hits: ConsoleHit[];
  requests: ObservedRequest[];
}

export interface LinkBudget {
  remaining: number;
}

export interface ExecuteChecksOptions {
  screenshotsDir: string;
  stepTimeoutMs: number;
  /** Epoch ms. Pages not started by then are skipped. */
  deadlineAt?: number;
  onFlowStart?: (flow: TestFlow) => void;
  onStep?: (flow: TestFlow, result: StepResult) => void;
  onFlowComplete?: (result: FlowResult) => void;
  storageState?: AuthStorageState;
  authOrigin?: AuthOriginPolicy;
  egressPin?: import('../auth/egress.js').EgressPin;
}

const buckets = new WeakMap<Page, Collected>();

function stripSignedInUrl(value: string, secrets: string[]): string {
  return reportSignedInNetwork(value, undefined, secrets).url;
}

function bucket(page: Page): Collected {
  let found = buckets.get(page);
  if (!found) {
    found = { hits: [], requests: [] };
    buckets.set(page, found);
    const target = found;
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const sourceUrl = message.location()?.url;
      if (captureDisabled(page)) {
        const reported = reportSignedInConsole(message.text(), sourceUrl, secretsFor(page));
        const party = partySourceUrl(sourceUrl);
        target.hits.push({
          kind: 'console',
          message: reported.message || 'console error',
          ...(party ? { sourceUrl: party } : {}),
        });
        return;
      }
      target.hits.push({
        kind: 'console',
        message: message.text(),
        ...(sourceUrl ? { sourceUrl } : {}),
      });
    });
    page.on('pageerror', error => {
      const sourceUrl = scriptUrlFromError(error);
      if (captureDisabled(page)) {
        const reported = reportSignedInConsole(error.message, sourceUrl, secretsFor(page));
        const party = partySourceUrl(sourceUrl);
        target.hits.push({
          kind: 'pageerror',
          message: reported.message || 'page error',
          ...(party ? { sourceUrl: party } : {}),
        });
        return;
      }
      target.hits.push({
        kind: 'pageerror',
        message: error.message,
        ...(sourceUrl ? { sourceUrl } : {}),
      });
    });
    page.on('response', response => {
      const status = response.status();
      if (status < 400) return;
      const request = response.request();
      const quiet = captureDisabled(page);
      const secrets = secretsFor(page);
      target.requests.push({
        url: quiet ? stripSignedInUrl(response.url(), secrets) : response.url(),
        method: request.method(),
        status,
        resourceType: request.resourceType(),
      });
    });
    page.on('requestfailed', request => {
      const quiet = captureDisabled(page);
      const reported = quiet
        ? reportSignedInNetwork(request.url(), request.failure()?.errorText, secretsFor(page))
        : undefined;
      target.requests.push({
        url: reported ? reported.url : request.url(),
        method: request.method(),
        failureText: reported ? reported.failureText : request.failure()?.errorText,
        resourceType: request.resourceType(),
      });
    });
  }
  return found;
}

function resetCollected(collected: Collected): void {
  collected.hits.length = 0;
  collected.requests.length = 0;
}

function clip(value: string, max = 500): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function withInfo(main: string, info: string[]): string {
  const extra = info.filter(Boolean);
  const text = extra.length ? `${main} Info: ${extra.join(' ')}` : main;
  return clip(text);
}

function skipped(observation: string): CheckStepOutcome {
  return { status: 'skipped', observation };
}

function passed(observation: string, info: string[] = [], suggestions: Suggestion[] = []): CheckStepOutcome {
  return {
    status: 'passed',
    observation: withInfo(observation, info),
    ...(suggestions.length ? { suggestions } : {}),
  };
}

function note(kind: Suggestion['kind'], pageUrl: string, title: string, detail: string): Suggestion {
  return { kind, pageUrl, title, detail, severity: 'info' };
}

function failed(
  observation: string,
  error: string,
  extra: Partial<CheckStepOutcome> = {},
  info: string[] = [],
): CheckStepOutcome {
  return {
    status: 'failed',
    observation: withInfo(observation, info),
    error: clip(error, 240),
    ...extra,
  };
}

export async function replayPageCheck(
  page: Page,
  kind: PageCheck,
  url: string,
  timeoutMs: number,
  opts?: { sitemapOnly?: boolean },
): Promise<CheckStepOutcome> {
  const collected = bucket(page);
  resetCollected(collected);
  if (kind === 'mobile') {
    await page.setViewportSize(MOBILE_VIEWPORT).catch(() => {});
  }
  let response: Response | null = null;
  try {
    response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  } catch (err) {
    return loadFailure(kind, url, err);
  }
  await settlePageCheck(page);
  const contentType = await documentContentType(page, response);
  return assessLoadedPage(page, kind, url, collected, { remaining: BROKEN_LINK_CAP }, response?.status(), {
    contentType,
    sitemapOnlyUrls: opts?.sitemapOnly ? [url] : [],
  });
}

export async function executePageChecks(
  browser: Browser,
  flows: TestFlow[],
  opts: ExecuteChecksOptions,
): Promise<FlowResult[]> {
  if (flows.length === 0) return [];
  mkdirSync(opts.screenshotsDir, { recursive: true });
  for (const flow of flows) opts.onFlowStart?.(flow);

  const desktop = await openFencedContext(browser, {
    viewport: { width: 1280, height: 720 },
    storageState: opts.storageState,
    authOrigin: opts.authOrigin,
    egressPin: opts.egressPin,
  });
  const mobile = await openFencedContext(browser, {
    viewport: MOBILE_VIEWPORT,
    storageState: opts.storageState,
    authOrigin: opts.authOrigin,
    egressPin: opts.egressPin,
  });
  const desktopPage = await desktop.newPage();
  const mobilePage = await mobile.newPage();
  const linkBudget: LinkBudget = { remaining: BROKEN_LINK_CAP };
  const steps = new Map<string, StepResult[]>();
  const traces = new Map<string, TraceStep[]>();
  for (const flow of flows) {
    steps.set(flow.id, []);
    traces.set(flow.id, []);
  }

  const urls = flowUrls(flows[0]);
  let budgetUsed = false;

  try {
    for (const url of urls) {
      if (budgetUsed || (opts.deadlineAt !== undefined && Date.now() > opts.deadlineAt)) {
        budgetUsed = true;
        for (const flow of flows) {
          const started = Date.now();
          await record(flow, url, skipped('budget_exhausted: the run finished its time budget before this check.'), opts, steps, traces, undefined, Date.now() - started);
        }
        continue;
      }

      const collected = bucket(desktopPage);
      resetCollected(collected);
      let response: Response | null = null;
      let loadError: unknown;
      try {
        response = await desktopPage.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.stepTimeoutMs });
      } catch (err) {
        loadError = err;
      }
      if (!loadError) await settlePageCheck(desktopPage);
      const status = response?.status();
      const contentType = loadError ? undefined : await documentContentType(desktopPage, response);
      const pageContext = { contentType, sitemapOnlyUrls: sitemapOnlyUrls(flows) };

      for (const flow of flows) {
        const kind = kindOf(flow);
        if (!kind || kind === 'mobile') continue;
        const started = Date.now();
        const outcome = loadError
          ? loadFailure(kind, url, loadError)
          : status && status >= 400 && kind !== 'http'
            ? skipped(`Page responded HTTP ${status}, so this check was not run.`)
            : await assessLoadedPage(desktopPage, kind, url, collected, linkBudget, status, pageContext);
        await record(flow, url, outcome, opts, steps, traces, desktopPage, Date.now() - started);
      }

      const mobileFlow = flows.find(flow => kindOf(flow) === 'mobile');
      if (mobileFlow) {
        if (loadError || (status && status >= 400)) {
          const started = Date.now();
          await record(mobileFlow, url, skipped('Page did not load, so the mobile check was not run.'), opts, steps, traces, undefined, Date.now() - started);
        } else {
          let mobileError: unknown;
          const started = Date.now();
          try {
            await mobilePage.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.stepTimeoutMs });
            await settlePageCheck(mobilePage);
          } catch (err) {
            mobileError = err;
          }
          const outcome = mobileError
            ? skipped('Page did not load at 375px, so the mobile check was not run.')
            : await assessLoadedPage(mobilePage, 'mobile', url, bucket(mobilePage), linkBudget);
          await record(mobileFlow, url, outcome, opts, steps, traces, mobilePage, Date.now() - started);
        }
      }
    }
  } finally {
    await desktop.close().catch(() => {});
    await mobile.close().catch(() => {});
  }

  return flows.map(flow => {
    const flowSteps = steps.get(flow.id) ?? [];
    const traceSteps = traces.get(flow.id) ?? [];
    const failed = flowSteps.some(step => step.status === 'failed');
    const ran = flowSteps.some(step => step.status === 'passed' || step.status === 'failed');
    const budget = flowSteps.length > 0 && flowSteps.every(step => /budget_exhausted/.test(step.observation));
    const assertion = budget ? undefined : ran ? 'verified' as const : 'unverifiable' as const;
    const result: FlowResult = {
      flowId: flow.id,
      name: flow.name,
      description: flow.description,
      kind: flow.kind,
      startUrl: flow.startUrl,
      status: budget ? 'inconclusive' : resolveFlowStatus(flowSteps, failed, assertion ?? 'unverifiable'),
      ...(assertion ? { assertion } : {}),
      ...(budget ? { outcome_reason: 'budget_exhausted' as const, outcome_detail: 'Page checks were not run because the run finished its time budget. This is not a failure to confirm the page.' } : {}),
      ...(failed ? { failureReason: flowSteps.find(step => step.status === 'failed')?.error } : {}),
      severityIfFails: flow.severityIfFails,
      steps: flowSteps,
      durationMs: flowSteps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0),
      bugIds: [],
      trace: serializeTrace({
        version: 1,
        flowId: flow.id,
        name: flow.name,
        description: flow.description,
        kind: flow.kind,
        startUrl: flow.startUrl,
        expectation: flow.expectation,
        severityIfFails: flow.severityIfFails,
        steps: traceSteps,
      }),
    };
    opts.onFlowComplete?.(result);
    return result;
  });
}

interface PageContext {
  contentType?: string;
  sitemapOnlyUrls?: readonly string[];
}

async function assessLoadedPage(
  page: Page,
  kind: PageCheck,
  url: string,
  collected: Collected,
  linkBudget: LinkBudget,
  status?: number,
  context: PageContext = {},
): Promise<CheckStepOutcome> {
  if ((kind === 'axe' || kind === 'meta') && !pageLevelAllowed(context.contentType, url, page.url())) {
    return skipped('This response is not HTML, so this check was not run.');
  }
  if (kind === 'console') return judgeConsoleStep(collected, url, page);
  if (kind === 'http') return judgeHttpStep(page, url, collected, linkBudget, status, context.sitemapOnlyUrls);
  if (kind === 'axe') return judgeAxeStep(page);
  if (kind === 'mobile') return judgeMobileStep(page);
  return judgeMetaStep(page);
}

function auditIgnoredConsole(hit: ConsoleHit, secrets: string[]): string {
  const reported = reportSignedInConsole(hit.message, hit.sourceUrl, secrets);
  const where = reported.pathname ? ` (${reported.pathname})` : '';
  return `${reported.message || hit.message}${where}`;
}

function pageLevelAllowed(contentType: string | undefined, requestedUrl: string, landedUrl: string): boolean {
  if (!shouldRunPageLevelChecks(contentType, requestedUrl)) return false;
  if (landedUrl && landedUrl !== requestedUrl && !shouldRunPageLevelChecks(contentType, landedUrl)) return false;
  return true;
}

async function documentContentType(page: Page, response: Response | null): Promise<string | undefined> {
  const header = response?.headers()?.['content-type']?.trim();
  if (header) return header;
  const sniffed = await page.evaluate(() => document.contentType || '').catch(() => '');
  return sniffed.trim() || undefined;
}

function sitemapOnlyUrls(flows: TestFlow[]): string[] {
  const urls: string[] = [];
  for (const flow of flows) {
    for (const step of flow.steps) {
      if (step.sitemapOnly && step.url && !urls.includes(step.url)) urls.push(step.url);
    }
  }
  return urls;
}

function judgeConsoleStep(collected: Collected, url: string, page: Page): CheckStepOutcome {
  const judged = judgeConsole(collected.hits, url);
  const quiet = captureDisabled(page);
  const secrets = secretsFor(page);
  const show = (hit: ConsoleHit): ConsoleHit => {
    if (!quiet) return hit;
    const reported = reportSignedInConsole(hit.message, hit.sourceUrl, secrets);
    return {
      ...hit,
      message: reported.message || hit.message,
      ...(reported.pathname ? { sourceUrl: reported.pathname } : { sourceUrl: undefined }),
    };
  };
  const thirdParty = judged.thirdParty.map(show);
  const unattributed = judged.unattributed.map(show);
  const bugs = judged.bugs.map(show);
  const suggestions = [
    ...thirdParty.map(hit => note(
      'third-party-error',
      url,
      'Third-party page error',
      hit.sourceUrl
        ? `Uncaught error from ${hit.sourceUrl}: ${hit.message}`
        : `Uncaught error: ${hit.message}`,
    )),
    ...unattributed.map(hit => note(
      'unattributed-error',
      url,
      'Unattributed page error',
      `Uncaught error with no script URL: ${hit.message}`,
    )),
    ...judged.ignoredHits.map(hit => note(
      'ignored-console',
      url,
      'Ignored console message',
      auditIgnoredConsole(hit, secrets),
    )),
  ];
  if (bugs.length === 0) {
    const ignored = judged.ignored ? [`Ignored ${judged.ignored} third-party or automation message${judged.ignored === 1 ? '' : 's'}.`] : [];
    return passed('No first-party console error or uncaught exception on load.', ignored, suggestions);
  }
  const lines = bugs.slice(0, 4).map(hit =>
    hit.kind === 'pageerror' ? `Uncaught page error: ${hit.message}` : `Console error: ${hit.message}`,
  );
  const first = bugs[0];
  const error = first.kind === 'pageerror'
    ? `pageerror: ${first.message}`
    : `console-error: ${first.message}`;
  return failed(lines.join(' '), error, {
    consoleErrors: consoleEvidence(bugs),
    ...(suggestions.length ? { suggestions } : {}),
  });
}

async function judgeHttpStep(
  page: Page,
  url: string,
  collected: Collected,
  linkBudget: LinkBudget,
  status?: number,
  sitemapOnlyUrls: readonly string[] = [],
): Promise<CheckStepOutcome> {
  const requests = dedupeRequests([
    ...(status && status >= 400 && isBrokenStatus(status)
      ? [{ url, method: 'GET', status, resourceType: 'document' }]
      : []),
    ...collected.requests.filter(item => isReportableRequest(item, url)),
  ]);
  const broken = await probeLinks(page, url, linkBudget);
  const images = captureDisabled(page) ? [] : await findBrokenVisibleImages(page, url, collected.requests);
  if (requests.length === 0 && broken.length === 0 && images.length === 0) {
    return passed('Same-site requests and sampled links responded.');
  }
  const lines = [
    ...requests.slice(0, 4).map(item => item.status
      ? `${item.method || 'GET'} ${item.url} returned HTTP ${item.status}.`
      : `${item.url} failed (${item.failureText || 'network'}).`),
    ...broken.slice(0, 4).map(link => link.status
      ? `Link ${link.url} returned HTTP ${link.status}.`
      : `Link ${link.url} failed.`),
    ...images.slice(0, 4).map(image => image.status
      ? `Image ${image.src} returned HTTP ${image.status}.`
      : `Image ${image.src} failed to load.`),
  ];
  const lead = requests[0] ?? broken[0] ?? (images[0] ? { url: images[0].src, status: images[0].status } : undefined);
  const code = lead?.status;
  const error = code ? `http-${code}` : 'request-failed';
  const network = [
    ...requestEvidence(requests),
    ...linkEvidence(broken),
    ...images.slice(0, 8).map(image => ({
      url: image.src,
      method: 'GET',
      ...(image.status ? { status: image.status } : {}),
      ...(image.failureText ? { failureText: image.failureText } : {}),
      resourceType: 'image',
    })),
  ];
  const severity = sitemapDocumentSeverity(requests, broken, sitemapOnlyUrls);
  return failed(lines.join(' '), error, {
    networkFailures: network,
    ...(severity ? { severity } : {}),
  });
}

async function probeLinks(
  page: Page,
  pageUrl: string,
  budget: LinkBudget,
): Promise<{ url: string; status?: number; failureText?: string }[]> {
  if (captureDisabled(page)) return [];
  const anchors = await page.evaluate(() => {
    const pager = 'nav, .pagination, .pager, .pages, [class*="paginat" i], [aria-label*="pag" i], [role="navigation"]';
    const fromAnchors = Array.from(document.querySelectorAll('a[href]')).map(anchor => ({
      href: anchor.getAttribute('href') || '',
      text: (anchor.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      rel: anchor.getAttribute('rel') || '',
      ariaLabel: anchor.getAttribute('aria-label') || '',
      inPagination: Boolean(anchor.closest(pager) && (
        /pag/i.test(anchor.closest(pager)?.getAttribute('aria-label') || '')
        || /pag|pager|pages/i.test(anchor.closest(pager)?.className || '')
        || /^\d+$/.test((anchor.textContent || '').trim())
        || /\b(next|prev|previous)\b/i.test((anchor.textContent || '').trim())
      )),
    }));
    const fromRel = Array.from(document.querySelectorAll('link[rel~="next"], link[rel~="prev"], link[rel~="previous"]')).map(link => ({
      href: link.getAttribute('href') || '',
      text: '',
      rel: link.getAttribute('rel') || '',
      ariaLabel: '',
      inPagination: true,
    }));
    return [...fromRel, ...fromAnchors];
  }).catch(() => [] as SampledAnchor[]);
  const split = splitSampledLinks(anchors, pageUrl);
  const links = linksToProbe(anchors, pageUrl, budget.remaining);
  const reserved = new Set([...split.pagination, ...split.documents]);
  const broken: { url: string; status?: number; failureText?: string }[] = [];
  for (const link of links) {
    if (!reserved.has(link)) {
      if (budget.remaining <= 0) continue;
      budget.remaining -= 1;
    }
    try {
      const signedIn = captureDisabled(page);
      if (signedIn) {
        let linkUrl: URL;
        let current: URL;
        try {
          linkUrl = new URL(link);
          current = new URL(pageUrl);
        } catch {
          continue;
        }
        if (linkUrl.origin !== current.origin) continue;
      }
      const response = isDocumentAssetUrl(link)
        ? await probeDocument(page, link)
        : await probeLink(page, link, signedIn);
      if (!response) continue;
      if (signedIn && response.status() >= 300 && response.status() < 400) continue;
      if (isBrokenStatus(response.status())) broken.push({ url: link, status: response.status() });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/i.test(message)) continue;
      // Persistent status-less probe exceptions are inconclusive, not broken links.
    }
  }
  return broken;
}

async function probeDocument(
  page: Page,
  link: string,
): Promise<APIResponse | undefined> {
  try {
    const head = await page.request.head(link, {
      timeout: DOCUMENT_PROBE_TIMEOUT_MS,
      failOnStatusCode: false,
      maxRedirects: 2,
    });
    if (head.status() !== 405 && head.status() !== 501) return head;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/i.test(message)) return undefined;
  }
  try {
    return await page.request.get(link, {
      timeout: DOCUMENT_PROBE_TIMEOUT_MS,
      failOnStatusCode: false,
      maxRedirects: 2,
    });
  } catch {
    return undefined;
  }
}

async function probeLink(
  page: Page,
  link: string,
  signedIn: boolean,
): Promise<APIResponse | undefined> {
  const once = () => page.request.get(link, {
    timeout: 5_000,
    failOnStatusCode: false,
    maxRedirects: signedIn ? 0 : 2,
  });
  try {
    return await once();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/i.test(message)) return undefined;
    try {
      return await once();
    } catch {
      return undefined;
    }
  }
}

/** Serious axe violations stay bugs. Missing autocomplete is a suggestion. */
export function outcomeForAxe(input: AxeFindingInput): CheckStepOutcome {
  const suggestions = input.autocomplete.slice(0, 4).map(line => note('autocomplete', input.pageUrl, 'Missing autocomplete', line));
  const info = input.info.slice(0, 4);
  if (input.serious.length > 0) {
    const rules: AxeRuleFinding[] = input.serious.map(item => ({
      id: item.id,
      impact: item.impact,
      help: item.help,
      pageUrl: input.pageUrl,
    }));
    const lines = rules.slice(0, 4).map(item => `${item.impact} ${item.id}: ${item.help}`);
    const ranks = rules.map(rule => axeBugSeverity(rule.id, rule.impact));
    const severity = ranks.includes('critical') ? 'critical' : ranks.includes('major') ? 'major' : 'minor';
    return failed(lines.join(' '), `axe:${rules[0].id}`, {
      severity,
      axeRules: rules,
      ...(suggestions.length ? { suggestions } : {}),
    }, info);
  }
  return passed(
    input.info.length ? 'No serious or critical WCAG A/AA violation.' : 'No WCAG A/AA violation.',
    info,
    suggestions,
  );
}

async function judgeAxeStep(page: Page): Promise<CheckStepOutcome> {
  let judgement;
  try {
    judgement = await runAxe(page);
  } catch {
    return passed('axe-core could not run on this page. Recorded as info, not a bug.', ['axe did not finish.']);
  }
  const missing = await page.evaluate(readMissingLoginAutocomplete).catch(() => [] as string[]);
  const autocomplete = [
    ...judgement.autocomplete,
    ...missing.slice(0, 4).map(name => `Login field "${name}" has no autocomplete attribute.`),
  ];
  return outcomeForAxe({
    pageUrl: page.url(),
    serious: judgement.serious,
    autocomplete,
    info: judgement.info,
  });
}

async function judgeMobileStep(page: Page): Promise<CheckStepOutcome> {
  const snapshot = await page.evaluate(readMobileInPage);
  const judged = judgeMobile(snapshot);
  const suggestions = judged.suggestions.map(line => note('overflow', page.url(), 'Desktop layout overflow', line));
  if (judged.bugs.length === 0) {
    return passed('No horizontal overflow and no undersized tap target at 375px.', judged.info, suggestions);
  }
  const error = judged.bugs[0].startsWith('The page is') ? 'overflow' : 'tap-target';
  return failed(judged.bugs.join(' '), error, { severity: 'minor', ...(suggestions.length ? { suggestions } : {}) }, judged.info);
}

async function judgeMetaStep(page: Page): Promise<CheckStepOutcome> {
  const snapshot = await page.evaluate(readMetaInPage);
  const judged = judgeMeta(snapshot);
  const url = page.url();
  const suggestions = [
    ...judged.suggestions.filter(line => /viewport/i.test(line)).map(line => note('viewport', url, 'Missing viewport', line)),
    ...judged.suggestions.filter(line => /description/i.test(line)).map(line => note('description', url, 'Missing description', line)),
  ];
  if (judged.bugs.length === 0) return passed('The page has a title.', judged.info, suggestions);
  return failed(judged.bugs.join(' '), 'missing-title', {
    severity: 'minor',
    ...(suggestions.length ? { suggestions } : {}),
  }, judged.info);
}

function loadFailure(kind: PageCheck, url: string, err: unknown): CheckStepOutcome {
  if (kind !== 'http' && kind !== 'console') {
    return skipped('Page did not finish loading, so this check was not run.');
  }
  const raw = err instanceof Error ? err.message : String(err);
  if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/i.test(raw) || isOwnAutomationText(raw)) {
    return passed('The load was interrupted by the browser. Recorded as info, not a bug.');
  }
  if (kind === 'console') return passed('No first-party console error was captured before the load stopped.');
  return failed(`Could not load ${url}.`, 'navigation-failed');
}

function isOwnAutomationText(text: string): boolean {
  return /waiting for locator|locator\.fill|strict mode violation|invalid selector/i.test(text);
}

function flowUrls(flow: TestFlow | undefined): string[] {
  if (!flow) return [];
  const urls: string[] = [];
  for (const step of flow.steps) {
    const url = step.url;
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

function kindOf(flow: TestFlow): PageCheck | undefined {
  const kind = flow.steps.find(step => step.pageCheck)?.pageCheck;
  return isPageCheck(kind) ? kind : undefined;
}

function dedupeRequests(items: ObservedRequest[]): ObservedRequest[] {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = `${item.method || 'GET'} ${item.status || 0} ${item.url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function record(
  flow: TestFlow,
  url: string,
  outcome: CheckStepOutcome,
  opts: ExecuteChecksOptions,
  steps: Map<string, StepResult[]>,
  traces: Map<string, TraceStep[]>,
  page?: Page,
  durationMs = 0,
): Promise<void> {
  const list = steps.get(flow.id);
  if (!list) return;
  const index = list.length + 1;
  const spec = isPageCheck(flow.steps[0]?.pageCheck) ? pageCheckSpec(flow.steps[0].pageCheck!) : undefined;
  const action = flow.steps[index - 1]?.action || `${spec?.action || 'Check'} on ${url}`;
  const expectation = flow.steps[index - 1]?.expectation;
  const result: StepResult = {
    index,
    action,
    expectation,
    status: outcome.status,
    observation: outcome.observation,
    tool: 'check',
    target: url,
    resolution: 'recorded',
    durationMs: Math.max(0, Math.round(durationMs)),
    ...(outcome.error ? { error: outcome.error } : {}),
    ...(outcome.severity ? { severity: outcome.severity } : {}),
    ...(outcome.consoleErrors ? { consoleErrors: outcome.consoleErrors } : {}),
    ...(outcome.networkFailures ? { networkFailures: outcome.networkFailures } : {}),
    ...(outcome.suggestions?.length ? { suggestions: outcome.suggestions } : {}),
    ...(outcome.axeRules?.length ? { axeRules: outcome.axeRules } : {}),
  };
  if (outcome.status === 'failed' && page && !opts.storageState && !captureDisabled(page)) {
    const path = shotPath(opts.screenshotsDir, flow.id, index, outcome.status);
    try {
      await page.screenshot({ path, fullPage: false });
      result.screenshotPath = path;
    } catch { /* a missed screenshot is not a bug */ }
  }
  list.push(result);
  const trace: TraceStep = {
    index,
    action,
    expectation,
    tool: 'check',
    locator: { strategy: 'css', target: url },
    value: flow.steps[index - 1]?.pageCheck,
    urlAfter: url,
    status: outcome.status,
    observation: outcome.observation,
    ...(outcome.error ? { error: outcome.error } : {}),
    resolution: 'recorded',
    ...(outcome.consoleErrors ? { consoleErrors: outcome.consoleErrors } : {}),
    ...(outcome.networkFailures ? { networkFailures: outcome.networkFailures } : {}),
    ...(result.screenshotPath ? { screenshotPath: result.screenshotPath } : {}),
    ...(flow.steps[index - 1]?.sitemapOnly ? { sitemapOnly: true } : {}),
  };
  traces.get(flow.id)?.push(serializeTraceStep(trace));
  opts.onStep?.(flow, result);
}

export function shotPath(dir: string, flowId: string, index: number, status: string): string {
  const slug = flowId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'flow';
  return join(dir, `flow-${slug}-step-${String(index).padStart(2, '0')}-${status}.png`);
}
