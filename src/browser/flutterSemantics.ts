/**
 * Flutter Web (CanvasKit) paints to a canvas and does not mount its
 * ARIA/HTML semantics tree until `flt-semantics-placeholder` is activated.
 * This helper is a fast no-op on ordinary pages and is safe to call on
 * every navigation, login discovery pass, and crawl snapshot.
 */

import type { Frame, Page } from 'playwright';

/** Bounded wait for Flutter to mount `<flt-semantics>` after activation. */
export const FLUTTER_SEMANTICS_WAIT_MS = 1_800;

export const CANVAS_LOGIN_DETAIL =
  'Our test couldn\'t complete the run because the sign-in fields could not be identified or filled, so that scenario was skipped. The page appears to be canvas-rendered (for example Flutter Web / CanvasKit) without standard HTML form elements. Nothing was submitted. This is not a rejected login and not a verified run.';

export interface FlutterSemanticsResult {
  flutter: boolean;
  activated: boolean;
  alreadyActive: boolean;
}

interface FrameProbe {
  flutter: boolean;
  pending: boolean;
  alreadyActive: boolean;
  hasPlaceholder: boolean;
}

/**
 * Activate Flutter Web accessibility so login discovery and crawl snapshots
 * can see mounted `<input>`, `[role="textbox"]`, and `[role="button"]` nodes.
 * Idempotent. Non-Flutter pages return after one cheap DOM check.
 */
export async function activateFlutterSemantics(
  page: Page,
  waitMs = FLUTTER_SEMANTICS_WAIT_MS,
): Promise<FlutterSemanticsResult> {
  let flutter = false;
  let activated = false;
  let alreadyActive = false;
  for (const frame of page.frames()) {
    const result = await activateFrame(frame, waitMs).catch(() => ({
      flutter: false, activated: false, alreadyActive: false,
    }));
    flutter = flutter || result.flutter;
    activated = activated || result.activated;
    alreadyActive = alreadyActive || result.alreadyActive;
  }
  return { flutter, activated, alreadyActive };
}

/**
 * True when the page is primarily canvas-rendered: Flutter Web markers, or a
 * dominant visible canvas and no standard HTML form inputs.
 */
export async function pageLooksCanvasRendered(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    const canvas = await frame.evaluate(probeCanvasRendered).catch(() => false);
    if (canvas) return true;
  }
  return false;
}

async function activateFrame(frame: Frame, waitMs: number): Promise<FlutterSemanticsResult> {
  let probe = await frame.evaluate(probeFlutterFrame).catch(() => emptyProbe());
  if (!probe.flutter && probe.pending) {
    await frame.waitForFunction(() => {
      return Boolean(document.querySelector('flutter-view, flt-glass-pane, flt-semantics-placeholder'));
    }, undefined, { timeout: Math.min(waitMs, 1_500) }).catch(() => {});
    probe = await frame.evaluate(probeFlutterFrame).catch(() => emptyProbe());
  }
  if (!probe.flutter) return { flutter: false, activated: false, alreadyActive: false };
  if (probe.alreadyActive) return { flutter: true, activated: true, alreadyActive: true };

  await frame.evaluate(clickFlutterPlaceholder).catch(() => false);
  if (!(await frame.evaluate(flutterSemanticsMounted).catch(() => false))) {
    const placeholder = frame.locator('flt-semantics-placeholder').first();
    if (await placeholder.count().catch(() => 0)) {
      await placeholder.dispatchEvent('pointerdown').catch(() => {});
      await placeholder.dispatchEvent('mousedown').catch(() => {});
      await placeholder.dispatchEvent('mouseup').catch(() => {});
      await placeholder.dispatchEvent('click').catch(() => {});
      await placeholder.click({ force: true, timeout: 400 }).catch(() => {});
    }
  }

  const mounted = await frame.waitForFunction(flutterSemanticsMounted, undefined, { timeout: waitMs })
    .then(() => true)
    .catch(() => false);
  return { flutter: true, activated: mounted, alreadyActive: false };
}

function emptyProbe(): FrameProbe {
  return { flutter: false, pending: false, alreadyActive: false, hasPlaceholder: false };
}

