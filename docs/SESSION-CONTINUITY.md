# Session continuity: browser resources must prove survival

Unreleased 0.2.0 source. Browser authentication and resource ownership have different
lifetimes. No persisted URL, title or disk tab ID grants control.

| Event | Witness | Result |
| --- | --- | --- |
| Socket/native-host loss with same interactive MCP process | Live extension capability plus adapter memory key or session file | Exact tab and fresh observation, with explicit handback if human-held |
| New MCP process | Live extension capability plus same private session file, or explicit human reassignment | Exact tab; status and new observation before input |
| Actual worker termination | Trusted `storage.session` record + live DevTools target ID + same prepared window + retained tab-scoped browser policy + environment/settings match | Exact target requires explicit human handback; never auto-resumes |
| Renderer crash | Original capability remains, debugger may fail | Explicit failure; no adoption of a replacement/other tab |
| Extension reload/update/disable | Browser session memory may be cleared | Fail closed; not claimed recovered |
| Graceful Chrome restart with restored tabs | Browser session memory cleared, target identities may change | Logical broker identity retained but resource recovery fails closed |
| Actual Chrome SIGKILL and relaunch | Journal retained; no browser witness | Fail closed; unknown mutations never replayed |
| Browser/OS update or machine restart | No validated browser witness | No automatic restoration; manually review retained/orphan resources |

**Profile stop overrides recovery.** [Stop browser access](platform/STOP.md)
revokes the bridge, records a random local stop marker and requires a new
consent decision. Even an exact target can only be released to the person.
An interrupted operation may finish. Inspect the site before repeating it.

Worker snapshots contain opaque workspace, surface, session and target IDs, internal
tab/window IDs, policy and approved origins, control/access metadata, fixed
intervention metadata and failure state. They cover file-backed owners and
extension-prepared staging tabs. A stop or unfinished release can also
keep a temporary target solely for human cleanup. The same applies if a
one-use connection ends during human control or Chrome cannot confirm
safe closure after an interrupted opening or disconnect. These tabs have
no handback or sharing option. A session
stop flag, release-only state and uncertainty indicators survive worker
termination after a successful checkpoint.
After ordinary worker loss, a staged surface must be
explicitly offered again. Chrome keeps these records in
trusted extension-session memory. No frames, typed
text, page URLs, body data or pending commands are retained. Existing Chrome-local
starting website settings and broker capability hashes retain their existing scopes.

Each successful checkpoint also keeps the highest browser rule ID allocated
or seen in this session, even when the last tab is released. A delayed removal
names IDs and could otherwise remove a newer tab's policy. Recovery starts
above both the saved counter and live IDs. A counter can only reserve numbers.
It cannot identify a tab, remove a rule or authorize handback. Old snapshots
without a counter use live IDs. A malformed counter stops new allocations
while preserving release. This protection depends on a successful checkpoint
and intact session memory. An interrupted write can still leave an orphan
with browser restrictions. Review that tab manually.

Snapshots are serialized, written before the initial navigation and after handoff,
release, close, disconnect and failure events. A missing/mismatched/failed witness
cannot be manufactured by installing new rules on an arbitrary tab. Reconciliation
requires the browser-held target identity and existing browser-held rules. Restored
owners begin in HUMAN_CONTROL with invalid tokens and no queued or in-flight
work restored. For resumable owners, handback is mandatory even if the page appears unchanged, covering
unobservable human interaction while the worker was absent.

Taking control during initial setup can leave a guarded blank tab.
The connected client may still see a failed surface in status. After
worker loss, the popup can offer **Release tab to me** if the original
browser target and its rules still match. It cannot resume or offer
that interrupted tab. Run `node experiments/browser-preparation-takeover.mjs`
to stop the worker after takeover but before any request reaches the
fixture, then verify release removes the guards and preserves the tab.

During startup the worker remembers removals, replacements and moves
until it has checked the saved targets. A reported move disqualifies that
tab even if it returns to the old window. The temporary sets can hold 256
tab IDs and 256 window IDs. Overflow stops restoration. A successful
check discards the sets. A failed worker continues to track losses.

If startup fails after a move, the next worker must still exclude
the target. The failed worker records only affected target identifiers
from its existing witness in Chrome session memory. If it cannot read
the witness, a single flag disqualifies all saved owners. No unrelated
tab IDs enter this record. If a replacement checkpoint fails during
startup or normal use, the worker also excludes older records for
missing, changed or newly restricted owners. Each failure preserves
earlier exclusions until a successful full checkpoint replaces the
witness. This can cost a release handle when the browser cannot save
its restricted state. The tab stays open. If Chrome repeatedly refuses
the recovery write, stop browser access and review the tabs before
restarting. A worker restart cannot enforce an unsaved exclusion.

