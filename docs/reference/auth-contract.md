# Auth provider contract

Server, client, and admin import this from `@monkeytestai/monkeytester`. This page is the ABI this package implements. `ACCEPTED_ENGINE_CONTRACT` is a server pin. It is intentionally unset until a later server change sets it to the string below. This package does not read that pin and does not enable hosted sign-in.

## Pin

```ts
import { AUTH_PROVIDER_CONTRACT, createAuthProvider } from '@monkeytestai/monkeytester';

AUTH_PROVIDER_CONTRACT === 'monkeytester.auth.provider.v1';
```

`AUTH_PROVIDER_CONTRACT` is that string, not an object. Compare it with `===`. `AUTH_PROVIDER_ABI` describes the same id. `providerLoopback` is `rejected`: `createAuthProvider` does not allow loopback. Loopback `http` is only the local CLI and `establishFormAuth`.

`createAuthProvider(...).open()` takes no arguments and is consumed on the first call, including a failed attempt. `release()` aborts an in-flight sign-in and drops this object's copies. The original input record is not retained. JavaScript cannot promise those strings are gone from the heap.

`RuntimeAuthProvider` is a different type. `AUTH_PROVIDER_ABI.runtimeSession` is `repeatable-until-close`: its `open(policy)` can be called again until `close()`. `AUTH_PROVIDER_ABI.open` is `once` and describes `createAuthProvider` only. Do not pass either object to `executeAndTriage`. That method takes `auth: { targetOrigin, storageState, expiresAt }`.

Provider input `mode` is `hosted_credentials` or `local_session`. Public `metadata.mode` is `manual`, `form`, or `session`. Those are not the same field. `AUTH_PROVIDER_CONTRACT` is still `monkeytester.auth.provider.v1`.

Hosted DNS is a preflight plus a per-request recheck (`AUTH_PROVIDER_ABI.hostedDns` is `preflight-plus-per-request-recheck`). `AUTH_PROVIDER_ABI.hostedEgress` is `deny-nonpublic-recheck`. Chromium is given host rules for the addresses resolved then, unless an egress proxy is set, because those rules dial the pinned address and skip the proxy. A later lookup that is private or not in that set is denied. That recheck still runs, and it is not by itself a connection-time pin: Playwright's `route.fetch` and `context.request` ignore `HTTPS_PROXY` and resolve the name again. A public hosted target requires an explicit proxy (`egressProxy` on the call, which wins, or `MTAI_EGRESS_PROXY`), unless the caller opts out with `allowHostedAuthWithoutProxy` or `MTAI_ALLOW_HOSTED_AUTH_WITHOUT_PROXY` set to `true` or `1`. `AUTH_PROVIDER_ABI.hostedProxy` stays `explicit-required`. `hostedProxyOptOut` is `explicit`. The opt-in does not remove the DNS recheck, the origin fence, or the worker and WebRTC blocks. The run report then has `hostedEgress: 'unproxied-opt-in'`. The same `proxy` object is passed to `chromium.launch` and to every context the engine opens, including signed-in, replay, and rerun. After the egress pin is known, hosted mode sets bypass to `<-loopback>` only. Playwright 1.59.1 (the lockfile) and 1.64 (the hosted review) both send `127.0.0.1`, `localhost`, and `::1` through the proxy for that token, and send them direct when those names are listed. A local-loopback target that has a proxy lists the names so the owned app stays direct. Private and IPv6 unique-local addresses are not listed. A hosted run with no proxy fails before navigation with `egress_proxy_required` / `auth_egress_proxy_required`. Credentials in the proxy URL are not written to errors or logs. A name that resolves to a private, loopback, link-local, or other reserved address is refused. Loopback is allowed only when the named host is itself loopback, which is the local CLI and `establishFormAuth`. `createAuthProvider` rejects that case. There is no loopback-allowed flag on the ABI. `AUTH_PROVIDER_ABI.hostedProxy` is `explicit-required`.

