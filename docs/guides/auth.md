# Auth and login-only sites

```bash
npx monkeytest run https://example.com/login --depth basic
```

A password field, or a path or query that says `login`, `signin`, `signup`, `register`, `forgot`, `reset`, `otp`, or `auth`, marks the page auth-gated. The crawl still follows links on that page. Auth URLs have their own budget of 3, so a `/?mode=signup` or `/forgot-password` link can be visited inside the page cap.

## What the run reports

`public_screens` is how many crawled pages are not auth-gated. It is not a count of screenshot files. `screenshot_count` is how many page screenshots were written. When that page count is `0` and at least one page was crawled, `outcome_reason` is `login_required`, including when `outcome` is `clean` or `bugs_found`.

`outcome_detail` then says deeper journeys need an account. For a clean login-only run the sentence is:

```text
The sign-in checks we could run finished with no confirmed bugs. Deeper journeys need an account.
```

An anonymous run does not type a customer password. Signing in with an existing account is a separate local step, described below. It is not sign-up.

## Existing account, on your machine

The local runner can sign in before it explores. Two ways:

```bash
monkeytest auth login https://app.example.com
monkeytest run https://app.example.com --use-session
```

`auth login` opens a headed browser. You complete the form, MFA, or SSO yourself. Press Enter in the terminal to save `.monkeytest/auth/session.json`. The file mode is `600` and the `auth/` directory mode is `700`. It is gitignored. It is not uploaded.

```bash
monkeytest run https://app.example.com \
  --username-env MONKEYTEST_USERNAME \
  --password-env MONKEYTEST_PASSWORD
```

`--password-env` is the name of an environment variable, not the password. The same is true of `--username-env`. `--password-stdin` reads a hidden prompt, or one line from a pipe when there is no terminal. There is no flag that puts the password on the command line.

During sign-in, HTTPS `fetch` and XHR auth API calls may leave the page origin, including Supabase, Firebase, Auth0, Clerk, and a custom HTTPS backend. Plain `http` is still limited to loopback. Private, link-local, and metadata addresses stay blocked on a public target. `www`, the apex host, and other subdomains of the same registrable domain stay in scope during login and after it, so a redirect from `https://example.com` to `https://www.example.com/account` is followed. Multi-tenant suffixes such as `*.vercel.app` and `*.co.uk` stay isolated.

From `v0.7.5`, form login with `--username-env` / `--password-env` can omit `--post-login-url` and `--post-login-selector`. Success is then auto-detected: the password field is gone, the login URL is left or a session cookie or auth storage entry is set, and no login error is shown. Those flags remain optional stricter overrides. A rejected login still fails closed as `could_not_test`, not a pass. Manual sign-in (`auth login`) and a saved session (`--use-session`) still need `--post-login-url` or `--post-login-selector`. An empty session, an expired session, a second factor, or a redirect off the named origin is `could_not_test` as well.

Environment variables are visible to the shell, to CI logs, and to other users who can read the process table. They are not a hidden channel. Command examples use names such as `MONKEYTEST_PASSWORD`. They do not contain a real password.

A later `rerun` or `verify` does not load that session unless you pass `--use-session` again or supply a new password reference. `--session-ttl 12h` is optional. There is no default expiry. `monkeytest auth logout --delete` removes the local file. It does not sign the account out on the website.

Form login submits only after it has confidently found a visible, enabled username field and password field in the same form or container, and after the typed value is still there. A search box is not used. If those fields cannot be identified, or they do not keep the value, that scenario is skipped (`could_not_test`, `auth_fields_not_found`). It is not `auth_rejected`. `auth_rejected` is only for a form that was filled and submitted and then showed an error or stayed on the login page. `www` and the apex host match, and so does a trailing slash. A cookie, `localStorage`, or `sessionStorage` can prove the session. A stored email is not treated as a leaked password unless that same value is also the password or another secret. `auth.rejectReason` and `auth.rejectContext` describe the field and the path. Neither includes the password.

