<script setup lang="ts">
type Cell = {
  id: string;
  short: string;
  recallPct: number;
  recallLabel: string;
  fpPct: number;
  cost: number;
  pass: boolean;
  context: boolean;
};

const cells: Cell[] = [
  { id: 'haiku-std', short: 'Haiku 5.5 · standard', recallPct: 60, recallLabel: '9/15 · 60%', fpPct: 0, cost: 0.0125, pass: true, context: false },
  { id: 'haiku-deep', short: 'Haiku 5.5 · deep', recallPct: 66.7, recallLabel: '10/15 · 66.7%', fpPct: 4.3, cost: 0.0163, pass: true, context: false },
  { id: 'gpt-deep', short: 'GPT-5 mini · deep', recallPct: 46.7, recallLabel: '7/15 · 46.7%', fpPct: 8.7, cost: 0.0496, pass: true, context: false },
  { id: 'gemini-deep', short: 'Gemini 3.5 Flash-Lite · deep', recallPct: 53.3, recallLabel: '8/15 · 53.3%', fpPct: 0, cost: 0.0209, pass: true, context: false },
  { id: 'grok-deep', short: 'Grok 4.20 · deep', recallPct: 53.3, recallLabel: '8/15 · 53.3%', fpPct: 24, cost: 0.0331, pass: false, context: false },
  { id: 'haiku-ctx', short: 'Haiku 5.5 · --context deep', recallPct: 60, recallLabel: '9/15 · 60%', fpPct: 4.5, cost: 0.0245, pass: true, context: true },
  { id: 'gpt-ctx', short: 'GPT-5 mini · --context deep', recallPct: 73.3, recallLabel: '11/15 · 73.3%', fpPct: 0, cost: 0.055, pass: true, context: true },
];

const numbered = cells.map((cell, index) => ({ ...cell, n: index + 1 }));

const ranked = [...cells].sort((a, b) => b.recallPct - a.recallPct || a.cost - b.cost);

const plot = { l: 58, r: 18, t: 18, b: 52, w: 680, h: 360 };
const xMin = 0.008;
const xMax = 0.062;
const yMin = 40;
const yMax = 80;

function xPos(cost: number) {
  return plot.l + ((cost - xMin) / (xMax - xMin)) * (plot.w - plot.l - plot.r);
}
function yPos(recall: number) {
  return plot.t + (1 - (recall - yMin) / (yMax - yMin)) * (plot.h - plot.t - plot.b);
}

const xTicks = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06];
const yTicks = [40, 50, 60, 70, 80];
</script>

