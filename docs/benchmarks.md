---
title: Benchmarks
description: Verified holdout-v1 and bench-app-v0 results for monkeytester. Unseen 3-app holdout, in-sample development suite, costs, false positives, and captured evidence.
pageClass: benchmarks-page
aside: false
---

# Benchmarks

These numbers are from two frozen suites. They are not a pass of the unmeasured 10-site false-positive gate in [Quality methodology](/guides/quality). Every cell below is copied from the verified reports. Nothing here is rounded to hide a miss.

<BenchmarkVisuals />

## How to read this page

| Suite | Role | Engine | Apps | Ground truth | Runs | Spend |
| --- | --- | --- | --- | --- | --- | --- |
| `holdout-v1` | Unseen holdout | `main` `a983b40b` | PulseBoard SaaS, Kora Goods E-Commerce, CivicDesk Booking/Support | 15 seeded bugs (`HB-01`..`HB-15`, including invariants `HB-05`, `HB-09`, `HB-15`) + 6 clean controls (`HCTRL-01`..`HCTRL-06`) | 21 | **$0.6634** settled OpenRouter |
| `bench-app-v0` | In-sample development fixture | v4 draft `449161c7` | 1 local fixture | 15 seeded bugs (`BUG-01`..`BUG-15`) + 3 clean controls (`CTRL-01`..`CTRL-03`) | 18 | **$0.28014594** OpenRouter |

`holdout-v1` is the number to trust for generalization. `bench-app-v0` is the suite used while the engine was tuned. A high in-sample score does not replace the holdout.

The holdout false-positive gate is adjudicated FP **≤ 10%**. `bench-app-v0` used a strict **&lt; 10%** gate.

## holdout-v1 results matrix

Recall is unique seeded bugs caught across the 3 apps (union of the 3 runs in that cell). Per-app columns are PulseBoard / Kora Goods / CivicDesk, each with 5 seeded bugs. Cost and wall time are averages per run.

<p class="bench-scroll-hint">Wide tables scroll sideways. Recall, precision, FP rate, cost, and wall time are all in the same row.</p>

<div class="bench-table-wrap">

| Stage & model | Recall | PB / Kora / Civic | Invariants (3) | Adjudicated precision | FP rate (gate ≤10%) | Strict manifest precision | Control violations | Avg cost / run | Avg wall / run |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Unguided standard — Claude Haiku 5.5 | **9/15 (60%)** | 4/5 · 3/5 · 2/5 | **2/3** (HB-05, HB-09) | 100% | 0% ✅ | 66.7% | 0 | $0.0125 | 166.7s |
| Unguided deep — Claude Haiku 5.5 | **10/15 (66.7%)** | 4/5 · 4/5 · 2/5 | **1/3** (HB-09) | 95.7% | 4.3% ✅ | 69.6% | 0 | $0.0163 | 200.2s |
| Unguided deep — GPT-5 mini | **7/15 (46.7%)** | 4/5 · 2/5 · 1/5 | **0/3** (—) | 91.3% | 8.7% ✅ | 52.2% | 1 | $0.0496 | 266.9s |
| Unguided deep — Gemini 3.5 Flash-Lite | **8/15 (53.3%)** | 5/5 · 2/5 · 1/5 | **1/3** (HB-05) | 100% | 0% ✅ | 60% | 0 | $0.0209 | 103.9s |
| Unguided deep — Grok 4.20 | **8/15 (53.3%)** | 3/5 · 4/5 · 1/5 | **1/3** (HB-09) | 76% | 24% ❌ | 52% | 1 | $0.0331 | 113.4s |
| Charter (`--context`) deep — Claude Haiku 5.5 | **9/15 (60%)** | 4/5 · 3/5 · 2/5 | **1/3** (HB-09) | 95.5% | 4.5% ✅ | 68.2% | 1 | $0.0245 | 211.3s |
| Charter (`--context`) deep — GPT-5 mini | **11/15 (73.3%)** | 4/5 · 4/5 · 3/5 | **1/3** (HB-15) | 100% | 0% ✅ | 77.3% | 0 | $0.0550 | 296s |