`v0.7.5`–`v0.7.6` login discovery: `createAuthProvider` accepts an optional `loginUrl` on `hosted_credentials` and `local_session`. Pass a path such as `/login`, or an absolute http(s) URL on the same origin. The www host and the apex host match. Hash-route fragments such as `/#/login` are kept. Other fragments are removed. A different origin is `could_not_test` with `auth_target_rejected`, and the detail does not include the URL. When `loginUrl` is omitted and the start page has no visible password field, sign-in follows one same-origin link (`Log in`, `Sign in`, `Login`, `Signin`, or `Account`, preferring `/login`, `/signin`, and `/account/login`) by opening that href. If no such link works, it may click a visible same-origin Sign in or Log in button, including a button that opens a modal. It does not click Log out, Sign up, or Continue with Google, and it does not follow a link to another site. If those steps still find no fields, it tries a short list of same-origin login paths. A two-step email-then-password form is filled in that order, and the password is typed only after a visible password field appears. Hidden honeypot inputs are ignored. `loginPathSource` is `loginUrl`, `root`, or `followed-link`. The recorded path has no query string. `AUTH_PROVIDER_ABI.authLoginUrl` is `true`. The contract string is still `monkeytester.auth.provider.v1`.

Form login stops when the site asks for a second factor or SSO. Use `auth login` for that. The engine does not store an OTP seed. An expired or rejected sign-in is `could_not_test` with an auth reason. It is not a verified run and it does not mean the site has no bugs.

While a session is bound, screenshots and video are not recorded, so `screenshot_count` is 0 even when `public_screens` counts the pages that loaded. The crawl keeps button and link labels and path-only hrefs. It does not store the document title or the page body, and it does not send that text to the model. Query strings and hashes are not separate pages. The post-login path, and the pathname the sign-in browser landed on, are added to the crawl. The planner is asked for journeys on those pages. It is not told to skip them. When `auth.sessionEstablished` is true, the engine adds safe journeys for account, profile, order history, and settings views the crawl saw. Logout, credential changes, password changes, account deletion, payment, and checkout submits are dropped by a deny-list of labels and paths, including `/logout`, `/password`, `/checkout`, and `/payment`. It still must not plan a login, a logout, a password change, a payment, or account deletion. A signed-in console error keeps the message text and the script pathname, with secrets removed. Icon-only buttons are named from `aria-label`, `title`, or glyph text such as ☰. A control that is not visible at the current viewport is not planned, and a click resolves to the visible element. A link to another path waits for the client-side URL change before the outcome check. A signed-in journey opens a different path, and the plan notes name only journeys that remain in the plan. An ignored console line keeps its message and script pathname, with secrets removed, and a blocked request keeps the host, path, and failure text. The page summary count is the number of controls listed. Fill and press steps name the control and the kind of value, and a secret value is not written out. The contract string is still `monkeytester.auth.provider.v1`. `includeAuthFlows: false` still leaves login and sign-up flows out. `auth.sessionEstablished` is true when `status` is `authenticated`. That means the session was established. It is not a verdict that the site passed. Requests that would carry the session or a known secret off the authorized origin are blocked. Dedicated workers, shared workers, and WebRTC are disabled so they cannot open their own sockets. Reports can still contain private application data from the signed-in pages. That data is not scrubbed. `auth.privateDataScrubbed` is `false`. The runner still sends scrubbed signed-in page text to the model provider you configured. That provider is yours.

A saved session (`--use-session` or `local_session`) needs the same `--post-login-url` or `--post-login-selector`. The engine opens that post-login URL and checks it once. Later flows may leave that path. During the run, a password field, or a missing post-login selector, is `could_not_test`, not a pass. The sign-in expiry is checked again before each flow.

`runPlan`, `replayTraces`, and `explore` do not repeat that proof when you pass a raw `storageState`. They still fence egress. `Monkey` and the CLI prove the session before they call those functions. `AUTH_PROVIDER_ABI.hostedEgress` is `deny-nonpublic-recheck`.

