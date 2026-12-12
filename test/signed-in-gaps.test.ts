/**
 * Remaining signed-in crawl gaps after 0.7.2-beta.9:
 * account-area journeys, fallback notes, console text, help-form dedupe,
 * icon buttons, control counts, and named fill/press steps.
 */

import { describe, expect, it } from 'vitest';
import { judgeConsole } from '../src/checks/console.js';
import { reportSignedInNetwork, signedInConsoleEvidence } from '../src/checks/consoleReport.js';
import { preferControlLabel } from '../src/explorer/controlLabel.js';
import { signedInPageRecord } from '../src/explorer/signedInPage.js';
import type { LLM } from '../src/llm/index.js';
import { attachRunOutcome } from '../src/outcome.js';
import { ensurePublicFormFlow } from '../src/planner/forms.js';
import { plan } from '../src/planner/index.js';
import { salvageModelFlows } from '../src/planner/salvage.js';
import {
  isUnsafeSignedInControl,
  isUnsafeSignedInPath,
  signedInFlowIsUnsafe,
} from '../src/planner/signedInSafety.js';
import { composeStepAction, humanStepLabel } from '../src/trace/stepLabel.js';
import type { RunResult, SiteMap, TestFlow } from '../src/types.js';

const ORIGIN = 'https://www.bananabeings.com';
const SECRET = 'session-token-value';

function flow(id: string, startUrl: string, action: string, name = id): TestFlow {
  return {
    id,
    name,
    description: action,
    kind: 'happy_path',
    startUrl,
    steps: [{ action }],
    expectation: action,
    severityIfFails: 'major',
  };
}

function accountMap(): SiteMap {
  return {
    startUrl: `${ORIGIN}/`,
    siteType: 'ecommerce',
    summary: 'Signed-in shop.',
    pages: [
      {
        url: `${ORIGIN}/`,
        title: 'Home',
        summary: 'Shop.',
        interactive: [{ kind: 'link', label: 'Account' }],
        outboundLinks: [`${ORIGIN}/account`],
        authGated: false,
        controls: [
          { kind: 'link', label: 'Account', href: `${ORIGIN}/account` },
          { kind: 'link', label: 'Checkout', href: `${ORIGIN}/checkout` },
        ],
      },
      {
        url: `${ORIGIN}/account`,
        title: 'Account',
        summary: 'Account home.',
        interactive: [],
        outboundLinks: [`${ORIGIN}/account/orders`],
        authGated: false,
        controls: [
          { kind: 'link', label: 'Account', href: `${ORIGIN}/account` },
          { kind: 'link', label: 'Order history', href: `${ORIGIN}/account/orders` },
          { kind: 'link', label: 'Track order', href: `${ORIGIN}/account/track` },
          { kind: 'link', label: 'Profile', href: `${ORIGIN}/account/profile` },
          { kind: 'link', label: 'Settings', href: `${ORIGIN}/account/settings` },
          { kind: 'button', label: 'Log out' },
          { kind: 'link', label: 'Change password', href: `${ORIGIN}/account/password` },
          { kind: 'link', label: 'Continue', href: `${ORIGIN}/checkout` },
          { kind: 'button', label: 'Delete account' },
        ],
      },
    ],
    pendingUrls: [],
    failedUrls: [],
  };
}

