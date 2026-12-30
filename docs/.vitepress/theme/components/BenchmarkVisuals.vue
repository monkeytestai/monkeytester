<script setup lang="ts">
import { computed, ref } from 'vue';

type FilterId = 'all' | 'fast' | 'deep' | 'unguided' | 'charter' | 'anchors';
type TableView = 'quality' | 'speed';
type SortDir = 'asc' | 'desc';
type FpMode = 'raw' | 'engine';

type Cell = {
  id: string;
  source: 'v2' | 'anchor';
  model: string;
  short: string;
  depth: string;
  charter: boolean;
  recall: number;
  pb: number;
  kora: number;
  civic: number;
  inv: number;
  prec: number;
  fp: number;
  ctrl: number;
  wall: number;
  cost: number;
  caught: string[];
};

const bugs = [
  { id: 'HB-01', app: 'PulseBoard', title: 'CSV export API returns HTTP 500 plus console error' },
  { id: 'HB-02', app: 'PulseBoard', title: 'Team invite form accepts invalid/empty email with no validation error' },
  { id: 'HB-03', app: 'PulseBoard', title: 'Sidebar Invoices link (/billing/invoices) returns HTTP 404' },
  { id: 'HB-04', app: 'PulseBoard', title: 'Uncaught TypeError when clicking Admin Keys filter tab' },
  { id: 'HB-05', app: 'PulseBoard', title: 'Annual billing toggle adds 20% ($60/mo) instead of 20% discount ($40/mo)' },
  { id: 'HB-06', app: 'Kora Goods', title: 'Featured product image returns 404' },
  { id: 'HB-07', app: 'Kora Goods', title: 'Linen Kitchen Apron product link returns HTTP 404' },
  { id: 'HB-08', app: 'Kora Goods', title: 'Cart quantity decrement goes below 1, negative quantity & subtotal' },
  { id: 'HB-09', app: 'Kora Goods', title: 'Promo code SAVE15 adds 15% surcharge instead of 15% discount' },
  { id: 'HB-10', app: 'Kora Goods', title: 'Unlabelled icon-only button and low-contrast CTA' },
  { id: 'HB-11', app: 'CivicDesk', title: 'Support ticket submits with empty required subject and message' },
  { id: 'HB-12', app: 'CivicDesk', title: 'System status endpoint (/api/status) returns HTTP 500' },
  { id: 'HB-13', app: 'CivicDesk', title: 'Uncaught TypeError when clicking Load more tickets' },
  { id: 'HB-14', app: 'CivicDesk', title: 'Download Guide link (.pdf handbook) returns HTTP 404' },
  { id: 'HB-15', app: 'CivicDesk', title: 'Booking form lets a slot marked Full / Unavailable (11:30 AM) be booked' },
] as const;

const v2Cells: Cell[] = [
  { id: 'C0', source: 'v2', model: 'Claude Haiku 5.5', short: 'Haiku 5.5 · deep · unguided', depth: 'deep', charter: false, recall: 9, pb: 4, kora: 3, civic: 2, inv: 1, prec: 95.2, fp: 4.8, ctrl: 1, wall: 194.4, cost: 0.0152, caught: ['HB-01', 'HB-02', 'HB-03', 'HB-04', 'HB-07', 'HB-09', 'HB-10', 'HB-11', 'HB-12'] },
  { id: 'C1', source: 'v2', model: 'Claude Haiku 5.5', short: 'Haiku 5.5 · basic · unguided', depth: 'basic', charter: false, recall: 6, pb: 3, kora: 2, civic: 1, inv: 0, prec: 100, fp: 0, ctrl: 0, wall: 83.9, cost: 0.0064, caught: ['HB-01', 'HB-03', 'HB-04', 'HB-07', 'HB-10', 'HB-12'] },
  { id: 'C2', source: 'v2', model: 'GPT-5 mini', short: 'GPT-5 mini · basic · unguided', depth: 'basic', charter: false, recall: 6, pb: 3, kora: 2, civic: 1, inv: 0, prec: 100, fp: 0, ctrl: 0, wall: 127.5, cost: 0.0230, caught: ['HB-01', 'HB-03', 'HB-04', 'HB-07', 'HB-10', 'HB-12'] },
  { id: 'C3', source: 'v2', model: 'Claude Haiku 5.5', short: 'Haiku 5.5 · basic · charter', depth: 'basic', charter: true, recall: 6, pb: 2, kora: 2, civic: 2, inv: 1, prec: 100, fp: 0, ctrl: 0, wall: 88.6, cost: 0.0109, caught: ['HB-01', 'HB-03', 'HB-07', 'HB-10', 'HB-12', 'HB-15'] },
  { id: 'C4', source: 'v2', model: 'GPT-5 mini', short: 'GPT-5 mini · basic · charter', depth: 'basic', charter: true, recall: 6, pb: 3, kora: 2, civic: 1, inv: 0, prec: 100, fp: 0, ctrl: 0, wall: 131.6, cost: 0.0247, caught: ['HB-01', 'HB-03', 'HB-04', 'HB-07', 'HB-10', 'HB-12'] },
  { id: 'C5', source: 'v2', model: 'Claude Sonnet 5.6', short: 'Sonnet 5.6 · deep · unguided', depth: 'deep', charter: false, recall: 9, pb: 4, kora: 4, civic: 1, inv: 1, prec: 95.7, fp: 4.3, ctrl: 1, wall: 199.1, cost: 0.2037, caught: ['HB-01', 'HB-02', 'HB-03', 'HB-04', 'HB-06', 'HB-07', 'HB-09', 'HB-10', 'HB-12'] },
  { id: 'C6', source: 'v2', model: 'GPT-6.2 Sol', short: 'GPT-6.2 Sol · deep · unguided', depth: 'deep', charter: false, recall: 10, pb: 4, kora: 4, civic: 2, inv: 1, prec: 100, fp: 0, ctrl: 0, wall: 153.8, cost: 0.0988, caught: ['HB-01', 'HB-02', 'HB-03', 'HB-04', 'HB-06', 'HB-07', 'HB-09', 'HB-10', 'HB-11', 'HB-12'] },
  { id: 'C7', source: 'v2', model: 'Claude Sonnet 5.6', short: 'Sonnet 5.6 · deep · charter', depth: 'deep', charter: true, recall: 10, pb: 4, kora: 4, civic: 2, inv: 2, prec: 95.8, fp: 4.2, ctrl: 1, wall: 217.5, cost: 0.2465, caught: ['HB-01', 'HB-02', 'HB-03', 'HB-04', 'HB-06', 'HB-07', 'HB-09', 'HB-10', 'HB-12', 'HB-15'] },
  { id: 'C8', source: 'v2', model: 'GPT-6.2 Sol', short: 'GPT-6.2 Sol · deep · charter', depth: 'deep', charter: true, recall: 11, pb: 5, kora: 3, civic: 3, inv: 3, prec: 100, fp: 0, ctrl: 0, wall: 142.1, cost: 0.0704, caught: ['HB-01', 'HB-02', 'HB-03', 'HB-04', 'HB-05', 'HB-07', 'HB-09', 'HB-10', 'HB-11', 'HB-12', 'HB-15'] },
];

