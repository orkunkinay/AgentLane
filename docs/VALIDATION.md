# Reproducible validation and acceptance

Automated tests are deliberately divided by their observable boundary. `npm test`
uses fake browser APIs for policy tests plus real child processes, MCP SDK stdio and
native-framed IPC. `npm run test:browser` uses real `chrome.debugger` in a disposable
Chrome for Testing profile; its human-side fixture is controlled by Playwright. Set
`AGENTLANE_MCP=1` to include MCP, socket and native host all the way to Chrome.
No tests open the personal Chrome profile or inspect real authentication secrets.

## Optional public read

Run `node experiments/public-read.mjs --live` to read the public AgentLane
homepage and RFC 2606 in a new sandboxed Chrome for Testing profile. This
uses the network. The fixture allows GET and HEAD on the two selected
origins through Playwright request routing. It sets up the extension and
native host only in the temporary profile. Two independent MCP clients
observe their documents, one releases and resumes its tab while the other
scrolls. The test checks HTTP responses, document markers, scroll position
and selected tabs independently. No page contents or screenshots are saved.
External site changes or connectivity can fail this opt-in test. It makes
no assertion about personal login, physical input or network confinement.

## Headless checks

Use a clean disposable checkout, Node 22.13 or later and the locked browser.
Leave headed and observer environment variables unset. On macOS, keep the
checkout and runtime outside protected folders as described in the
[native startup results](platform/MINIMUM-NODE.md).

```sh
npm ci --ignore-scripts
npm run build:native # macOS with Xcode Command Line Tools
npm test
npm run typecheck
npm run format:check
npm run check:platform
npm run check:site
npx playwright install chromium
AGENTLANE_NAVIGATION_PROBE=1 AGENTLANE_MCP=1 npm run test:browser
npm run package:extension
npm run test:personal -- --list
npm run test:personal -- --run all
```

The [personal Chrome matrix](platform/PERSONAL-MATRIX.md) checks the ZIP,
stages a private instrumented copy and records every scenario. For the SDK
and isolated workers, provision the [pinned browser](platform/ENGINE.md) and run

```sh
node scripts/prepare-isolated.mjs
node scripts/prepare-isolated.mjs --check
npm run test:platform
node experiments/recurring-events.mjs
```

For an [integrated qualification run](platform/QUALIFICATION.md), use
`node experiments/qualification.mjs --list` to review the 31 cases and
`node experiments/qualification.mjs --run` from a clean checkout or unpacked
release. This requires the prepared engine and extension ZIP above. It includes
the [action scope](platform/ACTION-SCOPE.md) and [independent receipt](platform/REVIEW-RECEIPTS.md)
fixtures. It complements the separate 52-case personal matrix.

These automated checks cannot establish physical keyboard, pointer or Space
isolation.

### Identifying the tested extension

Run `AGENTLANE_COUNTS=1,2 node experiments/reliability.mjs` for a short
synthetic concurrency check. To exercise a packaged build set
`AGENTLANE_TEST_EXTENSION` to a trusted extracted extension directory.
The test instruments a private copy. Supply regular files and directories
only. Keep the ZIP's SHA-256 separately for release identification.

The report's `sourceHashes` describe the checkout. Compare
`testedExtension.memberHashes` with the extracted package for the actual
pre-instrumentation inputs. `additionalFiles` counts files outside the
packaging allowlist. `treeSha256` covers all files, including those extras.
It hashes the UTF-8 JSON encoding of `[relativePath, sha256]` pairs sorted
by slash-separated path using JavaScript string order, with no whitespace
or final newline. `instrumentedWorkerSha256` identifies the worker after the
test hooks were appended. A null digest means the file was unavailable.

### Separating startup from browser work

The concurrency fixture starts MCP clients serially by default. Set
`AGENTLANE_CLIENT_START=parallel` for a separate synthetic trial. Both
start modes wait for all client handshakes before opening tabs concurrently.
`AGENTLANE_CLIENT_STAGGER_MS` still applies only to the workload after setup.

Each scenario's `setupStages` reports wall time for the whole client batch
(`connectAllMs`), the initial process sample (`sampleMs`) and the open
requests (`openAllMs`). `setupMs` also includes observer preparation and
the human fixture reset. `clientTimings` retains each client's connection
and open times and its ordered observations. Observation time includes
pacing. The attempt count comes from the final screenshot reply. Overlapping
times cannot be summed to recover batch duration. An unfinished stage has
no completion time.