describe('signed-in area journeys', () => {
  it('refuses logout, credential, payment, and checkout paths and labels', () => {
    expect(isUnsafeSignedInPath(`${ORIGIN}/account/logout`)).toBe(true);
    expect(isUnsafeSignedInPath('/account/password')).toBe(true);
    expect(isUnsafeSignedInPath('/checkout')).toBe(true);
    expect(isUnsafeSignedInPath('/payment')).toBe(true);
    expect(isUnsafeSignedInPath('/account/orders')).toBe(false);
    expect(isUnsafeSignedInPath('/account/settings')).toBe(false);
    expect(isUnsafeSignedInControl('Log out')).toBe(true);
    expect(isUnsafeSignedInControl('Change password')).toBe(true);
    expect(isUnsafeSignedInControl('Update email')).toBe(true);
    expect(isUnsafeSignedInControl('Delete account')).toBe(true);
    expect(isUnsafeSignedInControl('Pay now')).toBe(true);
    expect(isUnsafeSignedInControl('Continue', `${ORIGIN}/checkout`)).toBe(true);
    expect(isUnsafeSignedInControl('Order history')).toBe(false);
    expect(signedInFlowIsUnsafe(flow('go', `${ORIGIN}/checkout`, 'Click "Continue"', 'Continue'))).toBe(true);
  });

  it('adds account, profile, order history, and settings views and drops unsafe ones', async () => {
    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON() {
        return {
          flows: [
            {
              id: 'shop',
              name: 'Browse the shop',
              description: 'Look at a product.',
              kind: 'happy_path',
              startUrl: `${ORIGIN}/`,
              steps: [{ action: 'Click "Shop"' }],
              expectation: 'A product is shown.',
              outcomeCheck: { kind: 'url_changed' },
              severityIfFails: 'major',
            },
            {
              id: 'bye',
              name: 'Log out',
              description: 'End the session.',
              kind: 'destructive',
              startUrl: `${ORIGIN}/account`,
              steps: [{ action: 'Click "Log out"' }],
              expectation: 'The session ends.',
              outcomeCheck: { kind: 'url_changed' },
              severityIfFails: 'major',
            },
            {
              id: 'pay',
              name: 'Continue',
              description: 'Open checkout.',
              kind: 'happy_path',
              startUrl: `${ORIGIN}/account`,
              steps: [{ action: `Open ${ORIGIN}/checkout` }],
              expectation: 'Checkout opens.',
              outcomeCheck: { kind: 'url_changed' },
              severityIfFails: 'major',
            },
          ],
        };
      },
    };
    const testPlan = await plan(accountMap(), llm, {
      signedIn: true,
      includeAuthFlows: false,
      maxFlows: 6,
      pageChecks: false,
      minFlows: 0,
    });
    const account = testPlan.flows.find(item => item.id === 'signed-in-account');
    expect(account?.startUrl).toBe(`${ORIGIN}/`);
    expect(account?.steps.map(step => step.action).join(' ')).toContain('Click "Account"');
    expect(account?.outcomeCheck).toEqual({ kind: 'url_includes', value: '/account' });
    expect(testPlan.flows.some(item => item.startUrl.endsWith('/account') && /Click "Account"/.test(item.steps.map(step => step.action).join(' ')))).toBe(false);
    const orders = testPlan.flows.find(item => item.id === 'signed-in-account-orders');
    expect(orders?.startUrl).toBe(`${ORIGIN}/account`);
    expect(orders?.steps[0].action).toContain('Order history');
    expect(orders?.outcomeCheck).toEqual({ kind: 'url_includes', value: '/account/orders' });
    const profile = testPlan.flows.find(item => item.id === 'signed-in-account-profile');
    expect(profile?.startUrl).toBe(`${ORIGIN}/account`);
    expect(profile?.outcomeCheck).toEqual({ kind: 'url_includes', value: '/account/profile' });
    const blob = testPlan.flows.map(item => `${item.id} ${item.name} ${item.steps.map(step => step.action).join(' ')}`).join('\n');
    expect(blob).not.toMatch(/log out|change password|delete account|checkout|pay now/i);
    const listed = (testPlan.notes || '').match(/Added signed-in journeys \(([^)]+)\)/);
    expect(listed?.[1]).toBeTruthy();
    for (const label of (listed?.[1] || '').split(',').map(item => item.trim())) {
      expect(testPlan.flows.some(item => item.id.startsWith('signed-in-') && item.steps.some(step => step.action.includes(label)))).toBe(true);
    }
    expect(testPlan.plannerFallback).toBeUndefined();
    expect(testPlan.notes || '').not.toMatch(/could not be used/i);
    expect(testPlan.notes || '').toMatch(/Planner used the model flows/);
    expect(testPlan.notes || '').toMatch(/Dropped signed-in flow/);
  });
});

describe('signed-in journey notes', () => {
  it('does not name a Track order journey that dedupe removed', async () => {
    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON() {
        return {
          flows: [{
            id: 'track',
            name: 'Track order',
            description: 'Open tracking from the account page.',
            kind: 'happy_path',
            startUrl: `${ORIGIN}/account`,
            steps: [{ action: 'Click "Track order"' }],
            expectation: 'Tracking opens.',
            outcomeCheck: { kind: 'url_changed' },
            severityIfFails: 'major',
          }],
        };
      },
    };
    const testPlan = await plan(accountMap(), llm, {
      signedIn: true,
      includeAuthFlows: false,
      maxFlows: 6,
      pageChecks: false,
      minFlows: 0,
    });
    expect(testPlan.flows.some(item => item.id.startsWith('signed-in-') && /Track order/.test(item.steps.map(step => step.action).join(' ')))).toBe(false);
    expect(testPlan.flows.some(item => item.id === 'track')).toBe(true);
    const listed = (testPlan.notes || '').match(/Added signed-in journeys \(([^)]+)\)/);
    expect(listed?.[1] || '').not.toMatch(/Track order/);
  });
});

