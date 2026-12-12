/**
 * Accessible name for an icon-only control.
 *
 * `aria-label` wins, then a label reference, then `title`, then alt text,
 * then the visible glyph (`☰`). An empty icon button is not dropped when
 * one of those names exists.
 */

export interface ControlLabelParts {
  ariaLabel?: string;
  labelledBy?: string;
  title?: string;
  alt?: string;
  text?: string;
  value?: string;
}

export function preferControlLabel(parts: ControlLabelParts): string {
  const named = clean(parts.ariaLabel)
    || clean(parts.labelledBy)
    || clean(parts.title)
    || clean(parts.alt)
    || clean(parts.text)
    || clean(parts.value);
  return named.slice(0, 80);
}

function clean(value: string | undefined): string {
  return (value || '').replace(/\s+/g, ' ').trim();
}
