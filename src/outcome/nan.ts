/**
 * Distinguish a rendered NaN total from documentation prose that mentions NaN.
 *
 * `$NaN`, `Total: NaN`, and a short metric node whose text is `NaN` are
 * defects. A sentence such as "SAVE20 makes cart total NaN" is not.
 */

const LABELED_NAN = /\b(?:grand\s+)?(?:total|subtotal|price|qty|quantity|amount|cost)\b\s*[:\-]?\s*\$?NaN\b/i;
const DOLLAR_NAN = /\$NaN\b/;
const PROSE = /\b(?:makes?|made|became|becomes|describ(?:e|es|ed)|historical|benchmark|defect|bug[- ]?\d+|example|e\.g\.|such as|reads?|says?|mentions?|prose|documentation)\b/i;

export function renderedNaNHit(text: string): string | undefined {
  const blob = (text || '').replace(/\s+/g, ' ').trim();
  if (!blob || !/\bNaN\b/.test(blob)) return undefined;

  const dollar = blob.match(DOLLAR_NAN);
  if (dollar && !proseWindow(blob, dollar.index ?? 0, dollar[0].length)) return dollar[0];

  const labeled = blob.match(LABELED_NAN);
  if (labeled && !proseWindow(blob, labeled.index ?? 0, labeled[0].length)) return labeled[0];

  if (/^\$?NaN$/.test(blob)) return blob;
  return undefined;
}

export function metricNodeNaN(value: string): string | undefined {
  const text = (value || '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  if (/^\$?NaN$/.test(text)) return text;
  if (text.length <= 40 && (DOLLAR_NAN.test(text) || LABELED_NAN.test(text))) {
    return renderedNaNHit(text) || text.slice(0, 40);
  }
  return undefined;
}

function proseWindow(text: string, index: number, length: number): boolean {
  const start = Math.max(0, index - 80);
  const end = Math.min(text.length, index + length + 48);
  const window = text.slice(start, end);
  if (PROSE.test(window)) return true;
  if (/`[^`]*NaN[^`]*`/.test(window)) return true;
  const sentence = window.split(/(?<=[.!?])\s+/)[0] || window;
  if (sentence.length > 48 && /\b(?:the|a|an|when|if|because|makes?)\b/i.test(sentence)) return true;
  return false;
}