const anchors: Cell[] = [
  { id: 'P1', source: 'anchor', model: 'Claude Haiku 5.5', short: 'Haiku 5.5 · standard · unguided', depth: 'standard', charter: false, recall: 9, pb: 4, kora: 3, civic: 2, inv: 2, prec: 100, fp: 0, ctrl: 0, wall: 166.7, cost: 0.0125, caught: [] },
  { id: 'P2', source: 'anchor', model: 'Claude Haiku 5.5', short: 'Haiku 5.5 · deep · unguided', depth: 'deep', charter: false, recall: 10, pb: 4, kora: 4, civic: 2, inv: 1, prec: 95.7, fp: 4.3, ctrl: 0, wall: 200.2, cost: 0.0163, caught: [] },
  { id: 'P3', source: 'anchor', model: 'GPT-5 mini', short: 'GPT-5 mini · deep · unguided', depth: 'deep', charter: false, recall: 7, pb: 4, kora: 2, civic: 1, inv: 0, prec: 91.3, fp: 8.7, ctrl: 1, wall: 266.9, cost: 0.0496, caught: [] },
  { id: 'P4', source: 'anchor', model: 'Gemini 3.5 Flash-Lite', short: 'Gemini 3.5 Flash-Lite · deep · unguided', depth: 'deep', charter: false, recall: 8, pb: 5, kora: 2, civic: 1, inv: 1, prec: 100, fp: 0, ctrl: 0, wall: 103.9, cost: 0.0209, caught: [] },
  { id: 'P5', source: 'anchor', model: 'Grok 4.20', short: 'Grok 4.20 · deep · unguided', depth: 'deep', charter: false, recall: 8, pb: 3, kora: 4, civic: 1, inv: 1, prec: 76, fp: 24, ctrl: 1, wall: 113.4, cost: 0.0331, caught: [] },
  { id: 'P6', source: 'anchor', model: 'Claude Haiku 5.5', short: 'Haiku 5.5 · deep · charter', depth: 'deep', charter: true, recall: 9, pb: 4, kora: 3, civic: 2, inv: 1, prec: 95.5, fp: 4.5, ctrl: 1, wall: 211.3, cost: 0.0245, caught: [] },
  { id: 'P7', source: 'anchor', model: 'GPT-5 mini', short: 'GPT-5 mini · deep · charter', depth: 'deep', charter: true, recall: 11, pb: 4, kora: 4, civic: 3, inv: 1, prec: 100, fp: 0, ctrl: 0, wall: 296, cost: 0.0550, caught: [] },
];

const allCells = [...v2Cells, ...anchors];

const filters: { id: FilterId; label: string }[] = [
  { id: 'all', label: 'All cells' },
  { id: 'fast', label: 'Fast basic' },
  { id: 'deep', label: 'Deep & flagship' },
  { id: 'unguided', label: 'Unguided' },
  { id: 'charter', label: 'Charter' },
  { id: 'anchors', label: 'Published anchors' },
];

const filter = ref<FilterId>('all');
const tableView = ref<TableView>('quality');
const fpMode = ref<FpMode>('raw');
const sortKey = ref('recall');
const sortDir = ref<SortDir>('desc');
const qualityKeys = new Set(['id', 'model', 'depth', 'charter', 'recall', 'apps', 'inv', 'prec', 'fp', 'ctrl']);
const speedKeys = new Set(['id', 'model', 'depth', 'charter', 'recall', 'fp', 'wall', 'cost']);
const hoverId = ref<string | null>(null);
const pinnedId = ref<string | null>(null);
const copied = ref<string | null>(null);

function matchesFilter(cell: Cell, id: FilterId) {
  if (id === 'all') return true;
  if (id === 'fast') return cell.source === 'v2' && cell.depth === 'basic';
  if (id === 'deep') return cell.source === 'v2' && cell.depth === 'deep';
  if (id === 'unguided') return !cell.charter;
  if (id === 'charter') return cell.charter;
  return cell.source === 'anchor';
}

const visibleCells = computed(() => allCells.filter((cell) => matchesFilter(cell, filter.value)));

function sortValue(cell: Cell, key: string): string | number {
  if (key === 'id') return cell.id;
  if (key === 'model') return cell.model;
  if (key === 'depth') return cell.depth;
  if (key === 'charter') return cell.charter ? 1 : 0;
  if (key === 'recall') return cell.recall;
  if (key === 'apps') return cell.pb + cell.kora + cell.civic;
  if (key === 'inv') return cell.inv;
  if (key === 'prec') return cell.prec;
  if (key === 'fp') return cell.fp;
  if (key === 'ctrl') return cell.ctrl;
  if (key === 'wall') return cell.wall;
  if (key === 'cost') return cell.cost;
  return cell.recall;
}

const sortedCells = computed(() => {
  const rows = [...visibleCells.value];
  const dir = sortDir.value === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const av = sortValue(a, sortKey.value);
    const bv = sortValue(b, sortKey.value);
    if (typeof av === 'string' && typeof bv === 'string') return av.localeCompare(bv) * dir;
    return ((av as number) - (bv as number)) * dir || a.id.localeCompare(b.id);
  });
  return rows;
});

function toggleSort(key: string) {
  if (sortKey.value === key) sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc';
  else {
    sortKey.value = key;
    sortDir.value = key === 'id' || key === 'model' || key === 'depth' || key === 'cost' || key === 'wall' || key === 'fp' ? 'asc' : 'desc';
  }
}

function setTableView(view: TableView) {
  tableView.value = view;
  const allowed = view === 'quality' ? qualityKeys : speedKeys;
  if (!allowed.has(sortKey.value)) {
    sortKey.value = 'recall';
    sortDir.value = 'desc';
  }
}

function sortMark(key: string) {
  if (sortKey.value !== key) return '';
  return sortDir.value === 'asc' ? ' ↑' : ' ↓';
}

const plot = { l: 62, r: 22, t: 22, b: 56, w: 720, h: 380 };
const xMin = Math.log10(0.005);
const xMax = Math.log10(0.30);
const yMin = 35;
const yMax = 80;

function xPos(cost: number) {
  return plot.l + ((Math.log10(cost) - xMin) / (xMax - xMin)) * (plot.w - plot.l - plot.r);
}
function yPos(recall: number) {
  const pct = (recall / 15) * 100;
  return plot.t + (1 - (pct - yMin) / (yMax - yMin)) * (plot.h - plot.t - plot.b);
}

const xTicks = [0.006, 0.01, 0.02, 0.05, 0.10, 0.25];
const yTicks = [40, 50, 60, 70, 80];

const activePoint = computed(() => {
  const id = pinnedId.value ?? hoverId.value;
  return allCells.find((cell) => cell.id === id) ?? null;
});

function pointX(cell: Cell) {
  return xPos(cell.cost);
}

function pointY(cell: Cell) {
  let y = yPos(cell.recall);
  const twins = visibleCells.value.filter((other) => (
    other.id !== cell.id
    && other.recall === cell.recall
    && Math.abs(xPos(other.cost) - xPos(cell.cost)) < 20
  ));
  if (!twins.length) return y;
  if (cell.charter) return y - 20;
  if (cell.source === 'anchor') return y + 20;
  return y + 12;
}

function catchCount(bugId: string) {
  return v2Cells.filter((cell) => cell.caught.includes(bugId)).length;
}