The same browser and broker serve consecutive cohorts. Run a single
count with `AGENTLANE_ACTIVITIES=renderer-active` to measure it first,
or reverse the default order with `AGENTLANE_ACTIVITIES=renderer-active,idle`.
For an order control, repeat the same activity twice with `idle,idle`.
Compare the same positions across trials. A preceding cohort can spend
shared rate capacity that takes time to refill.

For a controlled comparison on the same broker, set
`AGENTLANE_SCENARIO_GAP_MS=4500`. This adds a pause between synthetic
scenarios only. The default is zero and the maximum is 10000 ms.
The report records the request in `scenarioGapMs` and each actual wait
in `gapBeforeMs`, outside setup and workload timings. Include the waits
when computing total elapsed time. The pause lets the broker refill
normally. It does not reset limits or guarantee a full budget.

The server checks the submitted value together with the fixture document's
own path. A save on another writer's document or a late repeat from an
earlier round cannot satisfy the current assignment. The report includes
counts of missing, duplicate and unexpected receipts after server shutdown.

## Headed macOS acceptance

Run this separately on a dedicated desktop with a participating human.
The observer measures activity outside the test window too. Avoid other
work during acceptance and keep desktop recordings private.

```sh
mkdir -p artifacts
swiftc experiments/observe-macos.swift -o artifacts/observe-macos
AGENTLANE_MCP=1 AGENTLANE_HEADED=1 AGENTLANE_OBSERVER=artifacts/observe-macos npm run test:browser
```

The read-only macOS observer samples foreground PID, frontmost normal-window ID
and pointer at 10 ms, and subscribes to public Space-change notifications. It records
no window titles, keystrokes or screenshots. It can miss changes shorter than its
sampling interval; an idle observer is not evidence about simultaneous physical
input. Browser launch/setup and teardown are outside its measured interval.

`AGENTLANE_NAVIGATION_PROBE=1 AGENTLANE_MCP=1 npm run test:browser` injects real iframe and
history navigations just after capture in the disposable test build. It asserts
that capture retries before issuing an input token and that the resulting token
accepts input. This is a controlled timing regression, not a claim about Google’s
exact navigation behavior.

`AGENTLANE_NATIVE=1` includes native transport without MCP. `AGENTLANE_VERBOSE=1` prints
operation names only. `AGENTLANE_KEY_PROBE=1 AGENTLANE_HEADED=1` is a separate controlled
experiment that intentionally bypasses the production key allowlist and focuses the
human fixture between probes. It reproduced unsafe Tab traversal. Do not combine
that probe with a zero-focus-change acceptance run.

The browser harness reports exact browser mode/version, server-side synthetic
session recognition, trusted events, concurrent renderer rounds, human-field and
selected-tab preservation and monitor observations. Screenshots/reports go to ignored
`artifacts/`. Fixed fixture coordinates exercise the transport. An agent's independent
visual interpretation must be demonstrated separately using the demo procedure.

## Seven human acceptance tests

Prepare the normal-profile extension, localhost demo and MCP exactly as in README.
Record Chrome/macOS/client/extension versions, start/end times, operation counts,
successful workflow outputs and every unexpected event. Never record credential values.
Use a test account/site before a private production workflow.

| Test | Human activity | Agent activity | Pass criterion | Current outcome |
|---|---|---|---|---|
| 1 Keyboard | Type a unique paragraph continuously in human window | Repeated visual clicks and text entry in lane | Paragraph exact, no typing redirected/focus transfer | User reported active Chrome use/no interference in full two-minute run; exact physical keystroke audit pending |
| 2 Mouse | Click and scroll another Chrome window | Click/scroll/navigate repeatedly | Pointer and human interactions unaffected | Same positive human observation; idle headed observer separately measured no pointer changes |
| 3 Windows/Spaces | Change tabs, apps and Spaces repeatedly | Multi-page visual task | No unsolicited activation, tab or Space changes; pixels stay live | Broad human no-interference report; individual Space transitions not certified |
| 4 Existing auth | Leave a safe already-authenticated site open | Open same site in lane, inspect safe account indicator only | Existing session recognized without new login or secret export | One safe signed-in Google page verified; synthetic HttpOnly session also passes |
| 5 Complex visual UI | Continue normal work | Demo input, dynamic actions menu, save, footer scroll, second-page link | Correct result using screenshots/coordinates; no interference | Model-guided normal Chrome local demo passes; physical concurrency pending |
| 6 Durability | Work normally for 30 minutes | Repeat workflows, open/close sessions, detach debugger and reconnect | No interference; failures reported, recovery follows docs | 300 fixture rounds, 11 tab recreations and 120.7 s normal-profile load pass; longer soak pending |
| 7 Ownership/security | Move agent tab into a human window; try invalid operations | Request unsupported methods, stale frames, foreign IDs | No command reaches foreign tab; moved tab preserved; no secret/log leak | Policy/IPC tests pass; race/adversarial browser cases pending |