describe('planner notes follow plannerFallback', () => {
  it('does not call a kept plan unusable', () => {
    const run: RunResult = {
      startUrl: ORIGIN,
      startedAt: '2026-12-12T00:00:00.000Z',
      finishedAt: '2026-12-12T00:00:00.000Z',
      flows: [],
      bugs: [],
      stats: {
        flowsTotal: 0, flowsPassed: 0, flowsFailed: 0, flowsBlocked: 0, flowsInconclusive: 0,
        stepsTotal: 0, stepsPassed: 0, stepsFailed: 0,
        bugsCritical: 0, bugsMajor: 0, bugsMinor: 0,
      },
    };
    const kept = attachRunOutcome(run, {
      pagesVisited: 2,
      notes: 'Planner used the model flows. Dropped signed-in flow Log out.',
    });
    expect(kept.outcome_reason).not.toBe('llm_error');
    const fallback = attachRunOutcome(run, {
      pagesVisited: 2,
      notes: 'Planner model response could not be used in full.',
    });
    expect(fallback.outcome_reason).toBe('llm_error');
  });
});

describe('signed-in console evidence', () => {
  it('keeps a first-party error and records an ignored third-party line', () => {
    const page = `${ORIGIN}/account`;
    const judged = judgeConsole([
      {
        kind: 'console',
        message: 'TypeError: cart is undefined',
        sourceUrl: `${ORIGIN}/assets/app.js`,
      },
      {
        kind: 'console',
        message: `Failed to load resource: net::ERR_BLOCKED_BY_CLIENT ${SECRET}`,
        sourceUrl: `https://static.cloudflareinsights.com/beacon.min.js?token=${SECRET}`,
      },
      {
        kind: 'console',
        message: 'TypeError: menu is undefined',
        sourceUrl: '/assets/menu.js',
      },
    ], page);
    expect(judged.bugs.map(hit => hit.message)).toEqual([
      'TypeError: cart is undefined',
      'TypeError: menu is undefined',
    ]);
    expect(judged.ignoredHits).toHaveLength(1);
    const audit = signedInConsoleEvidence(
      judged.ignoredHits[0].message,
      judged.ignoredHits[0].sourceUrl,
      'error',
      [SECRET],
    );
    expect(audit.message).toContain('Failed to load resource');
    expect(audit.message).not.toContain(SECRET);
    expect(audit.url).toBe('/beacon.min.js');
    expect(audit.message).not.toBe('omitted while signed in');
  });

  it('records a blocked beacon failure without the omitted placeholder', () => {
    const reported = reportSignedInNetwork(
      `https://static.cloudflareinsights.com/beacon.min.js?token=${SECRET}`,
      `net::ERR_BLOCKED_BY_CLIENT ${SECRET}`,
      [SECRET],
    );
    expect(reported.url).toBe('https://static.cloudflareinsights.com/beacon.min.js');
    expect(reported.url).not.toContain(SECRET);
    expect(reported.failureText).toContain('net::ERR_BLOCKED_BY_CLIENT');
    expect(reported.failureText).not.toContain(SECRET);
    expect(reported.failureText).not.toBe('omitted while signed in');
  });

  it('keeps the message and pathname and redacts the secret', () => {
    const evidence = signedInConsoleEvidence(
      `TypeError: bad ${SECRET} at ${ORIGIN}/assets/app.js?token=${SECRET}`,
      `${ORIGIN}/assets/app.js?token=${SECRET}#session`,
      'error',
      [SECRET],
      12,
    );
    expect(evidence.message).toContain('TypeError');
    expect(evidence.message).not.toContain(SECRET);
    expect(evidence.message).toContain('[redacted]');
    expect(evidence.message).not.toContain('token=');
    expect(evidence.url).toBe('/assets/app.js');
    expect(evidence.url).not.toContain(SECRET);
    expect(evidence.message).not.toBe('omitted while signed in');
    expect(evidence.lineNumber).toBe(12);
  });
});

