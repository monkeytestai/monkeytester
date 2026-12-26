/**
 * Exploratory-tester persona, domain packs, and advisory QA suggestions.
 * Suggestions never become bugs and never change the exit code.
 */

import { describe, expect, it } from 'vitest';
import type { LLM } from '../src/llm/index.js';
import { plan } from '../src/planner/index.js';
import { detectDomains } from '../src/persona/domains.js';
import { personaPlannerGuidance } from '../src/persona/prompt.js';
import { resolvePersona, resolvePersonaSelection } from '../src/persona/registry.js';
import {
  buildSuggestionTelemetry,
  capturedDocumentTitle,
  formatSuggestionTelemetry,
  sanitizeEvidence,
  collapseThemes,
  deterministicSuggestions,
  filterSuggestions,
  hasConcreteEvidence,
  hasQuantityControl,
  isIconOnlyLabel,
  parseLlmSuggestions,
  redactSecrets,
  rankAndCap,
  suggestionRestatesBug,
  synthesiseSuggestions,
  synthesiseSuggestionsDetailed,
  unwrapLlmPayload,
  isEngineInternalMissSuggestion,
  isExpectedAuthNoiseSuggestion,
  isGenuineAuthWallPage,
  observedAuthWallPage,
} from '../src/persona/suggestions.js';
import { attachPersonaAndSuggestions, blockingBugExitCode } from '../src/persona/attach.js';
import {
  ADVISORY_HEADING,
  renderAdvisoryCli,
  renderAdvisoryHtml,
  renderAdvisoryMarkdown,
  renderRunHtml,
  renderRunMarkdown,
} from '../src/persona/report.js';
import { triage } from '../src/triager/index.js';
import type { BugReport, RunResult, SiteMap, SiteMapPage } from '../src/types.js';
import type { QaSuggestion } from '../src/persona/types.js';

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

function site(pages: SiteMapPage[], extra: Partial<SiteMap> = {}): SiteMap {
  return {
    startUrl: pages[0]?.url || `${ORIGIN}/`,
    siteType: extra.siteType || 'app',
    summary: extra.summary || 'Generic fixture',
    pages,
    pendingUrls: [],
    failedUrls: [],
    ...extra,
  };
}

function emptyRun(partial: Partial<RunResult> = {}): RunResult {
  return {
    startUrl: `${ORIGIN}/`,
    startedAt: '2026-12-26T00:00:00.000Z',
    finishedAt: '2026-12-26T00:01:00.000Z',
    flows: [],
    bugs: [],
    stats: {
      flowsTotal: 0, flowsPassed: 0, flowsFailed: 0, flowsBlocked: 0,
      stepsTotal: 0, stepsPassed: 0, stepsFailed: 0,
      bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
    },
    ...partial,
  };
}

function suggestion(partial: Partial<QaSuggestion> & Pick<QaSuggestion, 'title' | 'pageUrl' | 'evidence'>): QaSuggestion {
  return {
    id: partial.id || 'abc',
    category: partial.category || 'ux-clarity',
    priority: partial.priority || 'medium',
    domain: partial.domain || 'general',
    recommendation: partial.recommendation || 'Fix the observed issue on this page.',
    whyItMatters: partial.whyItMatters || 'Visitors stall when this is missing.',
    ...partial,
  };
}

describe('domain detection', () => {
  it('detects saas-app from workspace and settings signals', () => {
    const map = site([
      page({
        url: `${ORIGIN}/dashboard`,
        title: 'Workspace dashboard',
        summary: 'Team settings and member table.',
        controls: [{ kind: 'link', label: 'Settings', href: `${ORIGIN}/settings` }],
      }),
    ], { siteType: 'saas dashboard', authSurfaces: ['/login'] });
    expect(detectDomains(map)).toContain('saas-app');
  });

  it('detects ecommerce from cart and quantity signals', () => {
    const map = site([
      page({
        url: `${ORIGIN}/cart`,
        title: 'Cart',
        summary: 'Quantity, coupon, and product price.',
        controls: [{ kind: 'button', label: 'Add to cart' }],
      }),
    ], { siteType: 'ecommerce' });
    expect(detectDomains(map)).toContain('ecommerce');
  });

  it('detects forms-onboarding from a crawled contact form', () => {
    const map = site([
      page({
        url: `${ORIGIN}/contact`,
        title: 'Contact',
        summary: 'Get in touch wizard.',
        forms: [{ action: `${ORIGIN}/api/contact`, method: 'post', fields: ['name', 'email', 'message'], submitLabel: 'Send' }],
      }),
    ]);
    expect(detectDomains(map)).toContain('forms-onboarding');
  });

  it('detects content-directory from search and pagination', () => {
    const map = site([
      page({
        url: `${ORIGIN}/docs`,
        title: 'Docs',
        summary: 'Search the knowledge base.',
        controls: [
          { kind: 'button', label: 'Search' },
          { kind: 'link', label: 'Next', href: `${ORIGIN}/docs?page=2` },
        ],
      }),
      page({ url: `${ORIGIN}/docs/a`, title: 'A', summary: 'Article' }),
      page({ url: `${ORIGIN}/docs/b`, title: 'B', summary: 'Article' }),
      page({ url: `${ORIGIN}/blog`, title: 'Blog', summary: 'Posts' }),
    ], { siteType: 'docs' });
    expect(detectDomains(map)).toContain('content-directory');
  });

  it('honours a manual domain override', () => {
    const map = site([
      page({ url: `${ORIGIN}/cart`, title: 'Cart', summary: 'Add to cart and coupon.' }),
    ], { siteType: 'ecommerce' });
    expect(detectDomains(map, 'saas-app')).toEqual(['saas-app']);
  });
});

describe('persona selection and planner prompt', () => {
  it('defaults to senior-qa and rejects an unknown persona', () => {
    expect(resolvePersona().id).toBe('senior-qa');
    expect(resolvePersonaSelection({ persona: 'ux-skeptic' }).persona.id).toBe('ux-skeptic');
    expect(() => resolvePersona('intern')).toThrow(/Unknown persona/);
  });

  it('adds persona and domain guidance to the planner prompt without dropping playbooks', async () => {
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
        summary: 'Product catalog with cart.',
        controls: [{ kind: 'button', label: 'Add to cart' }],
      }),
    ], { siteType: 'ecommerce' });
    await plan(map, llm, { maxFlows: 6, persona: 'accessibility', domain: 'auto' });
    const text = prompts.join('\n');
    expect(text).toContain('Active exploratory persona: Accessibility');
    expect(text).toContain('Detected shop signals');
    expect(text).toContain('playbook');
    expect(text).toMatch(/AT MOST 6 flows/);
  });
});