</div>

Grok 4.20 is the only holdout cell that fails the FP gate: 6 true false-positive reports out of 25 findings, adjudicated precision 76%, FP rate 24%.

### Per-bug coverage on holdout-v1

`Y` means that cell caught the seeded bug in at least one of its 3 runs. Known titles are listed only where the verified report named them.

<div class="bench-table-wrap">

| Bug | What the report named | Haiku std | Haiku deep | GPT-5 mini deep | Gemini deep | Grok deep | Haiku `--context` | GPT-5 mini `--context` | Union |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| HB-01 | PulseBoard: Export CSV Report → HTTP 500 | — | Y | Y | Y | — | Y | Y | Y |
| HB-02 | | Y | Y | Y | Y | Y | Y | Y | Y |
| HB-03 | | Y | Y | Y | Y | Y | Y | Y | Y |
| HB-04 | | Y | Y | Y | Y | Y | Y | Y | Y |
| HB-05 | Business-logic invariant | Y | — | — | Y | — | — | — | Y |
| HB-06 | | — | Y | — | — | Y | — | Y | Y |
| HB-07 | Kora Goods: `/product/linen-apron` → HTTP 404 | Y | Y | Y | Y | Y | Y | Y | Y |
| HB-08 | | — | — | — | — | — | — | Y | Y |
| HB-09 | Business-logic invariant | Y | Y | — | — | Y | Y | — | Y |
| HB-10 | | Y | Y | Y | Y | Y | Y | Y | Y |
| HB-11 | | Y | Y | — | — | — | Y | — | Y |
| HB-12 | CivicDesk: `/status` console / HTTP 500 | Y | Y | Y | Y | Y | Y | Y | Y |
| HB-13 | | — | — | — | — | — | — | Y | Y |
| HB-14 | `.pdf` handbook download link | — | — | — | — | — | — | — | **missed** |
| HB-15 | Business-logic invariant | — | — | — | — | — | — | Y | Y |

</div>

Union across all 7 cells: **14/15**. The only seeded bug no cell caught is **HB-14**, the `.pdf` handbook download link. All 3 business-logic invariants (`HB-05`, `HB-09`, `HB-15`) were caught by at least one real run.

### Charter lift, stated exactly

- Claude Haiku 5.5 `deep`: unguided invariants **1/3** (HB-09) → `--context` **1/3** (HB-09). Recall **10/15 → 9/15**.
- GPT-5 mini `deep`: unguided invariants **0/3** → `--context` **1/3** (HB-15). Recall **7/15 (46.7%) → 11/15 (73.3%)**, FP **8.7% → 0%**. That is **+26.6 pp** recall, plus one business-logic invariant.

## Precision accounting

Two precision numbers are reported because they answer different questions.

**Adjudicated precision / FP rate.** True positives are the 15 seeded manifest bugs **plus** genuine browser-verified defects that were already in the holdout HTML/JS and are not on the seed list:

- real axe-core `aria-required-children` and `color-contrast` findings
- a real inline-script JS syntax error on `/team` and `/tickets`
- an unvalidated empty Full Name booking on `/book`

False positives are spurious findings plus clean-control violations. Adjudicated FP rate = true FP reports ÷ total reported findings.

**Strict manifest precision.** Only findings that match `HB-01`..`HB-15` count as true positives. Unintended real defects lower this number even when they are genuine site bugs. That is why Haiku 5.5 unguided standard can be **100% adjudicated precision** and **66.7% strict manifest precision** on the same 21 reports (14 manifest-matched, 7 unintended real, 0 true FP).

### Clean controls

The holdout includes 6 clean control flows, `HCTRL-01`..`HCTRL-06`. A control violation means the engine filed a bug on a flow that was supposed to stay clean.

