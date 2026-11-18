# Browser-enforced background boundaries (0.2.0 source)

Unreleased. The store 0.1.1 package has none of these changes. This source adds
`declarativeNetRequest` and HTTP(S) host permissions. These are broad Chrome grants;
rules are installed only for explicitly owned tabs. Review this permission change
before loading source. No personal installation is modified by development tests.

## Mechanism and evidence

Before an owned blank tab navigates, tab-scoped session rules deny unapproved
main/subframe document requests and append a CSP sandbox response header. Scripts,
forms and the original origin remain enabled, preserving profile cookies. Popups,
modals, downloads, pointer lock and presentation are not enabled. Original site CSP
headers are preserved. Additional Permissions Policy denies camera, microphone,
geolocation, fullscreen, screen capture, payment, device APIs, credentials ceremonies,
clipboard access and window management. These rules live in Chrome across worker
termination; they are not periodic checks or page-script shims.

Fetch interception adds another document-origin check, rejects attachment/non-HTML
or plain-text responses before browser handling, and cancels HTTP-auth challenges.
It never supplies credentials, reads bodies or exposes headers to the agent.
Service workers are bypassed for owned targets; offline/service-worker-dependent
applications can therefore behave differently or be unsupported. Interception cannot
undo effects of a server request already sent before the response. CSP sandbox can
change application behavior: confirm returns false, prompt returns null, popup OAuth
fails, downloads fail, and print/beforeunload UI is suppressed. No acceptance is guessed.

A failed prototype matters: `Fetch.continueResponse` and `Fetch.fulfillRequest`
header injection enforced Permissions Policy but **did not apply browser-side sandbox
flags** in Chrome for Testing 159. A server-provided sandbox did. Declarative response
rules then passed the same actual-browser probe with zero dialogs, popups or downloads.
Do not replace declarative sandbox rules with Fetch-only header modification.

## Enforcement matrix

| Surface | Treatment | Boundary |
| --- | --- | --- |
| HTTP(S) redirects, link/form/script/meta-refresh document navigation | Tab-scoped browser rules and Fetch check exact approved origins, including port | New unapproved destination request blocked; allowed origin can already have received a mutation |
| Subframe documents | Same document allowlist; appended frame-src and child debugger preparation | Approved origins only; not a general subresource/network firewall |
| JS alert/confirm/prompt/print/beforeunload | CSP sandbox excludes allow-modals | Suppressed with altered page semantics, not silently accepted |
| window.open / target blank / popup OAuth | CSP sandbox excludes allow-popups | Blocked; no popup adoption or permission expansion |
| Fullscreen, camera, mic, geolocation, credential/device prompts | Document Permissions Policy denies listed features | Tested subset; not every Chromium browser UI prompt is covered |
| File chooser | Page interception, input token invalidation and structured refusal | No upload API; release to human for unsupported work |
| HTTP authentication | Fetch CancelAuth | No credential request/export; explicit human review |
| Downloads | Sandbox excludes allow-downloads; attachment response rejected | Initial server request may occur, bytes cannot be described as never fetched |
| Native selects | Existing in-page picker and conflict guard | Closed shadow roots and other native input pickers remain unsupported |
| Non-HTTP direct tool navigation | Refused | Custom protocols additionally sandbox-restricted; arbitrary browser UI not universally certified |
| Fetch/XHR/images/beacons/WebSockets and shared site workers | Not domain-filtered by document rules | No DLP claim; site content/account effects remain shared |
| Human tabs | No rule installation or agent attachment | Same OS user/extension code remains trusted |

Use selected approved origins for SSO redirect chains; explicit Any website permits
HTTP(S) document origins, not popup/download/device capabilities. New origin approval
is human setup only, with no active sessions. Unsupported authentication flows require
explicit takeover/release and may require a human reload to remove document restrictions.
Takeover alone does not relax browser-enforced policies. No tool can grant permissions.

`node experiments/browser-boundaries.mjs` runs the actual extension and native/MCP
path against adversarial synthetic origins. `AGENTLANE_HEADED=1` uses visible disposable
Chrome. These are not physical-human results. Native browser menus, security
interstitials, color/date pickers, browser bugs, OS sheets and input dispatch/check
races remain outside a universal non-interference guarantee.