describe('deterministic advisory suggestions', () => {
  const map = site([
    page({
      url: `${ORIGIN}/login`,
      title: 'Sign in',
      summary: 'Login form.',
      inputs: [{ type: 'email', name: 'email' }, { type: 'password', name: 'password' }],
      forms: [{
        action: `${ORIGIN}/login`,
        method: 'post',
        fields: ['email', 'password'],
        inputs: [{ type: 'email', name: 'email' }, { type: 'password', name: 'password' }],
        submitLabel: 'Sign in',
      }],
      controls: [{ kind: 'button', label: '' }, { kind: 'button', label: 'Delete account' }],
    }),
  ]);

  it('emits evidence-backed suggestions and drops fluff without a pageUrl or evidence', () => {
    const run = emptyRun({
      startUrl: `${ORIGIN}/login`,
      suggestions: [{
        pageUrl: `${ORIGIN}/login`,
        title: 'Missing autocomplete',
        detail: 'Login field "email" has no autocomplete attribute.',
        kind: 'autocomplete',
        severity: 'info',
      }],
    });
    const items = deterministicSuggestions({ run, siteMap: map, persona: 'senior-qa' });
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(5);
    for (const item of items) {
      expect(item.pageUrl).toMatch(/^https?:\/\//);
      expect(item.evidence.length).toBeGreaterThan(15);
      expect(hasConcreteEvidence(item)).toBe(true);
    }
    expect(hasConcreteEvidence({ pageUrl: '', evidence: 'short' })).toBe(false);
    expect(hasConcreteEvidence({ pageUrl: `${ORIGIN}/login`, evidence: 'Consider improving UX' })).toBe(false);
  });

  it('caps at 5 and ranks high above low', () => {
    const many = Array.from({ length: 8 }, (_, i) => suggestion({
      title: `Note ${i}`,
      pageUrl: `${ORIGIN}/login`,
      evidence: `Observed control ${i} on the login page during the crawl.`,
      priority: i === 7 ? 'high' : 'low',
    }));
    const ranked = rankAndCap(many);
    expect(ranked).toHaveLength(5);
    expect(ranked[0].priority).toBe('high');
  });

  it('deduplicates against verified bugs on the same route and topic', () => {
    const bug: BugReport = {
      id: 'b1',
      fingerprint: 'abc',
      title: 'Form fields lack accessible names',
      severity: 'major',
      affectedFlow: 'login',
      reproSteps: [],
      observed: 'Unlabelled email field on the login form.',
      expected: 'Each field has a label.',
      evidence: { screenshots: [], consoleErrors: [], networkFailures: [] },
      triageNotes: '',
      page_url: `${ORIGIN}/login`,
    };
    const item = suggestion({
      title: 'Form fields lack accessible names',
      pageUrl: `${ORIGIN}/login`,
      evidence: 'Crawl of the login form recorded unlabeled fields: email.',
      category: 'accessibility',
    });
    expect(suggestionRestatesBug(item, bug)).toBe(true);
    const kept = filterSuggestions([item], emptyRun({ startUrl: `${ORIGIN}/login`, bugs: [bug] }), map);
    expect(kept).toHaveLength(0);
  });
});

describe('LLM suggestion parser and fallback', () => {
  const map = site([page({ url: `${ORIGIN}/`, title: 'Home', summary: 'Home page with search.', controls: [{ kind: 'button', label: 'Search' }] })]);
  const run = emptyRun();

  it('parses a valid structured payload and drops invalid rows', () => {
    const parsed = parseLlmSuggestions({
      suggestions: [
        {
          title: 'Search has no empty-result recovery',
          category: 'error-handling',
          priority: 'medium',
          pageUrl: `${ORIGIN}/`,
          evidence: 'Home page listed a Search control and no Clear or empty-result hint.',
          recommendation: 'Show a no-results message and a Clear action.',
          whyItMatters: 'A blank search looks broken.',
        },
        {
          title: 'Generic fluff',
          category: 'not-a-category',
          priority: 'high',
          pageUrl: `${ORIGIN}/`,
          evidence: 'x',
          recommendation: 'Do better.',
          whyItMatters: 'Because.',
        },
      ],
    }, run, map, 'content-directory');
    expect(parsed).toHaveLength(1);
    expect(parsed[0].title).toMatch(/Search/);
  });

  it('falls back to deterministic suggestions when the LLM throws or returns junk', async () => {
    const throwing: LLM = {
      providerLabel: 'stub',
      async generateJSON() { throw new Error('nope'); },
    };
    const junk: LLM = {
      providerLabel: 'stub',
      async generateJSON() { return { suggestions: 'nope' }; },
    };
    const unlabeled = site([
      page({
        url: `${ORIGIN}/`,
        title: 'Home',
        summary: 'Form.',
        inputs: [{ type: 'text', name: 'q' }],
      }),
    ]);
    const baseline = deterministicSuggestions({ run, siteMap: unlabeled });
    const afterThrow = await synthesiseSuggestions({ run, siteMap: unlabeled, llm: throwing });
    const afterJunk = await synthesiseSuggestions({ run, siteMap: unlabeled, llm: junk });
    expect(afterThrow.map(item => item.title)).toEqual(baseline.map(item => item.title));
    expect(afterJunk.map(item => item.title)).toEqual(baseline.map(item => item.title));
    const fallback = await synthesiseSuggestionsDetailed({ run, siteMap: unlabeled, llm: throwing });
    expect(fallback.source.source).toBe('deterministic-fallback');
    expect(fallback.source.reason).toBe('llm-error');
  });

  it('parses fenced JSON and an OpenRouter choices envelope into distinct suggestions', async () => {
    const payload = {
      suggestions: [
        {
          title: 'Search has no empty-result recovery',
          category: 'error-handling',
          priority: 'medium',
          pageUrl: `${ORIGIN}/`,
          evidence: 'Home page listed a Search control and no Clear or empty-result hint.',
          recommendation: 'Show a no-results message and a Clear action.',
          why_it_matters: 'A blank search looks broken.',
        },
        {
          title: 'Home landmark is missing a skip link',
          category: 'accessibility',
          priority: 'high',
          page_url: `${ORIGIN}/`,
          evidence: 'Home page crawl listed Search and no skip-to-content control.',
          recommendation: 'Add a skip link to the main landmark.',
          whyItMatters: 'Keyboard users otherwise tab through repeated chrome.',
        },
      ],
    };
    const fenced = '```json\n' + JSON.stringify(payload) + '\n```';
    const openRouter = { choices: [{ message: { content: fenced } }] };
    expect(unwrapLlmPayload(fenced)).toEqual(payload);
    const parsed = parseLlmSuggestions(openRouter, run, map, 'content-directory');
    expect(parsed.length).toBeGreaterThanOrEqual(2);
    expect(new Set(parsed.map(item => item.category)).size).toBeGreaterThanOrEqual(2);

    const llm: LLM = {
      providerLabel: 'openrouter:anthropic/claude-haiku-5.5',
      async generateJSON() { return openRouter; },
    };
    const synthesised = await synthesiseSuggestionsDetailed({ run, siteMap: map, llm });
    expect(synthesised.source.source).toBe('llm+deterministic');
    expect(synthesised.suggestions.length).toBeGreaterThan(0);
    expect(synthesised.suggestions.length).toBeLessThanOrEqual(5);
    expect(new Set(synthesised.suggestions.map(item => item.title)).size).toBe(synthesised.suggestions.length);
  });
});

describe('quantity guardrail and thematic diversity', () => {
  it('does not treat hyphenated directory or product copy as a quantity control', () => {
    const map = site([
      page({
        url: `${ORIGIN}/directory`,
        title: 'Team directory',
        summary: 'Browse full-time staff and part-time contractors. Sign-in is optional.',
        controls: [{ kind: 'link', label: 'View profile', href: `${ORIGIN}/directory/add` }],
      }),
      page({
        url: `${ORIGIN}/directory/add`,
        title: 'Add listing',
        summary: 'Add a well-known listing to the directory.',
      }),
      page({
        url: `${ORIGIN}/product/1`,
        title: 'Blue-widget',
        summary: 'A mid-range product with a 30-day return window.',
        controls: [{ kind: 'button', label: 'Add to cart' }],
      }),
    ], { siteType: 'ecommerce' });
    expect(hasQuantityControl({
      inputs: [],
      forms: [],
      controls: [{ kind: 'link', label: 'View profile' }],
    })).toBe(false);
    const items = deterministicSuggestions({ run: emptyRun({ startUrl: `${ORIGIN}/directory` }), siteMap: map });
    expect(items.some(item => /quantity control/i.test(item.title))).toBe(false);
  });

  it('emits a quantity suggestion only when a qty field or paired stepper is present', () => {
    const map = site([
      page({
        url: `${ORIGIN}/cart`,
        title: 'Cart',
        summary: 'Review items before checkout.',
        inputs: [{ type: 'number', name: 'qty', label: 'Quantity' }],
        controls: [
          { kind: 'button', label: '+' },
          { kind: 'button', label: '−' },
        ],
      }),
    ], { siteType: 'ecommerce' });
    const items = deterministicSuggestions({ run: emptyRun({ startUrl: `${ORIGIN}/cart` }), siteMap: map });
    expect(items.some(item => item.ruleId === 'quantity-guardrail' || /quantity control/i.test(item.title))).toBe(true);
  });

  it('collapses the same heuristic across five pages and leaves room for other categories', () => {
    const pages = [1, 2, 3, 4, 5].map(n => page({
      url: `${ORIGIN}/product/${n}`,
      title: `Product ${n}`,
      summary: 'Catalog item.',
      controls: [{ kind: 'button', label: '' }],
      inputs: [{ type: 'text', name: `note-${n}` }],
    }));
    const map = site([
      ...pages,
      page({
        url: `${ORIGIN}/search`,
        title: 'Search',
        summary: 'Search the catalog. No results.',
        controls: [{ kind: 'button', label: 'Search' }],
      }),
    ], { siteType: 'ecommerce' });
    const items = deterministicSuggestions({
      run: emptyRun({ startUrl: `${ORIGIN}/product/1` }),
      siteMap: map,
    });
    const iconNotes = items.filter(item => /icon-only control/i.test(item.title));
    expect(iconNotes).toHaveLength(1);
    expect(iconNotes[0].evidence).toMatch(/also seen on \d+ other pages/);
    expect(new Set(items.map(item => item.ruleId || item.title)).size).toBe(items.length);
    expect(new Set(items.map(item => item.category)).size).toBeGreaterThan(1);
    const collapsed = collapseThemes([
      suggestion({ title: 'Icon-only control has no accessible name', pageUrl: `${ORIGIN}/product/1`, evidence: 'Observed empty icon button on product 1.', ruleId: 'icon-only-control' }),
      suggestion({ title: 'Icon-only control has no accessible name', pageUrl: `${ORIGIN}/product/2`, evidence: 'Observed empty icon button on product 2.', ruleId: 'icon-only-control' }),
    ]);
    expect(collapsed).toHaveLength(1);
  });
});

describe('non-blocking CI guarantee', () => {
  it('exits 0 when there are 0 verified bugs and 5 high-priority suggestions', async () => {
    const qaSuggestions = Array.from({ length: 5 }, (_, i) => suggestion({
      title: `High note ${i}`,
      pageUrl: `${ORIGIN}/`,
      evidence: `Observed issue ${i} on the start page during this run.`,
      priority: 'high',
    }));
    const run = emptyRun({ qaSuggestions, outcome: 'clean' });
    expect(run.bugs).toHaveLength(0);
    expect(run.qaSuggestions).toHaveLength(5);
    expect(blockingBugExitCode(run)).toBe(0);
    const triaged = triage(run, { pagesVisited: 1, publicScreens: 1 });
    expect(triaged.bugs).toHaveLength(0);
    expect(triaged.stats.bugsCritical + triaged.stats.bugsMajor + triaged.stats.bugsMinor).toBe(0);
    expect(triaged.qaSuggestions).toHaveLength(5);
  });

  it('does not copy advisory suggestions into bugs or style-note suggestions', async () => {
    const map = site([
      page({
        url: `${ORIGIN}/`,
        title: 'Home',
        summary: 'Search docs.',
        inputs: [{ type: 'text', name: 'q' }],
        controls: [{ kind: 'button', label: '' }],
      }),
    ]);
    const attached = await attachPersonaAndSuggestions(emptyRun(), { siteMap: map, suggestions: true });
    expect(attached.persona?.id).toBe('senior-qa');
    expect(attached.qaSuggestionSource?.source).toBe('deterministic');
    expect(attached.bugs).toEqual([]);
    expect(attached.suggestions).toBeUndefined();
    expect((attached.qaSuggestions ?? []).every(item => item.pageUrl && item.evidence)).toBe(true);
    const optedOut = await attachPersonaAndSuggestions(attached, { siteMap: map, suggestions: false });
    expect(optedOut.qaSuggestions).toBeUndefined();
    expect(optedOut.persona?.id).toBe('senior-qa');
  });
});

describe('advisory suggestion rendering', () => {
  const persona = { id: 'senior-qa' as const, name: 'Senior QA', detectedDomains: ['forms-onboarding'] };
  const items = [suggestion({
    title: 'Contact form fields lack accessible names',
    pageUrl: `${ORIGIN}/contact`,
    evidence: 'Crawl of /contact recorded unlabeled fields: email, message.',
    priority: 'high',
    category: 'accessibility',
  })];
  const run = emptyRun({ startUrl: `${ORIGIN}/contact`, qaSuggestions: items, persona, bugs: [] });

  it('renders a distinct CLI, Markdown, and HTML section', () => {
    const cli = renderAdvisoryCli(items, persona);
    const markdown = renderAdvisoryMarkdown(items, persona);
    const html = renderAdvisoryHtml(items, persona);
    expect(cli).toContain(ADVISORY_HEADING);
    expect(cli).toContain('not bugs');
    expect(markdown).toContain(`## ${ADVISORY_HEADING}`);
    expect(html).toContain('advisory-qa-suggestions');
    expect(html).toContain(ADVISORY_HEADING);
    const mdReport = renderRunMarkdown(run);
    const htmlReport = renderRunHtml(run);
    expect(mdReport).toContain('## Verified Bugs');
    expect(mdReport).toContain(ADVISORY_HEADING);
    expect(htmlReport).toContain('Verified Bugs');
    expect(htmlReport).toContain(ADVISORY_HEADING);
    const json = JSON.parse(JSON.stringify(run));
    expect(json.persona.id).toBe('senior-qa');
    expect(json.qaSuggestions[0].title).toMatch(/Contact form/);
    expect(json.bugs).toEqual([]);
  });
});

describe('document title facts and rich telemetry', () => {
  it('never treats a /product/1 path segment as documentTitle or a title suggestion', async () => {
    expect(capturedDocumentTitle(`${ORIGIN}/product/1`, '1')).toBeUndefined();
    expect(capturedDocumentTitle(`${ORIGIN}/product/1`, '1', 'Canvas Tote Bag · Bench App')).toBe('Canvas Tote Bag · Bench App');
    const map = site([
      page({
        url: `${ORIGIN}/product/1`,
        title: '1',
        summary: 'Product detail.',
        controls: [{ kind: 'button', label: 'Add to cart' }],
      }),
    ], { siteType: 'ecommerce' });
    const run = emptyRun({ startUrl: `${ORIGIN}/product/1` });
    const telemetry = buildSuggestionTelemetry(run, map, ['ecommerce']);
    const encoded = JSON.stringify(telemetry);
    expect(encoded).not.toMatch(/"documentTitle":"1"/);
    expect(encoded).not.toMatch(/"title":"1"/);
    const bogus = parseLlmSuggestions({
      suggestions: [{
        title: 'The page title is just 1',
        category: 'ux-clarity',
        priority: 'medium',
        pageUrl: `${ORIGIN}/product/1`,
        evidence: 'The page title is just \'1\' on /product/1.',
        recommendation: 'Use a descriptive document title.',
        whyItMatters: 'A numeric title is unclear in the browser tab.',
      }],
    }, run, map, 'ecommerce');
    expect(bogus).toHaveLength(0);
    const items = deterministicSuggestions({ run, siteMap: map });
    expect(items.some(item => /page title is just/i.test(`${item.title} ${item.evidence}`))).toBe(false);
  });

  it('feeds rich observed telemetry into the prompt and merges 3-5 diverse suggestions', async () => {
    const map = site([
      page({
        url: `${ORIGIN}/product/1`,
        title: 'Canvas Tote Bag · Bench App',
        documentTitle: 'Canvas Tote Bag · Bench App',
        summary: 'Product detail with add to cart.',
        headings: ['Canvas Tote Bag'],
        landmarks: ['main', 'nav'],
        inputs: [{ type: 'number', name: 'qty', label: 'Quantity', required: true }],
        controls: [
          { kind: 'button', label: 'Add to cart' },
          { kind: 'button', label: '' },
        ],
        forms: [{
          action: `${ORIGIN}/cart`,
          method: 'post',
          fields: ['qty'],
          inputs: [{ type: 'number', name: 'qty', label: 'Quantity', required: true }],
          submitLabel: 'Add to cart',
        }],
      }),
      page({
        url: `${ORIGIN}/search`,
        title: 'Search · Bench App',
        documentTitle: 'Search · Bench App',
        summary: 'Search the catalog. No results.',
        headings: ['Search'],
        landmarks: ['main', 'search'],
        controls: [{ kind: 'button', label: 'Search' }],
        inputs: [{ type: 'search', name: 'q', label: 'Search', autocomplete: 'off' }],
      }),
      page({
        url: `${ORIGIN}/login`,
        title: 'Sign in · Bench App',
        documentTitle: 'Sign in · Bench App',
        summary: 'Account sign-in.',
        headings: ['Sign in'],
        landmarks: ['main'],
        authGated: true,
        inputs: [
          { type: 'email', name: 'email', required: true },
          { type: 'password', name: 'password', required: true },
        ],
        forms: [{
          action: `${ORIGIN}/login`,
          method: 'post',
          fields: ['email', 'password'],
          inputs: [
            { type: 'email', name: 'email', required: true },
            { type: 'password', name: 'password', required: true },
          ],
          submitLabel: 'Sign in',
        }],
      }),
    ], { siteType: 'ecommerce', authSurfaces: ['/login'] });
    const run = emptyRun({
      startUrl: `${ORIGIN}/product/1`,
      flows: [{
        flowId: 'open-product',
        name: 'Open product',
        description: 'Open the tote bag.',
        kind: 'happy_path',
        startUrl: `${ORIGIN}/product/1`,
        status: 'passed',
        steps: [{ index: 1, action: 'Open product', status: 'passed', observation: 'Product heading Canvas Tote Bag is visible.' }],
        durationMs: 10,
        bugIds: [],
      }],
    });
    const telemetry = buildSuggestionTelemetry(run, map, ['ecommerce']);
    const encoded = JSON.stringify(telemetry);
    expect(encoded).toContain('Canvas Tote Bag · Bench App');
    expect(encoded).toContain('"required":true');
    expect(encoded).toContain('"autocomplete":"off"');
    expect(encoded).toContain('Add to cart');
    expect(encoded).toContain('Canvas Tote Bag');
    expect(encoded).toContain('testedFlows');
    expect(encoded).toContain('verifiedIssues');
    expect(encoded).not.toMatch(/"documentTitle":"1"/);

    const prompts: string[] = [];
    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON(opts) {
        prompts.push(`${opts.system || ''}\n${opts.prompt}`);
        return {
          suggestions: [
            {
              title: 'Quantity field has no observed min or max',
              category: 'state-resilience',
              priority: 'medium',
              pageUrl: `${ORIGIN}/product/1`,
              evidence: 'Product page listed a required number input named qty and an Add to cart button.',
              recommendation: 'Clamp quantity at 1 and disable decrement at the floor.',
              whyItMatters: 'Unbounded quantity is a cart and pricing surprise.',
            },
            {
              title: 'Search empty result has no recovery action',
              category: 'error-handling',
              priority: 'medium',
              pageUrl: `${ORIGIN}/search`,
              evidence: 'Search page summary said No results and listed a Search control with no Clear action.',
              recommendation: 'Say that nothing matched and offer Clear.',
              whyItMatters: 'A blank result looks like a broken search.',
            },
            {
              title: 'Login fields lack accessible names',
              category: 'accessibility',
              priority: 'high',
              pageUrl: `${ORIGIN}/login`,
              evidence: 'Login crawl listed email and password inputs with no label.',
              recommendation: 'Associate visible labels with the email and password fields.',
              whyItMatters: 'Unlabelled login fields block assistive tech.',
            },
            {
              title: 'Icon-only control has no accessible name',
              category: 'ux-clarity',
              priority: 'high',
              pageUrl: `${ORIGIN}/product/1`,
              evidence: 'Product page crawl recorded a button whose visible label is empty.',
              recommendation: 'Give the icon button an aria-label.',
              whyItMatters: 'Icon-only controls are ambiguous on mobile.',
            },
          ],
        };
      },
    };
    const synthesised = await synthesiseSuggestionsDetailed({ run, siteMap: map, llm });
    const prompt = prompts.join('\n');
    expect(prompt).toContain('Canvas Tote Bag · Bench App');
    expect(prompt).toContain('Do not invent a route, control, missing label, or missing <title>');
    expect(prompt).toContain('plain-English sentence');
    expect(prompt).toContain('- /product/1.');
    expect(prompt).not.toMatch(/"documentTitle":"1"/);
    expect(prompt).not.toContain('"styleNotes"');
    expect(synthesised.source.source).toBe('llm+deterministic');
    expect(synthesised.suggestions.length).toBeGreaterThanOrEqual(3);
    expect(synthesised.suggestions.length).toBeLessThanOrEqual(5);
    expect(new Set(synthesised.suggestions.map(item => item.category)).size).toBeGreaterThanOrEqual(3);
  });

  it('sanitizes raw styleNotes JSON into plain-English evidence', async () => {
    const raw = 'styleNotes: {"kind":"description","pageUrl":"http://127.0.0.1:3100/product/1","detail":"No meta description."}';
    expect(sanitizeEvidence(raw)).toBe('No meta description on /product/1');
    const formatted = formatSuggestionTelemetry({
      startUrl: `${ORIGIN}/product/1`,
      domains: ['ecommerce'],
      pages: [{ url: `${ORIGIN}/product/1`, summary: 'Product detail.' }],
      testedFlows: [],
      verifiedIssues: [],
      styleNotes: [{ kind: 'description', pageUrl: `${ORIGIN}/product/1`, detail: 'No meta description.' }],
      networkAnomalies: [],
    });
    expect(formatted).toContain('No meta description on /product/1');
    expect(formatted).not.toContain('styleNotes');
    expect(formatted).not.toContain('"kind"');

    const map = site([page({ url: `${ORIGIN}/product/1`, title: 'Canvas Tote Bag · Bench App', summary: 'Product detail.' })]);
    const parsed = parseLlmSuggestions({
      suggestions: [{
        title: 'Product page has no meta description',
        category: 'ux-clarity',
        priority: 'low',
        pageUrl: `${ORIGIN}/product/1`,
        evidence: raw,
        recommendation: 'Add a concise meta description for the product page.',
        whyItMatters: 'Search snippets and shared links otherwise show no summary.',
      }],
    }, emptyRun({ startUrl: `${ORIGIN}/product/1` }), map, 'ecommerce');
    expect(parsed).toHaveLength(1);
    expect(parsed[0].evidence).toBe('No meta description on /product/1');
    expect(parsed[0].evidence).not.toContain('styleNotes');
    expect(parsed[0].evidence).not.toContain('{');
  });
});