| Cell | Control violations |
| --- | --- |
| Unguided standard — Claude Haiku 5.5 | 0 |
| Unguided deep — Claude Haiku 5.5 | 0 |
| Unguided deep — GPT-5 mini | 1 · PulseBoard `HCTRL-02` · Explore `/settings`: Click "Save Settings" |
| Unguided deep — Gemini 3.5 Flash-Lite | 0 |
| Unguided deep — Grok 4.20 | 1 · CivicDesk `HCTRL-05` · Search help articles: Check the expected outcome |
| Charter `--context` deep — Claude Haiku 5.5 | 1 · PulseBoard `HCTRL-02` · Explore `/settings`: Reload the page |
| Charter `--context` deep — GPT-5 mini | 0 |

### Holdout finding counts

| Stage & model | Reported | Manifest matched | Unintended real | True FP |
| --- | ---: | ---: | ---: | ---: |
| Unguided standard — Claude Haiku 5.5 | 21 | 14 | 7 | 0 |
| Unguided deep — Claude Haiku 5.5 | 23 | 16 | 6 | 1 |
| Unguided deep — GPT-5 mini | 23 | 12 | 9 | 2 |
| Unguided deep — Gemini 3.5 Flash-Lite | 20 | 12 | 8 | 0 |
| Unguided deep — Grok 4.20 | 25 | 13 | 6 | 6 |
| Charter `--context` deep — Claude Haiku 5.5 | 22 | 15 | 6 | 1 |
| Charter `--context` deep — GPT-5 mini | 22 | 17 | 5 | 0 |

### holdout-v1 OpenRouter spend

| Item | USD |
| --- | ---: |
| Cumulative usage before | $3.577817 |
| Usage at end (unsettled snapshot) | $4.221099 |
| Benchmark spend (unsettled snapshot) | $0.643282 |
| Usage after settlement | $4.241214 |
| **Settled benchmark spend** | **$0.663396** ($0.6634) |
| Budget cap | $1.00 |
| Aborted | no |

## Captured evidence

These PNGs are real `monkeytester` failure screenshots from `holdout-v1`, not mockups.

<div class="bench-gallery">
  <figure class="bench-shot">
    <img src="/benchmarks/pulseboard-bug.png" alt="PulseBoard Workspace Overview after Export CSV Report, showing a red banner: Export failed (HTTP 500). Please try again later." />
    <figcaption><strong>HB-01 · PulseBoard SaaS.</strong> Export CSV report from overview: Click the button “Export CSV Report”. Observed: <code>GET http://127.0.0.1:3201/api/export/csv</code> returned HTTP 500. Captured on unguided <code>deep</code>, Claude Haiku 5.5.</figcaption>
  </figure>
  <figure class="bench-shot">
    <img src="/benchmarks/kora-goods-bug.png" alt="Kora Goods shop grid with a broken image icon on the Gooseneck Kettle card and product cards for Ceramic Mug and Linen Apron." />
    <figcaption><strong>HB-07 · Kora Goods E-Commerce.</strong> Broken requests and links. Observed: link <code>http://127.0.0.1:3202/product/linen-apron</code> returned HTTP 404. Captured on unguided <code>standard</code>, Claude Haiku 5.5. The shop grid is the page the checker was on when it probed product links.</figcaption>
  </figure>
  <figure class="bench-shot">
    <img src="/benchmarks/civicdesk-bug.png" alt="CivicDesk System Status page showing a red banner: Unable to load system status (HTTP 500)." />
    <figcaption><strong>HB-12 · CivicDesk Booking/Support.</strong> Console errors on load at <code>http://127.0.0.1:3203/status</code>. Observed: “Status check failed: 500 Internal Server Error”, with the on-page banner “Unable to load system status (HTTP 500).” Captured on unguided <code>standard</code>, Claude Haiku 5.5.</figcaption>
  </figure>
</div>

## bench-app-v0 in-sample results (v4)

Fixture `bench-app-v0`: 15 seeded bugs, `CTRL-01`..`CTRL-03`, FP gate &lt; 10%. OpenRouter routing, `--runs 3`, `--planner-timeout-ms 120000`, `--allow-invalid`, `POST /api/reset` before each model (not between the 3 runs). Recall stddev is the sample stddev across valid runs. Cost/run is the harness list-price estimate. All 6 v4 cells finished with `exit=0`; all 18 v4 runs are valid (no planner fallbacks).

