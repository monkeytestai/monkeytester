# Quality methodology

The accuracy gate is a false-positive rate **under 10%** on a frozen 10-site set. The in-repo protocol record for that frozen roster is still empty: `CURRENT_ADJUDICATION` is `null`.

A separate real-world 10-site audit, `fp-gate-v1`, was run on `@monkeytestai/monkeytester@0.7.4` and is reported on [Benchmarks](/benchmarks) as aggregate rates only: raw FP **3.8%** (2/53), engine-only FP **1.9%** (1/52), 10/10 sites completed, 0 timeouts, 16/16 known-defect recall, **$0.24** total. That table is the full 10-site baseline. The latest verified `holdout-v1` milestone is `0.7.5`: **0.0%** FP (**0/22**) automated and manual, **10/15** automated / **11/15** manual recall, **0** control violations. A targeted `0.7.5` live check measured **5.3%** engine FP across 5 verified sites, with 4/5 at 0.0% engine FP and 0 timeouts. Third-party hosts and their findings stay private. That audit is not a `CURRENT_ADJUDICATION` row for the frozen roster on this page. Current package version is `0.7.6`.

`src/audit/adjudication.ts` is the protocol (`fixed-10-2026-11-08`). It does not fetch the sites.

## The ten slots

Nine hosts are already named by the hand-labelled bake-off corpus in `test/fp-measurement.test.ts`:

1. `https://automationexercise.com/`
2. `https://bananabeings.com/`
3. `https://demo.playwright.dev/todomvc`
4. `https://demoqa.com/`
5. `https://jewellerycasting08.lovable.app/`
6. `https://parabank.parasoft.com/parabank/index.htm`
7. `https://practicesoftwaretesting.com/`
8. `https://the-internet.herokuapp.com/`
9. `https://www.saucedemo.com/`

The tenth slot is **unassigned**. That corpus has no tenth host. Do not invent a URL to fill the table. While any slot is unassigned, `evaluateGate` returns `passed: false`.

The list is a record of names. `authorizedToRun` is false on every row, and `corpusAuthorizesExecution()` is false. It is not permission to crawl. `jewellerycasting08.lovable.app` is a customer site. `bananabeings.com` is a customer site. This module does not request either of them, and a test or script must not walk the roster and run it.

The 0.7.1 release note (0 of 12 bugs on `app.monkeytest.ai` and `bananabeings.com`) is stored as `PRIOR_TWO_SITE_NOTE`. `sufficientForGate` is false. Two sites are not the fixed set. That note is also not a description of the hosted service observed on 0.7.0.

## Denominator

False-positive rate = false positives ÷ confirmed bugs.

Confirmed bugs are `RunResult.bugs`. Suggestions are not in the numerator or the denominator. Inconclusive flows are not passes and not false positives. A site that filed **zero** confirmed bugs has an **undefined** rate, not 0%.

The aggregate rate **sums** counts across the ten sites. It does not average per-site rates, so a quiet site cannot dilute a noisy one. A rate of exactly 10% does not pass. The threshold is `FALSE_POSITIVE_GATE` (`0.1`), and the comparison is strict `<`.

## Coverage and misses

Record these beside the rate. They are not the false-positive denominator.

| Field | Meaning |
| --- | --- |
| `inScopePages` | Pages the adjudicator listed before the run |
| `pagesExplored` | Pages this run actually opened |
| Coverage | `pagesExplored / inScopePages`, undefined when the list is empty |
| `misses` | Known defects that no filed bug matched |
| `inconclusiveFlows` | Checks that did not finish. Not a pass |

## Version stamp

Every site row needs `engineVersion`, `gitSha`, `channel` (`latest`, `next`, or `source`), `depth`, and the explorer, planner, and runner model ids. A row without that stamp cannot pass the gate. The npm channel is not the hosted product version. See [Versions](/getting-started/versions).

## What already runs in CI

`npm test` includes fixture tests and the labelled replay of old findings (`test/fp-measurement.test.ts`, `test/false-pass-rate.test.ts`). Those lock classifier behaviour. They are not a fresh pass over the ten sites, and they do not flip the gate.

A local reproduction of find → fix → same-trace rerun → diff lives on the demo fixture only: `npx tsx scripts/fixture-loop.ts`. That run is a stub action resolver. It is not a model evaluation and not an adjudication.