Repeat tests 1–3 with the lane covered by another app and with Chrome on another
Space. A blank/stale compositor image is a failure even if DOM state updated. Repeat
navigation with unsaved beforeunload text, alert/confirm, native select, file chooser,
permission request and popup attempts in a disposable profile; classify any activation
as failure. Do not grant permissions or accept security interstitials to force a pass.

## Recovery tests

Close the lane manually, close only an agent tab, move an agent tab, open DevTools on
it, kill the MCP child, reload the extension and simulate a stalled CDP response.
Expect explicit errors or cancellation. Moved human tabs must survive; worker restart
must not adopt arbitrary tabs. Socket cleanup must not unlink another running host's
socket. Timeouts may require a manual extension reload; seamless recovery is not claimed.

Acceptance is conjunctive. Passing a synthetic cookie test does not certify all
sites, passing PID monitoring does not certify same-app windows, and passing headless
automation does not certify human concurrency. Keep failures in the evidence log.

## Setup interface

`node experiments/setup.mjs` runs the real setup page in a disposable Chrome profile.
It checks invalid input, missing native host, handshake-based readiness, retry without
a duplicate window, saving/reopening settings, active-session edit refusal, paused
status after a simulated focus change and recovery after closing the lane. The
connected popup is checked to fit within a 600 px height. It does not certify real
macOS focus transitions: headless Chrome can report both windows focused after
synthetic window-focus operations. The test preserves the production focus guard.

## Guarded source follow-up

For current 0.2.0 browser-held document/modal rules use
[BROWSER-BOUNDARIES.md](BROWSER-BOUNDARIES.md). Worker termination now has a
browser-session/live-target witness and mandatory human handback; Chrome restart
still fails closed, as tested in [SESSION-CONTINUITY.md](SESSION-CONTINUITY.md).
Run `node experiments/browser-boundaries.mjs` and `node experiments/lifecycle.mjs`.
Use the finite count-only observer and distinct manual mode in
[PHYSICAL-ACCEPTANCE.md](PHYSICAL-ACCEPTANCE.md). A contaminated observation must stay
NEEDS_REVIEW rather than being called a clean physical-isolation result.


## Native staged editor qualification

On macOS with Xcode Command Line Tools, build the source-checkout helpers and run
these focused checks from the repository root.

```sh
node scripts/build-native.mjs
node --test test/native-editor.test.js test/appkit-editor.test.js test/workspace-helper.test.js
node --test --test-name-pattern='AppKit MCP' test/workspace.test.js
```

The build updates only checkout artifacts and their hash receipt. It does not update
an installed copy or request OS observation permissions. The native functional tests
skip when the helper is unavailable. Record a skip explicitly. The current helper
uses CoreText and CoreGraphics without application or view initialization. Historical
AppKit class and test names remain compatible.

The tests cover literal UTF-16 insertion, image bounds, hit coordinates, scrolling,
invalid inputs, finite repeated calls, sanitized helper failures and workspace
human-control fences. These are synthetic staged documents. They do not capture
desktop content, prove physical input isolation or certify exhaustive typography.
Retain any timeout trial and its diagnostic category. Never repeat a failed edit to
obtain a passing result. After rebuilding, request a fresh editor frame because font,
wrapping and hit geometry may change. See [native editor evidence](platform/APPKIT.md)
for the retained old-renderer failures and bounded candidate measurements.

Use `node experiments/staged-editor-viewport.mjs` to measure the last
viewport of three 64 KiB documents. It records each render, selection
and hit request, including timeouts. To compare exact output with a
previous trusted local build, preserve its helper outside the build
directory before rebuilding, then run

```sh
nice -n 10 node experiments/staged-editor-comparison.mjs /absolute/path/to/prior-staged-editor
node experiments/staged-editor-comparison.mjs /absolute/path/to/prior-staged-editor --words
```

Each of 20 synthetic documents gets five requests. The experiment
alternates binary order, compares PNG digests and every other reply
field, and reports nearest-rank times for matched pairs. Differences
and failures are counted separately and make the command fail. The
private report includes both binary hashes and individual timings.
The second command uses 13 more documents with long alphanumeric
identifiers, wrap boundaries, punctuation, spaces and a script change.
It includes a 65,536-byte word, which can time out on an older helper.
Check the failed side and request in the report. A timeout leaves that
pair unverified even if the other helper returned successfully.