<template>
  <div class="bench-visuals">
    <section class="bench-kpis" aria-label="Headline benchmark numbers">
      <article class="bench-kpi bench-kpi-holdout">
        <p class="bench-kicker">Unseen holdout · holdout-v1</p>
        <p class="bench-stat">73.3%</p>
        <p class="bench-stat-sub">recall · 11/15 · 0% FP</p>
        <p class="bench-copy">GPT-5 mini + <code>--context</code> · $0.0550/run</p>
        <ul>
          <li><strong>66.7%</strong> unguided (10/15) at <strong>4.3% FP</strong> · Haiku 5.5 · $0.0163/run</li>
          <li><strong>14/15</strong> union across all 7 cells</li>
        </ul>
      </article>
      <article class="bench-kpi bench-kpi-dev">
        <p class="bench-kicker">In-sample dev suite · bench-app-v0</p>
        <p class="bench-stat">95.6%</p>
        <p class="bench-stat-sub">mean recall · 100% pass@3 (15/15)</p>
        <p class="bench-copy">Haiku 5.5 <code>deep</code> · 0.0% FP · $0.0108/run</p>
        <ul>
          <li>Development tuning fixture, not the unseen holdout</li>
          <li>18/18 v4 runs valid · $0.28014594 total spend</li>
        </ul>
      </article>
      <article class="bench-kpi bench-kpi-cost">
        <p class="bench-kicker">Cost per full exploratory run</p>
        <p class="bench-stat">$0.01–$0.06</p>
        <p class="bench-stat-sub">pennies per run · zero brittle selectors</p>
        <p class="bench-copy">Holdout cells: $0.0125–$0.0550 · 21 runs · $0.6634 settled</p>
        <ul>
          <li>Playwright explores the live page; no recorded selectors</li>
          <li>OpenRouter list spend, not a marketing estimate</li>
        </ul>
      </article>
    </section>

    <section class="bench-panel" aria-labelledby="bench-recall-title">
      <h3 id="bench-recall-title">holdout-v1 recall by cell</h3>
      <p class="bench-note">Union recall across 3 apps and 15 seeded bugs. The ≤10% adjudicated FP gate is marked on each row. Grok 4.20 is the only cell that fails it (24% FP).</p>
      <div class="bench-bars" role="img" aria-label="Horizontal bar chart of holdout-v1 recall for seven model cells">
        <div v-for="cell in ranked" :key="cell.id" class="bench-bar-row" :class="{ fail: !cell.pass, context: cell.context }">
          <div class="bench-bar-label">
            <span>{{ cell.short }}</span>
            <span class="bench-bar-meta">{{ cell.recallLabel }} · FP {{ cell.fpPct }}% {{ cell.pass ? '✅' : '❌' }}</span>
          </div>
          <div class="bench-bar-track">
            <div class="bench-bar-fill" :style="{ width: cell.recallPct + '%' }"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-scatter-title">
      <h3 id="bench-scatter-title">Recall vs. cost per run</h3>
      <p class="bench-note">Each point is one holdout-v1 cell. Higher is more recall; left is cheaper. Red marks the cell that failed the 10% FP gate.</p>
      <div class="bench-scatter-wrap">
      <svg class="bench-scatter" viewBox="0 0 680 360" role="img" aria-labelledby="scatter-title scatter-desc">
        <title id="scatter-title">holdout-v1 recall versus average cost per run</title>
        <desc id="scatter-desc">Scatter plot of seven tested cells. GPT-5 mini with context reaches 73.3 percent recall at 0.055 dollars per run. Grok 4.20 sits at 53.3 percent recall and fails the false-positive gate.</desc>
        <g class="bench-grid">
          <line v-for="tick in yTicks" :key="'y'+tick" :x1="plot.l" :x2="plot.w - plot.r" :y1="yPos(tick)" :y2="yPos(tick)" />
          <line v-for="tick in xTicks" :key="'x'+tick" :x1="xPos(tick)" :x2="xPos(tick)" :y1="plot.t" :y2="plot.h - plot.b" />
        </g>
        <g class="bench-axis">
          <text v-for="tick in yTicks" :key="'yl'+tick" :x="plot.l - 8" :y="yPos(tick) + 5" text-anchor="end">{{ tick }}%</text>
          <text v-for="tick in xTicks" :key="'xl'+tick" :x="xPos(tick)" :y="plot.h - plot.b + 22" text-anchor="middle">${{ tick.toFixed(2) }}</text>
          <text :x="(plot.l + plot.w - plot.r) / 2" :y="plot.h - 10" text-anchor="middle">Avg cost / run</text>
        </g>
        <g v-for="cell in numbered" :key="'pt'+cell.id">
          <circle
            :cx="xPos(cell.cost)"
            :cy="yPos(cell.recallPct)"
            r="11"
            :class="['bench-dot', { fail: !cell.pass, context: cell.context }]"
          >
            <title>{{ cell.n }}. {{ cell.short }}: {{ cell.recallLabel }}, FP {{ cell.fpPct }}%, ${{ cell.cost }}/run</title>
          </circle>
          <text class="bench-dot-num" :x="xPos(cell.cost)" :y="yPos(cell.recallPct) + 4" text-anchor="middle">{{ cell.n }}</text>
        </g>
      </svg>
      </div>
      <ol class="bench-point-key">
        <li v-for="cell in numbered" :key="'key'+cell.id">
          <span class="bench-point-n" :class="{ fail: !cell.pass, context: cell.context }">{{ cell.n }}</span>
          {{ cell.short }} · {{ cell.recallLabel }} · ${{ cell.cost.toFixed(4) }}/run · FP {{ cell.fpPct }}%
        </li>
      </ol>
      <ul class="bench-legend">
        <li><span class="swatch pass"></span> Passes ≤10% FP gate</li>
        <li><span class="swatch context"></span> Charter <code>--context</code></li>
        <li><span class="swatch fail"></span> Fails FP gate (Grok 4.20, 24%)</li>
      </ul>
    </section>

    <section class="bench-panel" aria-labelledby="bench-lift-title">
      <h3 id="bench-lift-title">Unguided vs. <code>--context</code> charter lift</h3>
      <p class="bench-note">Same model, same <code>deep</code> depth, unseen holdout. GPT-5 mini is the large lift. Haiku 5.5 did not gain recall from the charter on this suite.</p>
      <div class="bench-lift">
        <article>
          <p class="bench-kicker">GPT-5 mini · deep</p>
          <div class="bench-lift-pair">
            <div>
              <p class="bench-lift-num">46.7%</p>
              <p>Unguided · 7/15 · 8.7% FP · 0/3 invariants</p>
            </div>
            <p class="bench-lift-arrow" aria-hidden="true">→</p>
            <div>
              <p class="bench-lift-num accent">73.3%</p>
              <p><code>--context</code> · 11/15 · 0% FP · 1/3 invariants (HB-15)</p>
            </div>
          </div>
          <p class="bench-lift-delta">+26.6 pp recall · +1 business-logic invariant · FP 8.7% → 0%</p>
        </article>
        <article>
          <p class="bench-kicker">Claude Haiku 5.5 · deep</p>
          <div class="bench-lift-pair">
            <div>
              <p class="bench-lift-num">66.7%</p>
              <p>Unguided · 10/15 · 4.3% FP · 1/3 invariants (HB-09)</p>
            </div>
            <p class="bench-lift-arrow" aria-hidden="true">→</p>
            <div>
              <p class="bench-lift-num">60%</p>
              <p><code>--context</code> · 9/15 · 4.5% FP · 1/3 invariants (HB-09)</p>
            </div>
          </div>
          <p class="bench-lift-delta muted">−6.7 pp recall on this holdout. Charter lift is model-dependent.</p>
        </article>
      </div>
    </section>

    <section class="bench-panel" aria-labelledby="bench-split-title">
      <h3 id="bench-split-title">In-sample development suite vs. unseen holdout</h3>
      <p class="bench-note">These are different fixtures. The 95.6% / 100% pass@3 numbers come from the suite used while tuning. The holdout is three apps the engine had not been scored on.</p>
      <div class="bench-split">
        <article>
          <p class="bench-kicker">bench-app-v0 · in-sample</p>
          <p class="bench-stat">15/15</p>
          <p class="bench-stat-sub">pass@3 at <code>deep</code> · mean 14.33/15 (95.6%)</p>
          <ul>
            <li>1 local fixture · 15 seeded bugs · 3 clean controls</li>
            <li>Commit <code>449161c7</code> · 18 runs · 0 scored FP</li>
            <li>Haiku 5.5 <code>deep</code> · $0.0108/run</li>
            <li><code>standard</code> pass@3 is 13/15 (misses BUG-10 and BUG-15)</li>
          </ul>
        </article>
        <article>
          <p class="bench-kicker">holdout-v1 · unseen</p>
          <p class="bench-stat">11/15</p>
          <p class="bench-stat-sub">best cell · 73.3% · union 14/15</p>
          <ul>
            <li>3 unseen apps · 15 seeded bugs · 6 clean controls</li>
            <li>Commit <code>a983b40b</code> · 21 runs · $0.6634 settled</li>
            <li>Best unguided: Haiku 5.5 <code>deep</code> 10/15 (66.7%)</li>
            <li>Only miss across every cell: HB-14 (<code>.pdf</code> download)</li>
          </ul>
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
.bench-lift,
.bench-split {
  display: grid;
  gap: 0.9rem;
  min-width: 0;
  max-width: 100%;
}
.bench-kpis {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.bench-lift,
.bench-split {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.bench-kpi,
.bench-panel,
.bench-lift article,
.bench-split article {
  background: var(--vp-c-bg-elv);
  border: 2px solid var(--vp-c-border);
  border-radius: 16px;
  box-shadow: var(--pc-shadow-sm);
  padding: 1rem 1.05rem 1.1rem;
  min-width: 0;
  max-width: 100%;
}
.bench-kpi-holdout { border-top: 6px solid var(--vp-c-brand-1); }
.bench-kpi-dev { border-top: 6px solid #a16207; }
.dark .bench-kpi-dev { border-top-color: #facc15; }
.bench-kpi-cost { border-top: 6px solid #15803d; }
.bench-split article:first-child { border-top: 6px solid #a16207; }
.dark .bench-split article:first-child { border-top-color: #facc15; }
.dark .bench-split article:last-child { border-top-color: #60a5fa; }
.bench-split article:last-child { border-top: 6px solid var(--vp-c-brand-1); }
.bench-copy code,
.bench-kpi code {
  white-space: nowrap;
}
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
}
.bench-stat-sub,
.bench-copy,
.bench-note,
.bench-lift p,
.bench-split li,
.bench-kpi li {
  color: var(--vp-c-text-2);
}
.bench-stat-sub {
  margin: 0.35rem 0 0.55rem;
  font-weight: 700;
  color: var(--vp-c-text-1);
}
.bench-copy,
.bench-note {
  margin: 0 0 0.6rem;
  font-size: 0.92rem;
}
.bench-kpi ul,
.bench-split ul {
  margin: 0;
  padding-left: 1.1rem;
}
.bench-kpi li + li,
.bench-split li + li {
  margin-top: 0.3rem;
}
.bench-panel h3 {
  margin: 0 0 0.4rem;
  font-size: 1.15rem;
}
.bench-bars {
  display: grid;
  gap: 0.7rem;
}
.bench-bar-label {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  font-size: 0.88rem;
  font-weight: 600;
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
.bench-bar-row.context .bench-bar-fill {
  background: #15803d;
}
.dark .bench-bar-row.context .bench-bar-fill {
  background: #4ade80;
}
.bench-bar-row.fail .bench-bar-fill {
  background: var(--vp-c-danger-1);
}
.bench-scatter-wrap {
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
  font-size: 16px;
  font-family: var(--pc-sans);
}
.bench-dot-num {
  fill: #fff;
  font-size: 12px;
  font-weight: 700;
  font-family: var(--pc-sans);
  pointer-events: none;
}
.bench-point-key {
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.4rem;
  margin: 0.8rem 0 0;
  padding: 0;
  list-style: none;
  font-size: 0.92rem;
}
.bench-point-n {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  margin-right: 0.35rem;
  border-radius: 999px;
  background: var(--vp-c-brand-1);
  color: #fff;
  font-size: 0.75rem;
  font-weight: 700;
}
.bench-point-n.context { background: #15803d; }
.bench-point-n.fail { background: var(--vp-c-danger-1); }
.bench-dot {
  fill: var(--vp-c-brand-1);
  stroke: var(--vp-c-bg-elv);
  stroke-width: 2;
}
.bench-dot.context {
  fill: #15803d;
}
.dark .bench-dot.context {
  fill: #4ade80;
}
.bench-dot.fail {
  fill: var(--vp-c-danger-1);
}
.bench-legend {
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.35rem;
  list-style: none;
  padding: 0.7rem 0 0;
  margin: 0;
  font-size: 0.88rem;
}
.swatch {
  display: inline-block;
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 999px;
  margin-right: 0.35rem;
  vertical-align: -1px;
  background: var(--vp-c-brand-1);
}
.swatch.context { background: #15803d; }
.dark .swatch.context { background: #4ade80; }
.swatch.fail { background: var(--vp-c-danger-1); }
.bench-lift-pair {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  gap: 0.6rem;
  align-items: center;
}
.bench-lift-num {
  margin: 0;
  font-family: var(--pc-display);
  font-size: 2rem;
  line-height: 1;
  color: var(--vp-c-text-1);
}
.bench-lift-num.accent {
  color: var(--vp-c-brand-1);
}
.bench-lift-arrow {
  margin: 0;
  font-size: 1.6rem;
  font-weight: 700;
}
.bench-lift-delta {
  margin: 0.8rem 0 0;
  font-weight: 700;
  color: var(--vp-c-text-1);
}
.bench-lift-delta.muted {
  font-weight: 600;
  color: var(--vp-c-text-2);
}
@media (max-width: 860px) {
  .bench-kpis,
  .bench-lift,
  .bench-split,
  .bench-lift-pair,
  .bench-legend,
  .bench-point-key {
    grid-template-columns: 1fr;
  }
  .bench-scatter-wrap::after {
    content: "Scroll sideways to read the chart axes.";
    display: block;
    margin-top: 0.4rem;
    color: var(--vp-c-text-2);
    font-size: 0.82rem;
  }
  .bench-bar-label {
    flex-direction: column;
    gap: 0.15rem;
  }
  .bench-bar-meta {
    white-space: normal;
  }
}
</style>