The initial local settings read has a ten-second deadline. If it fails,
the worker cannot assume consent. Cold restoration then allows at most
two attempts per unavailable metadata read, each with the same default
deadline. It checks up to 64 saved tabs concurrently and publishes no
owners until it has checked the browser targets, rules and movement
events. The deadlines cover individual reads. They do not limit the
whole startup sequence or cancel a storage write.

A live tab with its exact target, matching window ID and existing
guards can still identify the workspace when Chrome cannot report the
window state. Setup keeps the tab held and offers **Check window again**.
Saving settings, handing back the tab and dispatching input still need
fresh window evidence. This recheck never repeats a navigation or input.

For handback, the retained block, allow and header rules must match the
current website policy and apply to that tab alone. A matching live
target with its own header rule but an incomplete policy can still be
released by the person in setup. Its release-only state survives another
worker restart. Unexpected shared rules prevent release from removing
other tabs' restrictions. See the [restart and movement checks](platform/PERSONAL-MATRIX.md).

An extension's own debugger connection can survive worker-global termination. The
new worker first probes that same exact capability using Page.enable; it only attaches
when Chrome confirms this extension has no attachment. It never detaches another
controller to win a conflict. Child-frame attachment recovery remains less tested
than the top-level fixture and needs further lifecycle coverage.

## Permissions during a restart

Choosing **Observe only** fences input and invalidates the current
screenshot before either storage write. A browser-session checkpoint
records any restriction still missing from local storage by opaque
session identity. That restriction survives loss of the original tab
and cannot establish ownership of any tab.

**Allow interaction** requires a saved restriction. While it is pending,
the worker writes the proposed access into the recovery record first.
The local restriction continues to override that proposal. Only after
both writes succeed and the same surface and control epoch still match
does the worker enable input. Peer checkpoints use the same proposal
unless control has changed. A subsequent restriction takes effect
immediately. The two stores have no common transaction. If both fail,
or Chrome clears the session copy before a restriction can be saved
locally, review the browser and its settings before reconnecting.
See the [storage fault trials](platform/PERSONAL-MATRIX.md#what-a-pass-means).

## Reproduce actual lifecycle faults

```sh
node experiments/lifecycle.mjs
```

The test uses the disposable profile's `chrome://serviceworker-internals` Stop
control, verifies an old global marker is gone, wakes the worker through the actual
setup page, requires explicit UI handback, refuses old image tokens and verifies no
recovery navigation. It then exercises Page.crash, closes/relaunches the same profile
with session restoration, verifies server-side recognition of a synthetic cookie,
checks logical recovery failure, SIGKILLs only its own CDP-reported browser PID and
relaunches again. No personal Chrome process is signalled.

The WebUI stop control is test instrumentation, not production automation or a public
MCP tool. Target.closeTarget and ServiceWorker.stopWorker did not produce a new
Playwright worker-object event in preliminary probes; testing that event alone was
incorrect. Actual global loss is the lifecycle oracle. Chrome/extension version
updates and machine restart have not been physically exercised by this harness.

Chrome-restart resource adoption is deliberately not implemented. The strongest
current safe alternative is to retain the logical session, report
SESSION_RECOVERY_FAILED, let a human review orphaned tabs, then explicitly acknowledge
loss with lane_close and create a fresh owned resource. A fresh tab is not recovery.
A human can re-offer a still-managed disconnected tab during the browser session. That path cannot adopt arbitrary restored or orphaned tabs. See [browser collaboration](BROWSER-COLLABORATION.md).

## Measure natural worker retirement

```sh
node experiments/browser-natural-idle.mjs --attached-control
```

Allow about seven minutes. Use the Playwright Chromium executable and a
disposable profile. The fixture registers a native host only inside that
profile. It uses a private browser pipe with no listening port. Set
`AGENTLANE_TEST_EXTENSION` to an absolute path to a freshly extracted
archive to check a candidate bundle. The fixture leaves the extension
files unchanged.

The comparison keeps a debugger attached to the extension worker for
the first 65 seconds, checks the worker's setup instance, detaches and
repeats the wait. Without the flag the test starts detached. It closes
the popup during every wait. There is no status polling, forced worker
stop or action replay during the interval. After each wait a new setup
view reads the instance ID. A changed ID shows replacement between
observations. It cannot establish the exact time of retirement.

Then the test repeats the wait with just the native port, with an owned
MCP tab, after stopping access while holding that tab, and after human
release. It checks for fresh screenshot tokens after idle, one server
visit, preserved draft text and a durable stop with no automatic reconnect.
A missing restart in the detached controls leaves the test inconclusive
and fails the run. The held-tab phase accepts either worker lifetime
and checks that the operator can still release the same surface.

Chrome documents the [extension worker lifetime](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle),
including the effects of native messaging and extension debugger sessions.
Playwright documents that a [worker object can survive suspension](https://playwright.dev/docs/chrome-extensions).
An attached test driver can itself affect the observation. Use the
forced-stop test above to check recovery at a specific operation boundary.
