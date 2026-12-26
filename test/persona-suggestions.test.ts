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
  deterministicSuggestions,
  filterSuggestions,
  hasConcreteEvidence,
  parseLlmSuggestions,
  rankAndCap,
  suggestionRestatesBug,
  synthesiseSuggestions,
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
      title: 'Form fields on Sign in lack accessible names',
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
      title: 'Form fields on Sign in lack accessible names',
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