describe('production accuracy regressions', () => {
  it('keeps the English word password and redacts only secret values', () => {
    expect(redactSecrets('Forgot Your Password?')).toBe('Forgot Your Password?');
    expect(redactSecrets('Password managers skip fields without autocomplete.')).toContain('Password managers');
    expect(redactSecrets('bad passwords stay visible as prose')).toContain('passwords');
    expect(redactSecrets('password=hunter2 token=abc Bearer abc.def sk-abcdefgh')).toContain('[redacted]');
    expect(redactSecrets('password=hunter2')).not.toContain('hunter2');
    const parsed = parseLlmSuggestions({
      suggestions: [{
        title: 'Forgot Your Password link is unclear',
        category: 'ux-clarity',
        priority: 'low',
        pageUrl: `${ORIGIN}/signin`,
        evidence: 'Sign-in page showed the link text Forgot Your Password.',
        recommendation: 'Keep the Forgot Your Password label specific.',
        whyItMatters: 'Password managers and recovery both depend on clear password wording.',
      }],
    }, emptyRun({ startUrl: `${ORIGIN}/signin` }), site([page({ url: `${ORIGIN}/signin`, title: 'Sign in', summary: 'Sign in.' })]), 'forms-onboarding');
    expect(parsed[0]?.evidence).toContain('Forgot Your Password');
    expect(parsed[0]?.whyItMatters).toContain('Password managers');
    expect(parsed[0]?.evidence).not.toContain('[redacted]');
  });

  it('does not treat Continue with Google as a multi-step wizard', () => {
    const map = site([
      page({
        url: `${ORIGIN}/signin`,
        title: 'Sign in',
        summary: 'Sign in to continue. Continue with Google. Continue with GitHub.',
        forms: [{
          action: `${ORIGIN}/signin`,
          method: 'post',
          fields: ['email', 'password'],
          inputs: [
            { type: 'email', name: 'email', label: 'Email', autocomplete: 'email' },
            { type: 'password', name: 'password', label: 'Password', autocomplete: 'password' },
          ],
          submitLabel: 'Sign in',
        }],
        controls: [
          { kind: 'button', label: 'Continue with Google' },
          { kind: 'button', label: 'Continue with GitHub' },
        ],
      }),
    ]);
    const items = deterministicSuggestions({ run: emptyRun({ startUrl: `${ORIGIN}/signin` }), siteMap: map });
    expect(items.some(item => /Back control/i.test(item.title))).toBe(false);
  });

  it('does not treat size tokens such as S as icon-only controls', () => {
    expect(isIconOnlyLabel('S')).toBe(false);
    expect(isIconOnlyLabel('XL')).toBe(false);
    expect(isIconOnlyLabel('2')).toBe(false);
    expect(isIconOnlyLabel('')).toBe(true);
    expect(isIconOnlyLabel('×')).toBe(true);
    const map = site([
      page({
        url: `${ORIGIN}/shop`,
        title: 'Shop',
        summary: 'Filter by size.',
        controls: [
          { kind: 'link', label: 'S', href: `${ORIGIN}/shop?size=s` },
          { kind: 'link', label: 'M', href: `${ORIGIN}/shop?size=m` },
          { kind: 'button', label: '' },
        ],
      }),
    ], { siteType: 'ecommerce' });
    const items = deterministicSuggestions({ run: emptyRun({ startUrl: `${ORIGIN}/shop` }), siteMap: map });
    const icon = items.filter(item => /Icon-only control/i.test(item.title));
    expect(icon).toHaveLength(1);
    expect(icon[0].evidence).toMatch(/\(empty\)/);
    expect(icon[0].evidence).not.toMatch(/label is "S"/);
  });

  it('emits missing autocomplete only when identity inputs lack the attribute', () => {
    const present = site([
      page({
        url: `${ORIGIN}/signin`,
        title: 'Sign in',
        summary: 'Sign in.',
        inputs: [
          { type: 'email', name: 'email', label: 'Email', autocomplete: 'email' },
          { type: 'password', name: 'password', label: 'Password', autocomplete: 'password' },
        ],
        forms: [{
          action: `${ORIGIN}/signin`,
          method: 'post',
          fields: ['email', 'password'],
          inputs: [
            { type: 'email', name: 'email', label: 'Email', autocomplete: 'email' },
            { type: 'password', name: 'password', label: 'Password', autocomplete: 'password' },
          ],
          submitLabel: 'Sign in',
        }],
      }),
    ]);
    const withNote = emptyRun({
      startUrl: `${ORIGIN}/signin`,
      suggestions: [{
        pageUrl: `${ORIGIN}/signin`,
        title: 'Missing autocomplete',
        detail: 'autocomplete attribute must be used correctly',
        kind: 'autocomplete',
        severity: 'info',
      }],
    });
    expect(deterministicSuggestions({ run: withNote, siteMap: present }).some(item => /missing autocomplete/i.test(item.title))).toBe(false);

    const absent = site([
      page({
        url: `${ORIGIN}/signin`,
        title: 'Sign in',
        summary: 'Sign in.',
        inputs: [{ type: 'email', name: 'email', label: 'Email' }],
        forms: [{
          action: `${ORIGIN}/signin`,
          method: 'post',
          fields: ['email'],
          inputs: [{ type: 'email', name: 'email', label: 'Email' }],
          submitLabel: 'Sign in',
        }],
      }),
    ]);
    expect(deterministicSuggestions({ run: emptyRun({ startUrl: `${ORIGIN}/signin` }), siteMap: absent }).some(item => /missing autocomplete/i.test(item.title))).toBe(true);
  });

  it('deduplicates repeated search controls in LLM telemetry and forbids absence claims', async () => {
    const map = site([
      page({
        url: `${ORIGIN}/`,
        title: 'Home',
        summary: 'Shop home.',
        inputs: [
          { type: 'search', name: 'q', label: 'Search', id: 'header-search' },
          { type: 'search', name: 'q', label: 'Search', id: 'header-search' },
        ],
        controls: [
          { kind: 'button', label: 'Search' },
          { kind: 'button', label: 'Search' },
        ],
      }),
    ]);
    const telemetry = buildSuggestionTelemetry(emptyRun(), map, ['ecommerce']);
    const observed = (telemetry.pages as Array<{ inputs: unknown[]; controls: unknown[] }>)[0];
    expect(observed.inputs).toHaveLength(1);
    expect(observed.controls).toHaveLength(1);

    const prompts: string[] = [];
    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON(opts) {
        prompts.push(`${opts.system || ''}\n${opts.prompt}`);
        return { suggestions: [] };
      },
    };
    await synthesiseSuggestionsDetailed({ run: emptyRun(), siteMap: map, llm });
    const prompt = prompts.join('\n');
    expect(prompt).toContain('NEVER claim a link, section, or control is missing from the page');
    expect(prompt).toContain('Only comment on what WAS explicitly observed');
    expect(prompt.match(/button "Search"/g)?.length ?? 0).toBe(1);
  });
});