Form sign-in sets `rejectReason` and `rejectContext` on the public auth metadata. `username_field_not_found`, `password_field_not_found`, `submit_not_found`, and `field_not_interactable` skip the scenario: the run is `could_not_test` with `auth_fields_not_found`, not `auth_rejected`. `error_text_detected` and `still_on_login_page` are `auth_rejected` only after the fields were filled and submitted. `post_login_url_mismatch` and `session_not_detected` are the other submitted-login failures. The context names the selected control's tag, type, name, and id, the final path with no query string, and which of `cookie`, `localStorage`, and `sessionStorage` held a session. It does not include typed values. The username control is chosen inside the password field's form: `type=email`, `autocomplete=username` or `email`, or a name or id containing email, user, or login. A search box (`type=search`, `role=search`, name or id `q`, `s`, `search`, or `query`, or a control in a search form) is never used. The password is typed only into a visible password field on the target or an allowed IdP origin. After submit, sign-in waits for the URL to change or for the network to go idle before judging. A visible password field, or a visible username step with a Next or Continue control, is required before a page counts as a login page. Hidden, `aria-hidden`, zero-size, and offscreen honeypot inputs are ignored. A header login link does not, by itself, make the page a login page. `loginUrl` is optional on `hosted_credentials` and `local_session`. It is a path (`/login`) or an absolute http(s) URL, resolved against `targetOrigin`. Hash-route fragments such as `/#/login` or `#/signin` are kept. Other fragments are removed. The www host, the apex host, and other subdomains of the same registrable domain match. Any other origin, scheme, or credential in the URL is `target_rejected` (`auth_target_rejected`). The detail does not include that URL. When `loginUrl` is set, it is the first page opened. When it is omitted, the first page is `targetOrigin` (the site root when that value has no path). If that page has no visible login fields, sign-in opens one same-origin link with `page.goto` and then identifies fields the same way. The link is an `<a href>` or an element with `role="link"` and a resolvable href. Its text, aria-label, or path matches Log in, Sign in, Login, Signin, or Account. Paths such as `/login`, `/signin`, and `/account/login` are preferred. If no such link works, a visible enabled `<button>` or `[role="button"]` with that same sign-in name may be clicked. The click may navigate a same-origin SPA route or open an in-page login modal. Log out, Sign out, Sign up, Register, Create account, Continue with Google/GitHub/Apple, and checkout or payment buttons are not clicked. An off-origin link is ignored. If no `loginUrl` was given and the landing page still has no login fields, a short same-origin list (`/login`, `/signin`, `/sign-in`, `/auth/login`, `/account/login`) is opened with `page.goto`, stopping at the first 200 page with real visible login fields. A two-step form fills the username, clicks Next or Continue, and types the password only after a visible password field appears. If no password field appears, the result is `auth_fields_not_found`. An auth page that opens on Sign up switches to Sign in when a Sign in control is present. `loginPathSource` is `loginUrl`, `root`, or `followed-link`. `loginPath` and `rejectContext.path` are pathnames with no query string. `AUTH_PROVIDER_ABI.authLoginUrl` is `true`. The configured post-login path matches with or without a trailing slash, and `www` matches the apex host of that same site. Other subdomains of the same registrable domain also match. Multi-tenant public suffixes do not. `localStorage` and `sessionStorage` count as a session, the same way a non-CSRF cookie does. `sessionStorage` is restored into the next signed-in context. The contract string is unchanged.

During sign-in, credential-free third-party scripts, styles, images, fonts, media, and GET/HEAD fetch or XHR may load when the address is public (hosted) or loopback (local). The same allowance applies when an egress proxy is set; the proxy still carries the request. Their origins are listed on the auth result as `thirdPartyOrigins`, with `thirdPartyRequestCount` and `thirdPartyDeniedCount`. A query string is not stored. A top-level navigation to an unrelated site fails the run. During sign-in, HTTPS `fetch` and XHR auth API calls may carry credentials to another public origin. Plain `http` on a non-loopback host is refused. A POST, PUT, or PATCH that is not an allowed auth API call still fails the run, and is `credential_leak` when the URL, a header, or the body contains a typed username, password, OTP, or canary. The www/apex twin and other subdomains of the same registrable domain are the same site, so a sign-in GET or POST there is allowed. Multi-tenant public suffixes stay isolated. Cookie and Authorization headers are not forwarded cross-origin. A subresource to a private, loopback, or link-local address is aborted and counted in hosted mode, and the login continues. An iframe may load, and the password is typed only into a frame on the target or an allowed IdP origin. After sign-in, other origins stay default-deny. There is no separate environment variable for this allowance.

Signed-in page and frame requests stay in scope for the named origin, its www/apex twin, and other same-site subdomains. Every unrelated origin stays default-deny, including GET. A redirect is fetched with no follow, and an off-origin `Location` is aborted before the browser continues. Page routes cannot `continue()` past that fence. Service workers are not registered. Dedicated workers, shared workers, WebRTC, and WebTransport cannot be constructed, and signed-in Chromium is launched with non-proxied UDP disabled. That is what stops a worker WebSocket or a STUN packet from leaving with the session cookie. It is not a claim that every possible browser network API is proxied. Sitemap and other API fetches are checked before they are sent and do not follow an off-origin redirect. While a session is loaded, same-origin link probes are not sent, so a `/logout` or delete link is not fetched with the jar.

`auth.sessionEstablished` is true only when `status` is `authenticated`. That means the session was established. It is not a site-test pass. Hosts that store a separate `passed` flag for "the site had no bugs" should not copy `sessionEstablished` into that flag. `screenshot_count` is how many page screenshots were written. Signed-in capture stays off, so that count is 0. `public_screens` remains the number of crawled pages that are not auth-gated.