describe('help form duplicate', () => {
  it('does not add Submit the form on Help when the planner already sends it', async () => {
    const help = `${ORIGIN}/help`;
    const siteMap: SiteMap = {
      startUrl: `${ORIGIN}/`,
      siteType: 'ecommerce',
      summary: 'Shop.',
      pages: [
        {
          url: `${ORIGIN}/`,
          title: 'Home',
          summary: 'Shop.',
          interactive: [],
          outboundLinks: [help],
          authGated: false,
        },
        {
          url: help,
          title: 'Help',
          summary: 'Contact form.',
          interactive: [{ kind: 'form', label: 'Send message' }],
          outboundLinks: [],
          authGated: false,
          forms: [{
            action: `${ORIGIN}/api/contact`,
            method: 'post',
            fields: ['email', 'message'],
            submitLabel: 'Go',
          }],
        },
      ],
      pendingUrls: [],
      failedUrls: [],
    };
    const owned = ensurePublicFormFlow([
      flow('help-send', help, 'Click "Go"', 'Use the form'),
    ], siteMap, 4);
    expect(owned.injected).toBe(false);
    expect(owned.flows.some(item => item.name === 'Submit the form on Help')).toBe(false);

    const llm: LLM = {
      providerLabel: 'stub',
      async generateJSON() {
        return {
          flows: [{
            id: 'help-send',
            name: 'Use the form',
            description: 'Press the button the crawl listed on that page.',
            kind: 'happy_path',
            startUrl: help,
            steps: [{ action: 'Click "Go"' }],
            expectation: 'The note is accepted.',
            outcomeCheck: { kind: 'observable_response' },
            severityIfFails: 'major',
          }],
        };
      },
    };
    const testPlan = await plan(siteMap, llm, { maxFlows: 4, pageChecks: false, minFlows: 0 });
    expect(testPlan.flows.some(item => item.id === 'public-form-submit')).toBe(false);
    expect(testPlan.flows.some(item => item.name === 'Submit the form on Help')).toBe(false);
    expect(testPlan.flows.some(item => item.id === 'help-send')).toBe(true);
    expect(testPlan.notes || '').not.toMatch(/Dropped duplicate/i);
  });
});

describe('icon-only button names', () => {
  it('prefers aria-label, then title, then the glyph', () => {
    expect(preferControlLabel({ ariaLabel: 'Menu', text: '☰' })).toBe('Menu');
    expect(preferControlLabel({ title: 'Open menu' })).toBe('Open menu');
    expect(preferControlLabel({ text: '☰' })).toBe('☰');
    expect(preferControlLabel({ alt: 'Menu' })).toBe('Menu');
  });
});

describe('signed-in control counts', () => {
  it('counts every listed control, including repeated labels', () => {
    const controls = [
      ...Array.from({ length: 28 }, (_, index) => ({ kind: 'link' as const, label: `Item ${index}` })),
      ...Array.from({ length: 10 }, () => ({ kind: 'button' as const, label: 'Edit' })),
    ];
    expect(controls).toHaveLength(38);
    const page = signedInPageRecord(`${ORIGIN}/account`, { controls }, { authGated: false });
    expect(page.controls).toHaveLength(38);
    expect(page.summary).toContain('38 controls');
    expect(page.summary).not.toContain('29 controls');
  });
});

describe('fill and press step names', () => {
  it('names the control and the value intent, and does not copy a secret', () => {
    const salvaged = salvageModelFlows([{
      id: 'search-go',
      name: 'Search the shop',
      description: 'Type a query and submit it.',
      kind: 'happy_path',
      startUrl: `${ORIGIN}/`,
      steps: [
        { action: 'fill', target: 'label:Search', value: 'banana' },
        { action: 'press', target: 'Search', value: 'Enter' },
        { action: 'fill', target: 'Password', value: SECRET },
      ],
      expectation: 'Results load.',
      severityIfFails: 'major',
    }]);
    const actions = salvaged.flows[0].steps.map(step => step.action);
    expect(actions[0]).toBe('Fill the "Search" field with a search term');
    expect(actions[0]).not.toContain('banana');
    expect(actions[1]).toBe('Press Enter on the "Search" field');
    expect(actions[2]).toBe('Fill the "Password" field with a secret (redacted)');
    expect(actions.join('\n')).not.toContain(SECRET);
    expect(salvaged.flows[0].steps[2].value).toBeUndefined();
    expect(humanStepLabel({ action: 'press', tool: 'press', target: 'textbox:Email', value: 'Enter' }))
      .toBe('Press Enter on the "Email" field');
    expect(composeStepAction('Fill the "Email" field', undefined, 'person@example.com'))
      .toBe('Fill the "Email" field with a sample email');
  });
});