describe('advisory suggestion noise filters', () => {
  const signin = `${ORIGIN}/signin`;

  function authNegRun(): RunResult {
    return emptyRun({
      startUrl: signin,
      flows: [{
        flowId: 'auth-neg-wrong-password',
        name: 'Wrong password is rejected',
        description: 'Negative sign-in probe.',
        kind: 'edge_case',
        startUrl: signin,
        status: 'passed',
        steps: [{
          index: 1,
          action: 'Submit the sign-in form with an invalid password',
          status: 'passed',
          observation: 'Please enter the correct login details',
          consoleErrors: [{ level: 'error', message: 'Failed to load resource: the server responded with a status of 401 (Unauthorized)' }],
          networkFailures: [{ url: `${ORIGIN}/api/auth`, method: 'POST', status: 401 }],
        }],
        bugIds: [],
        durationMs: 800,
      }],
    });
  }

  it('suppresses expected 401/403 noise from a passed negative login probe', () => {
    const run = authNegRun();
    const map = site([
      page({
        url: signin,
        title: 'Sign in',
        summary: 'Login form.',
        inputs: [{ type: 'email', name: 'email', label: 'Email' }, { type: 'password', name: 'password', label: 'Password' }],
      }),
    ]);
    const items = deterministicSuggestions({ run, siteMap: map });
    expect(items.some(item => /401|403|same-run network request failed|console error/i.test(`${item.title} ${item.evidence}`))).toBe(false);

    const llmNoise = filterSuggestions([
      suggestion({
        title: 'Clarify the sign-in failure response',
        pageUrl: signin,
        evidence: 'POST /api/auth returned HTTP 401 during the invalid-password probe.',
        category: 'error-handling',
      }),
      suggestion({
        title: 'A same-run network request failed',
        pageUrl: signin,
        evidence: 'POST /api/auth 401',
        category: 'state-resilience',
      }),
      suggestion({
        title: 'Page logged a console error during the run',
        pageUrl: signin,
        evidence: 'Console error on /signin: Failed to load resource: the server responded with a status of 401',
        category: 'testability',
      }),
    ], run, map);
    expect(llmNoise).toHaveLength(0);
    expect(isExpectedAuthNoiseSuggestion({
      title: 'Clarify the sign-in failure response',
      pageUrl: signin,
      evidence: 'POST /api/auth returned HTTP 401',
      recommendation: 'Show a clearer error.',
      whyItMatters: 'Users need to know why sign-in failed.',
    }, run)).toBe(true);
  });

  it('suppresses expected 401 noise when the passed probe records an in-page error', () => {
    const signinUrl = 'https://app.monkeytest.ai/signin';
    const run = emptyRun({
      startUrl: signinUrl,
      flows: [
        {
          flowId: 'auth-neg-wrong-password',
          name: 'Reject a wrong sign-in password',
          description: 'One wrong-password attempt at https://app.monkeytest.ai/signin using a synthetic address.',
          kind: 'edge_case',
          startUrl: signinUrl,
          status: 'passed',
          steps: [{
            index: 1,
            action: 'Fill the email field, fill the password with a synthetic value, and click Sign in',
            status: 'passed',
            observation: 'An in-page error was shown and the auth request was rejected, the URL stayed on the auth page, and there was no HTTP 5xx or uncaught page error.',
            networkFailures: [{ url: 'https://api.monkeytest.ai/api/auth', method: 'POST', status: 401 }],
          }],
          bugIds: [],
          durationMs: 900,
        },
        {
          flowId: 'check-console',
          name: 'Page checks',
          description: 'Console and network checks.',
          kind: 'visual',
          startUrl: signinUrl,
          status: 'passed',
          steps: [{
            index: 0,
            action: 'Open the sign-in page',
            status: 'passed',
            observation: 'The sign-in page loaded.',
            consoleErrors: [{ level: 'error', message: 'Failed to load resource: the server responded with a status of 401' }],
          }],
          bugIds: [],
          durationMs: 400,
        },
      ],
    });
    const map = site([
      page({
        url: signinUrl,
        title: 'Sign in',
        summary: 'Login form.',
        inputs: [{ type: 'email', name: 'email', label: 'Email' }, { type: 'password', name: 'password', label: 'Password' }],
      }),
    ]);
    const items = deterministicSuggestions({ run, siteMap: map });
    expect(items.some(item => /401|403|same-run network request failed|console error/i.test(`${item.title} ${item.evidence}`))).toBe(false);
    const telemetry = JSON.stringify(buildSuggestionTelemetry(run, map, ['saas-app']));
    expect(telemetry).not.toMatch(/"status":401/);

    const leaked = filterSuggestions([
      suggestion({
        title: 'Show a clear, non-revealing message after a failed sign-in attempt',
        pageUrl: signinUrl,
        evidence: 'POST https://api.monkeytest.ai/api/auth returned 401 after the wrong-password probe.',
        recommendation: 'Show a clear, non-revealing message after a failed sign-in attempt.',
        category: 'error-handling',
      }),
      suggestion({
        title: 'A same-run network request failed',
        pageUrl: signinUrl,
        evidence: 'POST https://api.monkeytest.ai/api/auth 401',
        category: 'state-resilience',
      }),
      suggestion({
        title: 'Page logged a console error during the run',
        pageUrl: signinUrl,
        evidence: 'Console error on /signin: Failed to load resource: the server responded with a status of 401',
        category: 'testability',
      }),
    ], run, map);
    expect(leaked).toHaveLength(0);
  });

  it('still reports a 401 when the negative login UI did not surface an error', () => {
    const run = emptyRun({
      startUrl: signin,
      flows: [{
        flowId: 'auth-neg-wrong-password',
        name: 'Wrong password is rejected',
        description: 'Negative sign-in probe.',
        kind: 'edge_case',
        startUrl: signin,
        status: 'passed',
        steps: [{
          index: 1,
          action: 'Submit the sign-in form with an invalid password',
          status: 'passed',
          observation: 'The form submitted and the page stayed on /signin.',
          networkFailures: [{ url: `${ORIGIN}/api/auth`, method: 'POST', status: 401 }],
        }],
        bugIds: [],
        durationMs: 800,
      }],
    });
    const items = deterministicSuggestions({ run, siteMap: site([page({ url: signin, title: 'Sign in', summary: 'Login form.' })]) });
    expect(items.some(item => item.ruleId === 'network-request-failed')).toBe(true);
  });

  it('never turns an inconclusive skeleton-miss flow into site-blaming advice', () => {
    const about = 'https://bananabeings.com/about';
    const run = emptyRun({
      startUrl: about,
      flows: [{
        flowId: 'track-order',
        name: 'Open Track order',
        description: 'Follow the Track order link.',
        kind: 'happy_path',
        startUrl: about,
        status: 'inconclusive',
        steps: [{
          index: 1,
          action: 'Click Track order',
          status: 'skipped',
          observation: "No 'Track order' link appears in the visible skeleton",
          error: 'locator-unresolved',
        }],
        bugIds: [],
        durationMs: 400,
      }],
    });
    const map = site([
      page({
        url: about,
        title: 'About',
        summary: 'About the shop.',
        controls: [{ kind: 'link', label: 'Track order', href: 'https://bananabeings.com/track/missing' }],
      }),
    ]);
    const telemetry = JSON.stringify(buildSuggestionTelemetry(run, map, ['ecommerce']));
    expect(telemetry).not.toContain("No 'Track order' link appears in the visible skeleton");
    const kept = filterSuggestions([
      suggestion({
        title: 'Track order lacks a stable data-testid hook',
        pageUrl: about,
        evidence: "No 'Track order' link appears in the visible skeleton, so the control has no labelled data-testid.",
        recommendation: 'Add a stable data-testid to Track order.',
        category: 'testability',
      }),
    ], run, map);
    expect(kept).toHaveLength(0);
    expect(isEngineInternalMissSuggestion({
      title: 'Track order lacks a stable data-testid hook',
      pageUrl: about,
      evidence: "No 'Track order' link appears in the visible skeleton",
      recommendation: 'Add a data-testid.',
      whyItMatters: 'Tests cannot find the control.',
    }, run, map)).toBe(true);
  });

  it('passes the charter into suggestion synthesis and drops advice that contradicts a stated non-goal', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON(opts) {
        prompts.push(`${opts.system || ''}\n${opts.prompt}`);
        return {
          suggestions: [{
            title: 'Checkout button needs a clearer label',
            category: 'conversion-friction',
            priority: 'medium',
            pageUrl: `${ORIGIN}/cart`,
            evidence: 'Crawl of /cart recorded a Checkout button.',
            recommendation: 'Rename Checkout and test the payment step.',
            whyItMatters: 'Shoppers stall at checkout.',
          }],
        };
      },
    };
    const map = site([
      page({
        url: `${ORIGIN}/cart`,
        title: 'Cart',
        summary: 'Cart with checkout.',
        controls: [{ kind: 'button', label: 'Checkout' }],
      }),
    ]);
    const result = await synthesiseSuggestionsDetailed({
      run: emptyRun({ startUrl: `${ORIGIN}/cart` }),
      siteMap: map,
      llm,
      context: 'Focus on cart quantity. Checkout is out of scope.',
    });
    const prompt = prompts.join('\n');
    expect(prompt).toContain('<application_context>');
    expect(prompt).toContain('Checkout is out of scope');
    expect(result.suggestions.some(item => /checkout/i.test(`${item.title} ${item.recommendation}`))).toBe(false);
  });

  it('does not treat public Log in / Sign up nav as an auth wall', () => {
    const home = 'https://www.bananabeings.com/';
    const map = site([
      page({
        url: home,
        title: 'Banana Beings',
        summary: 'Public apparel storefront with shop and about pages.',
        authGated: true,
        controls: [
          { kind: 'link', label: 'Log in', href: `${home}about` },
          { kind: 'link', label: 'Sign up', href: `${home}about` },
          { kind: 'link', label: 'Shop', href: `${home}shop?g=men&c=vest` },
        ],
      }),
      page({
        url: `${home}about`,
        title: 'About',
        summary: 'About the store.',
        controls: [
          { kind: 'link', label: 'Log in', href: `${home}about` },
          { kind: 'link', label: 'Sign up', href: `${home}about` },
        ],
      }),
    ], { siteType: 'ecommerce', authSurfaces: ['Log in (/about)', 'Sign up (/about)', 'Log in (/shop?g=men&c=vest)'] });
    expect(isGenuineAuthWallPage(map.pages[0])).toBe(false);
    expect(observedAuthWallPage(map, emptyRun({ startUrl: home }))).toBeUndefined();
    const items = deterministicSuggestions({ run: emptyRun({ startUrl: home }), siteMap: map });
    expect(items.some(item => /auth wall was observed/i.test(item.title))).toBe(false);
    const kept = filterSuggestions([
      suggestion({
        title: 'Auth wall was observed; confirm session expiry is explained',
        pageUrl: home,
        evidence: 'Crawl marked https://www.bananabeings.com/ as auth-gated and noted surfaces: Log in (/about), Sign up (/about).',
        category: 'security-hygiene',
        ruleId: 'auth-session-expiry',
      }),
    ], emptyRun({ startUrl: home }), map);
    expect(kept).toHaveLength(0);
  });

  it('still emits the session-expiry note for a real sign-in gate', () => {
    const login = `${ORIGIN}/signin`;
    const map = site([
      page({
        url: login,
        title: 'Sign in',
        summary: 'Account sign-in form.',
        headings: ['Sign in'],
        authGated: false,
        inputs: [{ type: 'email', name: 'email' }, { type: 'password', name: 'password' }],
        forms: [{
          action: login,
          method: 'post',
          fields: ['email', 'password'],
          inputs: [{ type: 'email', name: 'email' }, { type: 'password', name: 'password' }],
          submitLabel: 'Sign in',
        }],
        controls: [{ kind: 'button', label: 'Sign in' }],
      }),
    ], { authSurfaces: ['Sign in (/signin)'] });
    expect(isGenuineAuthWallPage(map.pages[0])).toBe(true);
    expect(observedAuthWallPage(map)?.url).toBe(login);
    const kept = filterSuggestions([
      suggestion({
        title: 'Auth wall was observed; confirm session expiry is explained',
        pageUrl: login,
        evidence: 'Crawl observed an auth wall at the sign-in page with a password field.',
        category: 'security-hygiene',
        ruleId: 'auth-session-expiry',
      }),
    ], emptyRun({ startUrl: login }), map);
    expect(kept.some(item => /auth wall was observed/i.test(item.title))).toBe(true);
  });
});