function caught(cell: Cell, bugId: string) {
  return cell.caught.includes(bugId);
}

const mcpSteps = [
  { n: '1', title: 'Find', body: 'run_test explores the app and returns a compact fingerprinted report.' },
  { n: '2', title: 'Read', body: 'The host agent in Cursor or Claude Code sees bugs, evidence paths, and fix prompts.' },
  { n: '3', title: 'Fix', body: 'The host writes one patch against the recorded find.' },
  { n: '4', title: 'Prove', body: 'verify_bugs replays each stored trace and returns fixed, still_broken, flaky, healed, or blocked.' },
  { n: '5', title: 'Accept', body: 'Hidden Playwright checks score the patch. The host never sees those checks.' },
  { n: '6', title: 'Diff', body: 'diff_runs compares two runs by fingerprint in about 10 ms.' },
];

const outcomes = [
  { label: 'Recorded finds', value: '7/8', pct: 87.5, note: 'S7 matcher miss; present in the MCP response on manual review' },
  { label: 'Manual review finds', value: '8/8', pct: 100, note: 'All seeded scenarios found when the MCP response was read by hand' },
  { label: 'First-patch of recorded finds', value: '6/7', pct: 85.7, note: '85.7%. S1 stayed unfixed after the host patch' },
  { label: 'Hidden acceptance of seeded scenarios', value: '6/8', pct: 75, note: 'S1 hidden Fail; S7 not recorded as found' },
  { label: 'Clean controls after patch', value: '100%', pct: 100, note: 'Every patched scenario kept its clean-control checks' },
];

const discovery = [
  { label: 'Haiku 5.5 basic', value: '3/8', pct: 37.5, meta: '93.5s median · $0.0075/run · $0.06 total' },
  { label: 'GPT-5 mini basic', value: '4/8', pct: 50, meta: '131.9s median · $0.0267/run · $0.21 total' },
  { label: 'Primary deep recorded', value: '7/8', pct: 87.5, meta: 'Haiku 5.5 deep + charter · S7 matcher miss' },
  { label: 'Primary deep manual', value: '8/8', pct: 100, meta: 'Same MCP responses, read by hand' },
];

const tokenBars = [
  { label: 'MCP tool definitions (once / session)', tokens: 1113, display: '1,113' },
  { label: 'Primary deep run_test median', tokens: 1660, display: '1,660' },
  { label: 'Primary deep run_test p95', tokens: 3148, display: '3,148' },
  { label: 'Primary deep verify_bugs median', tokens: 161, display: '161' },
  { label: 'Primary deep diff_runs median', tokens: 1158, display: '1,158' },
  { label: 'Secondary basic run_test median', tokens: 700.5, display: '700.5' },
];
const tokenMax = 3148;

const fpModes: { id: FpMode; label: string }[] = [
  { id: 'raw', label: 'Raw findings' },
  { id: 'engine', label: 'Engine-only' },
];

const fpProgression = {
  raw: {
    v073: { rate: 64.6, label: '64.6%', detail: '31/48' },
    v074: { rate: 3.8, label: '3.8%', detail: '2/53' },
    dedup: '6.1% (2/33)',
  },
  engine: {
    v073: { rate: 50.0, label: '50.0%', detail: '17/34' },
    v074: { rate: 1.9, label: '1.9%', detail: '1/52' },
    dedup: '3.1% (1/32)',
  },
} as const;

const fpChart = computed(() => fpProgression[fpMode.value]);
const fpScaleMax = 70;

function fpWidth(rate: number) {
  return `${Math.min(100, (rate / fpScaleMax) * 100)}%`;
}

const holdoutRecall = [
  { label: 'Automated recall', value: '10/15', pct: 66.7, note: '66.7% · up from 9/15 on v0.7.4 · now catches HB-06 and HB-14' },
  { label: 'Manual recall', value: '11/15', pct: 73.3, note: '73.3% after reading the same reports by hand · up from 10/15' },
  { label: 'False-positive rate', value: '0.0%', pct: 0, note: '0/22 automated and manual · down from 9.1% auto / 13.6% manual · 0 control violations' },
];

const snippets = {
  cli: `export OPENROUTER_API_KEY="sk-or-..."
npx -y @monkeytestai/monkeytester@0.7.5 run http://127.0.0.1:3000 --depth deep \\
  --provider openai_compatible \\
  --base-url https://openrouter.ai/api/v1 \\
  --model anthropic/claude-haiku-5.5`,
  cursor: `{
  "mcpServers": {
    "monkeytester": {
      "command": "npx",
      "args": [
        "-y",
        "@monkeytestai/monkeytester@0.7.5",
        "mcp",
        "--provider",
        "openai_compatible",
        "--base-url",
        "https://openrouter.ai/api/v1",
        "--model",
        "anthropic/claude-haiku-5.5"
      ],
      "env": {
        "OPENAI_COMPATIBLE_API_KEY": "sk-or-..."
      }
    }
  }
}`,
  claude: `claude mcp add monkeytester -e OPENAI_COMPATIBLE_API_KEY=sk-or-... -- \\
  npx -y @monkeytestai/monkeytester@0.7.5 mcp \\
  --provider openai_compatible \\
  --base-url https://openrouter.ai/api/v1 \\
  --model anthropic/claude-haiku-5.5`,
};

async function copySnippet(id: keyof typeof snippets) {
  try {
    await navigator.clipboard.writeText(snippets[id]);
    copied.value = id;
  } catch {
    copied.value = null;
  }
}

function money(n: number) {
  return `$${n.toFixed(4)}`;
}
</script>