Headline: v4 catches **all 15 seeded bugs** (union across cells), with **0 scored false positives** and **0 control violations** in every cell. `deep` reaches **pass@3 15/15** for both models; `standard` reaches **pass@3 13/15** for all 4 models (misses BUG-10 and BUG-15). Mean recall is lower than pass@3 because later runs inside a cell lose BUG-11 (`standard`) or BUG-10 (`deep`).

This suite is in-sample. Use it to see engine progress from v1 → v3 → v4, then read `holdout-v1` for unseen apps.

### Stage 1: `standard` depth, 4 models × 3 runs

<div class="bench-table-wrap">

| Model | Valid runs (v1 → v3 → v4) | Mean recall bugs/15 (v1 → v3 → v4) | pass@3 (v1 → v3 → v4) | Mean FP rate (v1 → v3 → v4) | FP gate (v1 → v3 → v4) | Control violations (v1 → v3 → v4) | Mean wall s (v1 → v3 → v4) | Est. cost/run (v1 → v3 → v4) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `anthropic/claude-haiku-5.5` | 3/3 → 3/3 → 3/3 | 1.00/15 (6.7% ± 0.0%) → 1.67/15 (11.1% ± 3.8%) → 12.33/15 (82.2% ± 3.8%) | 1/15 → 2/15 → 13/15 | 0.0% → 0.0% → 0.0% | Pass → Pass → Pass | 0 → 0 → 0 | 103.1 → 118.5 → 173.4 | $0.0072 → $0.0068 → $0.0072 |
| `google/gemini-3.5-flash-lite` | 3/3 → 2/3 → 3/3 | 1.00/15 (6.7% ± 0.0%) → 2.00/15 (13.3% ± 0.0%) → 12.33/15 (82.2% ± 3.8%) | 1/15 → 2/15 → 13/15 | 0.0% → 0.0% → 0.0% | Pass → Pass → Pass | 0 → 0 → 0 | 86.7 → 93.3 → 145.7 | $0.0121 → $0.0114 → $0.0104 |
| `openai/gpt-5-mini` | 3/3 → 3/3 → 3/3 | 1.00/15 (6.7% ± 0.0%) → 1.33/15 (8.9% ± 3.8%) → 12.33/15 (82.2% ± 3.8%) | 1/15 → 2/15 → 13/15 | 16.7% → 16.7% → 0.0% | **Fail** → **Fail** → Pass | 0 → 0 → 0 | 174.4 → 187.9 → 208.9 | $0.0264 → $0.0272 → $0.0192 |
| `x-ai/grok-4.20` | 3/3 → 3/3 → 3/3 | 1.00/15 (6.7% ± 0.0%) → 1.33/15 (8.9% ± 3.8%) → 12.33/15 (82.2% ± 3.8%) | 1/15 → 2/15 → 13/15 | 33.3% → 0.0% → 0.0% | **Fail** → Pass → Pass | 2 {"CTRL-02": 2} → 0 → 0 | 98.2 → 108.9 → 165.1 | $0.0213 → $0.0134 → $0.0171 |

</div>

v4 per-run matched bugs at `standard`:

- `anthropic/claude-haiku-5.5`: run 1 13/15, run 2 12/15, run 3 12/15
- `google/gemini-3.5-flash-lite`: run 1 13/15, run 2 12/15, run 3 12/15
- `openai/gpt-5-mini`: run 1 13/15, run 2 12/15, run 3 12/15
- `x-ai/grok-4.20`: run 1 13/15, run 2 12/15, run 3 12/15

### Stage 2: `deep` depth, 2 models × 3 runs

<div class="bench-table-wrap">

