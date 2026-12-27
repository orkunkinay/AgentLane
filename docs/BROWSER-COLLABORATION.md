# Browser session collaboration

Unreleased source. The Chrome Web Store 0.1.1 release uses the earlier eight-tool
contract and does not provide these controls.

## Pause one tab or stop this profile

Use **Take control** for a temporary handoff. Only the chosen session pauses.
If a one-use client exits during a handoff or Chrome refuses to close
its tab, choose **Release tab to me** to keep the page and its unsaved
work. That client cannot return. Check any incomplete action on the site.
Use **Stop browser access** in setup to disconnect all AgentLane clients
in this profile. Old owners lose the right to observe, resume and share.
Review incomplete actions before releasing each tab to yourself. Reconnect
only after a fresh decision. [Stop and recovery drill](platform/STOP.md)
covers release retries, worker loss and interrupted navigation.

## Amble Out incident

The reported sequence began at `https://ambleout.com/admin/review`. The human
authorized pressing Sign in and reported that Chrome had filled the credentials.
The agent stopped, closed its tab, redirected the human to a different tab, then
created another tab and again found a login page. The human could reach the
application in a window they associated with AgentLane. The agent never reached
the queue.

| Confirmed from source or controlled Chrome | What remains unknown about the live incident |
| --- | --- |
| Pre-change MCP initialization instructed agents to stop at every login wall. The bundled skill advised reporting login requirements. The extension had no general login-form detector or special rejection of the Sign in button. | The installed versions, exact host instructions and any upstream action-time refusal in that conversation. |
| Popup preparation created a window with an anchor document. A normal `lane_open` created a new guarded tab for its own host-assigned identity. It had no operation to discover or claim a tab prepared by a human. A human could navigate within the window without granting any MCP ownership. | The exact Chrome target and origin of the human's authenticated page. A window name alone is insufficient evidence of profile or target identity. |
| The previous takeover controls let a human pause an owned tab by title and then offered a separate same-profile sign-in tab for supported origins. The exact original tab was never required to be closed, but there was no exact-tab locator or agent-side intervention request. | The site's storage and authentication mechanics, whether the two visits followed identical origins and redirects, and whether the apparent prefill came from Chrome Password Manager. |
| The controlled same-profile test reproduced a successful sign-in in the human tab and a login wall in a new agent tab. It used tab-local `sessionStorage`. A separate run recognized an HttpOnly cookie from the same profile in newly opened Chrome tabs. | Whether Amble Out used tab-local state, expired/partitioned credentials, a guard-incompatible flow, or another mechanism. The controlled result does not identify the site's cause. |

The product failures are established independently of the site's authentication
implementation. AgentLane could neither locate the agent's tab for the human nor
accept a human-authorized existing surface. Its blanket login instruction and
generic fresh-tab recovery amplified that gap. A separate profile is unverified.
The live queue and customer data were outside validation.

Chrome separates `sessionStorage` by origin and top-level browsing context. Same
profile, same origin, shared cookies and same tab are distinct claims. The
pre-change Strict-cookie diagnostic on Chrome for Testing 159.0.8154.6 recognized
the session for initial and direct CDP navigation and a same-origin link. An older
run in [EVIDENCE.md](EVIDENCE.md) recorded a Strict-cookie failure with a different
test configuration. These observations neither prove a general Chrome cookie
failure nor guarantee arbitrary application sessions. [Chrome Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs) · [MDN sessionStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage)

## Identity and authority

| Identity or state | Owner and lifetime |
| --- | --- |
| Browser environment | Random extension-local ID bound to the Chrome installation/profile. Persistent sessions bind to it. A running default MCP adapter binds on first use. It identifies the extension environment, not a website account. |
| Bridge connection | Native broker boot generation and one live socket lease per logical owner. A replacement generation alone says nothing about login. |
| Workspace | Opaque ID for the prepared lane window and guard configuration. The trusted Chrome-session witness can restore the ID while the workspace survives. Window recreation or reconfiguration changes it. |
| Surface | Opaque ID for one exact extension-created tab. Tab/window IDs and the live DevTools target witness stay in the extension. The surface ID survives an offer, adoption, handoff and exact recovery. |
| Share offer | Separate one-use opaque ID, exposed with its surface ID and exact approved origin after a human uses the popup to offer that tab. Opening it again for human use retracts the offer. Adoption consumes it. |
| Browser control | Agent, pending handoff, human or disconnected. Each change fences old work and observation tokens. Closing/moving the tab revokes control; moving it back grants nothing. |
| Application authentication | Site-specific. AgentLane exposes committed in-scope origin, navigation revision and browser refusals. The agent verifies authenticated application evidence after handback. |
| Execution and authority | The conversation or durable job owns task intent. AgentLane holds only browser authority and operation metadata. A user clicking Offer authorizes control of that surface. Task scope and upstream approvals still apply. |

