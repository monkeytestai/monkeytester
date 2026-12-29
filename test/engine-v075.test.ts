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
import { deterministicStateFindings } from '../src/outcome/stateJudge.js';
import {
  directActionFromStep,
  executeAction,
  requestedMalformedEmail,
  skeletonForLLM,
  valueForInput,
} from '../src/runner/actions.js';
import { clearFormFieldsForEmptySubmit, stepAsksToLeaveFormEmpty } from '../src/runner/emptySubmit.js';
import { inspectUiDefects } from '../src/runner/uiDefects.js';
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
      actions: ['Reload the page'],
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
      actions: ['Reload the page'],
    });
    expect(findings.some(item => item.evidence === 'reload-persistence')).toBe(true);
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
