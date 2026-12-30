# MCP server

Connect `@monkeytestai/monkeytester` to Cursor or Claude Code over stdio so your coding agent can run the **Find → Fix → Prove** loop directly from your editor:

1. **Find** — `run_test` explores your local or preview URL and returns compact confirmed bugs with evidence paths and deterministic fix prompts.
2. **Fix** — your coding agent edits the app to address the bug.
3. **Prove** — `verify_bugs` replays the recorded bug trace (no LLM call required by default) and `diff_runs` compares two runs by stable fingerprint.

## Setup

### Install in Cursor (one click)

[Install in Cursor](cursor://anysphere.cursor-deeplink/mcp/install?name=monkeytester&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBtb25rZXl0ZXN0YWkvbW9ua2V5dGVzdGVyQG5leHQiLCJtY3AiXX0=) adds the server below to your Cursor MCP configuration. After installing, add your LLM key (for example `OPENAI_API_KEY`) to the server `env` block.

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "monkeytester": {
      "command": "npx",
      "args": ["-y", "@monkeytestai/monkeytester@next", "mcp"],
      "env": {
        "OPENAI_API_KEY": "sk-..."
      }
    }
  }
}
```

### Claude Code (`.mcp.json` or CLI)

Use the same JSON block in `.mcp.json`, or register it from the terminal:

```bash
claude mcp add monkeytester -e OPENAI_API_KEY=sk-... -- npx -y @monkeytestai/monkeytester@next mcp
```

You can pass `--project-dir /abs/path/to/repo` to set a default `projectDir` when a client omits it. Any supported LLM key works in `env` (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `MISTRAL_API_KEY`, `GROQ_API_KEY`, or `OPENAI_COMPATIBLE_BASE_URL`).

### Startup provider and models

`monkeytest mcp` with no provider or model flags keeps the existing default: `run_test` calls `autoLLMConfig({ quality: 'balanced' })` from whichever key is in `env`.

To pin a provider or model for the server process, pass the same flags as `monkeytest run`:

| Flag | What it does |
| --- | --- |
| `--provider <id>` | `openai`, `gemini`, `anthropic`, `mistral`, `groq`, or `openai_compatible` |
| `--base-url <url>` | OpenAI-compatible endpoint. Requires `--provider openai_compatible`. |
| `--model <id>` | Planner and runner model. Explorer stays on the provider's cheap model. |
| `--explorer-model <id>` | Explorer only |
| `--planner-model <id>` | Planner only |
| `--runner-model <id>` | Runner only |

API keys stay in `env`. Do not pass `--api-key`. `run_test` and saved run JSON record the resolved `provider` and `models.explorer` / `models.planner` / `models.runner` ids.

OpenRouter:

```json
{
  "mcpServers": {
    "monkeytester": {
      "command": "npx",
      "args": [
        "-y",
        "@monkeytestai/monkeytester@next",
        "mcp",
        "--provider",
        "openai_compatible",
        "--base-url",
        "https://openrouter.ai/api/v1",
        "--model",
        "anthropic/claude-sonnet-4.5"
      ],
      "env": {
        "OPENAI_COMPATIBLE_API_KEY": "sk-or-..."
      }
    }
  }
}
```

Direct OpenAI:

```bash
OPENAI_API_KEY=sk-... npx monkeytest mcp --provider openai --model gpt-4o
```

Direct Anthropic, with a cheaper explorer override:

```bash
ANTHROPIC_API_KEY=sk-ant-... npx monkeytest mcp \
  --provider anthropic \
  --model claude-sonnet-4-5 \
  --explorer-model claude-haiku-4-5
```

Make sure Playwright Chromium is installed once on the machine:

```bash
npx playwright install chromium
```

## Tools (v1)

Every tool accepts `projectDir` (absolute path to your repo root; runs are written to `<projectDir>/.monkeytest/`).

| Tool | Read-only | What it does |
| --- | --- | --- |
| `run_test` | No | Explore, plan, execute flows + page checks, triage, and save to `.monkeytest/`. |
| `get_report` | Yes | Load a stored run (`"latest"` or a run id) in compact form. |
| `list_runs` | Yes | List stored runs newest first with outcome and severity counts. |
| `verify_bugs` | No | Replay recorded bug traces from a stored run and return `fixed \| still_broken \| flaky \| healed \| blocked`. |
| `diff_runs` | Yes | Compare `base` (default `"prev"`) against `head` (default `"latest"`) by stable fingerprint. |

### `run_test` arguments

```json
{
  "projectDir": "/abs/path/to/app",
  "url": "http://localhost:3000",
  "depth": "basic",
  "maxPages": 6,
  "maxFlows": 5,
  "maxBugs": 10,
  "timeoutMs": 180000
}
```

- `depth`: `basic` (default, Quick pass), `standard`, `deep`, or `shallow`.
- `url`: `http://` or `https://` only.
- Optional signed-in fields: `useSession`, `usernameEnv`, `passwordEnv`, `loginUrl`, `postLoginUrl`, and `postLoginSelector`. Secrets are read only from environment variable names or `.monkeytest/auth/session.json`. Do not pass a raw password, account name, or session token. Form login can omit `postLoginUrl` and `postLoginSelector`; those fields remain optional stricter overrides, and a failed login still fails closed. `useSession` still needs `postLoginUrl` or `postLoginSelector`.

Signed-in form login:

```json
{
  "url": "http://localhost:3000",
  "usernameEnv": "MONKEYTEST_USERNAME",
  "passwordEnv": "MONKEYTEST_PASSWORD",
  "loginUrl": "/login"
}
```

### Compact bug shape

`run_test`, `get_report`, and `diff_runs` return compact bugs capped at `maxBugs` (default `10`, most severe first). Responses contain fingerprints, severities, repro steps, local PNG/WebM evidence paths, and a deterministic `fixPrompt` — never raw run JSON, DOM snapshots, or base64 screenshots.

### Error codes

Tool errors return `isError: true` with a machine-readable `error` code:

- `no_llm_key` — no LLM provider key found in the MCP server `env` block.
- `chromium_missing` — Playwright Chromium is not installed (`npx playwright install chromium`).
- `unreachable_url` — the target URL refused connection or returned 0 pages.
- `run_in_progress` — another run is already active for that `.monkeytest/` directory.
- `timeout` — the run exceeded `timeoutMs`.
- `bad_args` — invalid URL protocol, relative `projectDir`, or missing run id.

## Safety defaults

- **stdout hygiene:** stdout carries JSON-RPC only; stray logs are routed to stderr.
- **API keys:** read only from the MCP server `env` block, never passed as CLI flags or tool arguments, and never echoed in output.
- **Single-run lock:** one active run per `.monkeytest/` directory (in-process lock plus `.monkeytest/.mcp.lock`).
- **Engine deny-list:** contact/feedback submits, payments, password resets, OTP, and account deletion remain blocked.
- **Signed-in runs:** local MCP `run_test` can reuse `.monkeytest/auth/session.json` with `useSession`, or sign in with `usernameEnv` / `passwordEnv`. Raw plaintext passwords are refused. See [Auth](/guides/auth).

Next: [GitHub Action](/guides/github-action) · [CI](/guides/ci) · [Rerun and diff](/guides/rerun-and-diff).