### Decisions

- **Opt-in sharing of exact managed tabs.** Automatically matching URL or title
  would be convenient and could expose unrelated tabs with similar labels.
  Chrome-wide enumeration would extend that access to private windows.
  AgentLane instead creates a guarded tab in the existing lane, lets the human
  work in it, and publishes only its opaque offer and origin on an explicit
  popup action. Opening a separately owned tab remains useful when a shared
  profile cookie is enough. The existing lane staging lock serializes claims.
- **Retain browser state when connectivity changes.** A fresh tab after a
  transport failure discards tab-local state. A disk table of Chrome tab IDs
  could attach to the wrong resource after restart. The stdio MCP process
  uses a private memory-only key for reconnects on a surviving extension
  worker. An optional owner-only capability file continues across MCP
  process restarts and can use the existing exact-target browser witness
  after worker loss. A human can explicitly re-offer a still-managed
  disconnected tab to a new adapter.
- **Preserve guarded human control instead of creating a new session.** An
  input quiescence check and control epoch give a deterministic handoff. A
  navigation trigger for automatic handback would mistake redirects, failed
  authentication and intermediate sites for success. The popup opens the
  exact tab only when the human clicks it. The human returns to their usual
  window, hands back, and the agent verifies the expected site from a new
  observation. The browser-side document/permission rules remain installed.