/** Runs in the page. Helpers stay inside so Playwright can serialize it. */
function probeFlutterFrame(): FrameProbe {
  const pending = Boolean(document.querySelector(
    'script[src*="flutter_bootstrap"], script[src*="flutter.js"], script[src*="main.dart.js"]',
  ));
  const light = document.querySelector('flutter-view, flt-glass-pane, flt-semantics-placeholder');
  const placeholder = findPlaceholder();
  if (!light && !placeholder) {
    return { flutter: false, pending, alreadyActive: false, hasPlaceholder: false };
  }
  return {
    flutter: true,
    pending,
    alreadyActive: semanticsMounted(),
    hasPlaceholder: Boolean(placeholder),
  };

  function findPlaceholder(): Element | null {
    const node = document.querySelector('flutter-view flt-semantics-placeholder, flt-semantics-placeholder');
    if (node) return node;
    for (const host of Array.from(document.querySelectorAll('flt-glass-pane, flutter-view'))) {
      const root = host.shadowRoot;
      if (!root) continue;
      const found = root.querySelector('flt-semantics-placeholder');
      if (found) return found;
    }
    return null;
  }

  function semanticsMounted(): boolean {
    const hosts = collect('flt-semantics-host, flt-semantics');
    return hosts.some(host => {
      if (host.childElementCount > 0) return true;
      return Boolean(host.querySelector('input, button, [role="textbox"], [role="button"], flt-semantics'));
    });
  }

  function collect(selector: string): Element[] {
    const found: Element[] = Array.from(document.querySelectorAll(selector));
    for (const host of Array.from(document.querySelectorAll('flt-glass-pane, flutter-view, flt-semantics-host'))) {
      const root = host.shadowRoot;
      if (!root) continue;
      found.push(...Array.from(root.querySelectorAll(selector)));
    }
    return found;
  }
}

/** Runs in the page. */
function flutterSemanticsMounted(): boolean {
  const hosts: Element[] = Array.from(document.querySelectorAll('flt-semantics-host, flt-semantics'));
  for (const host of Array.from(document.querySelectorAll('flt-glass-pane, flutter-view, flt-semantics-host'))) {
    const root = host.shadowRoot;
    if (!root) continue;
    hosts.push(...Array.from(root.querySelectorAll('flt-semantics-host, flt-semantics')));
  }
  return hosts.some(host => {
    if (host.childElementCount > 0) return true;
    return Boolean(host.querySelector('input, button, [role="textbox"], [role="button"], flt-semantics'));
  });
}

/** Runs in the page. */
function clickFlutterPlaceholder(): boolean {
  const placeholder = findPlaceholder();
  if (!placeholder) return false;
  const el = placeholder as HTMLElement;
  const opts: MouseEventInit = { bubbles: true, cancelable: true, composed: true, view: window };
  try { el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse' })); } catch { /* older engines */ }
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.dispatchEvent(new MouseEvent('click', opts));
  if (typeof el.click === 'function') el.click();
  return true;

  function findPlaceholder(): Element | null {
    const node = document.querySelector('flutter-view flt-semantics-placeholder, flt-semantics-placeholder');
    if (node) return node;
    for (const host of Array.from(document.querySelectorAll('flt-glass-pane, flutter-view'))) {
      const root = host.shadowRoot;
      if (!root) continue;
      const found = root.querySelector('flt-semantics-placeholder');
      if (found) return found;
    }
    return null;
  }
}

/** Runs in the page. */
function probeCanvasRendered(): boolean {
  const flutter = Boolean(
    document.querySelector('flutter-view, flt-glass-pane, flt-semantics-placeholder')
    || findPlaceholder(),
  );
  const inputs = Array.from(document.querySelectorAll('input, textarea, select')).filter(el => {
    const type = ((el as HTMLInputElement).type || '').toLowerCase();
    return type !== 'hidden';
  });
  if (flutter && inputs.length === 0) return true;
  const canvases = Array.from(document.querySelectorAll('canvas')).filter(canvas => {
    const style = getComputedStyle(canvas);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const box = canvas.getBoundingClientRect();
    return box.width >= 80 && box.height >= 80;
  });
  if (!canvases.length || inputs.length > 0) return false;
  const viewport = Math.max(1, window.innerWidth * window.innerHeight);
  return canvases.some(canvas => {
    const box = canvas.getBoundingClientRect();
    return (box.width * box.height) / viewport >= 0.35;
  });

  function findPlaceholder(): Element | null {
    const node = document.querySelector('flutter-view flt-semantics-placeholder, flt-semantics-placeholder');
    if (node) return node;
    for (const host of Array.from(document.querySelectorAll('flt-glass-pane, flutter-view'))) {
      const root = host.shadowRoot;
      if (!root) continue;
      const found = root.querySelector('flt-semantics-placeholder');
      if (found) return found;
    }
    return null;
  }
}
