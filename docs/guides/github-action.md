# GitHub Action

Drop a 5-line step into any GitHub Actions workflow to run `@monkeytestai/monkeytester` against your preview or staging URL:

```yaml
- uses: monkeytestai/monkeytester@v0
  with:
    url: ${{ env.PREVIEW_URL }}
  env:
    OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
```

The composite action installs Node.js and Playwright Chromium, runs `monkeytest run`, uploads `.monkeytest/` artifacts (run JSON, plan, screenshots, and videos), exposes structured step outputs, and fails the job when bugs meet your `fail-on` severity threshold.

## Full workflow example

```yaml
name: MonkeyTest QA
on:
  workflow_dispatch:
    inputs:
      url:
        description: 'Preview URL to test'
        required: true

jobs:
  qa:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - id: monkeytest
        uses: monkeytestai/monkeytester@v0
        with:
          url: ${{ inputs.url }}
          depth: basic
          fail-on: major
        env:
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
      - if: always()
        run: |
          echo "Outcome: ${{ steps.monkeytest.outputs.outcome }}"
          echo "Bugs found: ${{ steps.monkeytest.outputs.bugs-found }}"
          echo "Report: ${{ steps.monkeytest.outputs.report-path }}"
```

Any supported LLM provider env var works in `env:` (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `MISTRAL_API_KEY`, `GROQ_API_KEY`, or `OPENAI_COMPATIBLE_BASE_URL`).

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `url` | *(required)* | Target `http://` or `https://` URL to test. |
| `depth` | `basic` | Crawl depth preset: `basic`, `standard`, `deep`, or `shallow`. |
| `max-pages` | `""` | Optional override for max pages to crawl. |
| `max-flows` | `""` | Optional override for max LLM flows to plan. |
| `fail-on` | `major` | Minimum severity that fails the step: `critical`, `major`, `minor`, or `none`. |
| `version` | `next` | npm version or dist-tag of `@monkeytestai/monkeytester`. |
| `node-version` | `20` | Node.js version passed to `actions/setup-node@v4`. |
| `upload-artifacts` | `true` | Upload `.monkeytest/` runs, plan, screenshots, and videos as a workflow artifact. |
| `artifact-name` | `monkeytest-report` | Artifact name when `upload-artifacts` is `true`. |
| `working-directory` | `.` | Directory where `.monkeytest/` is written. |

## Outputs

| Output | Description |
| --- | --- |
| `report-path` | Path to the saved run JSON (`.monkeytest/runs/<id>.json`). |
| `run-id` | ID of the saved run. |
| `bugs-found` | Total confirmed bugs found. |
| `critical-bugs` | Critical bugs count. |
| `major-bugs` | Major bugs count. |
| `minor-bugs` | Minor bugs count. |
| `outcome` | Run outcome (`clean`, `bugs_found`, `inconclusive`, or `could_not_test`). |

Next: [CI](/guides/ci) · [MCP server](/guides/mcp) · [Cost and depth](/guides/cost-and-depth).