<template>
  <div class="bench-visuals">
    <section class="bench-kpis bench-fp-kpis" aria-label="v0.7.5 holdout and live-site results">
      <article class="bench-kpi">
        <p class="bench-kicker">Holdout FP rate</p>
        <p class="bench-stat">0.0%</p>
        <p class="bench-stat-sub">0/22 auto and manual · was 9.1% / 13.6%</p>
        <p class="bench-copy">Unguided Haiku 5.5 <code>deep</code> on PulseBoard, Kora Goods, and CivicDesk. 0 control violations. PulseBoard B4, B7, and B10 are gone.</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">Holdout recall</p>
        <p class="bench-stat">10/15</p>
        <p class="bench-stat-sub">66.7% auto · 11/15 manual</p>
        <p class="bench-copy">Up from 9/15 auto and 10/15 manual on 0.7.4. Now catches HB-06 (broken <code>&lt;img&gt;</code>) and HB-14 (same-site <code>.pdf</code>) at zero extra LLM cost.</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">10-site engine FP</p>
        <p class="bench-stat">1.9%</p>
        <p class="bench-stat-sub">1/52 · v0.7.4 baseline · was 50.0%</p>
        <p class="bench-copy">Full 10-site <code>fp-gate-v1</code> baseline: raw FP 3.8% (2/53), 9/10 sites at 0.0% engine FP, 10/10 completed, 0 timeouts, 16/16 recall, $0.24.</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">0.7.5 live-site check</p>
        <p class="bench-stat">5.3%</p>
        <p class="bench-stat-sub">engine FP · 4/5 sites at 0.0%</p>
        <p class="bench-copy">Targeted 5-site verification. The lone 0.7.4 engine FP is gone. New image and document-link checks added 0 false positives. 0 timeouts. Under the 10% gate.</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">10-site completion</p>
        <p class="bench-stat">10/10</p>
        <p class="bench-stat-sub">0 timeouts · 16/16 known defects</p>
        <p class="bench-copy">The 0.7.4 10-site baseline finished every deep run. Third-party hosts and their findings stay private.</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">10-site cost</p>
        <p class="bench-stat">$0.24</p>
        <p class="bench-stat-sub">~$0.024 per deep run</p>
        <p class="bench-copy">Settled spend across all 10 <code>fp-gate-v1</code> deep runs on the 0.7.4 baseline.</p>
      </article>
    </section>

    <section class="bench-panel" aria-labelledby="bench-fp-title">
      <h3 id="bench-fp-title">Real-world false positives · 0.7.3 → 0.7.4</h3>
      <p class="bench-note">Same 10-site mix of marketing, docs, e-commerce, directory, and SPA apps. Claude Haiku 5.5, <code>deep</code>, read-only guarded. Toggle raw findings versus engine-only. The 10% line is the accuracy gate.</p>
      <div class="bench-pills" role="tablist" aria-label="False-positive rate view">
        <button
          v-for="item in fpModes"
          :key="item.id"
          type="button"
          class="bench-pill"
          :class="{ active: fpMode === item.id }"
          :aria-pressed="fpMode === item.id"
          @click="fpMode = item.id"
        >{{ item.label }}</button>
      </div>
      <div class="bench-fp-chart" role="img" :aria-label="fpMode === 'raw' ? 'Raw false-positive rate dropped from 64.6 percent on 0.7.3 to 3.8 percent on 0.7.4' : 'Engine-only false-positive rate dropped from 50.0 percent on 0.7.3 to 1.9 percent on 0.7.4'">
        <div class="bench-fp-gate-caption"><span>10% gate</span></div>
        <div class="bench-fp-row">
          <div class="bench-fp-meta">
            <strong>0.7.3</strong>
            <span>{{ fpChart.v073.label }} · {{ fpChart.v073.detail }}</span>
          </div>
          <div class="bench-fp-track">
            <div class="bench-fp-fill before" :style="{ width: fpWidth(fpChart.v073.rate) }"></div>
            <span class="bench-fp-gate" title="10% gate"></span>
          </div>
        </div>
        <div class="bench-fp-row">
          <div class="bench-fp-meta">
            <strong>0.7.4</strong>
            <span>{{ fpChart.v074.label }} · {{ fpChart.v074.detail }}</span>
          </div>
          <div class="bench-fp-track">
            <div class="bench-fp-fill after" :style="{ width: fpWidth(Math.max(fpChart.v074.rate, 1.2)) }"></div>
            <span class="bench-fp-gate" title="10% gate"></span>
          </div>
        </div>
        <p class="bench-fp-scale"><span>0%</span><span>70%</span></p>
      </div>
      <p class="bench-note">0.7.4 deduplicated {{ fpMode === 'raw' ? 'raw' : 'engine-only' }} rate: {{ fpChart.dedup }}. Deduplicated 0.7.3 rates were not published, so this chart compares the raw and engine-only totals.</p>
    </section>

    <section class="bench-panel" aria-labelledby="bench-holdout-075-title">
      <h3 id="bench-holdout-075-title">holdout-v1 · 0.7.5</h3>
      <p class="bench-note">Claude Haiku 5.5, unguided <code>deep</code>, 3 unseen local apps. False-positive rate is 0.0% (0/22) automated and manual. Automated recall is 10/15. Manual review found 11/15. HB-06 and HB-14 are now caught deterministically.</p>
      <div class="bench-bars">
        <div v-for="row in holdoutRecall" :key="row.label" class="bench-bar-row">
          <div class="bench-bar-label">
            <span>{{ row.label }}</span>
            <span class="bench-bar-meta">{{ row.value }}</span>
          </div>
          <div class="bench-bar-track">
            <div class="bench-bar-fill" :style="{ width: Math.max(row.pct, row.pct === 0 ? 1.5 : 0) + '%' }"></div>
          </div>
          <p class="bench-bar-note">{{ row.note }}</p>
        </div>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-fp-075-title">
      <h3 id="bench-fp-075-title">v0.7.5 targeted live-site verification</h3>
      <p class="bench-note">A 5-site slice of <code>fp-gate-v1</code>. The 10-site 0.7.4 chart above stays the full baseline. Third-party hosts and findings stay private.</p>
      <div class="bench-bars">
        <div class="bench-bar-row">
          <div class="bench-bar-label">
            <span>Sites at 0.0% engine FP</span>
            <span class="bench-bar-meta">4/5</span>
          </div>
          <div class="bench-bar-track">
            <div class="bench-bar-fill" style="width: 80%"></div>
          </div>
          <p class="bench-bar-note">Engine-only FP across the 5-site check is 5.3%, under the 10% gate. 0 timeouts.</p>
        </div>
        <div class="bench-bar-row">
          <div class="bench-bar-label">
            <span>New checks added false positives</span>
            <span class="bench-bar-meta">0</span>
          </div>
          <div class="bench-bar-track">
            <div class="bench-bar-fill" style="width: 1.5%"></div>
          </div>
          <p class="bench-bar-note">Broken-image and document-link checks added 0 false positives on live sites. The lone 0.7.4 engine FP (prose NaN mentions in documentation) is eliminated.</p>
        </div>
      </div>
    </section>

    <section class="bench-kpis" aria-label="Benchmark v2 headline numbers">
      <article class="bench-kpi">
        <p class="bench-kicker">Peak bug recall</p>
        <p class="bench-stat">11/15</p>
        <p class="bench-stat-sub">0% FP · 3/3 invariants</p>
        <p class="bench-copy">GPT-6.2 Sol deep + charter · $0.0704/run · 142.1s median. Ties published GPT-5 mini deep + charter (11/15, 0% FP, $0.0550/run, 296s).</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">Fast basic run</p>
        <p class="bench-stat">$0.0064</p>
        <p class="bench-stat-sub">per run · 83.9s · 6/15 · 0% FP</p>
        <p class="bench-copy">Claude Haiku 5.5 basic unguided <code>C1</code>. Only unguided basic cell under 120s with FP ≤ 10%.</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">First-patch MCP fixes</p>
        <p class="bench-stat">6/7</p>
        <p class="bench-stat-sub">85.7% of recorded finds</p>
        <p class="bench-copy">6/8 of all seeded scenarios. 8/8 found on manual review. Hidden Playwright acceptance plus 100% of clean controls.</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">Cost per verified fix</p>
        <p class="bench-stat">$0.1591</p>
        <p class="bench-stat-sub">$0.9549 ÷ 6 hidden-acceptance fixes</p>
        <p class="bench-copy">Primary MCP loop spend. Median recorded cycle 624.4s.</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">Lean MCP context</p>
        <p class="bench-stat">1,660</p>
        <p class="bench-stat-sub">median tokens per <code>run_test</code></p>
        <p class="bench-copy"><code>o200k_base</code> · p95 3,148 · plus 1,113 tokens of tool definitions once per session. <code>verify_bugs</code> 161 median (3.9s). <code>diff_runs</code> 1,158 median (10 ms).</p>
      </article>
      <article class="bench-kpi">
        <p class="bench-kicker">Shipped release</p>
        <p class="bench-stat">0.7.5</p>
        <p class="bench-stat-sub">npm <code>latest</code> · Apache-2.0</p>
        <p class="bench-copy"><code>@monkeytestai/monkeytester@0.7.5</code> · commit <code>238cd06</code> · PR #62.</p>
      </article>
    </section>

    <section class="bench-panel" aria-labelledby="bench-hooks-title">
      <h3 id="bench-hooks-title">What the v2 numbers change for a team</h3>
      <div class="bench-hooks">
        <article>
          <p class="bench-kicker">CI cost</p>
          <p>Paying 12.5–16.2× more for flagship Claude Sonnet 5.6 deep ($0.2037–$0.2465/run) did not beat small models (9–10/15 recall). The engine, planning loop, and a short app charter move recall more than model price.</p>
        </article>
        <article>
          <p class="bench-kicker">Find → Fix → Prove</p>
          <p>Over MCP in Cursor or Claude Code, <code>run_test</code> returns compact fingerprinted reports. The host agent writes 1 patch. <code>verify_bugs</code> replays each trace. <code>diff_runs</code> compares runs by fingerprint.</p>
        </article>
        <article>
          <p class="bench-kicker">Open source</p>
          <p>These scores are for the Apache-2.0 package <code>@monkeytestai/monkeytester@0.7.5</code>. A developer or team can run the same CLI and MCP server with their own LLM key. Benchmark v2 cells below remain the 0.7.2 / 0.7.3 loopback record.</p>
        </article>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-scatter-title">
      <h3 id="bench-scatter-title">Cost vs recall</h3>
      <p class="bench-note">Each point is one cell. X is log-scaled cost per run so $0.0064 and $0.2465 can share an axis. Y is recall out of 15. V2 cells <code>C0</code>–<code>C8</code> are 1 trial per app on engine <code>0.7.2</code> <code>8a82eb87</code>. Anchors <code>P1</code>–<code>P7</code> are the published 3-run <code>holdout-v1</code> cells from <code>a983b40b</code>.</p>
      <div class="bench-pills" role="tablist" aria-label="Filter scatter and table cells">
        <button
          v-for="item in filters"
          :key="item.id"
          type="button"
          class="bench-pill"
          :class="{ active: filter === item.id }"
          :aria-pressed="filter === item.id"
          @click="filter = item.id"
        >{{ item.label }}</button>
      </div>
      <p class="bench-scroll-hint">Scroll sideways to read the full chart.</p>
      <div class="bench-scatter-wrap">
        <svg class="bench-scatter" viewBox="0 0 720 380" role="img" aria-labelledby="scatter-title scatter-desc">
          <title id="scatter-title">Benchmark v2 and published holdout cost versus recall</title>
          <desc id="scatter-desc">Scatter plot of gapfill cells C0 through C8 and published anchors P1 through P7. GPT-6.2 Sol deep plus charter reaches 11 of 15 at 0.0704 dollars per run.</desc>
          <g class="bench-grid">
            <line v-for="tick in yTicks" :key="'y'+tick" :x1="plot.l" :x2="plot.w - plot.r" :y1="yPos((tick / 100) * 15)" :y2="yPos((tick / 100) * 15)" />
            <line v-for="tick in xTicks" :key="'x'+tick" :x1="xPos(tick)" :x2="xPos(tick)" :y1="plot.t" :y2="plot.h - plot.b" />
          </g>
          <g class="bench-axis">
            <text v-for="tick in yTicks" :key="'yl'+tick" :x="plot.l - 8" :y="yPos((tick / 100) * 15) + 5" text-anchor="end">{{ tick }}%</text>
            <text v-for="tick in xTicks" :key="'xl'+tick" :x="xPos(tick)" :y="plot.h - plot.b + 22" text-anchor="middle">${{ tick.toFixed(tick < 0.01 ? 3 : 2) }}</text>
            <text :x="(plot.l + plot.w - plot.r) / 2" :y="plot.h - 12" text-anchor="middle">Cost / run (log scale)</text>
          </g>
          <g v-for="cell in visibleCells" :key="'pt'+cell.id">
            <circle
              :cx="pointX(cell)"
              :cy="pointY(cell)"
              r="13"
              :class="['bench-dot', { context: cell.charter, anchor: cell.source === 'anchor', fail: cell.fp > 10, active: (pinnedId ?? hoverId) === cell.id }]"
              tabindex="0"
              @mouseenter="hoverId = cell.id"
              @mouseleave="hoverId = null"
              @focus="hoverId = cell.id"
              @blur="hoverId = null"
              @click="pinnedId = pinnedId === cell.id ? null : cell.id"
            >
              <title>{{ cell.id }} {{ cell.short }}: {{ cell.recall }}/15, FP {{ cell.fp }}%, {{ money(cell.cost) }}/run, {{ cell.wall }}s</title>
            </circle>
            <text class="bench-dot-num" :class="{ light: cell.fp > 10 || cell.charter || (cell.source === 'anchor'), dark: cell.source === 'v2' && !cell.charter && cell.fp <= 10 }" :x="pointX(cell)" :y="pointY(cell) + 3.5" text-anchor="middle">{{ cell.id }}</text>
          </g>
        </svg>
      </div>
      <p class="bench-tooltip" role="status">
        <template v-if="activePoint">
          <strong>{{ activePoint.id }}</strong> · {{ activePoint.short }} · {{ activePoint.recall }}/15 · {{ activePoint.inv }}/3 invariants · FP {{ activePoint.fp }}% · {{ money(activePoint.cost) }}/run · {{ activePoint.wall }}s
          <span v-if="activePoint.source === 'anchor'"> · published 3-run anchor</span>
          <span v-else> · v2 gapfill, 1 trial per app</span>
        </template>
        <template v-else>Hover or tap a point for recall, FP, cost, and wall time. Nearby points are nudged so labels stay readable.</template>
      </p>
      <ul class="bench-legend">
        <li><span class="swatch pass"></span> V2 unguided</li>
        <li><span class="swatch context"></span> Charter</li>
        <li><span class="swatch anchor"></span> Published anchors P1–P7</li>
        <li><span class="swatch fail"></span> FP gate fail (Grok 4.20 P5, 24%)</li>
      </ul>
    </section>

    <section class="bench-panel" aria-labelledby="bench-table-title">
      <h3 id="bench-table-title">Sortable results table</h3>
      <p class="bench-note">Same filter as the scatter. Click a column header to sort. Toggle Quality versus Speed &amp; Cost. All 9 v2 cells sit inside the ≤10% adjudicated FP gate.</p>
      <div class="bench-pills">
        <button type="button" class="bench-pill" :class="{ active: tableView === 'quality' }" @click="setTableView('quality')">Quality</button>
        <button type="button" class="bench-pill" :class="{ active: tableView === 'speed' }" @click="setTableView('speed')">Speed &amp; Cost</button>
      </div>
      <div class="bench-table-scroll">
        <table class="bench-live-table">
          <thead>
            <tr v-if="tableView === 'quality'">
              <th><button type="button" @click="toggleSort('id')">Cell{{ sortMark('id') }}</button></th>
              <th><button type="button" @click="toggleSort('model')">Model{{ sortMark('model') }}</button></th>
              <th><button type="button" @click="toggleSort('depth')">Depth{{ sortMark('depth') }}</button></th>
              <th><button type="button" @click="toggleSort('charter')">Charter{{ sortMark('charter') }}</button></th>
              <th><button type="button" @click="toggleSort('recall')">Recall{{ sortMark('recall') }}</button></th>
              <th><button type="button" @click="toggleSort('apps')">PB / Kora / Civic{{ sortMark('apps') }}</button></th>
              <th><button type="button" @click="toggleSort('inv')">Invariants{{ sortMark('inv') }}</button></th>
              <th><button type="button" @click="toggleSort('prec')">Precision{{ sortMark('prec') }}</button></th>
              <th><button type="button" @click="toggleSort('fp')">FP{{ sortMark('fp') }}</button></th>
              <th><button type="button" @click="toggleSort('ctrl')">Ctrl viol{{ sortMark('ctrl') }}</button></th>
            </tr>
            <tr v-else>
              <th><button type="button" @click="toggleSort('id')">Cell{{ sortMark('id') }}</button></th>
              <th><button type="button" @click="toggleSort('model')">Model{{ sortMark('model') }}</button></th>
              <th><button type="button" @click="toggleSort('depth')">Depth{{ sortMark('depth') }}</button></th>
              <th><button type="button" @click="toggleSort('charter')">Charter{{ sortMark('charter') }}</button></th>
              <th><button type="button" @click="toggleSort('recall')">Recall{{ sortMark('recall') }}</button></th>
              <th><button type="button" @click="toggleSort('fp')">FP{{ sortMark('fp') }}</button></th>
              <th><button type="button" @click="toggleSort('wall')">Wall{{ sortMark('wall') }}</button></th>
              <th><button type="button" @click="toggleSort('cost')">Cost / run{{ sortMark('cost') }}</button></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="cell in sortedCells" :key="cell.id" :class="{ fail: cell.fp > 10, anchor: cell.source === 'anchor' }">
              <template v-if="tableView === 'quality'">
                <td>{{ cell.id }}</td>
                <td>{{ cell.model }}</td>
                <td>{{ cell.depth }}</td>
                <td>{{ cell.charter ? 'yes' : 'no' }}</td>
                <td>{{ cell.recall }}/15</td>
                <td>{{ cell.pb }} · {{ cell.kora }} · {{ cell.civic }}</td>
                <td>{{ cell.inv }}/3</td>
                <td>{{ cell.prec }}%</td>
                <td>{{ cell.fp }}%</td>
                <td>{{ cell.ctrl }}</td>
              </template>
              <template v-else>
                <td>{{ cell.id }}</td>
                <td>{{ cell.model }}</td>
                <td>{{ cell.depth }}</td>
                <td>{{ cell.charter ? 'yes' : 'no' }}</td>
                <td>{{ cell.recall }}/15</td>
                <td>{{ cell.fp }}%</td>
                <td>{{ cell.wall }}s</td>
                <td>{{ money(cell.cost) }}</td>
              </template>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-heat-title">
      <h3 id="bench-heat-title">Per-bug coverage · HB-01..HB-15 × C0..C8</h3>
      <p class="bench-note">A filled cell means that v2 gapfill run caught the seeded bug. Catch counts are out of 9 cells. HB-08, HB-13, and HB-14 were missed by every v2 cell. HB-14 was also missed by every published holdout-v1 cell.</p>
      <div class="bench-heat-wrap">
        <table class="bench-heat">
          <thead>
            <tr>
              <th>Bug</th>
              <th v-for="cell in v2Cells" :key="'h'+cell.id">{{ cell.id }}</th>
              <th>Catch</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="bug in bugs" :key="bug.id">
              <th :title="bug.app + ': ' + bug.title"><span>{{ bug.id }}</span> <small>{{ bug.app }}</small></th>
              <td v-for="cell in v2Cells" :key="cell.id+bug.id" :class="caught(cell, bug.id) ? 'hit' : 'miss'">
                {{ caught(cell, bug.id) ? 'Y' : '—' }}
              </td>
              <td class="count" :class="{ zero: catchCount(bug.id) === 0 }">{{ catchCount(bug.id) }}/9</td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul class="bench-legend">
        <li><span class="swatch hit"></span> Caught</li>
        <li><span class="swatch miss"></span> Missed</li>
        <li><span class="swatch zero"></span> Missed by all 9 cells</li>
      </ul>
    </section>

    <section class="bench-panel" aria-labelledby="bench-mcp-title">
      <h3 id="bench-mcp-title">MCP Find → Fix → Prove</h3>
      <p class="bench-note">Primary loop: engine <code>0.7.2</code> <code>8a82eb87</code>, Haiku 5.5 deep + charter, host Sonnet 5.6. Hidden Playwright acceptance is the score that counts as a verified fix.</p>
      <ol class="bench-flow">
        <li v-for="step in mcpSteps" :key="step.n">
          <span class="bench-flow-n">{{ step.n }}</span>
          <strong>{{ step.title }}</strong>
          <p>{{ step.body }}</p>
        </li>
      </ol>
      <div class="bench-bars">
        <div v-for="row in outcomes" :key="row.label" class="bench-bar-row">
          <div class="bench-bar-label">
            <span>{{ row.label }}</span>
            <span class="bench-bar-meta">{{ row.value }}</span>
          </div>
          <div class="bench-bar-track">
            <div class="bench-bar-fill" :style="{ width: row.pct + '%' }"></div>
          </div>
          <p class="bench-bar-note">{{ row.note }}</p>
        </div>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-disc-title">
      <h3 id="bench-disc-title">Fast vs deep MCP discovery on S1–S8</h3>
      <p class="bench-note">Secondary basic discovery used 8 runs each. Primary deep recorded 7/8 because the S7 evaluator regex missed a bug that was present in the MCP response.</p>
      <div class="bench-bars">
        <div v-for="row in discovery" :key="row.label" class="bench-bar-row">
          <div class="bench-bar-label">
            <span>{{ row.label }}</span>
            <span class="bench-bar-meta">{{ row.value }} · {{ row.meta }}</span>
          </div>
          <div class="bench-bar-track">
            <div class="bench-bar-fill" :style="{ width: row.pct + '%' }"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-tok-title">
      <h3 id="bench-tok-title">MCP context budget · o200k_base tokens</h3>
      <p class="bench-note">Compact fingerprinted reports, not raw DOM or screenshot dumps. Tool definitions cost 1,113 tokens once per session.</p>
      <div class="bench-bars">
        <div v-for="row in tokenBars" :key="row.label" class="bench-bar-row">
          <div class="bench-bar-label">
            <span>{{ row.label }}</span>
            <span class="bench-bar-meta">{{ row.display }} tok</span>
          </div>
          <div class="bench-bar-track">
            <div class="bench-bar-fill tokens" :style="{ width: (row.tokens / tokenMax) * 100 + '%' }"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-obj-title">
      <h3 id="bench-obj-title">Objections, answered with the measured numbers</h3>
      <div class="bench-hooks">
        <article>
          <p class="bench-kicker">Noise / false alarms</p>
          <p>On 0.7.5, <code>holdout-v1</code> false-positive rate is 0.0% (0/22) automated and manual. The 0.7.4 10-site <code>fp-gate-v1</code> baseline remains engine-only FP 1.9% (1/52) and raw FP 3.8% (2/53). The 0.7.5 5-site check is 5.3% engine FP. Adjudicated FP across the earlier 9 v2 cells is 0%–4.8%. Honest caveat: <code>S0</code> still reported 4 major bugs on a clean control. Third-party site findings stay private.</p>
        </article>
        <article>
          <p class="bench-kicker">Context bloat</p>
          <p>Median <code>run_test</code> payload is 1,660 <code>o200k_base</code> tokens (p95 3,148), plus 1,113 tokens of MCP tool definitions once per session. <code>verify_bugs</code> is 161 median tokens. <code>diff_runs</code> is 1,158 median tokens.</p>
        </article>
        <article>
          <p class="bench-kicker">Cherry-picking</p>
          <p>Frozen holdout apps, bug-hint comments stripped, hidden Playwright acceptance checks, unpatched negative controls, and OpenRouter-only disclosure. V2 gapfill is 1 trial per app; the published holdout used 3 runs. Both stay on this page.</p>
        </article>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-start-title">
      <h3 id="bench-start-title">Copy-ready 0.7.5 CLI + MCP quickstart</h3>
      <p class="bench-note">Pin <code>@monkeytestai/monkeytester@0.7.5</code>. OpenRouter flags match the scored runs: <code>--provider openai_compatible --base-url https://openrouter.ai/api/v1 --model anthropic/claude-haiku-5.5</code>.</p>
      <div class="bench-copygrid">
        <article>
          <div class="bench-copyhead">
            <strong>CLI</strong>
            <button type="button" class="bench-pill" @click="copySnippet('cli')">{{ copied === 'cli' ? 'Copied' : 'Copy' }}</button>
          </div>
          <pre><code>{{ snippets.cli }}</code></pre>
        </article>
        <article>
          <div class="bench-copyhead">
            <strong>Cursor · .cursor/mcp.json</strong>
            <button type="button" class="bench-pill" @click="copySnippet('cursor')">{{ copied === 'cursor' ? 'Copied' : 'Copy' }}</button>
          </div>
          <pre><code>{{ snippets.cursor }}</code></pre>
        </article>
        <article>
          <div class="bench-copyhead">
            <strong>Claude Code</strong>
            <button type="button" class="bench-pill" @click="copySnippet('claude')">{{ copied === 'claude' ? 'Copied' : 'Copy' }}</button>
          </div>
          <pre><code>{{ snippets.claude }}</code></pre>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.bench-visuals {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.25rem;
  margin: 1.25rem 0 2rem;
  max-width: 100%;
  min-width: 0;
}
.bench-kpis,
.bench-hooks,
.bench-copygrid {
  display: grid;
  gap: 0.9rem;
  min-width: 0;
  max-width: 100%;
}
.bench-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.bench-fp-kpis { margin-bottom: 0.15rem; }
.bench-hooks { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.bench-copygrid { grid-template-columns: 1fr; }
.bench-kpi,
.bench-panel,
.bench-hooks article,
.bench-copygrid article {
  background: var(--vp-c-bg-elv);
  border: 2px solid var(--vp-c-border);
  border-radius: 16px;
  box-shadow: var(--pc-shadow-sm);
  padding: 1rem 1.05rem 1.1rem;
  min-width: 0;
  max-width: 100%;
}
.bench-kpi:nth-child(1) { border-top: 6px solid var(--vp-c-brand-1); }
.bench-kpi:nth-child(2) { border-top: 6px solid #15803d; }
.bench-kpi:nth-child(3) { border-top: 6px solid #a16207; }
.bench-kpi:nth-child(4) { border-top: 6px solid #1d4ed8; }
.bench-kpi:nth-child(5) { border-top: 6px solid #0f766e; }
.bench-kpi:nth-child(6) { border-top: 6px solid #7c3aed; }
.dark .bench-kpi:nth-child(2) { border-top-color: #4ade80; }
.dark .bench-kpi:nth-child(3) { border-top-color: #facc15; }
.dark .bench-kpi:nth-child(4) { border-top-color: #60a5fa; }
.dark .bench-kpi:nth-child(5) { border-top-color: #2dd4bf; }
.dark .bench-kpi:nth-child(6) { border-top-color: #c4b5fd; }
.bench-kicker {
  margin: 0 0 0.35rem;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--vp-c-text-2);
}
.bench-stat {
  margin: 0;
  font-family: var(--pc-display);
  font-size: clamp(2rem, 4vw, 2.7rem);
  line-height: 1;
  letter-spacing: -0.03em;
  color: var(--vp-c-text-1);
}
.bench-stat-sub,
.bench-copy,
.bench-note,
.bench-hooks p,
.bench-bar-note,
.bench-flow p {
  color: var(--vp-c-text-2);
}
.bench-stat-sub {
  margin: 0.35rem 0 0.55rem;
  font-weight: 700;
  color: var(--vp-c-text-1);
}
.bench-copy,
.bench-note,
.bench-bar-note {
  margin: 0 0 0.6rem;
  font-size: 0.92rem;
}
.bench-copy code,
.bench-note code {
  white-space: nowrap;
}
.bench-panel h3 {
  margin: 0 0 0.4rem;
  font-size: 1.15rem;
  color: var(--vp-c-text-1);
}
.bench-scroll-hint {
  display: none;
  margin: 0 0 0.45rem;
  color: var(--vp-c-text-2);
  font-size: 0.82rem;
}
.bench-hooks p { margin: 0; font-size: 0.92rem; line-height: 1.55; }
.bench-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  margin: 0 0 0.85rem;
}
.bench-pill {
  appearance: none;
  border: 1.5px solid var(--vp-c-border);
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  border-radius: 999px;
  padding: 0.28rem 0.75rem;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}
.bench-pill.active {
  background: var(--vp-c-brand-1);
  color: var(--vp-c-bg);
  border-color: var(--vp-c-brand-1);
}
.dark .bench-pill.active { color: #18181b; }
.bench-bars { display: grid; gap: 0.7rem; }
.bench-bar-label {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--vp-c-text-1);
}
.bench-bar-meta {
  color: var(--vp-c-text-2);
  font-weight: 500;
  white-space: nowrap;
}
.bench-bar-track {
  height: 14px;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  overflow: hidden;
}
.bench-bar-fill {
  height: 100%;
  background: var(--vp-c-brand-1);
}
.bench-bar-fill.tokens { background: #0f766e; }
.dark .bench-bar-fill.tokens { background: #2dd4bf; }
.bench-fp-chart {
  display: grid;
  gap: 0.85rem;
  margin: 0.2rem 0 0.9rem;
}
.bench-fp-row { display: grid; gap: 0.35rem; }
.bench-fp-meta {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  color: var(--vp-c-text-1);
  font-size: 0.9rem;
}
.bench-fp-meta span { color: var(--vp-c-text-2); font-weight: 600; }
.bench-fp-track {
  position: relative;
  height: 22px;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  overflow: hidden;
}
.bench-fp-fill {
  height: 100%;
  border-radius: 999px;
}
.bench-fp-fill.before { background: #b45309; }
.dark .bench-fp-fill.before { background: #fb923c; }
.bench-fp-fill.after { background: #15803d; }
.dark .bench-fp-fill.after { background: #4ade80; }
.bench-fp-gate {
  position: absolute;
  top: -2px;
  bottom: -2px;
  left: 14.285%;
  width: 2px;
  background: #18181b;
  box-shadow: 0 0 0 1px #fff;
  z-index: 1;
}
.dark .bench-fp-gate {
  background: #fbf7f0;
  box-shadow: 0 0 0 1px #18181b;
}
.bench-fp-gate-caption {
  position: relative;
  height: 1.15rem;
  margin: 0;
}
.bench-fp-gate-caption span {
  position: absolute;
  left: 14.285%;
  transform: translateX(-20%);
  white-space: nowrap;
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--vp-c-text-1);
}
.bench-fp-scale {
  display: flex;
  justify-content: space-between;
  margin: 0.15rem 0 0;
  color: var(--vp-c-text-2);
  font-size: 0.78rem;
}
.bench-bar-note { margin: 0.25rem 0 0; }
.bench-scatter-wrap,
.bench-table-scroll,
.bench-heat-wrap {
  overflow-x: auto;
  max-width: 100%;
  min-width: 0;
}
.bench-scatter {
  width: 100%;
  min-width: 640px;
  height: auto;
  display: block;
  background: var(--vp-c-bg);
  border: 1.5px solid var(--vp-c-divider);
  border-radius: 12px;
}
.bench-grid line {
  stroke: var(--vp-c-divider);
  stroke-width: 1;
}
.bench-axis text {
  fill: var(--vp-c-text-1);
  font-size: 15px;
  font-family: var(--pc-sans);
}
.bench-dot-num {
  fill: #fff;
  font-size: 8px;
  font-weight: 700;
  font-family: var(--pc-sans);
  pointer-events: none;
}
.bench-dot-num.light { fill: #fff; }
.dark .bench-dot-num,
.dark .bench-dot-num.light,
.dark .bench-dot-num.dark { fill: #18181b; }
.bench-dot {
  fill: #1d4ed8;
  stroke: var(--vp-c-bg-elv);
  stroke-width: 2;
  cursor: pointer;
}
.dark .bench-dot { fill: #60a5fa; }
.bench-dot.context { fill: #15803d; }
.dark .bench-dot.context { fill: #4ade80; }
.bench-dot.anchor { fill: #a16207; }
.dark .bench-dot.anchor { fill: #fb923c; }
.bench-dot.fail,
.dark .bench-dot.fail { fill: #dc2626; }
.dark .bench-dot.fail { fill: #f87171; }
.bench-dot.active { stroke: var(--vp-c-text-1); stroke-width: 3; }
.bench-tooltip {
  margin: 0.7rem 0 0;
  padding: 0.65rem 0.8rem;
  border: 1.5px solid var(--vp-c-border);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-size: 0.9rem;
}
.bench-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.7rem 1rem;
  list-style: none;
  padding: 0.7rem 0 0;
  margin: 0;
  font-size: 0.88rem;
  color: var(--vp-c-text-2);
}
.bench-legend li {
  display: inline-flex;
  align-items: center;
  margin: 0;
}
.swatch {
  display: inline-block;
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 999px;
  margin-right: 0.35rem;
  background: #1d4ed8;
}
.dark .swatch { background: #60a5fa; }
.swatch.context { background: #15803d; }
.dark .swatch.context { background: #4ade80; }
.swatch.anchor { background: #a16207; }
.dark .swatch.anchor { background: #fb923c; }
.swatch.fail { background: #dc2626; }
.dark .swatch.fail { background: #f87171; }
.swatch.hit { background: #15803d; border-radius: 3px; }
.dark .swatch.hit { background: #4ade80; }
.swatch.miss { background: var(--vp-c-bg-soft); border: 1px solid var(--vp-c-border); border-radius: 3px; }
.swatch.zero { background: var(--vp-c-danger-1); border-radius: 3px; }
.bench-live-table,
.bench-heat {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.86rem;
  color: var(--vp-c-text-1);
}
.bench-live-table { min-width: 760px; }
.bench-heat { min-width: 720px; width: 100%; }
.bench-live-table th,
.bench-live-table td,
.bench-heat th,
.bench-heat td {
  border-bottom: 1px solid var(--vp-c-divider);
  padding: 0.45rem 0.5rem;
  text-align: left;
  white-space: nowrap;
}
.bench-live-table th button {
  appearance: none;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
  padding: 0;
}
.bench-live-table tr.fail td { color: var(--vp-c-danger-1); }
.bench-live-table tr.anchor td:first-child { font-weight: 700; }
.bench-heat th small {
  display: block;
  color: var(--vp-c-text-2);
  font-weight: 500;
}
.bench-heat td.hit {
  background: #dcfce7;
  color: #14532d;
  text-align: center;
  font-weight: 700;
}
.dark .bench-heat td.hit {
  background: rgba(74, 222, 128, 0.18);
  color: #bbf7d0;
}
.bench-heat td.miss {
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-3);
  text-align: center;
}
.bench-heat td.count { font-weight: 700; text-align: center; }
.bench-heat td.count.zero { color: var(--vp-c-danger-1); }
.bench-flow {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 0.6rem;
  list-style: none;
  padding: 0;
  margin: 0 0 1rem;
}
.bench-flow li {
  border: 1.5px solid var(--vp-c-border);
  border-radius: 12px;
  padding: 0.7rem;
  background: var(--vp-c-bg);
  min-width: 0;
}
.bench-flow-n {
  display: inline-flex;
  width: 1.4rem;
  height: 1.4rem;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: var(--vp-c-brand-1);
  color: var(--vp-c-bg);
  font-size: 0.75rem;
  font-weight: 700;
  margin-bottom: 0.35rem;
}
.dark .bench-flow-n { color: #18181b; }
.bench-flow strong {
  display: block;
  color: var(--vp-c-text-1);
  margin-bottom: 0.25rem;
}
.bench-flow p { margin: 0; font-size: 0.82rem; line-height: 1.45; }
.bench-copyhead {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.6rem;
  margin-bottom: 0.55rem;
  color: var(--vp-c-text-1);
}
.bench-copygrid pre {
  margin: 0;
  padding: 0.75rem 0.85rem;
  overflow-x: auto;
  background: var(--vp-c-bg);
  border: 1.5px solid var(--vp-c-divider);
  border-radius: 10px;
  color: var(--vp-c-text-1);
  font-size: 0.78rem;
  line-height: 1.5;
}
@media (max-width: 980px) {
  .bench-kpis,
  .bench-hooks,
  .bench-flow {
    grid-template-columns: 1fr 1fr;
  }
}
@media (max-width: 860px) {
  .bench-kpis,
  .bench-hooks,
  .bench-flow {
    grid-template-columns: 1fr;
  }
  .bench-scroll-hint { display: block; }
  .bench-heat-wrap::after,
  .bench-table-scroll::after {
    content: "Scroll sideways to read the full table.";
    display: block;
    margin-top: 0.4rem;
    color: var(--vp-c-text-2);
    font-size: 0.82rem;
  }
  .bench-scatter { min-width: 680px; }
  .bench-bar-label,
  .bench-fp-meta {
    flex-direction: column;
    gap: 0.15rem;
  }
  .bench-bar-meta { white-space: normal; }
}
</style>
