# Changelog

All notable changes to **monkeytester** are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.8] — 2026-12-31

Stable 0.7.8. Includes Flutter Web semantics activation and canvas-app login diagnostics in PR #66.

### Added
- `activateFlutterSemantics(page)` helper to detect and activate `flt-semantics-placeholder` (in light DOM or `flt-glass-pane` shadow root) during login discovery, crawl scrapes, and exploration snapshots so Flutter Web CanvasKit apps mount their `<flt-semantics>` tree for Playwright interaction (#66).

### Changed
- Canvas-rendered pages (`<canvas>` / `<flutter-view>`) that still expose no HTML login inputs after semantics activation now include a clearer canvas-app diagnostic while continuing to fail closed as `could_not_test` / `auth_fields_not_found` (#66).
- `server.json` (MCP Registry metadata) now points at `@monkeytestai/monkeytester@0.7.8`.

## [0.7.7] — 2026-12-31

Stable 0.7.7. Includes the signed-in auth-guard and outcome fixes in PR #65.

### Changed
- Simplified sign-in auth guards to allow public HTTPS `fetch`/XHR auth API calls (Supabase, Firebase, Auth0, Clerk, custom HTTPS backends) when credentials are explicitly provided, while continuing to block non-loopback plain `http://` credential submission, private/link-local/metadata SSRF targets, and destructive actions (#65).
- `server.json` (MCP Registry metadata) now points at `@monkeytestai/monkeytester@0.7.7`.

### Fixed
- Kept `apex ↔ www` and same-registrable-domain subdomains in scope during login and post-login exploration so canonical redirects (such as `bananabeings.com` → `www.bananabeings.com/account`) no longer fail with `net::ERR_BLOCKED_BY_CLIENT`, while keeping multi-tenant hosting suffixes (`*.vercel.app`, `*.co.uk`, etc.) isolated (#65).
- Prevented runs where all user journeys fail to load or stay inconclusive from reporting `outcome: clean` or claiming journeys worked smoothly (#65).

## [0.7.6] — 2026-12-30

Stable 0.7.6. Includes the login-discovery hardening in PR #63.

### Added
- `<button>` / `[role="button"]` sign-in / log-in trigger discovery, handling both SPA navigation and in-page login modals/drawers, while excluding Sign out, Sign up/Register, OAuth, and checkout/payment controls (#63).
- Two-step login flow support (email/username → Next/Continue → password), failing closed on magic-link/SSO-only pages (#63).
- Sign-up → Sign-in tab/toggle switching inside auth pages and modals (#63).
- Safe common same-origin login-path fallbacks (`/login`, `/signin`, `/sign-in`, `/auth/login`, `/account/login`) when no `loginUrl` or landing-page trigger exists (#63).
- Hash-router fragment preservation (`/#/login`, `#/signin`) in `resolveLoginUrl` (#63).

### Fixed
- Ignored hidden, disabled, `aria-hidden`, zero-size, and offscreen honeypot inputs during login field discovery (#63).

### Changed
- `server.json` (MCP Registry metadata) now points at `@monkeytestai/monkeytester@0.7.6`.

## [0.7.5] — 2026-12-29

Stable 0.7.5. Includes the engine false-positive, recall, and signed-in ergonomics changes in PR #62.

### Added
- Deterministic visible broken `<img>` check, confirmed by a real 4xx/5xx or same-origin load error, excluding hidden images and tracking pixels (#62).
- Same-origin document/asset link checks for `.pdf`, `.csv`, `.xlsx`, `.docx`, and `.zip` via HEAD, with GET fallback (#62).
- Auto-detection of login success when `--username-env` / `--password-env` or `hosted_credentials` omits `--post-login-url` / `--post-login-selector`. Those flags remain optional stricter overrides, and a rejected login still fails closed (#62).
- Additive local MCP `run_test` auth parameters: `useSession`, `usernameEnv`, `passwordEnv`, `loginUrl`, `postLoginUrl`, and `postLoginSelector`. Secrets are read only from env vars or `.monkeytest/auth/session.json` (#62).

### Fixed
- Negative email validation tests keep an explicit malformed input and verify the live value before submit (#62).
- Empty-submit playbooks clear prefilled inputs and honor alternative expected outcomes, including staying on the same page (#62).
- Reload-persistence checks run only after a real save mutation, compare the latest saved values across inputs and page text, and ignore unsaved search/filter queries (#62).
- Documentation and `<code>` / `<pre>` prose mentions of `NaN` are excluded from numeric-corruption alerts. Rendered total corruption such as `Total: $NaN` is still caught (#62).
- Async-search settle polling is scoped to the active search dialog, modal, or listbox, and stale no-results observations are refreshed before the next step is judged (#62).

### Changed
- `server.json` (MCP Registry metadata) now points at `@monkeytestai/monkeytester@0.7.5`.

## [0.7.4] — 2026-12-28

Stable 0.7.4. Includes the false-positive, timeout, and stability fixes in PR #59.

### Changed
- `server.json` (MCP Registry metadata) now points at `@monkeytestai/monkeytester@0.7.4`.

### Fixed
- Engine false positives from the `fp-gate-v1` Cell A1 pass and later 3-site / 10-site live runs: raw-markup and custom-element prose, third-party iframe axe, navigation and Back misreads, stale-search and empty-search heuristics, playbook/validation/numeric/assertion noise, hallucinated persistence and search-relevance claims, skipped-step blame, click-label mismatches, wizard-wipe scope, contact empty-submit vs invalid-email wording, and read-only proxy 403 / background prefetch leaks (#59).
- 12-minute crawl and flow timeouts: phase budgets, templated-route sampling, and graceful report finalization so a long run still writes a report (#59).
- Stability of search submit, fresh-tab Back, `element_visible` placeholder matching, stuck-loading checks, and status-less `check-http` probes (#59).
- On the 10-site `fp-gate-v1` pass, raw / engine false positives dropped from 64.6% / 50.0% on `v0.7.3` to 3.8% / 1.9%, with 0 timeouts and 16/16 known-defect recall (#59).

## [0.7.3] — 2026-12-27

Stable 0.7.3. Includes the changes in PR #54–#57.

### Added
- MCP server startup flags `--provider`, `--base-url`, `--model`, `--explorer-model`, `--planner-model`, and `--runner-model`. API keys are read only from environment variables, and run output includes the resolved model metadata (#55).

### Changed
- `server.json` (MCP Registry metadata) now points at `@monkeytestai/monkeytester@0.7.3`.
- Updated the docs version-policy test for the published `Cloud` and `Home` navigation URLs (#54).

### Fixed
- `verify_bugs` replay and verdicts: MCP replay again runs strict runtime and HTTP failure checks, skipped or unverified semantic steps are no longer treated as `fixed`, and exploratory traces start by navigating to `startUrl` (#56).
- Exploratory traces now persist `fill`, `press`, and `goto` values, redacting password and credential fields. Replaying a `fill` step with no stored value is marked `blocked` instead of typing an empty string (#57).

## [0.7.2] — 2026-12-26

Stable 0.7.2. Includes everything from 0.7.2-beta.1 through 0.7.2-beta.12 (see below) plus the changes in PR #48–#53.

### Added
- Closed-loop exploratory QA: `standard` and `deep` runs do a bounded Observe → Act → Inspect pass on discovered interactive pages, with a screenshot saved for each exploratory step (#50).
- QA mutation playbooks for empty and malformed forms, date ranges, quantity boundaries, promo totals, empty states, wizard Back/Continue, chat and reload persistence, and search/Clear round-trips, plus a before/after state judge that checks labeled totals, silent invalid-email accepts, dead primary controls, wizard-state wipes, and stale search results (#50).
- Exploratory-tester personas (`senior-qa`, `ux-skeptic`, `accessibility`, `security-hygiene`) and auto-detected domain packs (`saas-app`, `ecommerce`, `forms-onboarding`, `content-directory`). CLI flags: `--persona`, `--domain`, `--no-suggestions` (#51).
- Non-blocking advisory QA suggestions on `RunResult.qaSuggestions` (at most 5, evidence-grounded, written in plain English) plus `RunResult.persona` and `qaSuggestionSource`. Style-note `suggestions` and verified `bugs` are unchanged. Suggestions never affect the exit code (#51).
- Optional application charter via `--context <text>` or `--context-file <path>`. The charter guides exploration and is recorded as `applicationContext` in JSON, Markdown, and CLI output. A missing or unreadable context file exits `2` with a clear error (#52).
- CLI and demo sign-in for local runs: login routes and printed credentials are discovered, and generic post-login proof is accepted when no post-login URL or selector is configured. Passwords are never logged (#50).
- Verified Benchmarks report in the docs at https://docs.monkeytest.ai/benchmarks, covering the in-sample `bench-app-v0` suite and the unseen 3-app `holdout-v1` suite with model, cost, and `--context` comparisons (#53).
- Bakeoff harness options `--depths`, `--runs`, `--reset-url`, `--manifest`, `--routing`, `--planner-timeout-ms`, and `--allow-invalid`; invalid trials (planner fallback, planner timeout, API errors) are excluded from rankings (#48).

### Changed
- Core-engine recall: empty-string fills are preserved, `assert_text` grounding is tighter, pagination links are probed even after the ordinary link budget, and stuck loading indicators and markup/quantity checks are evaluated at the end of a flow. On `bench-app-v0` the engine reached 15/15 seeded bugs at 0% false positives (#49, #50).
- A same-origin 400/422 that shows a visible validation or rejection message is treated as handled, not as a defect. Silent 4xx on a happy-path action and any 5xx are still defects (#49).
- `server.json` (MCP Registry metadata) now points at `@monkeytestai/monkeytester@0.7.2`.

### Fixed
- Advisory suggestions no longer flag the expected 401 from a deliberate wrong-password sign-in when the page showed an in-page error, no longer blame the site for the engine's own inconclusive flows, and no longer report an auth wall just because a public page has ordinary `Log in` / `Sign up` navigation links (#51, #52).
- Signed-in playbooks stay off login and password pages, and wizard, icon-only, autocomplete, and search checks no longer produce false findings (#50, #51).

## [0.7.2-beta.12] - 2026-12-24

### Added
- Official MCP Registry metadata for `ai.monkeytest/monkeytester`: `mcpName` in `package.json` and a root `server.json` (schema `2025-12-11`) describing the npm stdio package launched with `npx -y @monkeytestai/monkeytester@0.7.2-beta.12 mcp`.
- "Install in Cursor" one-click MCP install link in `README.md` and `docs/guides/mcp.md`.

## [0.7.2-beta.11] - 2026-12-24

### Added
- v1 stdio MCP server (`npx -y @monkeytestai/monkeytester@next mcp`) exposing 5 tools: `run_test`, `get_report`, `list_runs`, `verify_bugs`, `diff_runs`, with per-run locking, structured error formatting, and documentation in `docs/guides/mcp.md`.
- Composite GitHub Action (`action.yml`) for 5-line CI integration, with documentation in `docs/guides/github-action.md`.

### Changed
- License changed from AGPL-3.0-only to Apache-2.0. `LICENSE`, `NOTICE`, `package.json`, the Docker image label, and the license docs now say Apache-2.0. Versions already published under AGPL-3.0-only keep that license.
- README refreshed: "Find. Fix. Prove." headline, one-command `npx` quickstart, and an open source vs. cloud comparison.

## [0.7.2-beta.10] — 2026-12-12

### Fixed
- A signed-in plan adds safe journeys for account, profile, order history, and settings views the crawl saw. Logout, credential changes, password changes, account deletion, payment, and checkout submits are dropped by a deny-list of labels and paths. The prompt is not the only check.
- Plan notes say the model flows were used when `plannerFallback` is false, including when an unsafe flow was dropped. The "could not be used in full" line is only for a real fallback.
- A signed-in console error keeps the message text and the script pathname. Query strings are not stored. Known secrets are redacted. The line is not replaced with "omitted while signed in".
- The engine does not add "Submit the form on Help" when a planner flow already clicks that form's submit control or names its action URL.
- Icon-only buttons are found from `aria-label`, `title`, image alt, or glyph text such as ☰.
- A signed-in page summary counts the controls it lists. Repeated labels are not subtracted from that count.
- Fill and press steps name the control and the kind of value. A password, token, or other secret is not copied into the step.
- A control that is not visible at the crawl viewport, including a menu button hidden with `lg:hidden`, is not scraped and is not planned.
- A signed-in account journey starts where the control can navigate to a different path. Clicking Account on `/account` is not a journey. The plan notes name only the signed-in journeys that remain in the plan.
- A console line that is ignored as third-party or automation is still recorded, with the message and the script pathname and with secrets redacted. A first-party error stays a bug. A blocked request names the host and path, such as `beacon.min.js`, and the failure text. It is not "omitted while signed in".
- A click resolves to the visible control, not a hidden duplicate, and is not reported as passed when that control was not visible. A link to another path waits for the client-side URL change before the outcome check runs.

## [0.7.2-beta.9] — 2026-12-12

### Fixed
- A signed-in crawl keeps the buttons, links, and forms it scraped. It still does not store or send the document title, headings, or body text, and it still does not take screenshots. Pages are no longer recorded as having no controls. The scrape waits for a control when a signed-in page has painted text but not yet hydrated its buttons.
- When the customer is already signed in, the planner is asked for signed-in journeys on the crawled pages, including account pages. It is not told to skip those pages or to fill the plan with public journeys only. Login, sign-up, logout, password changes, payment, and account deletion stay out. `includeAuthFlows: false` still omits login and sign-up flows. A signed-in run does not add the engine's password-typing auth checks.
- A signed-in frontier treats query and hash variants of the same path as one page, and it seeds `postLoginUrl` and the path the sign-in browser landed on (`landedPath`, pathname only).
- When the planner model returns no usable flows, the plan notes list the pages visited, the controls found, and the fallback reason.

### Added
- `auth.sessionEstablished` is true only when `status` is `authenticated`. That means the session was established. It is not a site-test pass. A host that stores `auth.passed` for "the site had no bugs" should keep that separate.
- `screenshot_count` is how many page screenshots were written. `public_screens` stays the count of crawled pages that are not auth-gated. A signed-in crawl has `screenshot_count` 0 because capture is off.

## [0.7.2-beta.8] — 2026-12-12

### Added
- Optional `loginUrl` on `createAuthProvider` for `hosted_credentials` and `local_session`. A path (`/login`) or an absolute http(s) URL is resolved against `targetOrigin`. The www host and the apex host match. The fragment is removed. A cross-origin login URL is `target_rejected` (`auth_target_rejected`), and the detail does not include the URL. When `loginUrl` is omitted and the start page has no visible password field, sign-in opens one same-origin login link with `page.goto` (`Log in`, `Sign in`, `Login`, `Signin`, or `Account`, preferring `/login`, `/signin`, and `/account/login`). It does not click a button, submit a form to find the page, or follow another origin. `loginPathSource` is `loginUrl`, `root`, or `followed-link`. The recorded path has no query string. `AUTH_PROVIDER_ABI.authLoginUrl` is `true`. The contract string is still `monkeytester.auth.provider.v1`.

### Fixed
- Hosted sign-in can reach a password form that is not on the site root. Callers that only pass an origin, which is what a pasted homepage is, no longer stop with `password_field_not_found` when the form is linked from that page or named with `loginUrl`.

## [0.7.2-beta.7] — 2026-12-06

### Fixed
- Form sign-in identifies the username and password inside the same form or container, and it does not submit unless both accept the typed value. A search box or a header field outside that container is ignored. If the fields cannot be identified, or the value does not stick, the scenario is skipped (`could_not_test`, `auth_fields_not_found`) instead of a rejected password. A stored username is ignored by the storage check unless that same value is also the password or another secret. Other secrets, including an OTP, are still flagged. Comparison is trimmed and case-insensitive.

### Added
- Rejected or skipped form sign-in adds `rejectReason` and `rejectContext` on the auth report. Skip reasons are `username_field_not_found`, `password_field_not_found`, `submit_not_found`, and `field_not_interactable` (`auth_fields_not_found`). After a real submit, `error_text_detected` and `still_on_login_page` stay `auth_rejected`. The context is a field tag, type, name, and id, the path without a query string, and which session signals were present. No typed values.

## [0.7.2-beta.6] — 2026-12-05

### Added
- Sign-in allows credential-free third-party scripts, styles, images, fonts, media, and GET/HEAD fetch or XHR, including when a hosted egress proxy is set. Cross-origin top-level navigation and POST/PUT/PATCH stay blocked. A cross-origin POST, PUT, or PATCH that carries a username, password, OTP, or canary fails the run as `credential_leak`. A GET or HEAD that carries one is aborted and counted, and does not by itself fail the run. Allowed origins are recorded as `thirdPartyOrigins` with `thirdPartyRequestCount` and `thirdPartyDeniedCount`, never a full URL. `AUTH_PROVIDER_ABI.authSubresources` is `third-party-allowed`. The contract string is unchanged.

## [0.7.2-beta.5] — 2026-11-17

### Fixed
- GitHub Actions jobs that install Playwright or run tests use `ubuntu-24.04`. Playwright 1.59.1 cannot install Chromium on the current `ubuntu-latest` image (Ubuntu 26.04).

### Added
- Opt out of the hosted egress proxy with `allowHostedAuthWithoutProxy: true` or `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY=true` (also `1`, case-insensitive). The option wins, including `false`. Without the opt-in, hosted mode with no proxy still fails closed. When the opt-in is used and no proxy is set, the browser launches without a proxy, the other hosted checks stay on, and the run warns once: `hosted auth running WITHOUT egress proxy (MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY): network egress is not isolated`. The run report sets `hostedEgress` to `unproxied-opt-in` and repeats that sentence in `warnings`. A configured proxy ignores the opt-in.

## [0.7.2-beta.4] — 2026-11-13

### Added
- Hosted egress proxy: `egressProxy` option / `MTAI_EGRESS_PROXY` env. The same proxy is passed to `chromium.launch` and every `newContext`, so `route.fetch` and `context.request` are proxied. Hosted mode without a proxy fails closed (`egress_proxy_required`).
- Optional `signal` (AbortSignal) on run, explore, replay and verify options; abort closes the browser and the run ends `could_not_test` with reason `cancelled`.

### Security
- Hosted mode bypasses only `<-loopback>`, so loopback traffic also goes through (and is denied by) the proxy. Proxy credentials are kept out of errors and logs.

## [0.7.2-beta.3] — 2026-11-10

### Added

- `monkeytest open` prints the stored run path and the screenshot and WebM paths already on that run. It does not fetch the site.
- A diff-only star line. It prints on a TTY only when the later run finished with `outcome` `clean`, zero bugs left, and a real fixed delta (nothing new, persisting, or regressed). `verify` does not ask. Stubs, loopback, CI, JSON, and `--no-star` / `MONKEYTEST_NO_STAR=1` do not ask. The one-time marker is a local file and is not sent anywhere.
- Existing-account sign-in for the local CLI: headed `monkeytest auth login`, or `--username-env` / `--password-env` / `--password-stdin`. Session files stay in `auth/session.json` (mode 600, directory 700) and are not uploaded. A rerun does not reuse one unless `--use-session` or a new password reference is passed. Expired, MFA, and off-origin results are `could_not_test`, not a pass.
- `AUTH_PROVIDER_CONTRACT` (`monkeytester.auth.provider.v1`) and `createAuthProvider` for a later server pin. Hosted targets are public https only. The hosted product is not claiming sign-in. This publish is npm `next` only. `latest` stays 0.7.1.
- Signed-in runs use one egress fence (page routes cannot skip it), and scrub known credentials before prompts, events, and saved output. A login is authenticated only when a post-login URL or selector matches. The contract string is unchanged.
- Signed-in pages cannot construct a dedicated worker, shared worker, WebRTC peer, or WebTransport. Non-proxied UDP is disabled. A saved session needs the same post-login check. A password field later in the run, or an envelope that expires mid-run, is `could_not_test`. Signed-in link probes are not sent.
- A post-login URL is checked when the session is bound. Later flows may leave that path. `hostedEgress` is `deny-nonpublic-recheck`. The contract string is still `monkeytester.auth.provider.v1`.

### Documentation

- npm `latest`, npm `next`, this tree's `package.json` version, and the hosted service are written down as different things. A registry observation is dated and is not a pin. The hosted API and worker observation (0.7.0, checkout `60def87b`) is not described as protected by a newer npm tag.
- Docs build emits `robots.txt`, `sitemap.xml`, and a canonical link. The Vercel project settings are unchanged.
- The fixed 10-site false-positive gate is specified and recorded as not measured.

## [0.7.2-beta.2] — 2026-11-02

### Fixed

- A browser error page is never a pass. After an action or navigation, if the page URL is `chrome-error://chromewebdata/`, `about:neterror`, `about:certerror`, or `edge-error://`, every outcome check on that page fails to verify. Live runs and replay (`rerun`) use the same rule. A request aborted by our own guard (a sensitive or contact submit, or `net::ERR_BLOCKED_BY_CLIENT`) leaves the flow inconclusive. Any other `net::ERR_*` is a failure, and the evidence names that error. The opening "could not load the starting page" case stays `site_unreachable`.
- A bug's `page_url` is never a `chrome-error://` or other browser-internal URL. It is the last real http(s) page before the action, for example `/help`.
- Replay keeps the recorded role and accessible name when it finds the element by test id. `fingerprintV2` ignores a test id on its own, so the same bug (the empty contact form on `/help`) now hashes the same way on a live run and on replay. Bugs that already had an http(s) location and a role or name keep their `fingerprintV2`. A bug whose location was a browser error URL now uses the last http(s) page, so that hash can change.
- Replay repro steps do not list the same `Open <url>` step twice in a row. The stored opening navigation and the report's opening step are one step.
- A click that asks for a button, or for Search, Submit, Go, or Find, and resolves to a text field, search box, textarea, or combobox no longer counts as a click on that field. The bare target `Search` counts, and so does a description such as `Submit the search form by clicking "Search"`. Verbs include click/clicking/clicked, press/pressing/pressed, tap/tapping/tapped, and hit. Inside a form, the field is submitted with Enter (a textarea or select uses `requestSubmit`). The step says the button was absent and the input was submitted via Enter. Sensitive and contact guards run on that Enter the same way they run on a click. A text field that is not in a form is `locator_mismatch`, so the flow is inconclusive and is not a site bug. A real button is still clicked. This was a false positive on bananabeings.com: `click button Search` hit the header text field, nothing was submitted, and the planner's `url_changed` check then failed because the URL stayed and the page snapshot did not change. That check does not override the 0.7.1 rule. A URL that stays put is still inconclusive when the page changed, and it is still a bug when a real control leaves the page unchanged. The no-op click never reaches that check. If a click still resolves to a text field and the only later miss is that the URL stayed or the snapshot did not change, the flow is inconclusive (`locator_mismatch`), not a bug. A real button that leaves the page unchanged is still a bug.

### Added

- `OutcomeReason` `request_blocked`. Additive. A blocked network request that is not a contact submit. Contact submits stay `contact_submit_blocked`. Existing reason codes are unchanged.

## [0.7.2-beta.1] — 2026-11-02

### Fixed

- The engine no longer submits a contact, enquiry, feedback, support, quote, or get-in-touch message form. Detection uses field names and labels (`message`, `enquiry`, `inquiry`, `subject`, `comments`, `feedback`), button text (`Send message`, `Submit enquiry`, `Contact us`, `Get in touch`), the action URL (`/contact`, `/api/contact`, `/enquiry`, `/feedback`, `/support`), the page URL, and the planner's flow intent. A search box is not a contact form. Analytics beacons are still not sensitive submits.
- The real POST, PUT, or PATCH is aborted, including an empty body. A filled click is refused before it runs. A click that only shows client-side validation, and does not send a request, can still be checked. The flow is inconclusive with `outcome_reason` `contact_submit_blocked`. It is not a pass and not a bug. Live runs and replay (`rerun`) use the same guard. There is no allow flag for this submit.
- An empty contact submit that the flow expected to show a validation message, and that sent no client-side check before the request, is a failed step. The evidence is that monkeytester blocked the request and nothing was sent. The bug keeps the plan's severity. A filled submit stays `contact_submit_blocked`. Replay does not leave the outcome check as passed after a refused contact submit.

### Added

- `OutcomeReason` `contact_submit_blocked`. Additive. Existing reason codes are unchanged.

## [0.7.1] — 2026-11-02

Stable 0.7.1. Same code as 0.7.1-beta.1 (see below). On app.monkeytest.ai and bananabeings.com, false MAJORs on stored-plan replay fell from 25 to 0, with 0% live false positives and no real bugs lost.

## [0.7.1-beta.1] — 2026-11-02

### Fixed

- Stored-plan replay (`monkeytest rerun` and `replayTraces`) uses the same outcome rules as a live run. A page visit that lands on a same-origin sign-in URL passes, and the `auth-redirect` note is recorded once. Sign-in checks (`auth-neg-*`, including a wrong password) and sign-up validation (`signup-val-*`) are executed by the same checks as a live run. Sensitive submits stay blocked, and OAuth is not clicked.
- A recorded locator that no longer matches is inconclusive. The step error stays `locator_mismatch` and the flow's `outcome_reason` is `automation_error`. It is not a confirmed site bug, including when the stored step has no locator and the plan severity is critical or major. Replay tries the step's quoted label, role, or text before giving up. `verify` still reports that miss as blocked, so a later bug is not treated as reproduced.
- A live run no longer lists the `auth-redirect` suggestion twice on the flow. The opening navigation and the planned goto both observe it; the flow keeps one, and so does the step list. The run-level list was already deduped.
- Replay page checks wait for paint the same way a live check does. A 200ms pause judged `/signup` before it rendered and marked a real color-contrast failure as passed.
- Replay keeps each page check's axe findings. Triage rolls them up by rule and applies the same minor caps and fingerprints as a live run, instead of one major bug per page.
- Page checks for accessibility and metadata run only on HTML. The response content-type must be `text/html` or `application/xhtml+xml`. When the content-type is missing, `.xml`, `sitemap*`, `.json`, `.txt`, `.rss`, `.atom`, images, and `.pdf` are skipped. A sitemap such as `/sitemaps/static.xml` is not filed as a missing title or `html-has-lang`.
- A flow whose only miss is that the URL stayed the same is inconclusive. It is still a bug when the page shows an error, a first-party console error or a failed request was recorded, or the DOM and field state did not change after the action.
- A 404 on a URL discovered only from a sitemap is minor. A 404 on a link found in the page stays at the check's severity.
- `POST /__l5e/trackevents` (Lovable analytics) is an analytics beacon, not a sensitive submit.

## [0.7.0] — 2026-11-01

First stable 0.7.0. It bundles 0.7.0-beta.1 through beta.5 with no code changes since beta.5. Highlights:

- Accuracy: on live sites the false-positive rate fell from 56% (beta.3) to 11% (beta.4) to 0 of 12 bugs (beta.5), with no real bugs lost.
- Outcome checks: a flow passes only if its outcome is verified, otherwise it is inconclusive (`no_assertion`, `assertion_unverifiable`).
- Pluggable inbox for email signup (`--inbox`, `--inbox-http`). The engine never defaults to a monkeytest.ai address.
- Safety guards: sensitive submits (reset, OTP, newsletter, payment, account deletion) are blocked unless `allowSensitive` or an inbox allows them. OAuth buttons are never clicked.
- Per-page checks (HTTP, accessibility rolled up per rule, mobile, metadata, console) with real durations, plus `RunResult.suggestions`.
- A wrong-password rejection and a signed-out redirect to sign-in are passes, not bugs.

All API changes since 0.6.1 are additive. See the beta sections below.

## [0.7.0-beta.5] — 2026-11-01

### Fixed

- Analytics and RUM beacons are not sensitive submits. `sendBeacon` and keepalive requests, including `clarity.ms`, `google-analytics.com`, `googletagmanager.com`, `/cdn-cgi/rum`, Segment, Mixpanel, Hotjar, Plausible, PostHog, and Sentry ingest, no longer match words such as payment or reset. A homepage visit or a "Forgot your password?" link is not inconclusive because a third-party body contained those words. Same-origin and form-action `POST`, `PUT`, and `PATCH` submits are still blocked unless `allowSensitive` or an inbox allows them. OAuth navigations are still aborted.
- The demo fixture's fixed pages set `lang="en"`. axe-core `html-has-lang` was still broken after the fixture flipped to fixed, so Live e2e exited 1 with `lingering=1` while the four seeded bugs were fixed. The buggy pages still omit `lang`, and verify clears that finding.
- A page visit that lands on a same-origin login, sign-in, or sign-up URL is a pass. HTTP 3xx and client-side redirects both count. The note is an info suggestion (`auth-redirect`), and the landing page is a public screen. Cross-origin redirects, error pages, redirect loops, and HTTP 4xx/5xx are unchanged.

### Added

- `SuggestionKind` `auth-redirect`.

## [0.7.0-beta.4] — 2026-11-01

### Fixed

- OpenAI, Anthropic, and Mistral calls omit `temperature` for models that reject it (`gpt-5*`, o-series). A 400 that says temperature is unsupported is retried once without the field. Other models still default to 0.2.
- A planner failure is visible. `TestPlan.plannerFallback` and `plannerFallbackReason` are set, and the process logs `planner fallback`. A model that correctly returns no journeys on a login wall is not a failure. The run stays `login_required`.
- Planning has its own budget. On a timed run the checks keep a reserve (45s of the 120s Quick pass, or 40% of a shorter budget). A planner that would eat that reserve is skipped and the grounded plan runs, so the checks are not starved.
- The crawler keeps the trailing slash on the URL it visits. Dedup still ignores the slash. `https://the-internet.herokuapp.com/add_remove_elements/` is no longer requested without the slash (that URL 404s).
- The crawl does not invent the origin root. A root 404 is reported only when the start URL is the root or a page links to it.
- An uncaught page error from a script on a different registrable domain (ads, analytics, tag managers) is a suggestion, not a major or critical bug, and it does not fail navigation. A first-party page error keeps its current severity.
- Missing autocomplete, a missing viewport or meta description, and horizontal overflow on a page with no viewport meta are suggestions. They are not bugs, not failures, and not part of the verdict. Serious accessibility failures (missing labels, contrast, and the rest of axe) stay bugs. A missing title stays a bug. Tiny tap targets stay bugs.
- The planner drops a journey that navigates to any URL the crawl did not see, including a URL on another host.
- `estimateCostUsd` prices each step at that step's model. `gpt-5-mini` and `gpt-5-nano` have price rows. `gpt-4.1-nano` is marked deprecated.
- Explorer model errors are on `SiteMap.warnings` and on the page (`SiteMapPage.warnings`), as well as in the server log. `RunResult.warnings` copies them, plus a line when the planner used the grounded fallback.
- axe-core findings roll up by rule id across pages into one bug with `affectedPages`. `color-contrast` and `scrollable-region-focusable` are minor at most. Other serious or critical rules stay bugs, also one per rule.
- The same HTTP failure (method + path + status) from two flows is one bug. `seenInFlows` lists the flows. Every step gets a `label`, taken from the action and target when the planner omits one.
- A configured inbox (`MonkeyConfig.inbox`, `run.inbox`, or `plan.signupInbox: true`) plans exactly one account sign-up for a detected sign-up form. The "do not create an account" instruction applies only when no inbox is configured. `exploreAndPlan` and `executeAndTriage` pass the flag through.
- A click aimed at `text:Search` prefers `getByRole(button | link | searchbox)`, then label, placeholder, and aria-label, and uses a stored CSS selector first. Hidden and duplicate matches are skipped. Text is the fallback. The recorded role is the element's role, so a link is not replayed as a button.
- Sign-up validation clicks the form's own submit (`type="submit"` or a create-account / sign-up / register label). It does not click the first button, and it does not click OAuth controls (`Use Facebook`, `Continue with`, `Sign in with`, and `/auth/<provider>`). A hidden honeypot is not filled. A fill that fails before submit is `signup_reason` `automation_error` with `signup_started: true`, not a site bug. No sign-up form reports `signup_reason` `no_signup_form`.
- Password-reset, OTP / magic-link / send-code, newsletter, checkout/payment, and account-deletion submits are blocked in the runner and at the network (the POST is aborted) unless the host allows them. An inbox allows OTP, reset, and the one sign-up. Empty validation still runs. `RunnerOptions.allowSensitive` names any extra kinds.
- Navigation to `/auth/<provider>` or a known OAuth host is aborted. The flow is inconclusive.
- Invented success copy is not a failing check. `text_visible` and `text_absent` misses are inconclusive. The planner is told to prefer a URL change, a form that leaves, a `role=alert` / `role=status` region, or the form request's HTTP status. A fill that leaves the field empty is an automation error. A confirm dialog is accepted only when the remaining steps ask for it.
- A page error with no script URL in the stack or the message is a suggestion (`unattributed-error`), not a major bug. When the message names a script, that script decides first-party vs third-party.
- Page checks run before sign-up and model flows, and each check records its own `durationMs`. A check skipped because the run is out of time has `outcome_reason` `budget_exhausted`, not a 0ms couldn't-confirm.
- Sign-in, sign-up, register, and password-reset URLs are public screens, not auth-gated. Two URLs that render the same title, heading, and fields (for example `/` and `/signin`) are one page.
- An input placeholder is not visible text. A placeholder of "Success" does not satisfy a text assertion.
- A wrong-password check passes when the page shows a sign-in error (including "correct login details", "not recognised", or an alert) or the auth request returns 400, 401, 403, or 422 and the URL stays on the login page. An empty field after the fill is an automation error, not a missing error message.
- A sign-in or sign-up URL counts as a public screen even if an older flag still says it is auth-gated. A sign-in form rendered at `/` is a public screen too.
- Page-check `durationMs` is the measured time. A check that finished in under a millisecond is 0.

### Added

- `RunResult.suggestions` and `Suggestion` (`pageUrl`, `title`, `detail`, `kind`, `severity: 'info'`). Group by `pageUrl` for a per-page list. Omitted when empty.
- `BugReport.affectedPages` for a rolled-up axe rule, and `BugReport.seenInFlows` (`{ flowId, name }`) when more than one flow hit the same HTTP failure.
- `TestStep.label`, `StepResult.label`, and `TraceStep.label`.
- `SuggestionKind` `unattributed-error`. `SignupReason` `automation_error`. `OutcomeReason` `budget_exhausted`. `RunResult.signup_started` and `RunResult.pagesExplored`.
- `RunnerOptions.allowSensitive` (`signup`, `reset`, `otp`, `newsletter`, `payment`, `deletion`). An inbox already allows `signup`, `reset`, and `otp`.
- `scripts/bakeoff.ts --runs N`. Each row reports suggestions separately from real bugs, records `plannerFallback`, and prices tokens per step.

## [0.7.0-beta.3] — 2026-11-01

### Fixed

- A flow is no longer `passed` because its steps executed. Every kept flow has an `outcomeCheck`. The runner evaluates it after the last step. A missing check is `inconclusive` with `outcome_reason` `no_assertion`. A check that cannot be decided is `assertion_unverifiable`. Page checks, auth-negative checks, and sign-up validation already assert an observation; replay does the same, and a trace with no check is not a pass.
- The runner refuses to submit a completed sign-up or account-creation form (password plus confirm, create-account / sign-up / register, or a signup URL) unless the caller passed an `InboxProvider`. Without one, the engine runs validation only (empty, invalid email, password mismatch) and sets `signup_status` `not_tested` with `signup_reason` `no_inbox`. That refusal is a hard guard, not a prompt.

### Added

- `TestFlow.outcomeCheck` and `FlowResult.assertion`. `OutcomeReason` gains `no_assertion` and `assertion_unverifiable`.
- `InboxProvider` (`allocate` returns `{ address, expiresAt? }`, `waitFor` accepts `signal` and may return `text` / `html`, optional `release`). One sign-up per run, name "MonkeyTest QA", password only in memory, never phone or payment. `signup_attempted`, `signup_verified`, `signup_status`, and `signup_reason` are set from that attempt. Captcha, phone, payment, timeout, and `cap_reached` are not bugs.
- CLI `--inbox <module>` and `--inbox-http <url>` (`MONKEYTEST_INBOX_TOKEN`). `createHttpInbox` and `loadInboxProvider` are exported. There is no default host.

## [0.7.0-beta.2] — 2026-11-01

### Added

- Deterministic page checks in `src/checks/`, with no model call. One engine flow per check, reserved id `check-*`, kind `accessibility` or `visual`, and one step per crawled page. The five checks are console errors, same-site failed requests and broken links (about 20 link probes), axe-core WCAG A/AA, mobile overflow and tap targets at 375px, and title / description / lang / viewport / h1. They sit outside the LLM flow budget and are not dropped as phantom flows. Serious or critical axe violations are bugs. Missing `autocomplete` on a login field is minor. Title and viewport gaps are minor. Description, lang, and h1 count are info. Console noise from extensions, third parties, and `isOwnAutomationBug` is ignored. Steps record `tool: 'check'`. Replay re-runs a `check` step, or skips it when the check id is missing.
- `BASIC_PRESET` from `depth.ts`: 6 pages, 5 LLM flows, engine caps of 5 checks and 6 auth-negative flows, 10s step timeout, 25s flow timeout, 12s page timeout, and a 120s total budget. Past that budget, remaining page checks are skipped instead of failing the run as a timeout. `--depth basic` uses these numbers.
- The planner asks for a success check and an error or edge check on each form journey. When the plan is thinner than 5 flows and the cap allows it, it asks once more, still only against crawled pages and controls. Quick pass may use a non-submit auth control such as Sign up or Forgot password. Engine flows win when an LLM flow repeats them.
- `--planner-model <id>` and `MonkeyConfig.plannerModel`. Per-page summaries stay on the cheap model (`gpt-4o-mini` for OpenAI). The runner model is unchanged.
- `scripts/bakeoff.ts` compares planner models. Each run writes JSON (case count, real bugs, invented flows, false-positive candidates, planner latency, wall time, tokens, and USD) and the process prints a table. Prices live in `MODEL_PRICES`.

### Changed

- Quick pass plans 5 LLM flows instead of 4. `severityIfFails` is copied onto the flow result so triage uses it. A step may set `severity` when a check finding is minor.

## [0.7.0-beta.1] — 2026-10-31

### Added

- Auth-negative checks for a crawled password field. Reserved flow ids `auth-neg-*`, kind `edge_case`. They do not use the planner flow budget and they are not removed when a model flow names a control the page does not have. The cases are empty submit, invalid email, one wrong-password attempt per run (`monkeytest+<rand>@example.invalid`), password visibility (a missing toggle is info, not a bug), a forgot-password link, and a sign-up link. Sign-up and reset forms are not submitted. Captcha, phone, and payment fields are not handled. The runner fills the scripted values and uses at most one model fallback step per flow.
- Login-only runs set `outcome_reason` to `login_required` when `public_screens` is `0` and at least one page was crawled, including when `outcome` is `clean` or `bugs_found`. `outcome_detail` says deeper journeys need an account. `public_screens` is the number of crawled pages that are not auth-gated.
- `ENGINE_VERSION` on the package entry, read from `package.json`. `RunResult.engine_version` is that string (for example `0.7.0-beta.1`).
- Reserved, unset signup fields for a later inbox provider: `signup_attempted?`, `signup_verified?`, `signup_status?` (`verified` | `unverified` | `not_tested` | `blocked`), `signup_reason?` (`no_inbox` | `captcha` | `phone` | `payment` | `timeout` | `cap_reached` | `no_signup_form`).

### Fixed

- The crawl follows links on an auth-gated page. Auth URLs have a separate budget of 3, so `/?mode=signup` and `/forgot-password` are visited. Auth is detected from a password field or a path/query token (`login`, `signin`, `signup`, `register`, `forgot`, `reset`, `otp`, `auth`, including `?mode=` and hyphen or underscore forms). The model flag is only a secondary signal.
- The crawl seeds the site root, the start URL without its query string, and same-origin URLs from `sitemap.xml` and `robots.txt` when those files exist, within the page cap. `[role=link]` and same-origin `[data-href]` are followed.
- Flows that click the same control on the same page collapse to one. Clicks that leave the site, including "Continue with Google", are dropped. The planner is told to use only crawled pages and controls.
- A login-only site no longer ends `inconclusive` just because the only model journey was `auth_required`. The auth checks above decide `clean` or `bugs_found`.

### Changed

- npm prerelease tags `v*.*.*-beta.*` publish under the dist-tag `next`. Stable tags stay on `latest`.

## [0.6.1] — 2026-10-31

### Fixed

- An unlabeled `<input type="number">` (the inputs example: a heading, the text "Number", and no `<label>`, name, or placeholder) no longer waits out `locator.fill`. Targets such as `label:Number Input` and a bare `number` fall through role, label, placeholder, name, id, `input[type=number]`, the nearest preceding text or heading, and a snapshot ref. The runner acts only when exactly one visible, enabled element matches. Anything else fails immediately with the reason, instead of a 15s timeout.
- Number and tel fields still receive digits. If `fill` rejects that write, the runner clicks the control and types the same digits.
- The planner drops or repairs flows whose controls are not in the crawled DOM. A checkbox or text-input flow is not produced for a page that only has a number input, and a dropped flow is not an inconclusive test. The plan notes name each dropped flow.

### Added

- Optional bug fields for the report page. Nothing already on `BugReport` was renamed or removed. `flow_id` is `FlowResult.flowId` (the same id as `trace.flowId`). `step_index` is the 0-based index of the failing step; `StepResult.index` stays 1-based. None of these fields are inputs to `fingerprint` or `fingerprintV2`.
  - `impact?: string` — one line of user impact. The polish model supplies it when it returns one. Otherwise a short line is built from the failure kind and the element.
  - `page_url?: string` — URL where the step failed.
  - `step_index?: number` — 0-based index of the failing step in the flow.
  - `flow_id?: string` — journey id, the existing `FlowResult.flowId`.
  - `element?: { selector?: string; bounding_box?: { x: number; y: number; width: number; height: number } }` — ring for the screenshot. `boundingBox()` runs on the locator the runner already resolved, with a 250ms timeout. A miss omits the field and does not fail the step.
- `SiteMapPage.inputs` records fillable controls that are not inside a `<form>`, including preceding text, heading, id, and a snapshot ref. Existing sitemap readers can ignore it.

## [0.6.0] — 2026-10-30

### Added

- Run outcome fields on `RunResult`, set by `triage()`: `outcome` (`bugs_found` | `clean` | `inconclusive` | `could_not_test`), `outcome_reason` (machine code), and `outcome_detail` (a sentence plus a next step). The names match the SaaS `audit_run` columns. `could_not_test` means nothing was tested (no pages, no flows, or the site was unreachable). `login_required` is used only when a login wall was actually seen.
- Per-flow `outcome_reason` and `outcome_detail`. Flow status `inconclusive` means every planned step was skipped, or the only failures were the runner's. `stats.flowsInconclusive` counts those flows. Existing statuses keep their meaning.
- `AUTOMATION_FAULT_SIGNATURES`, `isAutomationFault`, `isOwnAutomationBug`, and `matchesClientSoftExploratory`. These are the Playwright and exploratory misses that must not become confirmed bugs. The list is a superset of mtaiclient `confirmedBugs.js`. A host can import it instead of copying the signatures.
- `alignVerdict` / `verdictContradicts`. An optional `planner.verdict` LLM sentence is kept only when it agrees with the filtered bug count. "Worked smoothly" beside a bug, or "major bug" with zero bugs, is replaced by the deterministic `outcome_detail`. When the cause is the runner, the sentence says "Our test couldn't complete".
- Quick pass depth preset. Id `basic`, label "Quick pass": 6 pages, 4 flows, planner focus `forms-search-cta`. CLI `--depth basic` (alias `--depth quick-pass`). `resolveDepthPreset` and `DEPTH_PRESETS` are the same table (`standard`, `deep`, `shallow` included). An explicit `--max` or `--flows` still wins.
- `valueForInput` / `numericText`. Number and tel fields get digits. `555-0100` typed at a number input becomes `5550100`.

### Fixed

- The runner no longer types `555-0100` into `input[type=number]`. Playwright's "Cannot type text into input" error is classified inconclusive, not a High bug.
- Playwright and selector failures (not an `<input>`, InvalidSelector, strict mode, detached nodes, element not found, selector timeouts, and the mtaiclient soft-timeout and page-title rules) are inconclusive. HTTP 5xx, uncaught page errors, disabled controls, and document HTTP 404 are still bugs. Fingerprints for those real bugs are unchanged.
- A flow whose every step was skipped is `inconclusive`, not `passed`.

### Changed

- `new Monkey()` asks the planner model for a one-line verdict and then runs `alignVerdict`. A model failure leaves the deterministic sentence in place. `triage()` itself stays synchronous and does not call a model.

## Notes recorded before 0.6.0

The notes below were already in the tree before 0.6.0 and describe behaviour shipped in 0.5.x.

### Changed

- README and the docs installed from npm as `npm install @monkeytestai/monkeytest-core` (published 0.4.0). A clone remained the contributor path, including the no-key smoke script. 0.5.0 renames that package to `@monkeytestai/monkeytester`.
- The 0.4.0 package name was `@monkeytestai/monkeytest-core` (it was `@mtai/monkeytest-core`; that npm scope is taken). Imports, install docs, CI, and the Docker image used that name. Runtime behavior and the AGPL-3.0 license were unchanged. 0.5.0 replaces it.
- **SaaS migration.** `new Monkey()` now defaults `strictOracles` and `failOn5xx` to **on**. A page error, a document HTTP 404, a disabled control a step tries to use, and a same-origin HTTP ≥500 (document, xhr, or fetch) become a failed step and a blocking bug. Bug counts and `flowsFailed` will rise. To keep the previous counts, pass `strictOracles: false` and `failOn5xx: false` on the constructor, or the same fields on one `run` / `replay` / `verify` call. `www` and the apex host still match. Other ports, third-party hosts, and image/font responses stay evidence only.
- `runPlan`, `replayTraces`, `verifyBugs`, and `triage(run)` still leave those switches off unless the caller passes them, so triaging a run you already built does not rewrite it. `Monkey` passes the constructor values (now on) into the run and into `triage`. `RunResult` fields are unchanged.
- The planner keeps grounded flows, within `maxFlows`, for a crawled public form, one enabled non-submit button, one same-origin link whose target was not crawled, and one disabled non-submit button. Labels and URLs come from the crawl (`SiteMapPage.controls`, optional). Leftover model flows are the ones replaced when the budget is full.
- The runner performs `Click "Save order"` and `Fill the "email" field` itself when that label is on the page. Other steps still go to the runner model.
- `monkeytest run` exits **3** when the explorer visits zero pages, instead of exiting 0 with an empty report.
- The live e2e script starts the CLI as an asynchronous child. `spawnSync` froze the in-process demo server, the homepage timed out, and the buggy fixture exited 0.

### Added

- Multi-stage `Dockerfile` (Node 22, `bookworm-slim`) and [DOCKER.md](./DOCKER.md). `npm ci` and `npm run build` produced `/opt/monkeytest-core` (`dist/`, `package.json`, license files, production dependencies) for a `file:` install or `COPY --from`. 0.5.0 moves that tree to `/opt/monkeytester`. Playwright browsers are not downloaded. Engine audit behavior is unchanged.
- `--fail-on-5xx` (CLI default on, `--no-fail-on-5xx` opts out) fails a passed or skipped step that observed a same-origin HTTP ≥500 on a document, xhr, or fetch, and the triager files it as a critical bug. `new Monkey()` now defaults this **on** as well. Pass `failOn5xx: false` to opt out. `www` and the apex host match. Other ports, third-party hosts, and image/font responses stay evidence only.
- The crawler reserves a few `maxPages` slots for help, contact, support, about, and other form-style links it actually saw, and keeps those links even when they sit past the ordinary link cap. `SiteMapPage.forms` records scraped forms (optional; existing readers can ignore it).
- When the crawl contains a public form and `maxFlows` is at least 1, the planner keeps a form-submit flow grounded in that page's URL, fields, and submit label. A header search box does not take that slot. The model is asked for the same flow; the deterministic pass is the floor.
- Action traces on each flow and on each bug (locator, value, URL, timing, evidence).
- `fingerprintV2` and `fingerprintParts` (version 2) from failure category, URL template, element role + name, and a normalised error signal. `fingerprint` stays the legacy v1 hash so stored bugs still match. Diff and verify use v2 only when both sides have it.
- `monkeytest rerun` replays the stored trace with no LLM calls. `--heal` re-resolves a step whose locator missed and marks that step `healed`.
- `monkeytest verify` replays each bug trace and reports `fixed`, `still_broken`, `flaky`, `healed`, or `blocked`. Exit `1` when any bug is `still_broken` or `flaky`.
- Vitest coverage for fingerprints, trace serialisation, verdicts, and `diffRuns`, plus an integration test. CI runs `npm test`.
- Strict oracles fail a step when the page throws, a document returns HTTP 404, an action returns HTTP 5xx, or the clicked control is disabled. They default **on** for `new Monkey()` and for the CLI. Pass `strictOracles: false` to opt out. Replay uses the same switch. `runPlan` still defaults it off unless the caller passes it.
- Reusable buggy/fixed demo app under `test/fixtures/demo-app`. `npm test` covers it with a stub LLM. `.github/workflows/e2e-live.yml` runs the same app with a real model (manual, nightly, and pushes to `main`).

### Fixed

- The release workflow grants `contents: write` so it can open the GitHub release after npm publish. Provenance still uses `id-token: write`. The release install command uses the package version with the leading `v` removed.
- A valid planner response can no longer drop a public form the crawl already saw. The form-submit flow is a reserved slot: shopping-only plans, and plans whose only submit is a vague "submit" on that page, still include the grounded flow and its action URL (for example `/api/contact`). Fault-surface flows cannot take that slot. Help, contact, and about reads are dropped only after shop flows. `SiteMapForm.inputs` optionally records label, name, placeholder, and type; `fields` is unchanged. Fill steps use that label, then a `name` CSS selector, instead of an invented placeholder such as `placeholder:Email`.
- Replay and verify keep going when a step the original run already marked `skipped` has a locator that still misses. A soft skip (for example a placeholder fill that never matched) no longer becomes `locator_mismatch` and hides a later bug, such as a form POST that returned HTTP 500. A step that originally passed or failed still stops the flow. Fingerprints are unchanged.
- A planner model response that is invalid JSON, fails schema validation, or includes a flow with empty `steps` no longer wipes the plan. Usable model flows are kept. The public-form submit flow and scraped fault-control flows are still added, up to `maxFlows`. `plan()` records the model error on `TestPlan.notes` and emits `engine.error`. `executeAndTriage` runs that plan. An empty plan remains only when the crawl has no public form and no fault control. `RunResult` fields are unchanged. `groundedTestPlan(siteMap, maxFlows)` is the same crawl-only floor, for a host that catches a planner failure itself.
- The per-flow timeout no longer leaves its timer running after the flow finishes, and it closes the browser context when the budget is exceeded.

## [0.5.1] — 2026-10-26

### Fixed

- A model site summary that does not match the schema no longer aborts exploration. `authSurfaces` and `publicJourneys` accept a string or an object with `url` / `label` / `name` / `path` and are stored as `string[]`. The same coercion covers the other structured-output calls (per-page summary, planner salvage, bug polish, runner tool choice): string booleans, one object where an array was asked for, enum case and a few tool aliases, over-long polish fields clipped to the limit, and a single planner flow or step object. When the site summary still cannot be read, the crawl keeps the pages it already visited, fills a basic map from titles and URLs, and continues. `SiteMap.warnings` and the `explore.warning` event carry a short sentence safe to show in a report. The parser error stays in the server log and on `data.detail`. Per-page summary failures use the same warning instead of writing the schema error into the page summary.

## [0.5.0] — 2026-10

### Changed

- **Breaking:** the npm package is `@monkeytestai/monkeytester`. It was `@monkeytestai/monkeytest-core`. Update `npm install` and `import` paths. The CLI binary stays `monkeytest` (`npx monkeytest`). The license stays `AGPL-3.0-only`. `publishConfig.access` stays `public`.
- Repository URLs in this repo now use `https://github.com/monkeytestai/monkeytester` (previously `https://github.com/monkeytestai/monkeytest-core`). The GitHub repository rename follows this release. The homepage stays `https://docs.monkeytest.ai`.
- Docs and other in-repo wording for this package use **monkeytester**. The product name **monkeytest**, the `monkeytest` CLI, and the `.monkeytest/` directory are unchanged.
- The Docker install tree is `/opt/monkeytester` (was `/opt/monkeytest-core`). Example tags are `monkeytester:local` and `monkeytester:ci`. `npm pack` tarballs are named `monkeytestai-monkeytester-<version>.tgz`.
- `monkeytest version`, and the `engine` label on newly saved plans and runs, now report `monkeytester@0.5.0`. On-disk schema stays `1`.

## [0.4.1] — 2026-10

### Fixed

- The crawler compared outbound links with `URL.origin`, so a start URL of `http://shop.example/` that redirects to `https://www.shop.example/` never left the homepage: every rewritten link looked off-origin and the queue stopped. Crawl scope now treats the apex host and `www` as one site, and `http` and `https` as one site. Another subdomain, another host, or another explicit port is still skipped. A redirect that stays on the site is stored as the URL the browser landed on; the caller's `startUrl` is unchanged. The fault-surface link check uses the same site rule, so a homepage "Track order" or "Help" link rewritten onto `https://www` is still eligible when that path was not crawled. The public-form floor is unchanged and still requires the form page in the sitemap. `www` / scheme matching for HTTP 5xx oracles is unchanged.

## [0.4.0] — 2026-05

The bug-finding loop release. The CLI is now a real product surface with
`init`, `run`, `rerun`, `diff`, and `report` subcommands; the engine ships
the primitives those commands stand on (`Monkey.runFromPlan`, `diffRuns`,
plus `savePlan`/`loadPlan`/`saveRun`/`loadRun`).

### Added

- `Monkey.runFromPlan(plan, opts)` — re-execute a stored `TestPlan`
  without re-crawling or re-planning. The deterministic, cheap path for
  verifying that a fix actually landed.
- `diffRuns(prev, current)` — set diff over `BugReport.fingerprint`s plus
  a severity-rank check. Returns `{ newBugs, fixedBugs, persistingBugs,
  regressedBugs, stats }`. `summariseDiff()` for one-line CLI output.
- Persistence module: `savePlan` / `loadPlan` / `saveRun` / `loadRun` /
  `listRuns` with versioned `schema` field. Stable on-disk layout under
  `.monkeytest/{plan.json, runs/<id>.json, shots/}`.
- New CLI subcommands:
  - `monkeytest init` — scaffold `.monkeytest/`.
  - `monkeytest run <url>` — full pipeline + persisted plan + run.
  - `monkeytest rerun [<runId>]` — re-execute the same stored plan.
  - `monkeytest diff <runA> <runB>` — bug-fingerprint diff with shortcuts
    `latest`/`prev`. Exits `1` on new bugs or severity escalations.
  - `monkeytest report [<runId>]` — pretty-print a stored run.
- Consistent CLI exit codes (`0` ok, `1` bugs/regressions, `2` bad args,
  `3` engine error) so CI can gate on results.

### Changed

- CLI rewritten as a subcommand router with per-command help; old
  single-command entrypoint deprecated but `explore` still works.
- Plan / run JSON gain a `schema: 1` field for forwards-compatibility.

### Docs

- New guide: **The bug-finding loop** — explains the find-fix-rerun-diff
  cycle and the SaaS variant.
- New reference page: **CLI** with every subcommand, flag, env var, exit
  code, and the on-disk layout.
- Homepage and README updated to lead with the loop story.

## [0.3.0] — 2026-05

First public npm release.

### Added

- **Anthropic Claude** provider (`provider: 'anthropic'`) with full
  `messages.create` integration and prompted JSON mode.
- **Mistral** provider (`provider: 'mistral'`) using native
  `responseFormat: { type: 'json_object' }`.
- **Groq** provider (`provider: 'groq'`) routing through Groq's
  OpenAI-compatible endpoint for low-latency runner calls.
- **OpenAI-compatible** provider (`provider: 'openai_compatible'`) with
  `baseURL` for Ollama, vLLM, LM Studio, OpenRouter, Together, and any
  other server speaking the OpenAI Chat Completions wire format. JSON mode
  is auto-disabled for `localhost`/`127.0.0.1` endpoints.
- **Per-phase LLM tiers.** `MonkeyLLMConfig` now exposes a dedicated
  `runner?: LLMConfig` slot so the hot-path per-step calls can use a cheap,
  fast model while the planner uses a smarter one.
- **Optional triager polish pass.** Set `MonkeyConfig.llm.triager` to have
  the engine rewrite each bug's `title`, `observed`, `expected`, and
  `triageNotes` from the structured evidence the deterministic triager
  already collected. Per-bug try/catch — a bad LLM response on one bug
  never affects the others, and the deterministic copy is always preserved
  on failure.
- **Prompt caching** for OpenAI (auto, prompt-prefix) and Anthropic
  (`cache_control: { type: 'ephemeral' }` breakpoints on the system block
  and the long stable user block). The planner prompt is restructured into
  `system` + `cacheable` (site map) + `prompt` (per-call constraints) so
  repeat runs against the same site reuse the cached prefix.
- **`LLM.lastUsage`** — token + cache stats from each call
  (`inputTokens`, `cachedInputTokens`, `outputTokens`, `cacheWrite`).
  Surfaced through the `plan.complete` / `triage.complete` events so SaaS
  dashboards can render "saved $X via prompt cache".
- **`autoLLMConfig({ quality })`** ergonomic helper — auto-detects a
  provider from env vars and applies `cheap` / `balanced` / `smart`
  presets. Lets users start in two lines.
- **`detectProviderFromEnv`**, **`CHEAP_FAST_MODEL`**, **`SMART_MODEL`**
  exports for advanced consumers.

### Changed

- Planner prompt restructured for cache friendliness; identical behaviour
  for callers using `Monkey` directly.
- Default Gemini model remains `gemini-flash-lite-latest`. Default OpenAI
  model remains `gpt-4o-mini`. Anthropic defaults to `claude-haiku-4-5`,
  Mistral to `mistral-small-latest`, Groq to `llama-3.3-70b-versatile`.
- `triage()` is unchanged and remains zero-LLM-cost. The new
  `triagePolished()` is a separate async export for callers that want to
  drive the polish pass directly.

### Documentation

- New comprehensive docs site at **docs.monkeytest.ai** with sections:
  Architecture, LLM providers, Cost & depth, Prompt caching, Triager
  polish, Recipes, Use in CI, Troubleshooting.
- Hero image and value-led README.

## [0.2.0] — 2026

### Added

- Explorer, planner, runner, triager pipeline
- Playwright execution with per-step screenshots and optional flow video
- `EventBus` for live activity streams
- OpenAI and Gemini LLM backends

[0.7.0-beta.1]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.7.0-beta.1
[0.6.1]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.6.1
[0.6.0]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.6.0
[0.5.1]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.5.1
[0.5.0]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.5.0
[0.4.1]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.4.1
[0.4.0]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.4.0
[0.3.0]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.3.0
[0.2.0]: https://github.com/monkeytestai/monkeytester/releases/tag/v0.2.0
