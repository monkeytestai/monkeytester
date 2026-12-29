/**
 * v0.7.5 engine false-positive fixes and deterministic recall checks.
 * Negative cases keep docs prose, tracking pixels, hidden images, and
 * valid downloads from becoming bugs.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { documentAssetLinks, findBrokenVisibleImages, isDocumentAssetUrl } from '../src/checks/assets.js';
import { executePageChecks } from '../src/checks/execute.js';
import { linksToProbe, splitSampledLinks } from '../src/checks/http.js';
import { buildPageCheckFlows } from '../src/checks/plan.js';
import { evaluateOutcomeCheck } from '../src/outcome/check.js';
import { renderedNaNHit } from '../src/outcome/nan.js';
import { deterministicStateFindings, filterJudgeFindings } from '../src/outcome/stateJudge.js';
import {
  directActionFromStep,
  executeAction,
  requestedMalformedEmail,
  skeletonForLLM,
  valueForInput,
} from '../src/runner/actions.js';
import { clearFormFieldsForEmptySubmit, stepAsksToLeaveFormEmpty } from '../src/runner/emptySubmit.js';
import { inspectUiDefects } from '../src/runner/uiDefects.js';
import { rememberTypedEmail } from '../src/runner/malformedEmail.js';
import {
  SEARCH_SETTLE_MS,
  refreshStaleNoResultsObservation,
  refreshStaleNoResultsState,
  settleEmptySearchResults,
} from '../src/runner/searchSettle.js';
import type { CompactPageState } from '../src/explorer/observe.js';
import type { SiteMap } from '../src/types.js';

function state(partial: Partial<CompactPageState> & { visibleText: string }): CompactPageState {
  return {
    url: 'https://app.example/settings',
    headings: [],
    alerts: [],
    controls: [],
    inputs: [],
    hints: [],
    totals: [],
    counts: [],
    consoleErrors: [],
    networkErrors: [],
    ...partial,
  };
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('no port'));
        return;
      }
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
describe('negative validation preserves malformed email', () => {
  it('keeps an explicit not-an-email value instead of rewriting it to qa@example.com', () => {
    expect(requestedMalformedEmail('not-an-email', 'Fill the "Email" field')).toBe(true);
    expect(valueForInput({ type: 'email', label: 'Email' }, 'not-an-email')).toBe('qa@example.com');
  });

  it('types not-an-email into the invite field and does not submit a default valid email', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent('<label>Email <input type="email" name="email" /></label>');
      const drafted = directActionFromStep(
        'Fill the "Email" field',
        await skeletonForLLM(page),
        'not-an-email',
      );
      expect(drafted?.value).toBe('not-an-email');
      expect(drafted?.preserveValue).toBe(true);
      const outcome = await executeAction(page, {
        tool: 'fill',
        locator: 'label',
        target: 'Email',
        value: 'not-an-email',
        preserveValue: true,
      }, 5_000, { intent: 'Fill the "Email" field with "not-an-email"' });
      expect(outcome.status).toBe('passed');
      expect(await page.locator('input[name=email]').inputValue()).toBe('not-an-email');
    } finally {
      await browser.close();
    }
  });

  it('marks the fill inconclusive when the live value is not the requested malformed email', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <label>Email <input type="email" name="email" /></label>
        <script>
          const input = document.querySelector('input');
          input.addEventListener('input', () => { input.value = 'qa@example.com'; });
        </script>
      `);
      const outcome = await executeAction(page, {
        tool: 'fill',
        locator: 'label',
        target: 'Email',
        value: 'not-an-email',
        preserveValue: true,
      }, 5_000, { intent: 'Fill the "Email" field not-an-email' });
      expect(outcome.status).toBe('skipped');
      expect(outcome.observation).toMatch(/inconclusive/i);
    } finally {
      await browser.close();
    }
  });

  it('still flags a real invalid-email accept when not-an-email stayed in the field', () => {
    const findings = deterministicStateFindings({
      before: state({
        visibleText: 'Help contact',
        inputs: [{ type: 'email', label: 'Email', name: 'email', value: 'not-an-email' }],
      }),
      after: state({
        visibleText: 'Thank you, your message was sent.',
        inputs: [{ type: 'email', label: 'Email', name: 'email', value: 'not-an-email' }],
      }),
      actions: ['Fill the "Email" field with "not-an-email"', 'Click "Send"'],
    });
    expect(findings.some(item => item.category === 'validation')).toBe(true);
  });

  it('does not flag malformed-email success when the field was rewritten to a valid sample', () => {
    const findings = deterministicStateFindings({
      before: state({
        visibleText: 'Invite a teammate',
        inputs: [{ type: 'email', label: 'Email', name: 'email', value: 'qa@example.com' }],
      }),
      after: state({
        visibleText: 'Invite sent. Success.',
        inputs: [{ type: 'email', label: 'Email', name: 'email', value: 'qa@example.com' }],
      }),
      actions: ['Fill the "Email" field with "not-an-email"', 'Click "Send invite"'],
    });
    expect(findings.some(item => item.category === 'validation')).toBe(false);
  });
});

describe('empty-submit clears prefilled fields', () => {
  it('recognises the playbook wording and clears a prefilled workspace name', async () => {
    expect(stepAsksToLeaveFormEmpty('Leave the form fields empty')).toBe(true);
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <form>
          <label>Workspace name <input name="workspace" value="monkeytester persistence probe" /></label>
          <button type="submit">Save</button>
        </form>
      `);
      const cleared = await clearFormFieldsForEmptySubmit(page);
      expect(cleared.ok).toBe(true);
      expect(await page.locator('input[name=workspace]').inputValue()).toBe('');
    } finally {
      await browser.close();
    }
  });

  it('honours staying on the same page when the empty-submit spec allows it', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto('data:text/html,<form><input name="workspace" value="" /><button>Save</button></form><p>Settings</p>');
      const verdict = await evaluateOutcomeCheck(page, { kind: 'validation_visible' }, {
        startUrl: page.url(),
        expectation: 'The form shows a validation message or stays on the same page.',
        flowActions: ['Leave the form fields empty', 'Click "Save"'],
        lastAction: 'Click "Save"',
      });
      expect(verdict.state).toBe('verified');
    } finally {
      await browser.close();
    }
  });
});

describe('reload persistence uses the latest saved value', () => {
  it('does not flag reload when a later save persisted in the input', () => {
    const findings = deterministicStateFindings({
      before: state({
        visibleText: 'Settings monkeytester persistence probe',
        inputs: [{ type: 'text', label: 'Workspace name', name: 'workspace', value: 'QA Boundary Probe' }],
      }),
      after: state({
        visibleText: 'Settings',
        inputs: [{ type: 'text', label: 'Workspace name', name: 'workspace', value: 'QA Boundary Probe' }],
      }),
      actions: ['Click "Save" passed', 'Reload the page'],
    });
    expect(findings.some(item => item.evidence === 'reload-persistence')).toBe(false);
  });

  it('still flags reload when the latest saved value vanished from text and inputs', () => {
    const findings = deterministicStateFindings({
      before: state({
        visibleText: 'Saved QA Boundary Probe',
        inputs: [{ type: 'text', label: 'Workspace name', name: 'workspace', value: 'QA Boundary Probe' }],
      }),
      after: state({
        visibleText: 'Welcome back',
        inputs: [{ type: 'text', label: 'Workspace name', name: 'workspace', value: '' }],
      }),
      actions: ['Click "Save" passed', 'Reload the page'],
    });
    expect(findings.some(item => item.evidence === 'reload-persistence')).toBe(true);
  });

  it('does not flag reload after an unsaved search query is cleared', () => {
    const findings = deterministicStateFindings({
      before: state({
        url: 'https://bananabeings.example/shop?g=men',
        visibleText: 'Shop men',
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: 'monkeytester persistence probe' }],
      }),
      after: state({
        url: 'https://bananabeings.example/shop?g=men',
        visibleText: 'Shop men',
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      actions: ['Fill "Search" with "monkeytester persistence probe" passed', 'Click "Search" skipped', 'Reload the page'],
    });
    expect(findings.some(item => item.evidence === 'reload-persistence')).toBe(false);
  });
});

describe('NaN prose exclusion', () => {
  it('ignores documentation sentences and code samples that mention NaN', async () => {
    expect(renderedNaNHit('BUG-04, valid coupon SAVE20 makes cart total NaN')).toBeUndefined();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <article>
          <p>BUG-04, valid coupon SAVE20 makes cart total NaN</p>
          <pre><code>Total: NaN</code></pre>
        </article>
      `);
      expect(await inspectUiDefects(page, { pageUrl: 'https://monkeytest.ai/docs', happyPath: true })).toBeUndefined();
      const findings = deterministicStateFindings({
        before: state({ visibleText: 'Docs' }),
        after: state({ visibleText: 'BUG-04, valid coupon SAVE20 makes cart total NaN' }),
        actions: ['Open the docs'],
      });
      expect(findings.some(item => item.category === 'numeric-corruption')).toBe(false);
    } finally {
      await browser.close();
    }
  });

  it('still flags a rendered cart total of NaN', async () => {
    expect(renderedNaNHit('Total: NaN')).toBe('Total: NaN');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent('<p class="total">Total: $NaN</p>');
      expect((await inspectUiDefects(page, { pageUrl: 'https://shop.example/cart', happyPath: true }))?.error).toBe('numeric-corruption');
    } finally {
      await browser.close();
    }
  });
});

describe('broken images and document links', () => {
  it('samples same-origin pdf/csv/zip links even when crawl treats them as assets', () => {
    expect(isDocumentAssetUrl('https://civic.example/guide.pdf')).toBe(true);
    const hrefs = [
      ...Array.from({ length: 24 }, (_, index) => `https://civic.example/p/${index}`),
      'https://civic.example/guide.pdf',
      'https://other.example/guide.pdf',
      'https://civic.example/data.csv',
    ];
    expect(documentAssetLinks(hrefs, 'https://civic.example/docs', 8)).toEqual([
      'https://civic.example/guide.pdf',
      'https://civic.example/data.csv',
    ]);
    const probed = linksToProbe(
      hrefs.map(href => ({ href, text: href })),
      'https://civic.example/docs',
      5,
    );
    expect(probed).toContain('https://civic.example/guide.pdf');
    expect(probed).not.toContain('https://other.example/guide.pdf');
    expect(splitSampledLinks(hrefs.map(href => ({ href })), 'https://civic.example/docs').documents).toContain('https://civic.example/guide.pdf');
  });

  it('flags a visible broken image and a 404 pdf, and ignores pixels, hidden images, and valid downloads', async () => {
    const site = await listen((req, res) => {
      if (req.url === '/hero.png') {
        res.writeHead(404);
        res.end('missing');
        return;
      }
      if (req.url === '/ok.png' || req.url === '/pixel.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(PNG_1X1);
        return;
      }
      if (req.url === '/guide.pdf') {
        if (req.method === 'HEAD') {
          res.writeHead(405);
          res.end();
          return;
        }
        res.writeHead(404);
        res.end('missing');
        return;
      }
      if (req.url === '/ok.pdf') {
        res.writeHead(200, { 'content-type': 'application/pdf' });
        res.end('%PDF-1.1');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><title>Assets</title>
        <img src="/hero.png" width="120" height="80" alt="Featured product" />
        <img src="/ok.png" width="32" height="32" alt="Logo" />
        <img src="/pixel.png" width="1" height="1" alt="" />
        <img src="/hero.png" width="80" height="80" alt="" style="display:none" />
        <img src="/hero.png" width="80" height="80" alt="" aria-hidden="true" />
        <a href="/guide.pdf">Download Guide</a>
        <a href="/ok.pdf">Handbook</a>
        <p>Visible catalog page with a featured product image and a download link.</p>`);
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(site.origin + '/', { waitUntil: 'load' });
      await page.waitForTimeout(300);
      const broken = await findBrokenVisibleImages(page, site.origin + '/');
      expect(broken.some(item => item.src.includes('/hero.png') && item.status === 404)).toBe(true);
      expect(broken.some(item => item.src.includes('/ok.png'))).toBe(false);
      expect(broken.some(item => item.src.includes('/pixel.png'))).toBe(false);

      const flows = buildPageCheckFlows(onePageMap(site.origin + '/'), 1).flows;
      const results = await executePageChecks(browser, flows.filter(flow => flow.id === 'check-http'), {
        screenshotsDir: '/tmp/mt-v075-shots',
        stepTimeoutMs: 8_000,
      });
      const http = results.find(flow => flow.flowId === 'check-http');
      const blob = JSON.stringify(http);
      expect(blob).toMatch(/hero\.png|guide\.pdf/);
      expect(blob).not.toMatch(/ok\.pdf returned HTTP 404/);
    } finally {
      await browser.close();
      await site.close();
    }
  });
});

describe('async search settle and pre-submit malformed email', () => {
  it('uses a 4000ms async-search settle window and returns as soon as results appear', async () => {
    expect(SEARCH_SETTLE_MS).toBe(4_000);
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent('<p>Docs search is idle</p>');
      const idleStarted = Date.now();
      await settleEmptySearchResults(page);
      expect(Date.now() - idleStarted).toBeLessThan(200);

      await page.setContent(`
        <form role="search">
          <label>Search <input type="search" name="q" value="locator" /></label>
          <div id="hits">No results found</div>
        </form>
        <script>
          setTimeout(() => {
            document.getElementById('hits').innerHTML = '<article>locator API</article><article>locator filter</article>';
          }, 1200);
        </script>
      `);
      const started = Date.now();
      await settleEmptySearchResults(page);
      const elapsed = Date.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(1_000);
      expect(elapsed).toBeLessThan(2_500);
      expect(await page.locator('body').innerText()).toMatch(/locator API/);
      expect(await page.locator('body').innerText()).not.toMatch(/No results found/);
    } finally {
      await browser.close();
    }
  });

  it('does not exit search settle on unrelated list items outside the DocSearch modal', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const unrelated = Array.from({ length: 76 }, (_, index) => `<li>Docs nav item ${index + 1}</li>`).join('');
      await page.setContent(`
        <nav><ul>${unrelated}</ul></nav>
        <div role="dialog" class="DocSearch-Modal" aria-modal="true">
          <input type="search" value="locator" />
          <div class="DocSearch-Hits" id="hits"></div>
        </div>
        <script>
          setTimeout(() => {
            document.getElementById('hits').innerHTML = '<ul><li class="DocSearch-Hit">locator API</li><li class="DocSearch-Hit">locator filter</li></ul>';
          }, 900);
        </script>
      `);
      const started = Date.now();
      await settleEmptySearchResults(page);
      const elapsed = Date.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(800);
      expect(elapsed).toBeLessThan(2_500);
      expect(await page.locator('.DocSearch-Modal').innerText()).toMatch(/locator API/);
    } finally {
      await browser.close();
    }
  });

  it('returns immediately once scoped modal results are already visible', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const unrelated = Array.from({ length: 40 }, (_, index) => `<li>Sidebar ${index + 1}</li>`).join('');
      await page.setContent(`
        <ul>${unrelated}</ul>
        <div role="dialog" class="DocSearch-Modal">
          <input type="search" value="locator" />
          <ul class="DocSearch-Hits"><li class="DocSearch-Hit">locator API</li></ul>
        </div>
      `);
      const started = Date.now();
      await settleEmptySearchResults(page);
      expect(Date.now() - started).toBeLessThan(400);
    } finally {
      await browser.close();
    }
  });

  it('refreshes a transient no-results observation before a Clear the query step', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <div role="dialog" class="DocSearch-Modal">
          <input type="search" value="locator" />
          <button>Clear the query</button>
          <ul class="DocSearch-Hits"><li class="DocSearch-Hit">locator API</li></ul>
        </div>
      `);
      const stale = state({
        url: 'https://playwright.dev/python/',
        visibleText: 'No results found for locator',
      });
      const refreshed = await refreshStaleNoResultsState(page, stale);
      expect(refreshed.visibleText).toMatch(/locator API/);
      expect(refreshed.visibleText).not.toMatch(/No results found/);
      expect(refreshStaleNoResultsObservation(
        'Observed "No results found for locator" on the page.',
        refreshed.visibleText,
      )).toMatch(/Settled search results replaced/);

      const filtered = filterJudgeFindings([{
        title: 'Search returned no results',
        observed: 'No results found for locator after searching.',
        expected: 'Searching for locator shows matching docs.',
        severity: 'major',
        evidence: 'No results found for locator',
        category: 'search',
      }], {
        before: refreshed,
        after: refreshed,
        actions: ['Fill the "Search" field locator', 'Click "Clear the query"'],
      });
      expect(filtered).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('does not mark a real invalid-email submit inconclusive after reload clears the field', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto('data:text/html,<form><input type="email" name="email" value="" /><button>Invite</button></form><p>Team</p>');
      rememberTypedEmail(page, 'not-an-email');
      const verdict = await evaluateOutcomeCheck(page, { kind: 'validation_visible' }, {
        startUrl: page.url(),
        expectation: 'The page rejects the malformed email with a validation message.',
        flowActions: ['Fill the "Email" field with "not-an-email"', 'Click "Invite"'],
        lastAction: 'Click "Invite"',
        preSubmitEmail: 'not-an-email',
      });
      expect(verdict.state).toBe('failed');
      expect(verdict.observation).toMatch(/No validation message/);
    } finally {
      await browser.close();
    }
  });

  it('still marks inconclusive when the pre-submit field was rewritten to a valid sample', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.goto('data:text/html,<form><input type="email" name="email" value="qa@example.com" /><button>Invite</button></form><p>Invite sent</p>');
      const verdict = await evaluateOutcomeCheck(page, { kind: 'validation_visible' }, {
        startUrl: page.url(),
        expectation: 'The page rejects the malformed email with a validation message.',
        flowActions: ['Fill the "Email" field with "not-an-email"', 'Click "Invite"'],
        lastAction: 'Click "Invite"',
        preSubmitEmail: 'qa@example.com',
      });
      expect(verdict.state).toBe('unverifiable');
    } finally {
      await browser.close();
    }
  });

  it('treats not-an-email in the post-submit URL as a real submission', () => {
    const findings = deterministicStateFindings({
      before: state({
        url: 'https://pulse.example/team',
        visibleText: 'Invite a teammate',
        inputs: [{ type: 'email', label: 'Email', name: 'email', value: 'not-an-email' }],
      }),
      after: state({
        url: 'https://pulse.example/team?email=not-an-email&role=Member',
        visibleText: 'Invite sent. Success.',
        inputs: [{ type: 'email', label: 'Email', name: 'email', value: '' }],
      }),
      actions: ['Fill the "Email" field with "not-an-email"', 'Click "Invite"'],
    });
    expect(findings.some(item => item.category === 'validation')).toBe(true);
  });
});

function onePageMap(url: string): SiteMap {
  return {
    startUrl: url,
    crawledAt: new Date().toISOString(),
    pages: [{
      url,
      title: 'Assets',
      summary: 'Catalog',
      links: [],
      forms: [],
      controls: [],
      interactive: [],
      authGated: false,
    }],
  };
}
