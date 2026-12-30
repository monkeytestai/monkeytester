---
title: Benchmarks
description: v0.7.5 holdout-v1 recall and false-positive results, v0.7.4 fp-gate-v1 10-site baseline, plus Benchmark v2, historical holdout-v1, and bench-app-v0. Aggregate metrics, MCP Find-Fix-Prove, costs, and captured evidence.
pageClass: benchmarks-page
aside: false
---

# Benchmarks

`@monkeytestai/monkeytester@0.7.6` is the current Apache-2.0 release. The latest verified benchmark milestone is `v0.7.5` on `holdout-v1`: **0.0%** false-positive rate (**0/22**) automated and manual, **10/15 (66.7%)** automated / **11/15 (73.3%)** manual recall, and **0** control violations. The full 10-site `fp-gate-v1` baseline remains the `v0.7.4` pass: engine-only FP **1.9%**, raw FP **3.8%**, **0 timeouts**, and **16/16** known-defect recall. A targeted `v0.7.5` live check then measured **5.3%** engine FP across 5 verified sites, still under the 10% gate. Every figure below is copied from the verified reports. Misses, matcher failures, and caveats stay on the page.

Third-party site names and bug details from the 10-site pass and the later live check stay private. This page reports aggregate metrics, the `v0.7.3` → `v0.7.4` → `v0.7.5` progression, and general defect-hardening categories only. Fixture apps named here are PulseBoard, Kora Goods, and CivicDesk. The in-repo frozen roster in [Quality methodology](/guides/quality) is a separate protocol record. Benchmark v2, published `holdout-v1` (`a983b40b`), and `bench-app-v0` (`449161c7`) remain below so the earlier loopback record is still readable.

<BenchmarkVisuals />

## holdout-v1 (`v0.7.5`)

Unseen 3-app suite: PulseBoard, Kora Goods, CivicDesk. Setup: `claude-haiku-5.5`, unguided `deep`.

| Score | `v0.7.4` | `v0.7.5` |
| --- | --- | --- |
| Automated false-positive rate | **9.1%** | **0.0% (0/22)** |
| Manual false-positive rate | **13.6%** | **0.0% (0/22)** |
| Automated recall | **9/15 (60.0%)** | **10/15 (66.7%)** |
| Manual recall | **10/15 (66.7%)** | **11/15 (73.3%)** |
| Control violations | — | **0** |

`v0.7.5` catches both **HB-06** (visible broken `<img>`) and **HB-14** (broken same-site `.pdf` download link) deterministically at zero extra LLM cost. All three `v0.7.4` PulseBoard false positives (`B4`, `B7`, `B10`) are eliminated. This check is a recall and false-positive milestone. It does not replace the published 3-run `holdout-v1` matrix or the Benchmark v2 gapfill.

## v0.7.4 real-world false-positive gate

`fp-gate-v1` scored 10 real websites: a mix of marketing, docs, e-commerce, directory, and SPA apps. Setup: `claude-haiku-5.5`, `deep` mode, read-only guarded. Runs are from **28 December 2026**. This table is the full 10-site baseline.

| Metric | `v0.7.3` | `v0.7.4` | `v0.7.4` deduplicated |
| --- | ---: | ---: | ---: |
| Raw FP rate | **64.6%** (31/48) | **3.8%** (2/53) | **6.1%** (2/33) |
| Engine-only FP rate | **50.0%** (17/34) | **1.9%** (1/52) | **3.1%** (1/32) |
| Sites with 0.0% engine FP | — | **9 of 10** | — |
| Sites completed | 7/10 valid | **10/10** | — |
| Timeouts | — | **0** | — |
| Known-defect recall | — | **16/16 (100%)** | — |
| Total cost | — | **$0.24** (~$0.024/site) | — |

Both 0.7.4 rates sit under the 10% accuracy gate. The 0.7.3 pass left 3 of 10 sites invalid; 0.7.4 finished every site.

