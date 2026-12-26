<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/public/banner-dark.svg" />
    <img alt="monkeytester" src="docs/public/banner-light.svg" width="1280" />
  </picture>
</p>

<h1 align="center">Find. Fix. Prove.</h1>

<p align="center">
  Point the AI monkey at a URL. It explores your site, files real bugs with evidence,<br />
  and proves the fix with a rerun and a diff. Zero test scripts.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@monkeytestai/monkeytester"><img src="https://img.shields.io/npm/v/@monkeytestai/monkeytester" alt="npm" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen" alt="Node.js 20+" /></a>
  <a href="https://docs.monkeytest.ai"><img src="https://img.shields.io/badge/docs-docs.monkeytest.ai-7c3aed" alt="Docs" /></a>
  <a href="https://github.com/monkeytestai/monkeytester/actions/workflows/ci.yml"><img src="https://github.com/monkeytestai/monkeytester/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0" /></a>
</p>

<!-- TODO(demo): swap loop.svg for a 15s GIF: quickstart on localhost:3000 → bugs by severity → screenshot evidence → fix in Cursor → rerun → diff shows fixed. -->
<p align="center">
  <img alt="Demo GIF placeholder: 15-second terminal run and report" src="docs/public/loop.svg" width="720" />
</p>

## Quickstart (about a minute)

You need **Node.js 20+**, Chromium for Playwright (install once), and one LLM API key.

```bash
npx playwright install chromium          # once
export OPENAI_API_KEY="sk-..."           # or Gemini, Anthropic, Mistral, Groq, or a local model

npx -y @monkeytestai/monkeytester run http://localhost:3000 --depth basic
```

Any URL works, local or deployed: `run https://your-site.com --depth basic`. The `run` subcommand is required.

`--depth basic` is **Quick pass**: 6 pages, 5 LLM flows, 5 page checks, and a 120-second budget. In our check on a small local page it finished in about 45 seconds.

The default is zero-config unguided exploration. Optionally pass a short application charter so the crawl, planner, and advisory notes focus on stated journeys without skipping the rest of the site:

```bash
# Zero-config default
npx -y @monkeytestai/monkeytester run http://localhost:3000 --depth basic

# Optional inline brief
npx -y @monkeytestai/monkeytester run http://localhost:3000 --depth basic \
  --context "Focus on search, cart quantity, and contact. Checkout is out of scope."

# Optional UTF-8 .md or .txt charter. Combined with --context when both are set.
npx -y @monkeytestai/monkeytester run http://localhost:3000 --depth basic \
  --context-file ./app-charter.md
```

The charter is application documentation only. It never weakens the logout, credential, password, payment, or checkout deny-list.

No key? The CLI exits `2` before the browser starts. Keys are auto-detected in this order: `GEMINI_API_KEY` / `GOOGLE_API_KEY` → `OPENAI_API_KEY` → `ANTHROPIC_API_KEY` → `MISTRAL_API_KEY` → `GROQ_API_KEY` → `OPENAI_COMPATIBLE_BASE_URL` (Ollama, vLLM, LM Studio, OpenRouter; add `--base-url`).

## Read the results

```bash
npx -y @monkeytestai/monkeytester report          # pretty-print the latest run: flows, bugs, screenshot paths
npx -y @monkeytestai/monkeytester report --json   # the stored run as JSON
npx -y @monkeytestai/monkeytester open            # absolute paths of the run file and its evidence (next channel only)
```

Everything is written to `./.monkeytest/` (change it with `--dir`):

| Path | What it is |
| --- | --- |
| `.monkeytest/plan.json` | The plan the AI monkey ran. `rerun` replays its trace. |
| `.monkeytest/runs/<ISO-timestamp>.json` | One run: flows, bugs, outcome, evidence paths. |
| `.monkeytest/shots/` | Step and page screenshots (PNG) and one video (WebM) per flow. |

Each bug carries a `severity` (`critical`, `major`, `minor`), `reproSteps`, `observed` vs `expected`, an `impact` line, the `page_url`, and `evidence` (screenshots, console errors, failed requests). Paste a bug with its repro steps into Cursor or Claude Code and ask it to fix the cause.

| Exit code | Meaning |
| --- | --- |
| `0` | OK: no blocking bug (`minor` does not fail) |
| `1` | Blocking bugs found (`run`/`rerun`), new or regressed bugs (`diff`), or a bug still firing (`verify`) |
| `2` | Bad arguments or no LLM key |
| `3` | Engine error, e.g. Chromium missing or no page loaded |

## Prove the fix