A public hosted target also needs an egress proxy. Set `egressProxy` on the run or auth options, or export `MTAI_EGRESS_PROXY`. The option wins. The value is an `http`, `https`, or `socks5` URL. A username and password in that URL are passed to Chromium and are not logged. Hosted mode sets the bypass to `<-loopback>` only. On Playwright 1.59.1, which this package locks, and on 1.64, that token does not exempt `127.0.0.1`, `localhost`, or `::1`, so those requests reach the proxy and can be denied. A local run that sets a proxy also lists those hosts, so an owned loopback app stays off the proxy. Private addresses are not bypassed. Sign-in can load credential-free third-party scripts, styles, images, fonts, and media. HTTPS `fetch` and XHR auth API calls may carry credentials during sign-in. A top-level navigation to an unrelated site still stops the login. Hosted mode with no proxy stops before navigation (`egress_proxy_required`), unless `allowHostedAuthWithoutProxy` is true or `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY` is `true` or `1`. The option wins, including `false`. That opt-in launches with no proxy, keeps the other hosted checks, and warns once. The run sets `hostedEgress` to `unproxied-opt-in`. A proxy that is set is still used. The local CLI, aimed at loopback and with no proxy configured, is unchanged. Pass `signal` to `executeAndTriage` to cancel: the browser closes and the run is `could_not_test` with reason `cancelled`.

Loopback (`127.0.0.1`, `localhost`, `::1`) is allowed for a local dev server you named. Any other `http` target is refused. There is no flag that turns the origin check off.

Sign-up, contact, payment, and account deletion stay on their existing rules. A signed-in run does not grant `allowSensitive`.

## What the hosted product does not do

`createAuthProvider` and `AUTH_PROVIDER_CONTRACT` are the in-memory interface a server you operate can call later. `AUTH_PROVIDER_CONTRACT` is the string `monkeytester.auth.provider.v1`. The hosted product does not pin that string yet, and this package does not claim the hosted product holds a customer password. Whoever can read the process can read the secret while it exists. Password masking is not a zero-knowledge proof.

The provider accepts `hosted_credentials` or `local_session` for one `open()`. A second `open()` does not reuse the secret. `release()` aborts an in-flight sign-in and drops that object's copies. `RuntimeAuthProvider.open(policy)` is a different interface and can be called again until `close()`. `executeAndTriage` takes `auth: { targetOrigin, storageState, expiresAt }`, not a provider object.

Hosted targets are public `https` only. The local CLI loopback exception does not apply to `createAuthProvider`. Hosted DNS is a preflight plus a per-request recheck, not a connection-time pin of every socket. `AUTH_PROVIDER_ABI.hostedDns` is `preflight-plus-per-request-recheck`. `AUTH_PROVIDER_ABI.hostedEgress` is `deny-nonpublic-recheck`: a non-public address is refused, and a later lookup is checked again. `route.fetch` and `context.request` do their own DNS and ignore `HTTPS_PROXY`, so a hosted worker must set `MTAI_EGRESS_PROXY` (or pass `egressProxy`) before it opens a browser. `AUTH_PROVIDER_ABI.hostedProxy` is `explicit-required`. Without that proxy the run fails closed and does not navigate. Hosted mode does not put loopback names on the bypass list, so loopback is proxied. A local proxy bypasses loopback names only, not private or IPv6 unique-local ranges. A hosted worker must still block private, link-local, and metadata ranges in its own network. See [Auth provider contract](/reference/auth-contract).

## Auth-negative checks

When the crawl sees a password field, the engine adds cases with ids `auth-neg-*` and kind `edge_case`. They do not use the planner's flow budget. On Quick pass, at most 6 are kept.

The cases are: empty submit, invalid email, one wrong-password attempt (`monkeytest+<rand>@example.invalid`), password visibility (a missing toggle is info, not a bug), a forgot-password link, and a sign-up link. Sign-up and reset forms are not submitted. Captcha, phone, and payment fields are not handled.

A login-only site is no longer `inconclusive` only because the model journey was tagged `auth_required`. These checks decide `clean` or `bugs_found`, and `login_required` still rides along so you can see that the rest of the product was behind the wall.

Submitting a real sign-up is a different feature. It needs an inbox you operate. See [Sign-up testing](/guides/signup).