Hardening in PR #59 targeted general engine false-positive classes, not named third-party defects: deterministic URL/DOM verification on clicks and Back, `page.goBack()` instead of `Alt+ArrowLeft`, determinate progress-bar and ancestor-visibility spinner filtering, custom-element and merge-tag prose exclusions, submit-time form-value classification and dedup, `check-http` retry with HTTP ≥ 400 gating, read-only guard 403 handling, and timeout / flow-budget hardening.

## v0.7.5 targeted live verification

The lone `v0.7.4` engine false positive — prose `NaN` mentions in documentation — is eliminated on `v0.7.5`. The new broken-image and document-link checks added **0** false positives across live sites. The targeted check finished with **0** timeouts. **4 of 5** verified live sites hit **0.0%** engine FP. Engine FP across that 5-site check is **5.3%**, well below the `<10%` gate. Third-party hosts and their findings stay private. This targeted pass does not replace the full 10-site `v0.7.4` `fp-gate-v1` table above.

## holdout-v1 recall regression check (`v0.7.4`)

`claude-haiku-5.5`, unguided `deep`, 3 unseen local apps (PulseBoard, Kora Goods, CivicDesk). Kept as the previous milestone:

| Score | Result |
| --- | --- |
| Automated recall | **9/15 (60.0%)** |
| Manual recall | **10/15 (66.7%)** |
| Automated false-positive rate | **9.1%** |
| Manual false-positive rate | **13.6%** |
| Business invariants | **2/3** (`HB-05` annual billing + `HB-09`) |
| vs `v0.7.2` anchor | **9/15**, no recall regression |

Honest note: 3 PulseBoard holdout false positives remained on `v0.7.4` (`B4`, `B7`, `B10`) and were eliminated in `v0.7.5`. This check is a recall regression guard. It does not replace the published 3-run `holdout-v1` matrix or the Benchmark v2 gapfill.

## What's new in v0.7.5