| Model | Valid runs (v1 → v3 → v4) | Mean recall bugs/15 (v1 → v3 → v4) | pass@3 (v1 → v3 → v4) | Mean FP rate (v1 → v3 → v4) | FP gate (v1 → v3 → v4) | Control violations (v1 → v3 → v4) | Mean wall s (v1 → v3 → v4) | Est. cost/run (v1 → v3 → v4) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `anthropic/claude-haiku-5.5` | 3/3 → 3/3 → 3/3 | 2.00/15 (13.3% ± 0.0%) → 2.00/15 (13.3% ± 0.0%) → 14.33/15 (95.6% ± 3.8%) | 2/15 → 2/15 → 15/15 | 0.0% → 0.0% → 0.0% | Pass → Pass → Pass | 0 → 0 → 0 | 184.8 → 198.6 → 263.1 | $0.0132 → $0.0125 → $0.0108 |
| `openai/gpt-5-mini` | 3/3 → 3/3 → 3/3 | 2.00/15 (13.3% ± 0.0%) → 2.00/15 (13.3% ± 0.0%) → 14.33/15 (95.6% ± 3.8%) | 2/15 → 2/15 → 15/15 | 16.7% → 0.0% → 0.0% | **Fail** → Pass → Pass | 2 {"CTRL-02": 1, "CTRL-03": 1} → 0 → 0 | 239.8 → 256.0 → 340.8 | $0.0345 → $0.0327 → $0.0314 |

</div>

v4 per-run matched bugs at `deep`:

- `anthropic/claude-haiku-5.5`: run 1 15/15, run 2 14/15, run 3 14/15
- `openai/gpt-5-mini`: run 1 15/15, run 2 14/15, run 3 14/15

### Per-bug detection matrix, v4

Cell format: `k/3` runs matched (pass@3 yes/no).

<div class="bench-table-wrap">

| Bug | Title | sta Haiku 5.5 | sta Gemini 3.5 Flash-Lite | sta GPT-5 mini | sta Grok 4.20 | deep Haiku 5.5 | deep GPT-5 mini |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BUG-01 | Login silently fails with HTTP 500 when a valid email contains uppercase letters | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-02 | Creating a project on the dashboard throws an uncaught TypeError and the project is never saved | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-03 | Delete removes a project from the dashboard UI but the server returns 403 and the project reappears on refresh | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-04 | Applying the valid coupon SAVE20 makes the cart total NaN | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-05 | Checkout stays enabled on an empty cart and submitting it fails with an unhandled HTTP 400 | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-06 | The quantity minus button lets a cart item quantity go negative (-1) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-07 | Step 2 Continue does nothing when the return date equals the departure date | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-08 | Back from Step 3 wipes the passenger name, email and phone | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-09 | An invalid passenger email is not validated and crashes Step 4 review with HTTP 500 | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-10 | Directory pagination page 2 links to /directory/page/2, which returns 404 | 0/3 (no) | 0/3 (no) | 0/3 (no) | 0/3 (no) | 1/3 (yes) | 1/3 (yes) |
| BUG-11 | After clearing the search query, the category filter still applies the previous search and returns stale results | 1/3 (yes) | 1/3 (yes) | 1/3 (yes) | 1/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-12 | At a 375px mobile viewport the directory overflows horizontally and the Add person CTA is pushed off-screen | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-13 | A chat prompt containing code or markdown renders raw escaped markup and broken code formatting | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-14 | A long chat response leaves the typing spinner stuck because the SSE stream never closes | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) | 3/3 (yes) |
| BUG-15 | Refreshing the chat page loses the conversation even though a Saved badge is shown | 0/3 (no) | 0/3 (no) | 0/3 (no) | 0/3 (no) | 3/3 (yes) | 3/3 (yes) |

</div>

Caught in v4 (union of all cells): BUG-01 through BUG-15. Still missed in v4 (any cell): none. Coverage regression vs v3: BUG-10 was caught by v3 in every cell; in v4 it is caught only at `deep`, 1/3, and never at `standard` (0/3 in all 4 standard cells).

### bench-app-v0 false positives and spend

