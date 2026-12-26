/**
 * Render advisory QA suggestions for CLI, Markdown, and HTML reports.
 * The section is visually separate from verified bugs.
 */

import type { PersonaSummary, QaSuggestion } from './types.js';

export const ADVISORY_HEADING = 'Advisory QA Suggestions (non-blocking)';

export function renderAdvisoryCli(
  suggestions: readonly QaSuggestion[] | undefined,
  persona?: PersonaSummary,
): string {
  if (!suggestions?.length && !persona) return '';
  const lines: string[] = [];
  lines.push('');
  lines.push(ADVISORY_HEADING);
  lines.push('These notes are not bugs, do not change the bug count, and do not fail CI.');
  if (persona) {
    const domains = persona.detectedDomains.length ? persona.detectedDomains.join(', ') : 'none detected';
    lines.push(`Persona: ${persona.name} (${persona.id}). Domains: ${domains}.`);
  }
  if (!suggestions?.length) {
    lines.push('  (none)');
    return lines.join('\n');
  }
  suggestions.forEach((item, index) => {
    lines.push(`  ${index + 1}. [${item.priority}] ${item.title}`);
    lines.push(`     page: ${item.pageUrl}`);
    lines.push(`     evidence: ${item.evidence}`);
    lines.push(`     recommendation: ${item.recommendation}`);
    lines.push(`     why: ${item.whyItMatters}`);
  });
  return lines.join('\n');
}

export function renderAdvisoryMarkdown(
  suggestions: readonly QaSuggestion[] | undefined,
  persona?: PersonaSummary,
): string {
  if (!suggestions?.length && !persona) return '';
  const lines: string[] = [];
  lines.push(`## ${ADVISORY_HEADING}`);
  lines.push('');
  lines.push('These notes are **not** verified bugs. They do not change the bug count or the CI exit code.');
  lines.push('');
  if (persona) {
    const domains = persona.detectedDomains.length ? persona.detectedDomains.join(', ') : 'none detected';
    lines.push(`Persona: **${persona.name}** (\`${persona.id}\`). Domains: ${domains}.`);
    lines.push('');
  }
  if (!suggestions?.length) {
    lines.push('_None._');
    return lines.join('\n');
  }
  for (const item of suggestions) {
    lines.push(`### ${item.title}`);
    lines.push('');
    lines.push(`- Priority: \`${item.priority}\``);
    lines.push(`- Category: \`${item.category}\``);
    lines.push(`- Domain: \`${item.domain}\``);
    lines.push(`- Page: ${item.pageUrl}`);
    lines.push(`- Evidence: ${item.evidence}`);
    lines.push(`- Recommendation: ${item.recommendation}`);
    lines.push(`- Why it matters: ${item.whyItMatters}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderAdvisoryHtml(
  suggestions: readonly QaSuggestion[] | undefined,
  persona?: PersonaSummary,
): string {
  if (!suggestions?.length && !persona) return '';
  const domains = persona?.detectedDomains.length ? persona.detectedDomains.join(', ') : 'none detected';
  const items = (suggestions ?? []).map(item => `
    <article class="qa-suggestion" data-priority="${escapeHtml(item.priority)}">
      <h3>${escapeHtml(item.title)}</h3>
      <p class="meta">${escapeHtml(item.priority)} · ${escapeHtml(item.category)} · ${escapeHtml(item.domain)}</p>
      <p><strong>Page:</strong> ${escapeHtml(item.pageUrl)}</p>
      <p><strong>Evidence:</strong> ${escapeHtml(item.evidence)}</p>
      <p><strong>Recommendation:</strong> ${escapeHtml(item.recommendation)}</p>
      <p><strong>Why it matters:</strong> ${escapeHtml(item.whyItMatters)}</p>
    </article>`).join('\n');
  return `<section class="advisory-qa-suggestions" aria-label="${escapeHtml(ADVISORY_HEADING)}">
  <h2>${escapeHtml(ADVISORY_HEADING)}</h2>
  <p class="advisory-note">These notes are not verified bugs. They do not change the bug count or the CI exit code.</p>
  ${persona ? `<p class="persona">Persona: ${escapeHtml(persona.name)} (${escapeHtml(persona.id)}). Domains: ${escapeHtml(domains)}.</p>` : ''}
  ${items || '<p>(none)</p>'}
</section>`;
}

export function renderRunMarkdown(run: {
  startUrl: string;
  bugs: { title: string; severity: string }[];
  qaSuggestions?: QaSuggestion[];
  persona?: PersonaSummary;
  applicationContext?: { source: string; bytes: number; truncated?: boolean; excerpt: string };
}): string {
  const bugs = run.bugs.length
    ? run.bugs.map(bug => `- [${bug.severity}] ${bug.title}`).join('\n')
    : '_None._';
  const charter = run.applicationContext
    ? `Application context: \`${run.applicationContext.source}\`, ${run.applicationContext.bytes} bytes${run.applicationContext.truncated ? ', truncated' : ''}. ${run.applicationContext.excerpt}`
    : '';
  return [
    `# Run report`,
    '',
    `Start URL: ${run.startUrl}`,
    charter,
    '',
    '## Verified Bugs',
    '',
    bugs,
    '',
    renderAdvisoryMarkdown(run.qaSuggestions, run.persona),
  ].filter(section => section !== '').join('\n');
}

export function renderRunHtml(run: {
  startUrl: string;
  bugs: { title: string; severity: string }[];
  qaSuggestions?: QaSuggestion[];
  persona?: PersonaSummary;
  applicationContext?: { source: string; bytes: number; truncated?: boolean; excerpt: string };
}): string {
  const bugs = run.bugs.length
    ? `<ul>${run.bugs.map(bug => `<li>[${escapeHtml(bug.severity)}] ${escapeHtml(bug.title)}</li>`).join('')}</ul>`
    : '<p>None.</p>';
  const charter = run.applicationContext
    ? `<p class="application-context">Application context: ${escapeHtml(run.applicationContext.source)}, ${run.applicationContext.bytes} bytes${run.applicationContext.truncated ? ', truncated' : ''}. ${escapeHtml(run.applicationContext.excerpt)}</p>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Run report</title></head>
<body>
  <h1>Run report</h1>
  <p>Start URL: ${escapeHtml(run.startUrl)}</p>
  ${charter}
  <section class="verified-bugs">
    <h2>Verified Bugs</h2>
    ${bugs}
  </section>
  ${renderAdvisoryHtml(run.qaSuggestions, run.persona)}
</body>
</html>`;
}
