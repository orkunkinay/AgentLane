# Isolated browser backend

Start with [the verified browser installer](ENGINE.md). The private
`launchIsolated` production path requires the pinned stable executable.
`launchFixture` may use the locked Playwright browser on synthetic loopback
pages. A missing or damaged stable engine stops production startup.

Application code should use [createIsolatedSession](SDK.md#start-a-session).
Private backend reads require an explicit, nonempty `ctx.readRoles` list.
The SDK passes only permitted roles for that operation. Collection workers
derive the list from the job's requested fields. See [the network tests](NETWORK-TESTS.md)
for the measured boundary of the split worker and gateway.

`src/platform/isolated.js` launches a new sandboxed Chromium process and a nonpersistent context for one task and one exact public HTTPS origin. Production launch requires an internal CONNECT proxy. The operator must provide process memory/CPU limits and deny direct egress through the deployment network. Browser request routing cannot enforce an OS network boundary. No real profile or authentication material is imported.

The backend exports `launchIsolated({origin, proxy, signal})` and an explicitly separate synthetic `launchFixture({origin, signal})` limited to an exact loopback HTTP origin with a port. Each returns `open`, `navigate`, `read`, `capture`, `perform`, `close` and aggregate `stats`. Call context accepts a cancellation signal and synchronous authority fence. The controller must supply a fence for grants, expiry and revocation. A single operation runs at a time. Navigation and frame changes invalidate screenshots. Each action consumes its screenshot token and checks the requested revision. Semantic references belong to the current isolated world and are checked by the packaged semantic helper.

Observations are bounded semantic items and PNG captures. They remain private browser data and must be authorized before external provider transmission. No browser content is written to logs by this backend. The caller owns any retained returned data. Popup pages close, downloads cancel, dialogs dismiss, service workers and WebSockets are blocked. Origin routing rejects unauthorized documents and resources. Compatibility is intentionally limited to top-level semantic controls. File transfer and native UI are unavailable.

Run `node --test test/isolated.test.js` and `node experiments/isolated.mjs`. The synthetic disposable Chrome 159 test passed navigation, semantic observation, screenshot-bound action, consumed-token denial, outcome observation and disallowed navigation. This establishes bounded functional behavior. Container resource enforcement, hostile-tenant isolation, Linux sandbox qualification and physical human interaction need separate deployment evidence.

Hardening adds CDP Fetch request interception for each request and redirect in the primary page, supplementing context routing. HTTP(S) exact origins are required. Production requests accept GET and HEAD only. Context routing blocks popup initial navigation, cross-origin documents and resources, while WebSockets are refused. The controlled fixture attempted a cross-origin iframe, popup, WebSocket, subresource redirect and document redirect. Five requests were denied and the independent forbidden HTTP server received zero requests. This finite test does not prove arbitrary-browser egress isolation. The production network must enforce proxy-only egress for every process and protocol.

Every operation now requires `ctx.check`. Cancellation is checked around awaited commands and before returned data. Screenshots expire after five seconds and are consumed once. Revision and current origin are rechecked after isolated-world creation before dispatch. Browser callbacks suppress cleanup rejections. Cancellation during launch closes the launched process before returning. Browser commands have finite operation timeouts where Playwright exposes them. The caller must still impose an overall task timeout and close the backend after uncertain transport failures.

`allowedPaths` scopes document requests to exact canonical pathnames. When supplied it must contain 1–128 paths. Queries, fragments, percent encodings, backslashes and path normalization are refused. Main and child document requests and their redirects must match. Subresources may use any path on the authorized origin, subject to the production GET/HEAD restriction. Returning observations rechecks the current document URL, so script/history changes outside the grant prevent data return. A script can change same-document history without a network request. Such a change is detected at the next operation boundary. Production worker configuration requires explicit paths. The lower-level factory accepts an omitted list for compatibility with trusted fixtures.

Three unit tests passed. The expanded browser fixture denied a same-origin redirect to `/private` and the independent handler received zero requests. The prior cross-origin redirect, iframe, popup and WebSocket denial checks also passed.

Actions now recapture PNG pixels and compare their SHA-256 with the original screenshot immediately before semantic dispatch. A changed image consumes the frame and refuses input. The five-second lifetime applies across this recheck. `destination`, when present, must satisfy origin and document-path policy and is also passed to the semantic helper. Dialog or download events poison further execution and invalidate frames. A new browser task is required after those unsupported surfaces.

The dynamic fixture changes a heading while preserving the button. The old screenshot then refuses the click. An allowed document redirect returns the expected Fixture heading. Both checks passed alongside existing egress tests. One exploratory fixture ordered navigation immediately after a refused redirect and encountered Chromium's pending error-page navigation. That failed run was corrected by testing the independent dynamic case before redirect failure. The backend continues to fail closed after error documents.

PNG equality does not establish unchanged business state or eliminate the browser interval between observation and dispatch. Page events and script callbacks can still change application state after the recheck. Explicit application verification and trusted authorization remain required. No approval lifetime extension was added.