- **Keep the narrow capability boundary.** CDP Autofill exposes address and
  test card APIs, not a trusted indication that a specific login submit will
  use a Chrome Password Manager credential. CSS `:autofill` can indicate
  browser autocompletion in supported cases but does not attest the
  credential origin, selected account, submit destination or site script
  behavior. A masked field, nonempty field or screenshot is weaker still.
  `requestSubmit()` and coordinate clicks invoke arbitrary site behavior.
  A user who has independently confirmed the intended account and already
  authorized submission can delegate a single guarded click on the verified
  sign-in origin. Other ambiguous prefill cases use the contextual handoff. [CDP Autofill domain](https://chromedevtools.github.io/devtools-protocol/tot/Autofill/) · [MDN :autofill](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/:autofill)

## MCP protocol

The eight tool names and existing `lane_open({url})` entry point remain.
Both the native bridge and extension negotiate the new collaboration
operations. An older pairing reports that it needs an upgrade before dispatching
a new action. The legacy open, screenshot and input path remains available.

| `lane_open` arguments | Behavior |
| --- | --- |
| `{ url }` or `{ action: "open", url }` | Create a guarded tab if the caller has interaction access, owns no tab and has no recovery pending. The legacy reopen path reconciles a surviving suspended owner without navigating. An observation-only caller can adopt an operator-prepared tab. |
| `{ action: "status" }` | Wait briefly for the bridge, then report `workspaceId`, `workspaceState`, `recoveryRequired`, the caller's `surface` or null, and visible `offers`. This can run while the lane is focused, while the tab is held or before recovery. It does not select a tab. |
| `{ action: "adopt", offerId, url }` | Claim the explicitly offered exact tab for the caller. `url` supplies the task's exact HTTP(S) origin; the path is never loaded. The offer must match the last committed origin and have no pending navigation. Workspace focus and ownership guards apply. |
| `{ action: "handoff", reason }` | Fence input and create a bounded intervention on the owning tab. A repeated request while that intervention is active returns the same ID. No free-form page text or credential values are sent to the popup. |
| Optional `returnOnSignIn` on an authentication handoff | Return after the exact application completion document commits and settles and Chrome reports the lane unfocused. Requires the [response contract](AUTONOMY.md#automatic-return-after-sign-in). |
| `{ action: "wait", surfaceId, interventionId, waitSeconds? }` | Wait for the exact Chrome control-return receipt on this MCP connection. A pending result can be awaited again without another request. The default is 20 seconds. |
| `{ action: "release" }` | Disconnect the recoverable session and cancel its outstanding wait with `OPERATION_CANCELLED`. The tab and pending handoff remain. A later explicit wait can reconnect using the same receipt. |
| `{ action: "resume" }` | Reconcile only the caller's surviving capability. After explicit human handback, this is safe to call even if the same adapter already has control. It never allocates or navigates a tab. |

The 1–25 second wait budget includes queueing, bridge negotiation and status
reads. `waiting` means the last confirmed poll saw the same pending request.
A return during the final polling interval can be seen on the next wait.
`RESOURCE_BUSY` means the status could not be confirmed in time. In either
case, keep the original receipt and wait again. Never infer control from
elapsed time. Scheduling and IPC can add overhead to the response.

An expired wait cannot start another poll. An already dispatched status
finishes on the original connection before later commands can use it.
An explicit release can interrupt that read when the lease is recoverable
and no other command is ahead of release. If release stops negotiation
before the lease was established, it reports `released: false`.

The surface reports opaque `id`, `control`, connectivity, access, current
in-scope `origin` or null, `navigationRevision`, browser block/failure evidence,
the latest `intervention` and whether fresh observation is required. Status
also reports the owned tab's `controlEpoch`, which changes on takeover,
handback and access changes even when the surface ID stays the same. A null
`surface` means no tab could be confirmed. With `surfaceLookupUnavailable: true`,
an ownership record still exists but Chrome could not confirm the tab or
window. Keep the receipt. A wait checks again within its polling budget and
returns `RESOURCE_BUSY` if lookup remains unavailable. This requires matching
extension and MCP versions. An older pair can report `ended` on a failed lookup. An offer exposes only `id`, `surfaceId` and `origin`; it exposes no
title, path, query, tab ID or content. Broker metadata supplies the environment
and connection generation. These fields can explain a missing task surface or a
changed bridge without guessing the website account or profile.

For routine sign-in use `prefilled_form`, `credentials_required` or
`authentication`. For account selection, SSO review, passkeys/MFA, and CAPTCHA use
`account_selection`, `sso`, `security_challenge` and `captcha` respectively. For
failures use `sign_in_failed` and preserve the page; the agent never automatically
retries an authentication action. A guarded native dialog uses `native_dialog`.
For other operator action use `manual_review`.

The popup shows the exact task label and reason when attention is needed. **Open
this tab** is the human's explicit Chrome focus action; the agent has no
equivalent command. Finish the requested action, switch to your usual Chrome
window, then click **Hand back to agent**. If the browser bridge disconnected, the
agent sees `recoveryRequired` and reconciles before taking a fresh screenshot.
Handback records **RETURNED**, which means control returned. Authentication and
website effects still require observation. Preserve the tab while waiting and
close it once the task is finished. If the adapter process is gone, **Offer to
another agent** is available after taking human control of the disconnected tab.
This revokes the previous owner's authority before publishing a new offer.

`SESSION_RECOVERY_FAILED` identifies a lost capability. Acknowledge a known loss
with `lane_close`, then inspect status before choosing a fresh open or explicit
offer. `TAB_OFFER_UNAVAILABLE` identifies a used, moved, stale or incompatible offer.
Use status to recover from connection errors; authentication alone never
requires a bridge restart. A renewed session invalidates all old input tokens.

## Recovery, observability and limits

SQLite records operation IDs, owner IDs, operation names and timestamps in the
bounded journal. The browser retains workspace/surface/control state and a
fixed intervention reason. A requested intervention uses the broker operation
ID for correlation. Browser-only dialog interventions have local IDs. Chrome
events update the navigation revision and popup. There is no content telemetry,
credential detection log or idle background polling. An active `lane_open wait` performs bounded status reads. A lost mutating acknowledgement
is **OUTCOME_UNKNOWN**; journal and browser status are diagnostic, and neither
triggers replay. Site confirmation determines whether a mutation took effect.

The default in-memory key cannot be reconstructed by a new MCP process.
Opt-in persistent sessions are required for automatic ownership reconciliation
across that boundary. No Chrome-restart or moved-tab adoption is supported.
Neither transport recovery nor a popup action restarts a blocked conversation.
A live `lane_open wait` call returns on observed handback and lets its running
agent continue. A client that has ended its turn needs a way to schedule it again. The separately configured durable job
runner and operator registry have their own checkpoints and wake conditions.
[Session continuity](SESSION-CONTINUITY.md) · [Background runtime](BACKGROUND-RUNTIME.md)

Selected websites blocks unapproved document destinations, including redirects.
In Any website mode, permitted HTTP(S) navigation says nothing about whether an
authentication origin is expected for the task. Verify the expected origin and
use human review for ambiguity. Browser-held guards can prevent passkey,
provider-popup, native dialog or other privileged flows even during human
control. The existing explicit same-profile sign-in button opens the displayed
approved origin in the usual window for these flows, where appropriate. That path
can help cookie-based sites and cannot import a tab-local login. Sites that
require guarded-incompatible tab-local flows may still require human completion.
The implementation does not change upstream agent policies or browser security.

## Reproduce

```sh
npm test
node experiments/setup.mjs
node experiments/session-collaboration.mjs
node experiments/recovery.mjs
node experiments/lifecycle.mjs
AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser
```

For the pre-change comparison, export commit `a63733e` into a temporary directory,
make the checkout dependencies available there, and set `AGENTLANE_BASELINE_ROOT`
to that directory for the session collaboration experiment. The test runs the
baseline extension, native host and stdio adapter in their own disposable profile.
It emits aggregate fixture results to `artifacts/reliability/session-collaboration.json`.
No test uses saved production credentials or the live Amble Out queue.

## Validation results

The paired synthetic trial used Chrome for Testing 159.0.8154.6 and real
stdio, socket, native messaging and extension code. The baseline ran commit
`a63733e`. Timing starts when the scripted task is issued, after test setup.
The offered-tab trial starts after the human prepares and offers their tab.
There was one paired run for the numbers below. The harness drives the human
steps immediately, so these are fixture elapsed times and action counts.

| Measure | Previous flow, fresh task | Updated flow, fresh task | Updated flow, authenticated tab already offered |
| --- | ---: | ---: | ---: |
| Useful review work | 0 effects | 1 effect | 1 effect |
| Time to useful work | Did not start; login wall reconfirmed at 246 ms | 446 ms | 454 ms |
| New agent tabs | 2 | 1 | 0 after delegation |
| Extra human navigation | 1 | 0 | 0 after delegation |
| Human sign-in submits | 1, in the separate tab | 1, in the exact task tab | 0 after delegation |
| Unnecessary interventions | 1 misdirected sign-in | 0 | 0 after delegation |
| Genuine exact-tab handoffs | 0 | 1 | 0 after delegation |
| Reconnects required in normal flow | 0 attempted | 0 | 0 |
| Duplicate review effects | 0 | 0 | 0 |

The live incident's message count, duration and number of unnecessary re-logins
are unavailable. These trials count scripted intervention cycles; they do not
measure actual chat turns or the time a person spends recognizing and completing a
prompt. The offered-tab timing includes starting the MCP adapter and testing a
competing claim. It excludes the human's prior offer setup.

| Scenario | Result and scope |
| --- | --- |
| Already-authenticated Chrome | New owned tab recognized the profile's synthetic HttpOnly cookie. The separate Strict-cookie origin probe recognized it on all three current baseline navigation paths. |
| Human opens before agent, discovery, adoption, tab-specific auth, concurrent claims | Unoffered tab was invisible. Exactly one of two adapters claimed the offered tab, preserving its Chrome target, document and tab-local state. A different origin and a forged offer were rejected. |
| Prefilled page and unsuccessful login | A page-filled masked synthetic form required human submission. Two requests returned the same active intervention. The first human attempt failed, and a deliberate second human attempt succeeded. The agent issued zero submits. Actual saved Chrome password autofill was not exercised. |
| Native and MCP loss during handoff | Native host terminated while the tab was held. The original stdio client then closed. The human completed sign-in and handed back before a new file-backed client connected. The new client recovered the same surface and rejected the old token. The setup harness separately verified same-process/default exact-tab recovery. |
| Native loss after mutation | Recovery fixtures committed five distinct synthetic mutations once each. Four dropped the acknowledgement after commit; one faulted before server commit. All five recovered the tab and suppressed replay. |
| Human takeover, handback and reassignment | Exact-tab handoff, stale-token refusal and secure reassignment passed. Reassignment produced a new offer ID and forced the retired file-backed owner to acknowledge loss. |
| Tab close, move and unrelated private tab | Close revoked access. Moving an owned tab revoked access and preserved the tab. A same-origin private tab was never offered, could not be selected through MCP, and stayed unchanged. |
| Unexpected redirect | Chrome reported a blocked document. The destination server recorded zero requests, and status surfaced the browser block. |
| MFA, CAPTCHA and passkeys | A synthetic human challenge passed through takeover and handback. A separate real WebAuthn fixture verified a signed assertion in the operator-controlled ordinary tab. Guarded browser tests showed WebAuthn denied there as designed. No real CAPTCHA provider or physical authenticator was used. |
| Lifecycle and focus | Worker termination, renderer crash, graceful Chrome restart and browser SIGKILL passed their separate fixtures. The popup locator selected the exact tab in real Chrome and the agent focus guard refused observation while focused. Headless Chrome could report both windows focused after a synthetic switch, so the locator and return tests ran separately without changing focus checks. |

The one-client headed observer also completed both synthetic workloads. It saw
20 pointer changes in the idle phase, so that phase was contaminated or needs
interference review. The renderer-active phase recorded zero pointer,
foreground/window, clipboard or Space transitions. No physical human
acceptance or live account validation was attested.
