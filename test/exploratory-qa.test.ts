/**
 * Closed-loop exploratory QA, mutation playbooks, state judge, and
 * opt-in demo / CLI auth. Fixtures are generic HTML. No password is logged.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import {
  buildPlaybookFlows,
  extractOnPageHints,
  isHighInteractionPage,
  isPlaybookFlowId,
  playbookFlowCap,
} from '../src/planner/playbooks.js';
import { isTopLevelNavUrl, planCrawlOrder } from '../src/explorer/queue.js';
import {
  compactStateForPrompt,
  observePage,
} from '../src/explorer/observe.js';
import {
  deterministicStateFindings,
  filterJudgeFindings,
  judgeStateDelta,
} from '../src/outcome/stateJudge.js';
import {
  decideExploratoryAction,
  exploratoryBudget,
  exploratoryEnabled,
  isDeniedExploratoryAction,
  nextDeterministicAction,
  pickExploratoryPages,
} from '../src/runner/exploratory.js';
import {
  credentialsComplete,
  demoLoginAllowed,
  describeAuthSource,
  extractDemoCredentials,
  redactCredentialText,
  resolveCliAuthSecrets,
} from '../src/auth/demoCredentials.js';
import { resolveBakeoffAuth } from '../scripts/bakeoff.js';
import { rejectCredentialArg } from '../src/auth/secretInput.js';
import type { CompactPageState } from '../src/explorer/observe.js';
import type { SiteMap, SiteMapPage } from '../src/types.js';
import { AUTH_PROVIDER_CONTRACT } from '../src/auth/contract.js';
import { isChatComposer, isContactSubmit } from '../src/runner/sensitive.js';
import { feedbackHandledClientError, inspectUiDefects } from '../src/runner/uiDefects.js';
import { signInWithMemoryCredentials } from '../src/auth/cliSignIn.js';
import { establishFormAuth } from '../src/auth/establish.js';
import { createMemorySecretProvider } from '../src/auth/provider.js';
import { genericLoginProved } from '../src/auth/proof.js';

const SECRET = 'demo-pass-never-log';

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
    startUrl: pages[0]?.url || 'http://127.0.0.1/',
    siteType: 'app',
    summary: 'Generic fixture',
    pages,
    pendingUrls: [],
    failedUrls: [],
  };
}

function state(partial: Partial<CompactPageState>): CompactPageState {
  return {
    url: 'http://127.0.0.1/app',
    headings: [],
    alerts: [],
    controls: [],
    inputs: [],
    hints: [],
    totals: [],
    counts: [],
    visibleText: '',
    consoleErrors: [],
    networkErrors: [],
    ...partial,
  };
}

describe('QA mutation playbooks and hint extraction', () => {
  it('extracts visible promo codes, sample codes, and quick-prompt chips', () => {
    const hints = extractOnPageHints('Use code SAVE20 at checkout. Sample code DEMO10.', [
      'Ask about shipping?',
      'Try a refund',
    ]);
    expect(hints.some(hint => hint.kind === 'promo' && hint.value === 'SAVE20')).toBe(true);
    expect(hints.some(hint => hint.value === 'DEMO10')).toBe(true);
    expect(hints.some(hint => hint.kind === 'quick-prompt')).toBe(true);
    expect(JSON.stringify(hints)).not.toMatch(/password/i);
  });

  it('builds site-agnostic playbook flows from crawled controls only', () => {
    const map = site([
      page({
        url: 'http://127.0.0.1:4173/book',
        title: 'Book',
        summary: 'Use code SAVE20. Step 1 of 3.',
        forms: [{
          method: 'post',
          action: '/book',
          fields: ['email', 'start', 'end'],
          submitLabel: 'Continue',
          inputs: [
            { type: 'email', label: 'Email', name: 'email' },
            { type: 'date', label: 'Start date', name: 'start' },
            { type: 'date', label: 'End date', name: 'end' },
          ],
        }],
        inputs: [
          { type: 'email', label: 'Email', name: 'email' },
          { type: 'date', label: 'Start date', name: 'start' },
          { type: 'date', label: 'End date', name: 'end' },
          { type: 'text', label: 'Promo code', name: 'promo' },
          { type: 'number', label: 'Quantity', name: 'qty' },
        ],
        controls: [
          { kind: 'button', label: 'Continue' },
          { kind: 'button', label: '-' },
          { kind: 'button', label: '+' },
          { kind: 'button', label: 'Apply' },
          { kind: 'button', label: 'Clear' },
          { kind: 'button', label: 'Remove' },
          { kind: 'button', label: 'Save' },
        ],
      }),
    ]);
    const flows = buildPlaybookFlows(map, { depth: 'standard' });
    expect(buildPlaybookFlows(map).length).toBe(0);
    expect(buildPlaybookFlows(map, { depth: 'basic' }).length).toBe(0);
    expect(flows.length).toBeGreaterThan(0);
    expect(flows.every(flow => isPlaybookFlowId(flow.id))).toBe(true);
    const blob = flows.map(flow => `${flow.name} ${flow.steps.map(step => step.action).join(' ')} ${flow.steps.map(step => step.value || '').join(' ')}`).join('\n');
    expect(blob).toMatch(/empty/i);
    expect(blob).toMatch(/not-an-email/);
    expect(blob).toMatch(/Start date|End date/);
    expect(blob).toMatch(/SAVE20/);
    expect(flows.some(flow => /checkout|logout|password/i.test(`${flow.name} ${flow.description}`))).toBe(false);
  });

  it('marks forms, carts, filters, and wizards as high-interaction', () => {
    expect(isHighInteractionPage(page({
      url: 'http://127.0.0.1/form',
      forms: [{ method: 'post', fields: ['email'], submitLabel: 'Send', inputs: [{ type: 'email', label: 'Email' }] }],
    }))).toBe(true);
    expect(isHighInteractionPage(page({
      url: 'http://127.0.0.1/about',
      summary: 'Static copy',
      controls: [{ kind: 'link', label: 'Home' }],
    }))).toBe(false);
  });
});

describe('closed-loop exploratory bounds and deny-list', () => {
  it('enables the loop only for standard and deep unless forced', () => {
    expect(exploratoryEnabled('basic')).toBe(false);
    expect(exploratoryEnabled('shallow')).toBe(false);
    expect(exploratoryEnabled('standard')).toBe(true);
    expect(exploratoryEnabled('deep')).toBe(true);
    expect(exploratoryEnabled('basic', true)).toBe(true);
    expect(exploratoryBudget('standard').turnsPerPage).toBeGreaterThanOrEqual(3);
    expect(exploratoryBudget('standard').turnsPerPage).toBeLessThanOrEqual(6);
    expect(exploratoryBudget('deep').turnsPerPage).toBe(6);
  });

  it('refuses logout, credential changes, payment, and checkout actions', () => {
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Log out' })).toBe(true);
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Change password' })).toBe(true);
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Place order' })).toBe(true);
    expect(isDeniedExploratoryAction({ tool: 'goto', target: '/checkout' })).toBe(true);
    expect(isDeniedExploratoryAction({ tool: 'click', target: 'Apply' })).toBe(false);
    expect(isDeniedExploratoryAction({ tool: 'fill', target: 'Email', value: 'not-an-email' })).toBe(false);
  });

  it('picks only high-interaction pages and stays within the page budget', () => {
    const map = site([
      page({ url: 'http://127.0.0.1/about', summary: 'About', controls: [{ kind: 'link', label: 'Home' }] }),
      page({
        url: 'http://127.0.0.1/cart',
        summary: 'Cart',
        controls: [{ kind: 'button', label: '-' }, { kind: 'button', label: '+' }, { kind: 'button', label: 'Save' }],
        inputs: [{ type: 'number', label: 'Quantity', name: 'qty' }],
      }),
      page({
        url: 'http://127.0.0.1/search',
        inputs: [{ type: 'search', label: 'Search', name: 'q' }],
        controls: [{ kind: 'button', label: 'Clear' }, { kind: 'button', label: 'Search' }],
      }),
    ]);
    const picked = pickExploratoryPages(map, exploratoryBudget('standard'));
    expect(picked.length).toBeLessThanOrEqual(exploratoryBudget('standard').maxPages);
    expect(picked.map(item => item.url).sort()).toEqual(['http://127.0.0.1/cart', 'http://127.0.0.1/search']);
    expect(picked.every(item => item.url !== 'http://127.0.0.1/about')).toBe(true);
  });

  it('falls back to a deterministic safe action when no model is available', async () => {
    const used = new Set<string>();
    const current = state({
      inputs: [{ type: 'email', label: 'Email', name: 'email' }],
      controls: [{ kind: 'button', label: 'Submit' }],
    });
    const first = nextDeterministicAction(current, used);
    expect(first?.tool).toBe('fill');
    expect(first?.value).toBe('not-an-email');
    const decided = await decideExploratoryAction(undefined, current, [], new Set());
    expect(decided.tool).not.toBe('goto');
    expect(isDeniedExploratoryAction(decided)).toBe(false);
  });
});

describe('before/after state judge FP discipline', () => {
  it('reports NaN totals, vanished reload state, and a failed Clear round-trip', () => {
    const nan = deterministicStateFindings({
      before: state({ visibleText: 'Total $12.00' }),
      after: state({ visibleText: 'Total NaN' }),
      actions: ['Click "-"'],
    });
    expect(nan.some(item => item.category === 'numeric-corruption')).toBe(true);

    const reload = deterministicStateFindings({
      before: state({ visibleText: 'monkeytester persistence probe' }),
      after: state({ visibleText: 'Welcome back' }),
      actions: ['Click "Save" passed', 'Reload the page'],
    });
    expect(reload.some(item => item.category === 'interaction')).toBe(true);

    const clear = deterministicStateFindings({
      before: state({ visibleText: 'Results 4 items listed here with titles and prices', counts: ['4 items'] }),
      after: state({ visibleText: 'No results' }),
      actions: ['Click "Clear"'],
    });
    expect(clear.some(item => item.category === 'filter-clear')).toBe(true);
  });

  it('does not report a working validation error or a speculative missing feature', () => {
    const validation = filterJudgeFindings([
      {
        title: 'Invalid promo code',
        observed: 'The page said the promo code is invalid.',
        expected: 'A discount applies.',
        severity: 'major',
        evidence: 'invalid promo',
        category: 'validation',
      },
      {
        title: 'Missing wishlist feature',
        observed: 'The page should have a wishlist.',
        expected: 'A wishlist is implemented.',
        severity: 'minor',
        evidence: 'no wishlist',
        category: 'feature',
      },
    ], {
      before: state({ visibleText: 'Cart total $20' }),
      after: state({ visibleText: 'Cart total $20', alerts: ['Invalid promo code'] }),
      actions: ['Fill promo', 'Click Apply'],
    });
    expect(validation).toEqual([]);
  });

  it('does not flag about:blank after Back on a fresh tab', () => {
    const findings = deterministicStateFindings({
      before: state({ url: 'http://127.0.0.1/booking', visibleText: 'Step 2' }),
      after: state({ url: 'about:blank', visibleText: '' }),
      actions: ['Go back to the previous page'],
    });
    expect(findings.some(item => item.category === 'navigation')).toBe(false);
  });

  it('compares the labeled Total after a promo code, not the first unit price', () => {
    const findings = deterministicStateFindings({
      before: state({ visibleText: 'Item $40.00 Total $40.00' }),
      after: state({ visibleText: 'Item $40.00 Total $48.00' }),
      actions: ['Fill promo SAVE20', 'Click Apply'],
    });
    expect(findings.some(item => item.category === 'math')).toBe(true);

    const unitOnly = deterministicStateFindings({
      before: state({ visibleText: 'Item $40.00 Total $40.00' }),
      after: state({ visibleText: 'Item $40.00 Total $32.00' }),
      actions: ['Fill promo SAVE20', 'Click Apply'],
    });
    expect(unitOnly.some(item => item.category === 'math')).toBe(false);
  });

  it('flags a malformed email that silently succeeds', () => {
    const findings = deterministicStateFindings({
      before: state({ url: 'http://127.0.0.1/contact', visibleText: 'Contact form' }),
      after: state({ url: 'http://127.0.0.1/contact', visibleText: 'Thank you, your message was sent.' }),
      actions: ['Fill the "Email" field with "not-an-email"', 'Click "Send"'],
    });
    expect(findings.some(item => item.category === 'validation')).toBe(true);
  });

  it('deduplicates judge findings against deterministic oracle errors', async () => {
    const findings = await judgeStateDelta(undefined, {
      before: state({ visibleText: 'Qty 1' }),
      after: state({ visibleText: 'Qty NaN' }),
      actions: ['Click "-"'],
      deterministicErrors: ['numeric-corruption', 'Visible price, total, or quantity is corrupted (NaN).'],
    });
    expect(findings).toEqual([]);
  });
});

describe('opt-in demo login and CLI auth without logging secrets', () => {
  it('extracts printed demo credentials and ignores pages with no demo cue', () => {
    const found = extractDemoCredentials(`Demo account: qa@example.test / ${SECRET}`);
    expect(found?.email).toBe('qa@example.test');
    expect(found?.password).toBe(SECRET);
    expect(extractDemoCredentials('Sign in with your account')).toBeUndefined();
    const multiline = extractDemoCredentials(`Demo login\nEmail: qa@example.test\nPassword: ${SECRET}`);
    expect(multiline?.email).toBe('qa@example.test');
    expect(multiline?.password).toBe(SECRET);
  });

  it('resolves --auth-email / env credentials and never describes the password', () => {
    const flags = resolveCliAuthSecrets({ authEmail: 'qa@example.test', authPassword: SECRET, env: {} });
    expect(credentialsComplete(flags)).toBe(true);
    expect(describeAuthSource(flags)).not.toContain(SECRET);
    const env = resolveCliAuthSecrets({
      env: { MONKEYTEST_AUTH_EMAIL: 'qa@example.test', MONKEYTEST_AUTH_PASSWORD: SECRET },
    });
    expect(env.source).toBe('env');
    expect(describeAuthSource(env)).not.toContain(SECRET);
    expect(redactCredentialText(`signed in with ${SECRET}`, [SECRET])).not.toContain(SECRET);
  });

  it('keeps the existing password-on-argv rejection and the auth contract string', () => {
    expect(rejectCredentialArg('--password')).toMatch(/command line/i);
    expect(rejectCredentialArg('--auth-password')).toBeUndefined();
    expect(AUTH_PROVIDER_CONTRACT).toBe('monkeytester.auth.provider.v1');
  });

  it('allows demo login on loopback when opted in, and bakeoff reads flags without printing secrets', () => {
    expect(demoLoginAllowed('http://127.0.0.1:4173/login', true)).toBe(true);
    expect(demoLoginAllowed('http://127.0.0.1:4173/login', false)).toBe(false);
    const auth = resolveBakeoffAuth(
      ['--auth-email', 'qa@example.test', '--auth-password', SECRET],
      undefined,
      {},
    );
    expect(auth?.email).toBe('qa@example.test');
    expect(auth?.password).toBe(SECRET);
    expect(JSON.stringify({ email: auth?.email, source: 'flag' })).not.toContain(SECRET);
  });
});

describe('live observe snapshot', () => {
  it('captures headings, controls, hints, and redacts password values', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent(`
        <h1>Cart</h1>
        <p>Use code SAVE20</p>
        <p role="alert">Ready</p>
        <label>Email <input type="email" name="email" value="qa@example.test" /></label>
        <label>Password <input type="password" name="password" value="${SECRET}" /></label>
        <button>Apply</button>
        <p>Total $18.00</p>
      `);
      const snap = await observePage(tab);
      expect(snap.headings.join(' ')).toMatch(/Cart/);
      expect(snap.hints.some(hint => hint.value === 'SAVE20')).toBe(true);
      expect(snap.inputs.some(input => input.type === 'password' && input.value)).toBe(false);
      expect(compactStateForPrompt(snap)).not.toContain(SECRET);
    } finally {
      await browser.close();
    }
  });
});

describe('demo credential page probe', () => {
  it('reads printed demo credentials from a local login page', async () => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<h1>Sign in</h1><p>Demo account: qa@example.test / ${SECRET}</p><input type="password" />`);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.goto(`http://127.0.0.1:${port}/login`);
      const text = await tab.evaluate(() => document.body.innerText);
      const found = extractDemoCredentials(text);
      expect(found?.email).toBe('qa@example.test');
      expect(found?.password).toBe(SECRET);
    } finally {
      await browser.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('replay-audit general-purpose follow-ups', () => {
  it('does not treat a chat composer as a contact form', () => {
    expect(isChatComposer({
      inForm: true,
      fields: 'prompt textarea Ask the assistant',
      button: 'Send',
      pageUrl: 'https://app.example/chat',
    })).toBe(true);
    expect(isContactSubmit({
      inForm: true,
      fields: 'message textarea Type a message',
      button: 'Send',
      pageUrl: 'https://app.example/chat',
      intent: 'Send a chat prompt',
    })).toBe(false);
    expect(isContactSubmit({
      inForm: true,
      fields: 'message textarea Message',
      button: 'Send message',
      actionUrl: 'https://shop.example/contact',
    })).toBe(true);
  });

  it('flags a dead primary control and a partial wizard wipe', () => {
    const dead = deterministicStateFindings({
      before: state({
        url: 'http://127.0.0.1/book',
        visibleText: 'Step 1 Continue',
        inputs: [{ type: 'text', label: 'Name', value: 'Ada' }],
      }),
      after: state({
        url: 'http://127.0.0.1/book',
        visibleText: 'Step 1 Continue',
        inputs: [{ type: 'text', label: 'Name', value: 'Ada' }],
      }),
      actions: ['Click "Continue"'],
    });
    expect(dead.some(item => item.category === 'dead-control')).toBe(true);

    const wipe = deterministicStateFindings({
      before: state({
        visibleText: 'Step 3',
        inputs: [
          { type: 'text', label: 'City', value: 'Oslo' },
          { type: 'text', label: 'Notes', value: 'Window seat' },
        ],
      }),
      after: state({
        visibleText: 'Step 2',
        inputs: [
          { type: 'text', label: 'City', value: 'Oslo' },
          { type: 'text', label: 'Notes', value: '' },
        ],
      }),
      actions: ['Click "Back"'],
    });
    expect(wipe.some(item => item.category === 'interaction')).toBe(true);
    expect(wipe.some(item => /Notes/.test(item.observed))).toBe(true);
  });

  it('flags a stale search after the query box is cleared, and ignores a restored Clear filters', () => {
    const stale = deterministicStateFindings({
      before: state({
        visibleText: 'Alpha Beta Gamma Delta',
        itemCount: 4,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      after: state({
        visibleText: 'Alpha',
        itemCount: 1,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      actions: ['Fill the "Search" field Alpha', 'Press Enter', 'Fill the "Search" field', 'Press Enter'],
    });
    expect(stale.some(item => item.evidence === 'stale-search-clear')).toBe(true);
    expect(stale.some(item => /stale/i.test(`${item.title} ${item.observed}`) && /cleared search|previous search/i.test(`${item.title} ${item.observed}`))).toBe(true);

    const restored = deterministicStateFindings({
      before: state({
        url: 'http://127.0.0.1/search?q=alpha',
        visibleText: 'Alpha Beta Gamma Delta',
        itemCount: 4,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      after: state({
        url: 'http://127.0.0.1/search',
        visibleText: 'Alpha Beta Gamma Delta',
        itemCount: 4,
        inputs: [{ type: 'search', label: 'Search', name: 'q', value: '' }],
      }),
      actions: ['Click "Clear filters"'],
    });
    expect(restored.some(item => item.evidence === 'stale-search-clear')).toBe(false);
  });

  it('treats an already-visible identical validation message as handled 4xx feedback', () => {
    expect(feedbackHandledClientError(
      { regions: 'Invalid promo code', body: 'Cart total $20 Invalid promo code' },
      { regions: 'Invalid promo code', body: 'Cart total $20 Invalid promo code' },
    )).toBe(true);
  });

  it('filters UI chrome words out of promo hint extraction', () => {
    const hints = extractOnPageHints('SUBTOTAL $20 TOTAL $20 COUPON APPLY CART SHIPPING Use code SAVE20');
    expect(hints.some(hint => hint.value === 'SAVE20')).toBe(true);
    expect(hints.some(hint => /^(SUBTOTAL|CHECKOUT|TOTAL|COUPON|APPLY|CART|SHIPPING)$/i.test(hint.value))).toBe(false);
  });

  it('detects escaped markup and unrendered markdown inside chat pre/code', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const tab = await browser.newPage();
      await tab.setContent(`
        <div role="log" class="chat">
          <pre><code>&amp;lt;div&amp;gt;hello&amp;lt;/div&amp;gt; **bold** and \`\`\`code\`\`\`</code></pre>
        </div>
      `);
      const defect = await inspectUiDefects(tab, { pageUrl: 'http://127.0.0.1/chat', happyPath: true });
      expect(defect?.error).toBe('raw-markup');
      expect(defect?.observation).toMatch(/&lt;\/?div&gt;/);
    } finally {
      await browser.close();
    }
  });

  it('accepts generic CLI post-login proof without a configured post-login URL', async () => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (req.method === 'POST' && req.url === '/login') {
        res.writeHead(302, { location: '/dashboard', 'set-cookie': 'sid=ok; Path=/' });
        res.end();
        return;
      }
      if (req.url === '/dashboard') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>Dashboard</h1><p>Signed in</p>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<h1>Sign in</h1><form method="post" action="/login"><input name="email" type="email" /><input name="password" type="password" /><button type="submit">Sign in</button></form>`);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const origin = `http://127.0.0.1:${port}`;
    try {
      const signed = await signInWithMemoryCredentials({
        targetUrl: `${origin}/login`,
        email: 'qa@example.test',
        password: SECRET,
        loginUrl: `${origin}/login`,
      });
      expect(signed.ok).toBe(true);
      expect(JSON.stringify(signed)).not.toContain(SECRET);

      const provider = createMemorySecretProvider({ username: 'qa@example.test', password: SECRET });
      const hosted = await establishFormAuth({
        targetUrl: `${origin}/login`,
        provider,
        loginUrl: `${origin}/login`,
      });
      provider.release();
      expect(hosted.ok).toBe(false);

      const browser = await chromium.launch({ headless: true });
      try {
        const tab = await browser.newPage();
        await tab.goto(`${origin}/dashboard`);
        const proved = await genericLoginProved(
          tab,
          { targetOrigin: origin, idpOrigins: [] },
          `${origin}/login`,
          [],
        );
        expect(proved).toBe(true);
      } finally {
        await browser.close();
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('does not plan create-item on a Continue wizard and does not flag a skipped create fill', () => {
    const wizard = site([
      page({
        url: 'http://127.0.0.1/book',
        title: 'Book',
        summary: 'Step 1 of 3',
        controls: [{ kind: 'button', label: 'Continue' }],
        inputs: [{ type: 'text', label: 'Name', name: 'name' }],
      }),
    ]);
    const flows = buildPlaybookFlows(wizard, { depth: 'deep', signedIn: true });
    expect(flows.some(flow => flow.id.includes('create-item'))).toBe(false);

    const skipped = deterministicStateFindings({
      before: state({ visibleText: 'Dashboard' }),
      after: state({ visibleText: 'Dashboard' }),
      actions: ['Fill the "Name" field QA created item skipped', 'Click "Save"'],
    });
    expect(skipped.some(item => item.title === 'Created item did not appear')).toBe(false);
  });

  it('round-robins high-signal playbooks across pages and raises the caps', () => {
    expect(playbookFlowCap('standard')).toBe(20);
    expect(playbookFlowCap('deep')).toBe(32);
    const map = site([
      page({
        url: 'http://127.0.0.1/book',
        title: 'Book',
        summary: 'Step 1 of 3',
        controls: [{ kind: 'button', label: 'Continue' }, { kind: 'button', label: 'Save' }],
        inputs: [
          { type: 'email', label: 'Email', name: 'email' },
          { type: 'text', label: 'Name', name: 'name' },
        ],
        forms: [{ method: 'post', action: '/book', fields: ['email'], submitLabel: 'Continue' }],
      }),
      page({
        url: 'http://127.0.0.1/cart',
        title: 'Cart',
        summary: 'Items',
        controls: [{ kind: 'button', label: '-' }, { kind: 'button', label: 'Remove' }, { kind: 'button', label: 'Checkout' }],
        inputs: [{ type: 'number', label: 'Quantity', name: 'qty' }, { type: 'text', label: 'Promo code', name: 'promo' }],
      }),
      page({
        url: 'http://127.0.0.1/chat',
        title: 'Chat',
        summary: 'Assistant',
        controls: [
          { kind: 'button', label: 'Show a code sample?' },
          { kind: 'button', label: 'Write a long streamed answer?' },
          { kind: 'button', label: 'Send' },
        ],
        inputs: [{ type: 'textarea', label: 'Message', name: 'message' }],
      }),
      page({
        url: 'http://127.0.0.1/search',
        title: 'Search',
        summary: 'Catalog',
        inputs: [{ type: 'search', label: 'Search', name: 'q' }],
        controls: [{ kind: 'button', label: 'Search' }],
      }),
    ]);
    const flows = buildPlaybookFlows(map, { depth: 'standard' });
    const urls = flows.map(flow => flow.startUrl);
    expect(urls).toContain('http://127.0.0.1/cart');
    expect(urls).toContain('http://127.0.0.1/chat');
    expect(flows.some(flow => flow.id.includes('wizard-back'))).toBe(true);
    expect(flows.filter(flow => flow.id.includes('quick-prompt')).length).toBeGreaterThan(1);
    expect(flows.some(flow => /Advance the wizard until the email field is visible/.test(flow.steps.map(step => step.action).join(' ')))).toBe(true);
    expect(flows.some(flow => flow.steps.some(step => step.action === 'Search a visible list item'))).toBe(true);
    expect(flows.some(flow => flow.steps.some(step => /Clear filters/i.test(step.action)))).toBe(false);
  });

  it('prioritizes a top-level nav link such as /cart before deeper product pages', () => {
    expect(isTopLevelNavUrl('http://127.0.0.1/cart')).toBe(true);
    expect(isTopLevelNavUrl('http://127.0.0.1/product/1')).toBe(false);
    const order = planCrawlOrder({
      startUrl: 'http://127.0.0.1/',
      maxPages: 3,
      edges: {
        'http://127.0.0.1/': [
          { url: 'http://127.0.0.1/product/1', text: 'Item' },
          { url: 'http://127.0.0.1/cart', text: 'Cart' },
        ],
      },
    });
    expect(order[1]).toBe('http://127.0.0.1/cart');
  });

  it('skips signed-in login email probes, profile create-item, and static detail reload', () => {
    const map = site([
      page({
        url: 'http://127.0.0.1/login',
        title: 'Sign in',
        inputs: [{ type: 'email', label: 'Email', name: 'email' }, { type: 'password', label: 'Password', name: 'password' }],
        controls: [{ kind: 'button', label: 'Sign in' }],
        forms: [{ method: 'post', action: '/login', fields: ['email', 'password'], submitLabel: 'Sign in' }],
      }),
      page({
        url: 'http://127.0.0.1/profile',
        title: 'Profile',
        inputs: [{ type: 'text', label: 'Name', name: 'name' }],
        controls: [{ kind: 'button', label: 'Save profile' }],
      }),
      page({
        url: 'http://127.0.0.1/product/1',
        title: 'Product detail',
        controls: [{ kind: 'button', label: 'Add to cart' }],
      }),
      page({
        url: 'http://127.0.0.1/chat',
        title: 'Chat',
        summary: 'Assistant',
        controls: [
          { kind: 'button', label: 'Code sample' },
          { kind: 'button', label: 'Summarize this' },
          { kind: 'button', label: 'Send' },
        ],
        inputs: [{ type: 'textarea', label: 'Message', name: 'message' }],
      }),
    ]);
    const flows = buildPlaybookFlows(map, { depth: 'deep', signedIn: true });
    expect(flows.some(flow => flow.id.includes('invalid-email') && /login/.test(flow.startUrl))).toBe(false);
    expect(flows.some(flow => flow.id.includes('create-item') && /profile/.test(flow.startUrl))).toBe(false);
    expect(flows.some(flow => flow.id.includes('reload') && /product/.test(flow.startUrl))).toBe(false);
    expect(flows.filter(flow => flow.id.includes('quick-prompt')).length).toBeGreaterThanOrEqual(2);
  });

  it('treats a created value still present in an input as persisted', () => {
    const findings = deterministicStateFindings({
      before: state({ visibleText: 'Dashboard' }),
      after: state({
        visibleText: 'Dashboard',
        inputs: [{ type: 'text', label: 'Name', value: 'QA created item' }],
      }),
      actions: ['Fill the "Name" field QA created item', 'Click "Save"'],
    });
    expect(findings.some(item => item.title === 'Created item did not appear')).toBe(false);
  });
});