```bash
npx -y @monkeytestai/monkeytester rerun               # replay the same recorded trace, no LLM calls
npx -y @monkeytestai/monkeytester diff prev latest    # "N new, N fixed, N still broken, N regressed"
npx -y @monkeytestai/monkeytester verify --repeat 3   # per bug: fixed | still_broken | flaky | healed | blocked
```

## What it checks

- **Page checks, no model call:** console errors, same-site failed requests and broken links, axe-core WCAG A/AA, mobile overflow and tap targets at 375px, and title / description / lang / viewport / h1.
- **LLM flows:** the planner reads the crawled pages and proposes user journeys (forms, search, primary calls to action), which the runner executes and verifies.
- **Safety by default:** contact and feedback messages are not sent; payment, password reset, OTP, and account deletion stay blocked.
- **Signed-in sites (local CLI):** `monkeytest auth login <url>` (`next` channel) saves a local session, or pass `--username-env` / `--password-env` with `--post-login-url` or `--post-login-selector`. See the [auth guide](https://docs.monkeytest.ai/guides/auth).

Other commands: `explore`, `init`, `auth login` / `auth logout --delete`. All flags: `npx -y @monkeytestai/monkeytester --help` or the [CLI reference](https://docs.monkeytest.ai/reference/cli). Library use: [API reference](https://docs.monkeytest.ai/reference/api).

## Versions

`npx -y @monkeytestai/monkeytester` uses npm `latest` (stable). The newest engine builds ship on `next`: use `npx -y @monkeytestai/monkeytester@next run <url> --depth basic`.

## GitHub Action (CI)

Drop a 5-line step into any workflow to test a preview URL, upload `.monkeytest/` artifacts, and fail on blocking bugs ([GitHub Action guide](https://docs.monkeytest.ai/guides/github-action)):

```yaml
- uses: monkeytestai/monkeytester@v0
  with:
    url: ${{ env.PREVIEW_URL }}
  env:
    OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
```

## MCP server for Cursor and Claude Code

Start the stdio MCP server with `npx -y @monkeytestai/monkeytester@next mcp` so your coding agent can run the **Find → Fix → Prove** loop (`run_test`, `get_report`, `list_runs`, `verify_bugs`, `diff_runs`). Add this to `.cursor/mcp.json` or `.mcp.json` ([MCP guide](https://docs.monkeytest.ai/guides/mcp)):

```json
{
  "mcpServers": {
    "monkeytester": {
      "command": "npx",
      "args": ["-y", "@monkeytestai/monkeytester@next", "mcp"],
      "env": { "OPENAI_API_KEY": "sk-..." }
    }
  }
}
```

Or use the one-click link: [Install in Cursor](cursor://anysphere.cursor-deeplink/mcp/install?name=monkeytester&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBtb25rZXl0ZXN0YWkvbW9ua2V5dGVzdGVyQG5leHQiLCJtY3AiXX0=). Add your LLM key (for example `OPENAI_API_KEY`) to the server `env` block after installing.

## Open source vs. cloud

| | `@monkeytestai/monkeytester` (open source) | [monkeytest.ai](https://monkeytest.ai) (cloud) |
| --- | --- | --- |
| Run a test from a URL | ✅ including `localhost` | ✅ public URLs |
| Bugs with screenshots, repro steps, severity | ✅ | ✅ |
| Rerun, verify, diff to prove a fix | ✅ | ✅ |
| LLM | Bring your own key or local model | No key needed (free cloud demo, 2 runs/day) |
| Scheduled monitors | Run it yourself (cron / CI) | Planned |
| Hosted login runs | Local sign-in on your machine | ✅ hosted (support accounts only for now) |
| Run history in the app | Local files in `.monkeytest/` | ✅ |
| Team reports and sharing | — | Planned |

## Docs

[docs.monkeytest.ai](https://docs.monkeytest.ai): [quick start](https://docs.monkeytest.ai/getting-started/quick-start) · [benchmarks](https://docs.monkeytest.ai/benchmarks) · [reading the report](https://docs.monkeytest.ai/getting-started/reading-the-report) · [rerun and diff](https://docs.monkeytest.ai/guides/rerun-and-diff) · [LLM providers](https://docs.monkeytest.ai/guides/llm-providers) · [CI](https://docs.monkeytest.ai/guides/ci) · [API](https://docs.monkeytest.ai/reference/api)

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) and the starter briefs in [.github/STARTER_ISSUES.md](./.github/STARTER_ISSUES.md). Report vulnerabilities privately via [SECURITY.md](./SECURITY.md).

## License

Licensed under the [Apache License, Version 2.0](./LICENSE) (`SPDX-License-Identifier: Apache-2.0`). Copyright 2026 Irfan Ahmad. See [License](https://docs.monkeytest.ai/guides/license).
