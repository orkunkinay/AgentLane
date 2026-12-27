# Personal Chrome regression matrix

Use [the headless checks](../VALIDATION.md#headless-checks) from a clean checkout
or a verified extracted source release. Build the extension in that same tree.
Use a trusted Node installation, Python 3 for the bounded ZIP reader, local
Playwright Chromium and Tesseract with English data for the pixel review cases.
The runner uses the current npm installation and never installs a browser or a
native messaging host into the user's profile.

```sh
node experiments/personal-matrix.mjs --list
npm run test:personal -- --run all
```

The first command prints the fixed case list as JSON. Omitting arguments also
lists cases. Pass one of these group names in place of `all` for targeted checks.

| Group | Cases | Acceptance evidence |
| --- | ---: | --- |
| `authority` | 51 | Account changes, stop during operation and startup, one-use client exit, stale settings and handback, interrupted permission changes, takeover during opening, changed or moved tabs before ownership, draft preservation during preparation and cleanup, unconfirmed close and debugger release, window lookup failures, worker recovery with partial policy and failed checkpoints, navigation before input, witnessed clicks, pause and interruption, child tabs, late reads |
| `capacity` | 26 | Concurrent opens, disconnect during creation, peer progress through missing browser replies, admission under socket pressure, independent resume budgets, cancellation, journal limits, capture bounds, shared tabs |
| `collaboration` | 7 | Synthetic record review, overlapping companion interventions, recovery across runtime loss and shutdown fencing |

## What a pass means

The runner requires a clean matching build receipt, checks the ZIP and every
allowlisted member against the source and stages a private copy. Each scenario
gets a fresh home, bounded timeout and a child environment that omits personal
state, headed flags, installed extension overrides and observer settings. Tests
run serially. The shared rig adds test-only worker accessors. Journal capacity
and cancellation scenarios instrument private broker copies. Cancellation waits
for two measured queue insertions in order, then checks the exact client abort
and the following owner's admission. Only queue lengths enter a temporary
marker. The broker deadlines are unchanged. For unchanged packaged behavior use
the standalone setup and browser checks alongside this suite.

Three one-use client exit cases exercise the public Chrome SDK. Two
withdraw the grant while the human has focused a disposable window or
selected the tab in an unfocused window. A third closes the session
during handoff confirmation. The selection and handoff cases also restart
the worker. All require the same human-held surface, no handback option,
a rejected resume request and an intact draft after release. These are
headless focus-state tests. Physical keyboard and pointer isolation
requires a separate [headed validation](../VALIDATION.md).

`node experiments/browser-open-takeover.mjs --focus` moves focus in a
disposable headless profile before the first document replies. The
operator has not clicked **Take control**. The late reply must leave
the guarded tab available for release with an unknown outcome and
specific release guidance. After release the same document must remain
open, with no guards, no ownership and exactly one request.

The [account change test](REVIEW-RECEIPTS.md#account-changes-in-another-tab)
includes two deliberate wrong-account effects in a synthetic service.
Passing requires detecting the false success in the marker-only case,
the unverified receipt in the second and zero wrong-account effects
when the server checks the intended account at the write.

To localize a shared-session refusal, run
`AGENTLANE_TRACE_ADMISSION=1 AGENTLANE_RESOURCE_MODE=conserve node experiments/shared-platform.mjs`.
The six groups share a broker and exercise both MCP and scoped SDK
clients at concurrency 1, 2 and 5. The report separates opening, reading,
handback, execution and recovery. The optional trace records admission
decisions with local owner numbers. It omits page content and protocol
identifiers. A rate wait in the trace may end in a successful dispatch.
Check the per-group failures and application receipts separately.

`node experiments/browser-access-storage.mjs` stalls a permission write
from the actual popup, attempts a synthetic save, rejects the write,
checks input again and terminates the worker. Add `--restrict` to change
the direction from granting interaction to restricting it. Add
`--interrupt` to terminate the worker while the write is pending. All
four cases check the two storage records, exact surface, human handback,
unrelated draft, selected tab and an independent server receipt. Only a
separate successful grant may produce the one authenticated save.

`node experiments/browser-stop-restart.mjs` refuses two debugger target
reads during startup and the local stop write. The emergency control must
remain visible. The next worker must hold the original tab for release,
with no handback and no access. The fixture retries the stop, releases
that tab and confirms a new consent decision before reconnecting.

Run `node experiments/browser-window-lookup.mjs --input` and
`node experiments/browser-window-lookup.mjs --setup` for a single failed
window check during input or popup startup. Each case uses two stdio
clients, an active tab and a tab paused for manual review. A controlled
rejection in the disposable worker must preserve the exact tab mapping,
workspace and pending review. The fixture checks both drafts, a fresh
handback receipt and a single intended save. This measures behavior under
an injected error. It cannot estimate how often Chrome returns one.

Run `node experiments/browser-tab-deadline.mjs` with one of `--lookup`,
`--create`, `--attach`, `--update` or `--rules`. Each case withholds one real
browser reply while an independent MCP connection opens a second tab.
The existing draft must survive a missed lookup. A late creation must
remain unclaimed. An interrupted attach, update or rule lookup on an unchanged
blank tab must clean it up once without visiting the intended site.
The independent client must visit its own site exactly once.

Run `node experiments/browser-rule-reply.mjs` with one of `--install`,
`--pending-install`, `--release` or `--pending-release`. The first and third
hold the Chrome response after a real change. The pending variants
hold the request before Chrome applies it. All four require progress by
a second MCP client, disjoint rule IDs and a guarded peer after the
delayed response. A pending installation must leave the intended site
unvisited. A premature human release attempt must send no second change.
Once the original request completes, explicit release must preserve the
tab and any draft.

`node experiments/browser-creation-return.mjs --select --rules` selects
the newly claimed tab and switches back while Chrome's rule list is
pending. Replace `--select` with `--active` to keep it selected or
`--draft` to load and edit another page. None of these cases may install
rules or attach a debugger. Run `--select --guarded` to interrupt the
opening just after Chrome has installed the rules. The debugger must
still stay detached. All four cases require no visit to the requested
URL, explicit release, an intact tab and a successful new opening.

`node experiments/browser-tab-move.mjs` moves actual tabs between two
disposable windows. It covers a click, a status check, three moves during
startup and single failures of rule removal and debugger detachment.
One move happens before the rule list reaches the installer. Count every
rule added after that move, including any removed during cleanup.
Every moved tab must survive with no owner or tab rules. The neighboring
tab must keep its own rules and produce the only save. A returned tab
stays unowned. A page request checks whether interception has stopped.

`node experiments/browser-restart-move.mjs` terminates the disposable
worker, then holds the next worker's session read while Chrome moves two
tabs. One returns before recovery. A third tab has lost its block rule.
The popup must withhold handback for all three. Release the third through
the popup and check that all three pages can still read the local site.
An intact peer requires handback, resumes the original surface and sends
the only save. The fixture checks worker-global loss, initial visits,
the saved owners, tab selection and a synthetic human draft.

Repeat with `--lookup-failure` to reject each of three Chrome reads once
during recovery. The window lookup also stays unavailable through the
first popup status. Setup must offer a recheck and emergency stop, hide
the prepare button and retain the peer. Only after a successful recheck
and explicit handback can that peer make its single save.

Use `--interrupted-recovery` for two consecutive worker terminations.
The first restoration sees real detach events and two failed requests
for Chrome's debugger targets. It must expose zero owners. The next
worker can read the targets. It must still exclude the moved tabs,
retain a release handle for the partially protected tab and offer only
the intact peer for handback.

Use `--checkpoint-failure` to interrupt the replacement save after Chrome
returns the target list. Also refuse guard removal during that recovery.
The next worker must exclude the moved tabs and the tab whose narrower
access could not be saved. Only the intact peer can return to its owner.
The other three pages must remain open and usable after cleanup.

`node experiments/browser-open-order.mjs` holds the response headers of
one initial navigation. An existing neighbor must capture its own tab
and another client must open, observe, save and close before the four
second hold expires. The two clients alternate roles over three rounds.
Every round checks the independent server effect, synthetic login, tab
ownership, selected human tab and draft. The hold is a test condition.
The reported timings include the wait in builds that stall other clients.

`node experiments/browser-open-takeover.mjs` leaves setup open before
the client opens the first tab. Hold the response headers until setup
confirms human control and releases the tab. The popup must update
without a manual refresh, warn about the pending operation and withhold
handback. The client must report an unknown outcome and no safe retry.
The exact tab must finish loading with one request and no residual
ownership records or rules. Repeat with `--stop` for emergency stop
or `--restart` for worker termination after takeover of a tab opened
by a client without a saved session key.

A scenario exits successfully only after its assertions. A failed assertion is
recorded and the remaining scenarios run. Timeout or operator cancellation stops
the run. The [scenario supervisor](QUALIFICATION.md#reports-cancellation-and-evidence)
keeps its private process group alive through the three-second termination
grace period. Separately detached groups are outside that boundary. There is
no automatic replay. The CLI prints the private directory under
`artifacts/personal-*`. Its `report.json` records case arguments, exit status,
duration and build identity. Failure logs keep at most the last 64 KiB per failed
scenario. Review them locally and delete the exact run directory after diagnosis.
A forced runner exit may leave private fixture files. Use a dedicated test account
and discard its disposable workspace after confirming its processes have exited.

Fixtures use loopback sites and synthetic data. Chromium itself does not run in
a network-denied container in these tests. Synthetic tabs cannot establish
physical keyboard, mouse, clipboard, window focus or Space isolation.
See [virtual desktop measurements](VIRTUAL-DESKTOP.md) and
[physical acceptance](../VALIDATION.md#headed-macos-acceptance).

## Recorded runs

On 20 December 2026, macOS arm64, Node 24.18.0 and Playwright 1.65.1 ran all
40 cases six times. [The complete reports](results/personal-matrix.json) retain
failed cases, flags, revisions and extension hashes.

| Source | Passed | Sum of case durations | Findings |
| --- | ---: | ---: | --- |
| `7179578` | 38/40 | 484.532 s | Fixed transient burst did not exhaust the allowance. A peer's first capture was refused during navigation. |
| `7f4e471` | 40/40 | 647.803 s | All three pressure modes observed owner refusal. The restart and handoff scenario completed. |
| `c2e4289` | 39/40 | 769.628 s | Cancellation before admission received a reply instead of the expected rejection. |
| `0545c24` | 40/40 | 560.997 s | Both cancellation phases passed with observed queue insertion. |
| `1c22a88` | 39/40 | 264.484 s | The prepared-tab offer did not appear before the fixture deadline. |
| `a0cce14` | 40/40 | 239.018 s | All authority, capacity and collaboration cases passed after the offer readiness change. |

The [held-document check](TAKEOVER-SCOPE.md#offering-a-prepared-tab) reproduced
early enablement of the offer control. It passed with an unchanged receiver
restriction after the fix. The original timeout has no document-state trace.
The six durations span different host loads, builds and fixture revisions.
They are not a throughput comparison.

The first run did not record per-click timing for the failed burst. The original
27 attempts could all be admitted if refill added three units over half a second.
The revised fixture requires measured owner refusal within 96 stale-frame clicks
and six seconds. It still fails if pressure cannot be demonstrated. The capture
change releases compositor capacity while waiting briefly for the first document.
See [the algorithm](../ARCHITECTURE.md) and [race tests](../../test/lane.test.js).
The second run took longer. Host load varied and the workloads changed, so the
timings do not isolate the cost of either change.

The third run did not record when or why the reply arrived. A fixed delay
could leave the first request racing the duplicate, or the request could
already have ended. Neither explanation is confirmed. Two direct repeats
of the previous scenario at `5d4e499` passed. The revised harness waits for
the queue witness and requires the original cancellation reason. It preserves
the independent next owner, rejects two immediate retries for capacity,
then verifies the interrupted owner's explicit retry recovers the exact
surface. In the after-admission case a late status reply must leave the
interrupted operation failed. [Six alternating trials](results/recovery-cancellation.json)
passed. The first observed queue insertion took 5–42 ms. These timings
include the test-only marker write. The runtime and its deadlines did not
change for this correction.