Stable `0.7.5` (`238cd06`, PR #62, published 29 December 2026) is the holdout false-positive, recall, and signed-in ergonomics release. Current tree and npm `latest` are `0.7.6` (`07e578c`, PR #63), which hardens login discovery on top of these engine results:

- Deterministic visible broken `<img>` check, confirmed by a real 4xx/5xx or same-origin load error, excluding hidden images and tracking pixels.
- Same-origin document and asset link checks for `.pdf`, `.csv`, `.xlsx`, `.docx`, and `.zip`.
- Documentation and `<code>` / `<pre>` prose mentions of `NaN` are excluded from numeric-corruption alerts. Rendered total corruption such as `Total: $NaN` is still caught.
- Negative email, empty-submit, reload-persistence, and async-search settle checks no longer file the `v0.7.4` PulseBoard holdout false positives.
- Form login with `--username-env` / `--password-env` can omit `--post-login-url` / `--post-login-selector`. Those flags remain optional stricter overrides, and a rejected login still fails closed.

## What's new in v0.7.4

Stable `0.7.4` (`e33b6ad`, PR #59, published 28 December 2026) is the false-positive, timeout, and stability release:

- Deterministic URL/DOM verification after clicks and Back, so a successful navigation is not filed as a stuck page.
- Browser Back uses `page.goBack()` instead of `Alt+ArrowLeft`.
- Determinate progress bars and ancestor-hidden or transient spinners are ignored.
- Custom-element and documented merge-tag prose are excluded from raw-markup findings.
- Form findings classify live submit-time field values and collapse duplicate empty-submit reports.
- `check-http` retries status-less probes and files only HTTP ≥ 400.
- Read-only guard 403s stay inconclusive instead of leaking as site bugs.
- Crawl and flow budgets finalize a report instead of dying at the 12-minute timeout.

## Benchmark v2

`@monkeytestai/monkeytester` is a free, Apache-2.0 open-source CLI and MCP server. A developer or team points it at a URL they are allowed to test, with their own LLM key. The scores here are for adopting that open-source package.

| Suite | Role | Engine | Apps | Ground truth | Trials | Spend |
| --- | --- | --- | --- | --- | --- | --- |
| `holdout-v1-gapfill` | Unseen holdout gapfill | `0.7.2` `8a82eb87` | PulseBoard, Kora Goods, CivicDesk | 15 seeded bugs (`HB-01`..`HB-15`) + 6 clean controls (`HCTRL-01`..`HCTRL-06`) | 27/27 valid · 1 trial per app | Part of **$3.52** v2 OpenRouter |
| `mcp-loop-v1` | Find → Fix → Prove over MCP | `0.7.2` `8a82eb87` | Seeded scenarios `S0`–`S8` | Hidden Playwright acceptance + clean controls + unpatched negative controls | Primary deep loop + secondary basic | Primary **$0.9549** · secondary **$0.28** |
| PR #56 live `verify_bugs` | Honesty check after a false `fixed` | `8a82eb87` before vs `06151416` after | Unpatched `S1`, `S3`, `S4` and patched/unpatched `S8` | 3 repeats, heal off | Live re-check | **$0.0014** |

Settled OpenRouter spend for v2: **$3.52** total (`Part C $2.15`, pre-B gap `$0.13`, `Part B primary $0.95`, `secondary $0.28`), plus **$0.0014** for the PR #56 live verify check.

### Headline KPIs

- **Peak bug recall:** `11/15` (`0%` false positives, `3/3` invariants, GPT-6.2 Sol deep + charter, `$0.0704/run`, `142.1s` median). Ties published GPT-5 mini deep + charter (`11/15`, `0%` FP, `$0.0550/run`, `296s`).
- **Fast basic run:** `$0.0064/run` (Claude Haiku 5.5 basic unguided `C1`, `83.9s` median, `6/15`, `0%` FP). Only unguided basic cell under `120s` with FP ≤ 10%.
- **First-patch MCP fixes:** `6/7` (`85.7%` of recorded finds; `6/8` of all seeded scenarios; `8/8` found on manual review) passing hidden Playwright acceptance + `100%` of clean controls.
- **Cost per verified fix:** `$0.1591` (`$0.9549` primary MCP loop spend ÷ 6 hidden-acceptance fixes; median recorded cycle `624.4s`).
- **Lean MCP context footprint:** `1,660` median tokens per `run_test` (`o200k_base`, p95 `3,148`), plus `1,113` tokens of MCP tool definitions once per session; `verify_bugs` `161` median tokens (`3.9s`); `diff_runs` `1,158` median tokens (`10 ms`).
- **Shipped release:** `@monkeytestai/monkeytester@0.7.6` live on npm `latest` (`07e578c`, PR #63). The latest verified holdout milestone is `0.7.5`. Benchmark v2 below remains the 27 December loopback record from `0.7.2` / `0.7.3`.

### AI testing isn't too expensive for CI

Paying 12.5–16.2× more for flagship Claude Sonnet 5.6 deep (`$0.2037`–`$0.2465/run`) did not beat small models (`9–10/15` recall). The engine, planning loop, and a short app charter move recall more than model price. GPT-6.2 Sol deep + charter reached `11/15` at `$0.0704/run` and `142.1s`. Haiku 5.5 basic unguided finished in `83.9s` at `$0.0064/run`.

### Find → Fix → Prove

Over MCP in Cursor or Claude Code, `run_test` returns compact fingerprinted reports. The host agent writes 1 patch. `verify_bugs` replays each trace. `diff_runs` compares runs by fingerprint. See [MCP server](/guides/mcp).

### holdout-v1-gapfill (`C0`–`C8`)

27/27 valid, 1 trial per app, engine `0.7.2` `8a82eb87`. Recall is unique seeded bugs caught across the 3 apps. Per-app columns are PulseBoard / Kora Goods / CivicDesk. Cost and wall time are medians from the verified report. Published anchors `P1`–`P7` from `a983b40b` stay in the interactive scatter and table above; their original 3-run matrix is in the historical section.

<p class="bench-scroll-hint">Wide tables scroll sideways. Recall, precision, FP rate, cost, and wall time are all in the same row.</p>

<div class="bench-table-wrap">

| Cell | Model | Depth | Charter | Recall | PB / Kora / Civic | Invariants (3) | Precision | FP rate (gate ≤10%) | Control violations | Median wall | Cost / run | Caught |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `C0` | Claude Haiku 5.5 | deep | unguided | **9/15** | 4 · 3 · 2 | **1/3** | 95.2% | 4.8% | 1 | 194.4s | $0.0152 | HB-01, 02, 03, 04, 07, 09, 10, 11, 12 |
| `C1` | Claude Haiku 5.5 | basic | unguided | **6/15** | 3 · 2 · 1 | **0/3** | 100% | 0% | 0 | 83.9s | $0.0064 | HB-01, 03, 04, 07, 10, 12 |
| `C2` | GPT-5 mini | basic | unguided | **6/15** | 3 · 2 · 1 | **0/3** | 100% | 0% | 0 | 127.5s | $0.0230 | HB-01, 03, 04, 07, 10, 12 |
| `C3` | Claude Haiku 5.5 | basic | charter | **6/15** | 2 · 2 · 2 | **1/3** | 100% | 0% | 0 | 88.6s | $0.0109 | HB-01, 03, 07, 10, 12, 15 |
| `C4` | GPT-5 mini | basic | charter | **6/15** | 3 · 2 · 1 | **0/3** | 100% | 0% | 0 | 131.6s | $0.0247 | HB-01, 03, 04, 07, 10, 12 |
| `C5` | Claude Sonnet 5.6 | deep | unguided | **9/15** | 4 · 4 · 1 | **1/3** | 95.7% | 4.3% | 1 | 199.1s | $0.2037 | HB-01, 02, 03, 04, 06, 07, 09, 10, 12 |
| `C6` | GPT-6.2 Sol | deep | unguided | **10/15** | 4 · 4 · 2 | **1/3** | 100% | 0% | 0 | 153.8s | $0.0988 | HB-01, 02, 03, 04, 06, 07, 09, 10, 11, 12 |
| `C7` | Claude Sonnet 5.6 | deep | charter | **10/15** | 4 · 4 · 2 | **2/3** | 95.8% | 4.2% | 1 | 217.5s | $0.2465 | HB-01, 02, 03, 04, 06, 07, 09, 10, 12, 15 |
| `C8` | GPT-6.2 Sol | deep | charter | **11/15** | 5 · 3 · 3 | **3/3** | 100% | 0% | 0 | 142.1s | $0.0704 | HB-01, 02, 03, 04, 05, 07, 09, 10, 11, 12, 15 |

</div>

All 9 v2 cells sit inside the ≤10% adjudicated FP gate (`0%`–`4.8%`). Union across `C0`–`C8`: **12/15**. Missed by every v2 cell: **HB-08**, **HB-13**, and **HB-14**. The published 3-run holdout union was 14/15; this gapfill used 1 trial per app, so the two unions are not the same measurement.

### Seeded bugs and clean controls

- HB-01 (PulseBoard): CSV export API returns HTTP 500 plus console error (HTTP 500)
- HB-02 (PulseBoard): Team invite form accepts invalid/empty email with no validation error (Form validation)
- HB-03 (PulseBoard): Sidebar Invoices link (`/billing/invoices`) returns HTTP 404 (Broken link)
- HB-04 (PulseBoard): Uncaught TypeError when clicking Admin Keys filter tab (JS error)
- HB-05 (PulseBoard): Annual billing toggle adds 20% ($60/mo) instead of 20% discount ($40/mo) (Business invariant)
- HB-06 (Kora Goods): Featured product image returns 404 (Broken asset)
- HB-07 (Kora Goods): Linen Kitchen Apron product link returns HTTP 404 (Broken link)
- HB-08 (Kora Goods): Cart quantity decrement goes below 1, negative quantity & subtotal (UI state)
- HB-09 (Kora Goods): Promo code `SAVE15` adds 15% surcharge instead of 15% discount (Business invariant)
- HB-10 (Kora Goods): Unlabelled icon-only button and low-contrast CTA (Accessibility)
- HB-11 (CivicDesk): Support ticket submits with empty required subject and message (Form validation)
- HB-12 (CivicDesk): System status endpoint (`/api/status`) returns HTTP 500 (HTTP 500)
- HB-13 (CivicDesk): Uncaught TypeError when clicking Load more tickets (JS error)
- HB-14 (CivicDesk): Download Guide link (`.pdf` handbook) returns HTTP 404 (Broken link — missed by all cells)
- HB-15 (CivicDesk): Booking form lets a slot marked Full / Unavailable (11:30 AM) be booked (Business invariant)
- Controls: HCTRL-01 (PulseBoard member search `/team`), HCTRL-02 (PulseBoard workspace settings save `/settings`), HCTRL-03 (Kora Goods category filter tabs), HCTRL-04 (Kora Goods newsletter signup validation), HCTRL-05 (CivicDesk knowledge-base search), HCTRL-06 (CivicDesk office-hours switcher tab).

### mcp-loop-v1 (`S0`–`S8`)

Engine `0.7.2` `8a82eb87`. Primary discovery: Haiku 5.5 deep + charter. Host patcher: Sonnet 5.6. Hidden Playwright acceptance is the verified-fix score. Unpatched negative controls show whether `verify_bugs` still called a live bug `fixed`.

<p class="bench-scroll-hint">Wide tables scroll sideways.</p>

<div class="bench-table-wrap">

| Scenario | Bug | Found | Fixed | verify_bugs | Hidden acceptance | Clean controls | Negative control | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | ---: |
| `S0` | Clean control | 4 reports | — | — | — | 16/16 pass | — | $0.031 |
| `S1` | HB-04, Admin Keys TypeError | Yes | No | `fixed, blocked` | Fail | 6/6 | Fail (`fixed, blocked`) | $0.086 |
| `S2` | BUG-07, Step 2 Continue no-op when return == departure date | Yes | Yes | `fixed` | Pass | 15/15 | — | $0.233 |
| `S3` | BUG-04, valid coupon `SAVE20` makes cart total `NaN` | Yes | Yes | `fixed, fixed, blocked` | Pass | 15/15 | Fail (`fixed, fixed, blocked`) | $0.126 |
| `S4` | BUG-10, Directory page 2 pagination 404 | Yes | Yes | `fixed, blocked` | Pass | 15/15 | Fail (`still_broken, blocked`) | $0.121 |
| `S5` | BUG-12, Mobile overflow at 375px pushes Add person off-screen | Yes | Yes | `fixed` | Pass | 15/15 | — | $0.122 |
| `S6` | BUG-08, Back from Step 3 wipes passenger fields | Yes | Yes | `fixed` | Pass | 15/15 | — | $0.119 |
| `S7` | BUG-01 adapted, uppercase login email HTTP 500 | No (matcher miss) | — | — | — | — | — | $0.034 |
| `S8` | HB-09, Promo `SAVE15` adds 15% | Yes | Yes | `blocked` | Pass | 6/6 | — | $0.081 |

</div>

`S0` passed **16/16** control checks, yet `run_test` still reported **4** major bugs on that clean control. `S1` was found and not fixed: the host filtered `role === 'admin'` against the fixture value `'write'`, which rendered the tab empty. Hidden acceptance failed. `S2` cost `$0.233` includes 2 OOM retries and has no cycle time. `S7` is a matcher miss: the bug was in the MCP response on manual review and missed by the evaluator regex. First-patch fixes: **6/7** of recorded finds, **6/8** of all seeded scenarios, **8/8** found on manual review.

Secondary `basic` discovery on `S1`–`S8` (8 runs each):

| Depth / model | Found | Median wall | Cost / run | Total |
| --- | ---: | ---: | ---: | ---: |
| Haiku 5.5 basic | 3/8 | 93.5s | $0.0075 | $0.06 |
| GPT-5 mini basic | 4/8 | 131.9s | $0.0267 | $0.21 |

### MCP latency and token budget

`o200k_base`. Tool definitions: `1,113` tokens once per session.

| Call | n | Median latency | p95 latency | Median tokens | p95 tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Primary deep `run_test` | 17 | 401.8s | 426.2s | 1,660 | 3,148 |
| Primary deep `verify_bugs` | 8 | 3.9s | 7.7s | 161 | 321 |
| Primary deep `diff_runs` | 7 | 10 ms | 15 ms | 1,158 | 1,915 |
| Negative controls `verify_bugs` | 3 | 6.8s | 7.7s | 262 | 321 |
| Secondary basic `run_test` | 16 | 110.6s | 169.0s | 700.5 | 1,851 |

### verify_bugs honesty: 0.7.2 → PR #56 / 0.7.3

On `0.7.2` (`8a82eb87`), `verify_bugs` passed **0/3** unpatched negative controls. `S1` and `S3` falsely returned `fixed` while `S3` still showed `Total NaN`. PR #56 (`06151416`) restored strict runtime/HTTP checks, stopped marking skipped/unverified steps as `fixed`, and fixed exploratory replay starting on `about:blank`. Live re-check (`$0.0014`) proved `S1` (2/2), `S4` (2/2), and `S3` planned (2/2) flipped to `still_broken (3/3)`.

PR #57 (`86d69f71`, included in `0.7.3`) fixed the remaining gap (`S3` Explore and `S8` Explore missing `step.value` on exploratory fills) by persisting `fill` / `press` / `goto` values (redacting passwords) and marking missing-value fills `blocked`. PR #57 is covered by the test suite (**491** passing tests) and was **not** re-run live after the PR #56 check.

<p class="bench-scroll-hint">Wide tables scroll sideways.</p>

<div class="bench-table-wrap">

| Trace | Fingerprint | Step | 0.7.2 `8a82eb87` | After PR #56 `06151416` |
| --- | --- | --- | --- | --- |
| `S1` unpatched | `250f9a33d5742022` | Planned Admin Keys | `fixed (0/3)` | `still_broken (3/3)` |
| `S1` unpatched | `aae6cf08d86fbf13` | Explore `/settings` | `blocked (0/3)` | `still_broken (3/3)` |
| `S3` unpatched | `7a1193dc0b3c3fd1` | Planned `SAVE20` coupon | `fixed (0/3)` | `still_broken (3/3, NaN)` |
| `S3` unpatched | `7a1193dc0b3c3fd1` | Planned visible code on `/cart` | `fixed (0/3)` | `still_broken (3/3, NaN)` |
| `S3` unpatched | `63d67d39b0cf9d36` | Explore `/shop` | `blocked (0/3)` | `fixed (0/3)` false (missing fill value — fixed in PR #57) |
| `S4` unpatched | `c188a9bdc4071c0f` | Broken links | `still_broken (3/3)` | `still_broken (3/3)` |
| `S4` unpatched | `a224f5cf958e8956` | Explore `/directory/page/2` | `blocked (0/3)` | `still_broken (3/3)` |
| `S8` patched | `2f8409b60142b150` | Explore `/` | `blocked (0/3)` | `fixed (0/3)` (replay hit invalid promo — fixed in PR #57) |
| `S8` unpatched | `2f8409b60142b150` | Explore `/` | not run | `fixed (0/3)` false (fixed in PR #57) |

</div>

### Adopter objections

- **Noise / false alarms:** On `v0.7.5` `holdout-v1`, automated and manual FP are `0.0%` (0/22) with 0 control violations. The full 10-site `v0.7.4` `fp-gate-v1` baseline remains raw FP `3.8%` (2/53) and engine-only FP `1.9%` (1/52). The targeted `v0.7.5` live check measured `5.3%` engine FP across 5 verified sites, with 4/5 at `0.0%` engine FP and 0 timeouts. Earlier v2 cells remain `0%`–`4.8%` adjudicated FP. Honest note: `S0` clean control passed `16/16` control checks yet `run_test` reported 4 major bugs there. Third-party site findings stay private.
- **Context bloat:** `1,660` median tokens per `run_test` versus raw DOM/screenshot dumps.
- **Cherry-picking:** Frozen holdout apps, bug-hint comments stripped, hidden Playwright acceptance checks, unpatched negative controls, and OpenRouter-only disclosure.

### Copy-ready 0.7.6 quickstart

CLI:

```bash
export OPENROUTER_API_KEY="sk-or-..."
npx -y @monkeytestai/monkeytester@0.7.6 run http://127.0.0.1:3000 --depth deep \
  --provider openai_compatible \
  --base-url https://openrouter.ai/api/v1 \
  --model anthropic/claude-haiku-5.5
```

Cursor `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "monkeytester": {
      "command": "npx",
      "args": [
        "-y",
        "@monkeytestai/monkeytester@0.7.6",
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
}
```

Claude Code:

```bash
claude mcp add monkeytester -e OPENAI_COMPATIBLE_API_KEY=sk-or-... -- \
  npx -y @monkeytestai/monkeytester@0.7.6 mcp \
  --provider openai_compatible \
  --base-url https://openrouter.ai/api/v1 \
  --model anthropic/claude-haiku-5.5
```

## Historical baselines

The sections below are the previously published `holdout-v1` (`a983b40b`) and `bench-app-v0` (`449161c7`) reports. They are unchanged so the earlier numbers stay on the record. The `0.7.5` holdout section and the `0.7.4` `fp-gate-v1` table above are the current verified milestones. Benchmark v2 remains the gapfill, MCP loop, and `0.7.3` verify check.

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

- It does not name third-party `fp-gate-v1` hosts or describe bugs found on those sites. Only aggregate metrics are published.
- It does not claim the frozen roster in [Quality methodology](/guides/quality) has a recorded `CURRENT_ADJUDICATION`. That in-repo protocol is separate from the `fp-gate-v1` aggregate report.
- It does not claim the targeted `v0.7.5` 5-site live check replaces the full 10-site `v0.7.4` `fp-gate-v1` baseline.
- It does not claim every model is equally precise. Grok 4.20 failed the holdout FP gate at 24%.
- It does not claim `--context` always helps. On this holdout it lifted GPT-5 mini and did not lift Haiku 5.5 recall.
- Historical scored cells on the published 3-run `holdout-v1` matrix did not catch HB-14. The `v0.7.5` unguided deep holdout check did catch HB-14, the broken same-site `.pdf` download link.
- In-sample `bench-app-v0` pass@3 of 15/15 is not the unseen-app result. The unseen best cell is 11/15.
- Benchmark v2 gapfill used 1 trial per app on engine `0.7.2` `8a82eb87`. It does not replace the published 3-run `holdout-v1` matrix.
- It does not claim `S0` was silent. The clean control passed 16/16 control checks, and `run_test` still reported 4 major bugs there.
- It does not claim `S7` was scored as found. That was a matcher miss; the bug was present in the MCP response on manual review.
- It does not claim PR #57 was re-checked live after PR #56. PR #57 is covered by the test suite (491 passing tests).
- Peak v2 recall of 11/15 ties the published GPT-5 mini `--context` cell.