A form login, a manual login, a saved session, and `local_session` are `authenticated` only when `postLoginUrl` or `postLoginSelector` is shown on the target. The URL is checked when the session is bound, on `new URL(postLoginUrl, targetOrigin)`, not on every later page. During the run, a password field or a missing post-login selector is `could_not_test`. An empty jar, an expired jar, MFA, and an off-origin session are `could_not_test` as well. The envelope expiry is checked again before each flow.

`runPlan`, `replayTraces`, and `explore` accept a raw `storageState` and do not repeat that proof. They still install the egress fence. Callers that need the proof should use `Monkey`, `bindAuthProvider`, or the CLI. Non-auth calls are unchanged.

Known credential values are scrubbed from prompts, events, errors, and saved runs, including base64 and URL encodings. `privateDataScrubbed` stays false. Scrubbed signed-in page text can still be sent to the model provider configured for the run. That is the user's own provider, not a claim that the page was withheld from it.

## `createAuthProvider`

```ts
const provider = createAuthProvider({
  mode: 'hosted_credentials',
  targetOrigin: 'https://app.example.com',
  loginUrl: '/login', // optional path or absolute URL on that origin
  username,          // in memory, from your envelope
  password,          // in memory, from your envelope
  expiresAt,         // ISO instant, 120s on the server
});
const result = await provider.open();
provider.release();
```

`local_session` passes `storageState` instead of a password. Cookies must be for the exact target host. A parent-domain cookie or another host is `unsafe_origin`.

`open()` runs once. A second call is `auth_required` and does not return the jar. `release()` drops this provider's references. It does not sign the website out. `otp_seed`, `auth_reuse`, `auth_secret_handle`, and `allowSensitive` are refused and not stored.

`toJSON()` is `{ contract, redacted: true, released }`. It has no password and no cookie.

Hosted targets are public `https` only. Loopback, private, link-local, `.local`, and `.internal` are `unsafe_origin`. The local CLI may still use `http://127.0.0.1` when you name that origin. That exception is not part of `createAuthProvider`.

## Result

`result.ok` is true only when `metadata.status` is `authenticated`. The jar is `result.storageState`. Do not write it to a plan, run, queue, database, or report. Pass it to a fresh browser for this process:

```ts
await monkey.executeAndTriage(targetOrigin, {
  auth: {
    targetOrigin: result.authOrigin.targetOrigin,
    storageState: result.storageState,
    expiresAt: result.metadata.expiresAt,
  },
  explore: { maxPages: 6 },
  plan: { maxFlows: 5 },
  run: { screenshotsDir: '.monkeytest/shots' },
});
```

`auth` is bound before explore, plan, and replay. A stored run does not contain the jar. Replay without a new provider returns `could_not_test` / `auth_not_authorized` and does not copy the old session.

| `metadata.status` | Meaning | Run outcome |
| --- | --- | --- |
| `authenticated` | Session is in memory for this process | explore may start |
| `unsafe_origin` | Target or cookie host is not allowed, or a request left that origin | `could_not_test` |
| `mfa_required` | Second factor or SSO. No OTP seed is stored | `could_not_test` |
| `expired` | `expiresAt` or the cookie jar is past | `could_not_test` |
| `auth_required` | No new secret or consent for this attempt | `could_not_test` |
| `credentials_rejected` | The form did not accept the sign-in | `could_not_test` |
| `storage_unsafe` | The password was written into browser storage and discarded | `could_not_test` |

None of those failed statuses are a pass and none of them mean the site has no bugs. A host that stores one code can map every non-`authenticated` status to `auth_required` and `passed: false`.

`metadata.privateDataScrubbed` is always `false`. `metadata.hostedProduct` is always `false`. `metadata.interaction` is `read-mostly`. Sign-up, contact, payment, and deletion consents are unchanged.

## Local fixture

The checked-in proof is `test/auth-login.test.ts`. It starts a loopback page owned by the test, signs in with `establishFormAuth` and `createMemorySecretProvider`, then opens the app with `openFencedContext`. A second origin records whether the password or cookie arrived. The assertions are booleans. The test does not print the password.

`test/auth-contract.test.ts` covers `createAuthProvider` without a browser: the pin string, loopback and private hosts, OTP seeds, `allowSensitive`, one-shot open, expired envelopes, session file mode `600` / directory `700`, and run JSON that drops `password` and `storageState` keys.

## Order

1. This package publishes the string and `createAuthProvider` on a branch. It does not publish to npm.
2. A later server change sets `ACCEPTED_ENGINE_CONTRACT` to `monkeytester.auth.provider.v1` and runs these fixtures from a tarball or a local build.
3. Client and admin read the metadata above. They are not in this pull request.
4. Operator flags stay off until that review. This library does not deploy them.