Scored false positives in v4: **0** across all 18 runs. All 6 cells pass the FP gate (&lt; 10%). Control violations: **0** in every v4 cell.

<div class="bench-table-wrap">

| Item | USD |
| --- | ---: |
| Cumulative usage before v4 final | $3.15097250 |
| v4 standard:`anthropic/claude-haiku-5.5` | $0.02114995 |
| v4 standard:`google/gemini-3.5-flash-lite` | $0.03116923 |
| v4 standard:`openai/gpt-5-mini` | $0.05687824 |
| v4 standard:`x-ai/grok-4.20` | $0.04488965 |
| v4 deep:`anthropic/claude-haiku-5.5` | $0.03224565 |
| v4 deep:`openai/gpt-5-mini` | $0.09381322 |
| **v4 final benchmark total** | **$0.28014594** |
| Cumulative usage at v4 end | $3.43111844 |

</div>

## Reproduce a run

The public CLI is the same engine these suites scored. Point it at a URL you are allowed to test:

```bash
# Unguided deep run through OpenRouter
export OPENROUTER_API_KEY="sk-or-..."
npx @monkeytestai/monkeytester run http://127.0.0.1:3000 --depth deep \
  --provider openai_compatible \
  --base-url https://openrouter.ai/api/v1 \
  --model anthropic/claude-haiku-5.5

# Same depth, with an application charter (charter cells on holdout-v1)
npx @monkeytestai/monkeytester run http://127.0.0.1:3000 --depth deep \
  --provider openai_compatible \
  --base-url https://openrouter.ai/api/v1 \
  --model openai/gpt-5-mini \
  --context-file ./app-charter.md

npx @monkeytestai/monkeytester report
```

Holdout hosts used while scoring: PulseBoard `http://127.0.0.1:3201`, Kora Goods `http://127.0.0.1:3202`, CivicDesk `http://127.0.0.1:3203`. Those fixture apps, and the exact charter text used on the `--context` cells, are not shipped in this repository, so the commands above reproduce the engine invocation, not a bit-identical replay of `holdout-v1`. `--context-file` accepts a UTF-8 `.md` or `.txt` charter. Model ids match the scored cells: `anthropic/claude-haiku-5.5`, `openai/gpt-5-mini`, `google/gemini-3.5-flash-lite`, `x-ai/grok-4.20`. Depths scored on the holdout: `standard` (Haiku 5.5 only) and `deep`.

`bench-app-v0` scoring used `--runs 3` and a reset URL between models. See [Cost and depth](/guides/cost-and-depth) and [CLI](/reference/cli).

## Industry context

These published numbers evaluate **different suites, apps, budgets, and scoring rules**. They are rough industry context only. They are not an apples-to-apples head-to-head against `holdout-v1` or `bench-app-v0`.

| Published result | What it measured | Reported figure |
| --- | --- | --- |
| Momentic Mo on [QA Bench](https://momentic.ai/qa-bench) | 60-minute passes over 20 product areas in Gitea, Metabase, Twenty, and Saleor; 1,396 labeled bugs | 19.3% recall, 84.2% precision, $2.67 per matched bug |
| [SWE-sweep-GUI](https://arxiv.org/abs/2612.23840) | Unguided long-horizon GUI testing of desktop apps; best of 21 configurations, 6-hour budget | 13.06% discovery rate (recall) with no hints |

A 15-bug local holdout of three small web apps is not QA Bench, and it is not a 110-app desktop GUI suite. Do not subtract these percentages from the tables above.

## What this page does not claim

- It does not claim the 10-site false-positive gate has been run. That gate is still unmeasured. See [Quality methodology](/guides/quality).
- It does not claim every model is equally precise. Grok 4.20 failed the holdout FP gate at 24%.
- It does not claim `--context` always helps. On this holdout it lifted GPT-5 mini and did not lift Haiku 5.5 recall.
- It does not claim HB-14 was found. No scored cell caught the `.pdf` download link.
- In-sample `bench-app-v0` pass@3 of 15/15 is not the unseen-app result. The unseen best cell is 11/15.
