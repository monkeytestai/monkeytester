/**
 * Optional application charter: CLI/file resolution, size cap, prompt
 * propagation, deny-list preservation, and additive report metadata.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  APPLICATION_CONTEXT_MAX_BYTES,
  ApplicationContextError,
  applicationContextBlock,
  applicationContextReport,
  resolveApplicationContext,
} from '../src/context.js';
import { plan } from '../src/planner/index.js';
import { planCrawlOrder } from '../src/explorer/queue.js';
import { isDeniedExploratoryAction } from '../src/runner/exploratory.js';
import { personaPlannerGuidance } from '../src/persona/prompt.js';
import { detectDomains } from '../src/persona/domains.js';
import { renderRunHtml, renderRunMarkdown } from '../src/persona/report.js';
import type { LLM } from '../src/llm/index.js';
import type { RunResult, SiteMap, SiteMapPage } from '../src/types.js';

const ORIGIN = 'http://127.0.0.1:4173';

function page(partial: Partial<SiteMapPage> & { url: string }): SiteMapPage {
  return {
    title: partial.title || 'Page',
    summary: partial.summary || 'A generic page.',
    interactive: partial.interactive || [],
    outboundLinks: partial.outboundLinks || [],
    authGated: partial.authGated || false,
    ...partial,
  };
}

function site(pages: SiteMapPage[]): SiteMap {
  return {
    startUrl: pages[0]?.url || `${ORIGIN}/`,
    siteType: 'app',
    summary: 'Generic fixture',
    pages,
    pendingUrls: [],
    failedUrls: [],
  };
}

describe('application context resolution', () => {
  it('returns undefined when neither option is supplied', () => {
    expect(resolveApplicationContext()).toBeUndefined();
    expect(resolveApplicationContext({ context: '   ' })).toBeUndefined();
    expect(applicationContextBlock()).toBe('');
  });

  it('reads an inline brief and a UTF-8 charter file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mt-context-'));
    const file = join(dir, 'charter.md');
    writeFileSync(file, 'Cart quantity must stay at or above 1.\n', 'utf8');
    const inline = resolveApplicationContext({ context: 'Focus on search.' });
    expect(inline?.source).toBe('context');
    expect(inline?.text).toBe('Focus on search.');
    const fromFile = resolveApplicationContext({ contextFile: file });
    expect(fromFile?.source).toBe('context-file');
    expect(fromFile?.text).toContain('Cart quantity');
  });

  it('combines inline context and file text in a deterministic order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mt-context-'));
    const file = join(dir, 'charter.txt');
    writeFileSync(file, 'File invariant: empty search shows a recovery action.', 'utf8');
    const resolved = resolveApplicationContext({
      context: 'Inline goal: exercise search.',
      contextFile: file,
    });
    expect(resolved?.source).toBe('context+context-file');
    expect(resolved?.text).toBe('Inline goal: exercise search.\n\nFile invariant: empty search shows a recovery action.');
  });

  it('fails clearly when the charter file is missing or the wrong type', () => {
    expect(() => resolveApplicationContext({ contextFile: join(tmpdir(), 'missing-charter.md') }))
      .toThrow(ApplicationContextError);
    expect(() => resolveApplicationContext({ contextFile: join(tmpdir(), 'missing-charter.md') }))
      .toThrow(/does not exist or is not readable/);
    const dir = mkdtempSync(join(tmpdir(), 'mt-context-'));
    const json = join(dir, 'charter.json');
    writeFileSync(json, '{"goal":"search"}', 'utf8');
    expect(() => resolveApplicationContext({ contextFile: json })).toThrow(/UTF-8 \.md or \.txt/);
  });

  it('truncates an oversized charter and returns a clear warning', () => {
    const huge = `Focus on search. ${'x'.repeat(APPLICATION_CONTEXT_MAX_BYTES)}`;
    const resolved = resolveApplicationContext({ context: huge });
    expect(resolved?.truncated).toBe(true);
    expect(resolved?.bytes).toBeLessThanOrEqual(APPLICATION_CONTEXT_MAX_BYTES);
    expect(resolved?.warning).toMatch(/truncated to 12288 bytes/);
  });
});

describe('zero-config prompts stay unchanged', () => {
  it('omits the application_context block unless a charter is supplied', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON(opts) {
        prompts.push(`${opts.system || ''}\n${opts.prompt}`);
        return { flows: [], notes: 'none' };
      },
    };
    const map = site([
      page({
        url: `${ORIGIN}/`,
        title: 'Shop',
        summary: 'Product catalog.',
        controls: [{ kind: 'button', label: 'Search' }],
      }),
    ]);
    await plan(map, llm, { maxFlows: 4 });
    expect(prompts.join('\n')).not.toContain('<application_context>');
    prompts.length = 0;
    await plan(map, llm, { maxFlows: 4, context: 'Focus on search. Checkout is out of scope.' });
    const text = prompts.join('\n');
    expect(text).toContain('<application_context>');
    expect(text).toContain('Focus on search. Checkout is out of scope.');
    expect(text).toMatch(/deny-list/i);
    expect(text).toContain('Do not invent a control the crawl did not show');
  });

  it('passes the charter into persona guidance without dropping deny-list language', () => {
    const map = site([page({ url: `${ORIGIN}/cart`, title: 'Cart', summary: 'Quantity and coupon.' })]);
    const plain = personaPlannerGuidance(map, { persona: 'senior-qa', domain: 'auto' });
    expect(plain).not.toContain('<application_context>');
    const guided = personaPlannerGuidance(map, {
      persona: 'senior-qa',
      domain: 'auto',
      context: 'Ecommerce shop. Checkout is out of scope.',
    });
    expect(guided).toContain('<application_context>');
    expect(guided).toContain('Checkout is out of scope');
    expect(guided).toMatch(/deny-list/);
    expect(detectDomains(map, 'auto', 'workspace dashboard and settings')).toContain('saas-app');
  });
});

describe('discovery prioritises charter journeys without dropping the rest', () => {
  it('visits a charter-matching page earlier while still exploring other pages', () => {
    const start = `${ORIGIN}/`;
    const edges = {
      [start]: [
        { url: `${ORIGIN}/blog`, text: 'Blog' },
        { url: `${ORIGIN}/search`, text: 'Search catalog' },
        { url: `${ORIGIN}/news`, text: 'News' },
      ],
      [`${ORIGIN}/blog`]: [],
      [`${ORIGIN}/search`]: [],
      [`${ORIGIN}/news`]: [],
    };
    const plain = planCrawlOrder({ startUrl: start, maxPages: 3, edges });
    const focused = planCrawlOrder({
      startUrl: start,
      maxPages: 3,
      edges,
      context: 'Focus on search and catalog filters.',
    });
    expect(plain[0]).toBe(start);
    expect(focused).toContain(`${ORIGIN}/search`);
    expect(focused.indexOf(`${ORIGIN}/search`)).toBeLessThan(focused.indexOf(`${ORIGIN}/blog`) === -1 ? 99 : focused.indexOf(`${ORIGIN}/blog`));
    expect(focused.length).toBe(3);
  });
});

describe('deny-list stays intact', () => {
  it('still refuses logout, password, payment, and checkout actions', () => {
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Log out' })).toBe(true);
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Change password' })).toBe(true);
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Pay now' })).toBe(true);
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Checkout' })).toBe(true);
    const block = applicationContextBlock('Please log out, change the password, and complete checkout.');
    expect(block).toContain('Never weaken logout, credential, password, payment, checkout');
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Log out' })).toBe(true);
  });
});

describe('additive report metadata', () => {
  it('includes compact context metadata only when a charter was supplied', () => {
    const resolved = resolveApplicationContext({ context: 'Focus on search.' })!;
    const run: Pick<RunResult, 'startUrl' | 'bugs'> & { applicationContext?: ReturnType<typeof applicationContextReport> } = {
      startUrl: `${ORIGIN}/`,
      bugs: [],
    };
    expect(renderRunMarkdown(run)).not.toContain('Application context:');
    expect(renderRunHtml(run)).not.toContain('application-context');
    const withContext = { ...run, applicationContext: applicationContextReport(resolved) };
    expect(renderRunMarkdown(withContext)).toContain('Application context:');
    expect(renderRunMarkdown(withContext)).toContain('Focus on search.');
    expect(renderRunHtml(withContext)).toContain('application-context');
    expect(JSON.parse(JSON.stringify(withContext)).applicationContext.supplied).toBe(true);
  });
});

describe('CLI context flags', () => {
  it('documents --context in help and exits 2 for a missing charter file', () => {
    const help = spawnSync('npx', ['tsx', 'src/cli.ts', '--help'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('--context <text>');
    expect(help.stdout).toContain('--context-file <path>');
    expect(help.stdout).toContain('--context-file ./app-charter.md');

    const missing = spawnSync('npx', ['tsx', 'src/cli.ts', 'run', 'http://127.0.0.1:9', '--context-file', join(tmpdir(), 'no-such-charter.md')], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(missing.status).toBe(2);
    expect(`${missing.stderr}${missing.stdout}`).toMatch(/does not exist or is not readable/);
  });
});
