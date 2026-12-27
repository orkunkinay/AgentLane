# Evidence log

Naming note (2026-11-17): the product is now AgentLane. Earlier entries below retain
the names and commands actually used at the time, including Still and `STILL_*`.
See [migration notes](MIGRATION.md) for the current identifiers and installation state.

## 2026-11-16: initial inspection

Environment: macOS, Node 24.18.0, Python 3.13, Google Chrome 157.0.8103.51.
Repository initially empty. No existing application code or AGENTS.md found.

- `cua.getState()` exposes native application actions and optional browser providers.
  Native Chrome is running. Browser inventory fails with “browser access host is unavailable”.
  No supported backend replacement hook appears in the exposed interface.
- Chrome DevTools MCP `list_pages` fails because its separate cached profile is already running.
  Did not terminate it or touch the human profile.
- Verified all five requested Codex issue URLs. They report different failure modes;
  they are reports, not independent experimental evidence.
- Discovered existing Apache-2.0 Agent-Lanes project and upstream Playwright issue
  42973. Will inspect source before deciding what to implement. No novelty claim.

## Decisive experiments planned

1. Targeted CDP clicks, text and screenshot in a background target; assert a second
   target retains input and content. Use a disposable profile only.
2. Repeat through the real extension debugger API, including navigation and dialogs.
3. Seed an HttpOnly test session in a human target; verify server-side recognition
   from an agent target without reading or copying cookie values.
4. Observe native frontmost PID and pointer during headed runs; human tests must
   additionally cover real keyboard, mouse, applications and Spaces.
5. Reject human target IDs, arbitrary CDP, activation calls, stale observations and
   disconnected clients. Explicitly track what is not covered by these checks.

Sources and outcomes will be expanded as experiments run. Nothing above establishes
full simultaneous human/agent operation yet.

## Experiment E1: real extension API in disposable Chrome for Testing

2026-11-16, macOS, Playwright 1.65.1, headless Chrome for Testing 159.0.8154.6.
`npm run test:browser` passed using the production Lane class and actual
`chrome.debugger` attach/sendCommand. Test-only worker instrumentation was added
only to a temporary extension copy, never the production package.

Observed: synthetic HttpOnly session seeded through a separate human fixture page
was recognized server-side in the agent target. No cookie read/export API used.
Coordinate clicks, text insertion and Save succeeded; page recorded trusted click
and input events. Thirty rounds of interleaved renderer activity preserved the
human fixture field. PNG screenshot returned. Stale frames, unapproved requested
navigation and arbitrary CDP operations rejected. Agent tab cleaned up.

Failures found and fixed: Playwright browser revision missing (downloaded official
build); service workers disallow dynamic import (instrument test copy instead);
Page.setDownloadBehavior rejected as browser-level by chrome.debugger (removed;
download suppression NOT implemented); delayed anchor-page event confused test
page discovery (identify the fixture URL). These were real failed runs.

Limits: headless has no physical focus/pointer/Space. Human-side input here was
Playwright renderer automation, not a person. This establishes neither real-account
continuity nor normal Chrome UI isolation. Fixed fixture coordinates test a visual
input transport, not autonomous visual reasoning. Browser test bypasses native
messaging; a separate real-process IPC/MCP test uses simulated extension responses.

## Experiment E2: headed macOS failure on renderer Tab

Headed Chrome for Testing 159, same fixture, public NSWorkspace/NSEvent monitor.
Repeated runs pass coordinate click/text/Save and scroll, then fail after first
`Input.dispatchKeyEvent` Tab pair: extension window metadata changes human window
focused true -> false and agent window focused false -> true. Subsequent screenshot
is correctly refused by the focus guard. No frontmost PID or pointer change was
sampled. Thus PID-only monitoring is insufficient for same-app window isolation.
This disproves a broad assumption that all target-scoped keyboard events preserve
window focus. Added public CGWindowList ordering to the observer and a key probe.
No human physical typing was part of this test.

## E3: safe-key probe and corrected headed workload

A headed disposable key probe re-focused the human fixture between deliberate raw
CDP probes. Enter, Escape, Backspace and ArrowDown preserved window focused flags in
that fixture; Tab transferred them to the agent window. This is context-specific,
not a universal key safety proof. Production Tab was removed; the experiment's raw
probe bypass remains only in the temporary test build.

After that fix, headed Chrome for Testing 159 passed 30 interleaved rounds with
human fixture field and selected tab preserved. A public 10 ms macOS observer
recorded zero changes to foreground PID, front normal-window ID or pointer and no
Space-change notification during the measured workload. Launch/setup/teardown were
excluded. No person was continuously typing/clicking during the test.

## E4: complete supported transport into a real browser

`STILL_MCP=1 STILL_HEADED=1 STILL_OBSERVER=artifacts/observe-macos npm run test:browser`
passed on 2026-11-16. Actual path: official MCP SDK stdio client -> Still MCP child ->
owner-only Unix socket -> Chrome-launched native host -> extension port -> real
chrome.debugger -> headed renderer. Synthetic HttpOnly session recognition, PNG
capture, trusted coordinate clicks/text, Save result, actual scrollY > 0, 30 renderer
rounds and human selected-tab preservation passed. Observer recorded zero changes
at its sampling resolution. No private APIs or occlusion launch flags used.

An initial native-connect attempt returned ENOENT before the socket appeared; a
subsequent instrumented attempt succeeded. No root cause established. The harness
waits for the socket and reports the native-port error if available. An initial MCP
negative test used an invalid UUID, so schema validation rejected it before the lane;
changed the test to a well-formed but stale UUID to exercise the intended boundary.

Nine automated policy/transport tests currently pass. These include queued mutation
cancellation, timeout poisoning, ownership separation, moved tab revocation, forbidden
Tab/raw CDP, native framing bounds, socket permissions and real SDK tool/image blocks.
Normal Chrome 157 and real-account tests still require explicit installation approval.

## E5: approved installation in normal authenticated Chrome 157

User explicitly approved loading the local extension, native host registration and a
safe read-only authenticated-page test. Loaded the production extension through
Chrome's Load unpacked UI, registered its exact local origin, and added Still to
Codex's global MCP configuration. No Chrome restart, profile copy or cookie read.
No personal page screenshot or account identifier is committed.

Setup initially presented full-screen-exit UI despite focused:false; closed that
identified test window and added explicit normal state/position/bounds. Subsequent
setup left the human's installation window selected. Setup is an interactive phase,
not part of the no-interference runtime claim.

Real normal Chrome local-page screenshot succeeded. Navigating to ChatGPT detached
the debugger with target_closed while the tab survived. Added exact-tab reattachment
for target_closed only, after membership validation. A retry was rejected by Chrome
because the target had become another extension's URL. Did not bypass that boundary;
the specific extension redirection mechanism remains unestablished. This site is not
certified. Also fixed a real cleanup bug that had refused close on detached tabs.

A safe Google homepage test through the production MCP/native/extension route
returned actual page pixels showing the existing signed-in account avatar, without
asking for login. This is a real-site authentication continuity observation, not
proof of all account/session types. No account menu, inbox or credential store read.

## E6: model-guided real-profile visual workflow

Using `scripts/visual-client.mjs` as a client of the production MCP server, the agent
inspected screenshots and chose coordinates (not DOM/AX selectors) in normal Chrome
157. Entered a note, opened a dynamic actions menu, clicked Save, visually confirmed
the saved note, scrolled to the footer and followed a link to the completion page.
Canvas animation visibly progressed across screenshots. No native app input was
used during this workflow. The local demo had not been seeded in this profile, so its
synthetic-auth status correctly remained unset; real Google authentication was a
separate successful check. A demo completion sentence previously implied synthetic
auth regardless of state; corrected the fixture text to match its status.

Physical concurrent human activity during this workflow has not yet been confirmed.
A two-minute scripted repetition and a human observation request follow it.

## E7: expanded disposable-profile durability

Full MCP-to-Chrome headless run passed 300 interleaved renderer rounds, 11 owned-tab
recreations, repeated navigations, dynamic menu choice, clicked second-page navigation,
actual scroll and shared synthetic auth. The human fixture's text and active tab were
preserved. This is a short load test, not the required 30-minute human acceptance run.

Harness failures retained: trusted-event assertions originally ran after tab recreation
and inspected the wrong document's event history (moved before durability reset);
headless create-window bounds at (100,100) exceeded Chrome's minimum visible-area
rule (changed disposable test placement to (0,0)). Neither was reported as a pass.

## E8: physical human observation and additional live failures

The user explicitly reported: “I actively used Chrome; no interference observed.”
The first requested two-minute load had actually stopped after about ten seconds
(10 completed rounds, at least 160 tool calls) on a transient post-navigation
`Page.captureScreenshot` error: “Not attached to an active page”. Therefore this
human observation is recorded for the active interval, not as a two-minute pass.
Added bounded read-only capture retries; no uncertain input/navigation retries.

A second run stopped after 3 rounds / 50 tool calls / 3.179 s on Chrome's tab-strip
edit refusal, which says a user may be dragging a tab. This is evidence of a shared
browser control-plane lock, not proof that user dragging was the only possible cause.
The backend had unnecessarily updated active:true before every action. Changed it
to skip edits for an already staged tab; only the explicit documented pre-execution
edit refusal is retried, with ownership/cancellation checks and a bounded wait.
Cleanup now retains ownership until tab removal succeeds.

Reloaded the approved production extension, re-prepared a normal lane and restored
the human's previously selected tab. A third two-minute load is running with that
fix. No native input is used during its workload. Fourteen policy/IPC tests now pass.
A formatter check also caught an invalid demo-helper template edit; fixed it and
added syntax checks for every JavaScript helper before the test suite.

## E9: corrected two-minute normal-profile load

Production extension reloaded with the tab-edit fix; setup was followed by restoring
the human's previously selected tab. Then `node scripts/concurrency-demo.mjs
http://127.0.0.1:8741 120` completed in **120.729 seconds**, **138 rounds**, **2,208
MCP tool calls**, **zero observation retries** and no tool errors. Its final PNG was
visually inspected and showed the completion page. The local synthetic session was
unset and displayed as such. This load used fixed screenshot-coordinate actions;
the independently screenshot-interpreted workflow was established separately in E6.
The test closed its owned tab. No native input was used during the measured workload.

The user subsequently confirmed specifically for this corrected interval:
“Actively using Chrome; no interference.” This is a positive human observation for
the complete two-minute run, not an automated guarantee across every UI primitive.
This is not a 30-minute production soak or universal native-dialog/Spaces proof.
GitHub CI is provided but has not run remotely; no publication or push occurred.

## Documentation and agent skill, 2026-11-16

Added the portable `still-browser` skill and a non-overwriting installer. Installed
it in the local Codex skills directory; the repository and installed copies passed
the skill-creator validator and their SKILL.md contents match. The skill documents
the actual MCP contract, fresh-frame sequencing, ownership, origin setup, supported
keys, authorization boundaries, failure handling and measured limitations.

Captured four documentation PNGs with `scripts/capture-docs.mjs` in headless Chrome
for Testing 159.0.8154.6 using a disposable profile and synthetic localhost session.
The extension screen and setup form are real UI; the demo pages use ordinary
Playwright actions to illustrate their states. These images are not additional
concurrency measurements. The profile and temporary server are removed after capture.
No personal browser profile, account data or human-work observer recording was used.

Visually inspected all four images and the rendered overview SVG. Checked 22 local
README image/file links and SVG syntax. All 14 automated tests, JavaScript syntax
checks and formatting checks passed. No changes to the browser-control runtime were
needed for this documentation/skill task.

## E10: user-reported fresh-frame rejections and capture/navigation race

The user supplied a Codex trace of a successful Google search with two stale-frame
rejections after screenshots, followed by successful reobservation/retry and owned-tab
cleanup. The trace contains no input arguments, images or navigation event log, so
neither token misuse nor a specific Google navigation event is established as its
cause. No personal-profile replay or native UI interaction was performed for this fix.

Inspection found a separate demonstrable race: navigation during Page.captureScreenshot
could invalidate the session and then be overwritten by unconditional issuance of a
new token for the capture. Four regression tests initially failed: capture spanning
navigation, late event during settling, informative post-return invalidation and bounded
failure under continuous navigation. Added per-session navigation revisions, a 150 ms
post-capture settling interval and recapture on revision changes. All existing navigation
invalidations remain enabled. Events after return still reject input. Rejected input
errors explicitly state it was not dispatched and include the invalidating event when
known. No click/type/navigation is automatically repeated.

18 automated tests passed. The complete MCP/native/extension/browser test also passed
in headless Chrome for Testing 159.0.8154.6 with controlled iframe and history navigation
injections after capture. Each probe required exactly two captures, then accepted its
input. Thirty interleaved renderer rounds, synthetic authentication and human-field/tab
preservation also passed. This does not establish that every fresh-frame rejection on
Google is eliminated or revalidate physical focus behavior on the updated build.

Updated the product skill and its installed local copy. The source fix requires an
extension reload/reprepare and a fresh MCP connection before normal Chrome uses it;
the running personal-profile extension was not reloaded during this task.

## E11: compact setup UI and precise starting-website language, 2026-11-17

Replaced “Approved starting origins” with **Starting websites** and the visible
explanation: “Choose where tasks can start. Pages can still link or redirect to other
websites.” No network/redirect enforcement was added or implied. The setting still
restricts explicit start/navigation URLs. Setup accepts domains/full URLs, stores
unique exact HTTP(S) origins and rejects credentials and non-web schemes.

The popup now shows real setup/connection/paused status, loading/error states and a
small illustration of the human/agent windows. A native-host readiness message is
sent only after its owner-only socket is listening. UI success requires that message;
a missing host is reported without falsely declaring readiness. Retrying connection
and saving websites reuse an existing lane. Website changes are refused while a
session is open. No agent-facing API or foreground-activation call was added.

`node experiments/setup.mjs` passed in disposable headless Chrome for Testing
159.0.8154.6: invalid input creates no window; missing host gives a connection error;
installing the disposable host then retrying reuses the same window; readiness follows
the handshake; settings survive reopening; saving creates no extra window; focused
lane displays Paused; closed lane can be recreated; active-session settings are locked.
The initial panel measured 528 px high, connected panel 596.27 px, at 384 px width.
Setup, ready, error and agent-window screenshots were visually inspected.

A focus-return probe initially timed out: headless Chrome reported both windows as
focused after synthetic focus changes. Reloading the UI did not change those API
flags. The test now checks Paused correctly and closes/recreates only the disposable
lane for later checks; it does not weaken the production guard or claim real macOS
focus transitions were certified. No native UI actions were used in the personal
Chrome profile. Applying the update there still requires an extension reload.

20 automated policy/transport tests passed, including native readiness and setup URL
validation. The full MCP-to-browser navigation-probe workflow also passed 30 renderer
rounds with iframe/history recapture and human fixture preservation. Documentation,
matching toolbar/agent-window branding and five synthetic-data screenshots were
updated. The installed product skill was synchronized and validated. No publication
or push is part of this change.


## E12: AgentLane rename and local installation migration, 2026-11-17

Inspected the repository and live local installation before editing. Found the
legacy `still` Codex registration, matching `still-browser` skill, owner-only
`~/.still`, native host registration `org.still.browser`, a live host process and a
live MCP process. The old registration allowed one exact Chrome extension origin.
No Chrome databases, authentication material or personal page contents were read.

Renamed current extension/UI/window, package/server identity, scripts, environment
variables, default state namespace, native host identifier, skill and documentation
to AgentLane/agentlane. `lane_*` methods and Chrome manifest permissions are unchanged.
Historic evidence and upstream references remain intact with naming explanations.

The guarded migrator was previewed, tested and applied. It installed the new native
host with an identical allowlist, owner-only `~/.agentlane`, new `agentlane` Codex
registration and validated `agentlane-browser` skill. It archived the old skill
outside discovery, saved the legacy launcher, and pinned future legacy launches to
the old state namespace. The observed legacy processes and socket remained present;
no process was killed and no socket/profile/tab was moved or deleted. A fresh SDK
client verified `agentlane` server identity and the eight unchanged methods without
opening a personal page. Re-preview succeeded after migration.

The new GitHub description was updated using existing administrator access. No Git
history was rewritten, visibility changed, commit pushed or remote branch ref changed.
The personal-profile extension was NOT reloaded: manual reload, name/ID verification,
starting-website reconfiguration and a fresh Codex conversation remain required.

24 automated tests passed, including preservation of a live Unix socket and custom
skill, partial-failure recovery/idempotence and refusal of broader allowlists, symlinks
and custom MCP restrictions. Full renamed MCP/native/browser navigation-probe run
passed 30 interleaved rounds with two-capture iframe/history regressions. Setup UI
integration passed readiness, retry/save without duplicate windows, paused display,
closed-window recovery and active-session setting refusal. These tests used temporary
Chrome for Testing 159.0.8154.6 profiles, not the personal profile.

Regenerated five documentation screenshots, icons and the renamed overview diagram
from disposable/synthetic sources. Current screenshots show AgentLane; this is not
an assertion that a live legacy worker or historical experiment changed its name.

## E13: explicit browsing policy and persistent setup, 2026-11-17

Inspection found starting websites held only in worker memory. Added local policy
storage with explicit selected/any modes; absent configuration prefills selected
Google, legacy lists remain selected, and empty or malformed settings fail closed.
Worker restart still discards window/tab capabilities. Both direct opening and
navigation use the same policy check; links and redirects can lead elsewhere.

27 automated tests passed, covering policy migration/defaults, selected-origin
checks, unrestricted HTTP(S), unsafe schemes/credentials, unknown modes, owned tabs,
focus/minimization, stale frames, cancellation, transport and installation migration.
The disposable setup experiment passed empty/invalid validation, Google prefill,
native radio keyboard selection, both modes across popup reopening and full browser
restarts, legacy list preservation, legacy empty settings, bridge recovery and
active-session locking. The connected selected-mode panel measured 591.2 px high.

Full MCP/native/Chrome integration passed 30 interleaved rounds in both headless and
headed Chrome for Testing 159.0.8154.6. Human fixture input and selected tab were
preserved. The headed macOS observer recorded zero foreground, pointer, window or
Space changes during the measured workload. Explicit Any website cross-origin HTTP
opening/navigation and unsafe-URL refusals also passed. These are automated fixture
tests, not physical human participation or real-account authentication checks.

Regenerated six README screenshots, including both setup modes, using disposable
profiles and synthetic data. Updated repository documentation and bundled skill;
the personal Chrome installation and installed skill were not modified. Applying
the extension update requires manual reload, setup and a fresh MCP conversation.

## E14: native select window switch, 2026-11-17

The reported localhost mail decision API control is a native HTML select. Inspected
its served application bundle without submitting an API choice or processing mail.
Reproduced the same control with synthetic options in disposable headed Chrome:
CDP click opened the native picker and changed the frontmost macOS window ID while
Chrome continued reporting the human window focused and the lane unfocused. This
explains why the existing Chrome focus guard did not catch the window change.
The older dynamic-menu test used ordinary page buttons, not a native select.

An in-page base-select experiment eliminated the observed window transition. The
backend now installs that fixed presentation in an isolated world only in owned
tabs/child frames. It preserves the original select and options and trusted change
events; listboxes and human tabs remain unchanged. Cross-origin frame targets need
recursive child-session setup before resuming; a top-level bootstrap alone did not
cover that regression. Conflicting styles fail closed before native activation.

30 unit/transport/migration tests passed. `experiments/dropdown.mjs` passed mouse and
keyboard selection, dynamic selects, open shadow roots, cross-origin iframe input,
post-navigation installation, strict CSP, conflicting-style refusal and human-tab
preservation in headed Chrome for Testing 159.0.8154.6. The 10 ms macOS observer
recorded no foreground, pointer, window or Space changes during the corrected test.
The existing headed MCP/native/browser workflow passed 30 interleaved rounds with
zero observed native transitions and retained selected/any URL-policy checks.
The headless MCP navigation-probe run also passed 30 rounds: iframe/history events
required two captures before input, preserving the stale-frame regression. Setup
persistence, bridge recovery and active-session locking integration passed unchanged.

These are disposable synthetic fixtures. The actual mail application configuration
was not changed and its paid/live API was not invoked. Closed shadow roots, arbitrary
custom widgets and other native picker types are not certified by this fix. The
personal installation was not reloaded or modified; manual extension reload and
fresh lane/MCP setup are needed to apply the code.

## E15: recovery in the existing MCP process, 2026-11-17

Inspection found an MCP-local connected flag that never reset after socket loss.
The extension could recreate its window/native host while the existing MCP process
continued reporting No browser connection forever. Window existence and bridge
connectivity were independent, and reopening an anchor URL established neither a
new owned capability nor a fresh native connection.

Removed the permanent connected flag. BrowserClient now checks/reestablishes the
actual socket for later calls. An in-flight disconnect reports unknown outcome and
never retries its action. A replacement native host supplies fresh session identities;
callers must use lane_open for a new owned tab. Native-port loss cancels old owned
sessions. No human tabs are adopted, and live sockets are never deleted for recovery.

Window removal now clears ownership and frame tokens and establishes a new generation
when setup recreates it. Old queued operations, asynchronous window checks, in-flight
command continuations and late timeouts cannot act on or poison the replacement.
Saved starting policy persists, and focus/minimization protections remain in place.

36 automated tests passed, including missing bridge at MCP startup, host restart with
the same stdio MCP process, fresh host-owned routing, interrupted-click non-replay,
window recreation, old-token rejection, queued work rejection and delayed-timeout
isolation. The real setup integration used one persistent MCP process through three
human-initiated lane close/reopen cycles and a native-host SIGTERM/reconnect. It
successfully opened/screenshot/closed fresh owned tabs after recovery. That test killed
only its own disposable-profile native host, identified by a test launcher PID file.
All existing setup/policy persistence and lock checks also passed.

Updated setup feedback and bundled skill/documentation to describe recovery in the
same conversation. Loading this code update still requires one extension reload and
MCP-process restart; routine window recovery after that requires neither a new chat
nor tab adoption. Tests used disposable Chrome for Testing 159.0.8154.6 profiles;
the personal Chrome installation and existing MCP processes were not modified.

The headed MCP/native/navigation-probe integration passed 30 rounds with zero native
observer transitions after the core recovery changes. A final headed rerun after
additional queue/window-check hardening failed the desktop-wide idle assertion:
36 samples included 22 distinct pointer x positions, 29 y positions, three foreground
PIDs and five window IDs. The harness counts all desktop activity, so that run cannot
isolate application-caused transitions from concurrent human activity. Functional
recovery and dropdown tests passed. The latest headless MCP/native integration also
passed 30 rounds, including iframe/history recapture and selected/any URL policy
checks; human fixture input and selected tab were preserved. No claim of a clean
final desktop-wide observer run is made.

## 2026-11-17 — Reproducible latency and controlled concurrency suite

Added an isolated benchmark CLI and local dashboard; production extension, host and
MCP contracts are unchanged. The native `cua_repl` inventory returned no browser
providers and “The browser access host is unavailable.” Native idle/active latency,
reliability, physical concurrency and productivity comparison remain unmeasured.
No CDP diagnostic is labeled native Codex.

At clean revision `5ef000f`, Chrome for Testing 159.0.8154.6 on an Apple M4 Pro
completed 270 measured micro trials (30 per supported operation), 21 scripted task
replays and 42 counterbalanced idle/active concurrency replays without failures.
Screenshot client latency P50/P95 was 197.44/216.42 ms; click-call latency was
3.37/8.20 ms, excluding prerequisite screenshots. The active trials completed 159
renderer-controlled human-surrogate cycles with no observed fixture text/navigation/
selected-tab interference. This headless result does not establish physical input
isolation, human productivity or model-guided task performance.

A separate Strict-cookie configuration failed all six AgentLane authentication
checks, while a direct CDP diagnostic passed six. A synthetic request witness
observed cross-site direct navigation without Strict-session recognition through
AgentLane, versus successful same-origin renderer-link navigation. The Chromium
root cause is not established, and broader authentication claims are unwarranted.
The main Lax-cookie configuration and these failures are retained separately.

[Full findings](benchmarks/FINDINGS.md), [protocol](benchmarks/METHODOLOGY.md),
[reproduction/report commands](benchmarks/README.md) and
[compressed synthetic raw evidence](benchmarks/data/2026-11-17.json.gz) include
cold-profile checks, resources, diagnostic controls and failed pilots. Report
regeneration from identical main-run inputs was byte-identical. Local validation:
54 Node tests, format check and the existing 30-round MCP/native/navigation-probe
browser regression passed. Dashboard desktop/mobile rendering was inspected.
Native OS observer and real physical human trials were not run.


## 2026-11-18 — Chrome Web Store setup and bridge-ID repair

The public Chrome Web Store listing for item
`mpiigaljakpfmmihkahppdaaccmpgmmk` was inspected through native Computer Use. It
showed version 0.1.1, updated November 18, 2026, and Remove from Chrome, confirming
the store copy was already installed. This is a public-listing observation, not a
new inspection of the developer dashboard; submission-status.json remains historical.

The local diagnostic found a native-host allowlist still pinned to the removed
unpacked extension ID and no running bridge. The existing manifest was backed up
outside the repository and its single allowed origin replaced with the store origin.
The launcher, profile data and existing MCP configuration were preserved. No live
native host was found before repair. Native Computer Use opened the store extension
popup in an ordinary Chrome window and chose Create agent window; it showed Connected.
The diagnostic then confirmed the exact store origin and a running bridge.

The configured AgentLane MCP connection opened and captured the public documentation.
Using only lane tools after setup, it visited the local synthetic seed/task pages,
observed recognized authentication, clicked the note field, typed a synthetic note,
opened Actions, saved it and verified Saved: Store installation connected from a
fresh screenshot. The owned tab was closed. `images/store-first-task.png` is that
1100 × 760 AgentLane capture; no personal account content is included. Existing
setup/window illustrations remain disposable-profile captures, labeled separately.
No desktop observer or physical-input concurrency measurement was run.

A direct lane_open to the Chrome Web Store failed with Page.navigate: Not allowed.
The store page was inspected separately through native Computer Use for setup;
this is not claimed as a successful AgentLane task. No permission/focus guards or
public tool contracts were changed. See [the store setup guide](STORE-SETUP.md).

Documentation validation: `npm run check:site`, `npm run format:check` and
`git diff --check` passed. The updated local documentation was inspected through
AgentLane. Disposable-browser layout checks and visual review passed at 390px and
1280px for the homepage and docs. A pre-existing mobile header overflow was fixed
by hiding the redundant Home link at small widths; the logo still links home.
Runtime/browser regressions were not rerun for these documentation-only changes.

## 2026-11-18 — Store installation consistency audit

The deployed documentation already contained the store install steps, but retained
an expandable unpacked-installation alternative. Removed that alternative and its
development screenshot from user setup pages and README; the full unpacked procedure
now lives in CONTRIBUTING.md. Current migration, architecture, troubleshooting,
roadmap and reviewer/release guidance point to the existing store extension and its
exact origin. The former Still rename and submission status remain explicitly dated
historical records. Store updates and local bridge/MCP source updates are described
separately; editing the checkout does not update a store-installed extension.

Site validation now requires the store URL/host command and rejects unpacked setup
instructions/screenshots in user-facing HTML. `npm run check:site`,
`npm run format:check` and `git diff --check` passed. Disposable-browser checks found
no horizontal overflow at 390px and 1280px; the revised installation section was
visually inspected through AgentLane. No runtime implementation changed.

The preceding GitHub-hosted Test run (44319301482) did not execute any steps: its
annotation reports an account billing lock. Its Pages deployment succeeded. Local
checks are not represented as a passing hosted test run.

## 2026-11-18 — Optional manual update route

Added an explicitly optional main-branch download and unpacked installation route
alongside the recommended store installation. It documents actual manual IDs,
bridge registration when switching either direction, permanent checkout paths,
manual reloads and local-process restarts. Repository changes are not described as
store-reviewed or automatically updated. No installed extension or runtime code was
changed. The existing disposable-profile unpacked-install screenshot is reused.

Site, formatting and whitespace checks passed. The manual section opened in
390px/1280px disposable-browser checks without horizontal overflow; screenshots were
visually inspected. The store route remains present and the site validator requires
both installation options. No runtime/browser regression run was needed.

## 2026-11-18: 0.2.0 coordination and recovery work

Local source only; no new store submission or push. See the detailed
[implementation report](IMPLEMENTATION-REPORT.md) and
[benchmark measurements](BENCHMARK-RESULTS.md), including raw synthetic reports.

- 80/80 tests passed on Node 24.18.0 and the minimum Node 22.13.0.
- Final real MCP/native/CDP browser/navigation and extracted 16-file package setup passed.
- Ten 1/2/5/10/20-client scenarios passed: 76 distinct authenticated fixture effects,
  preserved human selected tab/input and no owned sessions after cleanup.
- Exact-tab MCP/native-host reconnection and five mutation acknowledgement-loss
  scenarios passed without replay. Worker-memory loss simulation failed closed.
- Site/style/whitespace checks passed; setup, handoff, diagram and desktop/mobile
  website layouts were visually reviewed. No horizontal overflow at 390/1440px.
- Final package SHA-256: `f33e198e21f76cc68d28a554983f829ca5c02acbd349b509544c57de3e8afd85`.
  This is a local 0.2.0 build, not the historical submitted 0.1.1 archive.

A baseline attempt failed first capture; a later full baseline run passed. Timing
comparisons are descriptive, sequential, single-trial and not a speed claim. No
external competitor benchmark, new real-account/physical-human acceptance, full
worker/Chrome restoration or hosted CI success is claimed. See release blockers
in the report. Raw desktop observer recordings remain ignored and uncommitted.

## 2026-11-18: guarded browser policy and actual lifecycle faults

Follow-up to published `3e679f3`; source-only local work. See updated
[implementation report](IMPLEMENTATION-REPORT.md), [raw benchmark results](BENCHMARK-RESULTS.md),
[modal/document matrix](BROWSER-BOUNDARIES.md), [session lifecycle](SESSION-CONTINUITY.md)
and [physical protocol](PHYSICAL-ACCEPTANCE.md).

- Baseline 80 tests plus browser/navigation, recovery and all ten concurrency cases
  reproduced before behavior changes. New suite: 83 passing on Node 24.18 and 22.13.
- Fetch-only added CSP did not enforce browser-side sandbox: three dialogs, one popup,
  one download. Server CSP and then tab-scoped declarative response rules suppressed
  the same fixture. No claim based on header presence alone.
- Actual worker WebUI Stop lost a test global; trusted browser-session/live-target
  reconciliation required human popup handback and refused stale frames. Existing
  debugger attachment could survive worker loss; no other controller was detached.
- Actual renderer crash failed safely. Actual graceful Chrome restoration retained
  synthetic authentication but cleared ownership witness; no restored tab adoption.
  Actual disposable Chrome SIGKILL/relaunch also failed closed. No personal PID signalled.
- Guarded final headless 1/2/5/10/20 matrix: ten passing cases, 76 distinct authenticated
  effects, no duplicate submissions, human fixture state preserved and owned sessions
  cleaned up. Two 1/2/5/10 repeat matrices added 72 passing effects.
- Headed functional matrix passed 36 effects, but final desktop observation is
  NEEDS_REVIEW: six zero-change intervals, two contaminated intervals totaling 49
  pointer changes, one foreground-app change, two foreground-window changes, zero
  Space notifications. An earlier exploratory run also had a 52-pointer-change
  interval. Neither is a clean whole-run isolation result. Counts cannot attribute
  those transitions. Earlier progress summaries suggesting clean whole runs were
  corrected after full aggregate review.
- The separate headed modal probe measured zero foreground/window/pointer/Space
  changes in its bounded interval; forbidden redirect/frame/form destinations saw
  zero requests. Physical-human participation and multiple displays remain pending.
- Existing five real mutation acknowledgement-loss fixtures passed without replay;
  exactly-once website behavior is not claimed. Select test initially failed because
  localhost child origin was unapproved; both intended fixture origins are now
  explicitly approved, while adversarial cross-origin tests still deny requests.
- Final 18-file ZIP SHA-256:
  `533108d09510428e663caa3e14fd073de0c3fd7077393fe1c92cfb18ce527b7d`.
  Extracted setup passed; setup/store-preparation captures, diagrams and desktop/mobile
  website layouts were inspected. No submitted archive or installed extension changed.

No continuous health monitoring was introduced. Broad new host grants and altered
site semantics need release review. Notifications/security/other native UI, full
Chrome resource restoration, physical-human certification, long leakage trials and
new hosted CI success remain outside the completed evidence.

## 2026-12-02 — staged edits and background rich-text input

The disposable Chrome fixture passed with
`AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser` on
HeadlessChrome 159. Through MCP, native messaging and chrome.debugger, a click
and text insertion updated an owned contenteditable element containing bold text.
The other target retained its original rich text and input value. The same run
completed 30 concurrent renderer rounds and preserved the selected human tab.
Both injected navigation probes required two capture attempts. This run used a
synthetic session. Physical keyboard, pointer, Spaces and foreground responsiveness
require independent measurement.

The workspace stdio test imports a synthetic file, edits its staged copy,
restarts the server, rejects a stale update, and reads the committed version.
The separate two-connection test also checks the source file's contents.

The [December 2 background runtime engineering report](RUNTIME-VALIDATION.md)
includes the headed concurrency results, incomplete repeat, operator report,
mixed-adapter execution, real PTY and isolated display tests, and 100 worker
crash trials. Raw staged-workspace benchmark samples are linked from the report.

## December 2 background runtime measurements

The inactive-tab build completed the stationary 10-client idle-renderer test.
Ten clients with renderer activity made five submissions before memory admission
stopped the trial. Three real VS Code launches exercised 600 editor API edits
under alternating baseline and Chrome load. The report includes phase timings,
failed trials, raw data and the scope of physical observation.
[Runtime engineering report](RUNTIME-VALIDATION.md).

## December 19 browser memory admission

On a 24 GiB Mac, headless Chrome 159 ran three concurrent MCP clients against
synthetic pages with a noisy 500 × 340 canvas. Each requested 50 frames.
The human fixture retained its draft. Run `node experiments/capture-memory.mjs 3 50`.
The baseline used the runtime from `e9c33e4`. The revised run used `45522b5`.

| Measure | Baseline | Revised |
| --- | ---: | ---: |
| Frames with a token | 121/150 | 150/150 |
| Clients completing all 50 | 0/3 | 3/3 |
| Elapsed seconds | 55.33 | 18.80 |
| Median / p95 request ms including failures | 442 / 2381 | 352 / 531 |
| Sampled peak browser tree RSS MiB | 1162 | 1152 |
| Sampled peak combined MCP RSS MiB | 311 | 367 |
| Sampled peak host RSS MiB | 102 | 137 |

All 29 failures reported memory pressure. Both runs saw warning pressure
throughout. The old estimate fell below the cutoff in 191/274 baseline and
48/94 revised samples at 200 ms intervals. Loads differed and more
successful captures can increase resident memory. RSS includes shared pages,
and the host is part of the browser tree. Peaks can fall between samples.

With four clients and 300 frames each at `95865bb`, all 1,200 succeeded in 151 seconds
under warning pressure. The old estimate fell below 128 MiB in 489/751 samples.
Mean host RSS by quarter was 116, 112, 123 and 117 MiB, with a 155 MiB peak.
Combined MCP means were 382, 379, 374 and 363 MiB. Browser tree means were
1171, 1142, 1144 and 1134 MiB. This short run showed no sustained upward trend.
It cannot establish a lifetime bound or rule out leaks in arbitrary tabs.

A disposable host with five injected critical readings returned its first
real frame after 2.62 seconds without intervention. Fifty live capacity probes
took 1.8 ms median and 2.9 ms p95. No real exhaustion was induced. These tests
did not access the original editor or measure physical desktop interference.


## 2026-12-19 native staged editor initialization investigation

The [native editor investigation](platform/APPKIT.md) records the diagnosis and
source change in `07a855c`. Instrumented historical helper calls reproduced three
three-second deadline failures in thirty counterbalanced observation, hit and insert
requests. Phase markers placed those stalls in application/text-view initialization
or interactive insertion. The source helper now uses CoreText, CoreGraphics,
ImageIO and Foundation without application or text-view initialization.

The investigation records thirty successful prototype calls, thirty successful
viewport-limited candidate calls and a further thirty successful final-suite calls,
all under the unchanged helper deadline. The final combined native/protocol/helper
suite passed twelve tests. Two independent sets of four MCP human-control scenarios
passed. Earlier timeout trials remain part of the record. Exact timings, fixture
coverage and ignored raw artifact paths are retained in the linked investigation.

These finite synthetic results support removal of the reproduced initialization
path. They do not guarantee scheduling under arbitrary host starvation. The renderer
uses Menlo and explicit margins, so historical image coordinates must be discarded
after upgrade. Complex bidirectional selection painting and exhaustive typography
parity remain unverified. The change does not capture windows, require new OS grants,
modify installed copies or establish browser/physical-human acceptance. Workspace
authority, frame consumption and commit fencing continue to be enforced outside the
native computation helper. Full repository regression status must be reported
separately from these focused results.

## 2026-12-22 transient child-frame diagnostic

A disposable Chromium 159.0.8154.6 page added 30 cross-origin iframes and removed
these at staggered 7 ms intervals. Both loopback origins were explicitly allowed.
Run `node experiments/transient-frames.mjs` to repeat the workload. The fixture
records only internal failure classes and counts. It does not use a personal
profile or measure physical focus.

The original workload failed browser request interception and then child-frame
preparation overwrote its diagnosis with an embedded select-picker error. Child
preparation now preserves an existing owner failure. The repeated fixture
reported the original browser safety interception failure, 25 rejected child
preparations and a refused screenshot. No input was retried and no protection was
disabled. This improves failure attribution. Recovery for rapidly disappearing
frames remains unresolved and the session must still be released for review.

Two regression tests verify that an existing interception error survives child
preparation and that a surviving child's picker-installation failure still stops
the owner. All 93 lane tests and all 760 repository tests passed. The disposable
browser-boundaries experiment completed with zero forbidden-origin hits. These
results do not prove the exact cause of any external Reddit failure or universal
iframe recovery.

## 2026-12-23 removed child frames

Two disposable loopback workloads on Chromium 159.0.8154.6 reproduced a
session stop at fa84f19. The first loses an allowed child document's Fetch
interception ID when the page removes the iframe. The second can lose a child
debugger session during preparation. The browser can report a missing session
or leave a command without its callback. Reproduce without a personal profile
using either of these commands.

```sh
node experiments/transient-frames.mjs
node experiments/transient-frames.mjs --overlap
```

The first page creates 30 iframes with removals at 7 ms intervals. The second
creates 18 and starts removals after 40 ms at 3 ms intervals. Both use two
explicitly allowed loopback origins. Timing affects which race occurs. Check
the reported child starts and confirmed removals before interpreting a pass.

The fix tracks up to 128 children per owner. Recovery requires a matching
browser removal in the same control epoch. Retiring a pending child setup also
requires detachment of its exact debugger session. The owner discards its last
observation. No input is retried. Renderer swaps alone, stale ownership, request
denials, unknown errors and live child failures do not qualify.

Three runs of each workload returned a new screenshot with zero pending or
failed child preparations. The first had 21–24 preparations and 8–20 confirmed
removals per run. The second had 18 preparations and 12–18 confirmations.
All 768 repository tests passed under normal macOS permissions. The disposable
dropdown and browser-boundary experiments passed with zero forbidden-origin
hits in the latter. The MCP navigation probe preserved the simulated user's
field and selected tab in 30 concurrent renderer rounds. It did not measure
physical focus, user input or a live account. A similar picker message on an
external site does not establish that these races caused it.

## 2026-12-26 browser input and routing

In a disposable Chrome for Testing profile, three malformed gesture
requests saved a record and an unrecognized upload field typed into
a focused input. After input validation changed, zero of those four
requests caused effects. A valid hover and click saved exactly once.
A separate runtime test reproduced a misspelled companion selector
navigating the primary tab and losing its draft. The corrected runtime
kept both drafts and sent only the explicit companion navigation.
See the [campaign record and reproduction commands](rsi/2026-12-26.md#browser-input-intent).
The site, session and records were synthetic. No physical desktop
isolation or live account result is implied.

## 2026-12-26 durable browser job admission

During interleaved SQLite writer and reader conflicts, a global pause and
resume allowed eight stale browser submissions to enter the original queue.
With interruptible admission, none of eight stale submissions entered the
queue. Both builds accepted eight ordinary submissions. Median runtime
status latency during the deliberately held lock changed from 472 to 5.5 ms
over 16 calls per build. The test used real MCP subprocesses, a simulated
bridge greeting and separate SQLite connections. No job worker ran.
See [commands and limitations](rsi/2026-12-26.md#browser-job-admission)
and [individual observations](benchmark-results/2026-12-26/browser-job-pressure.json).

## 2026-12-26 independent browser openings

A held first HTTP response delayed screenshots on an existing tab and
prevented a third client from completing its own save before the 4 s
watchdog in six of six rounds. Releasing the shared creation lock after
guarded dispatch let both peers finish in time in all six candidate
rounds. Both builds saved exactly once per round. A separate experiment
reproduced the delay with two Python clients and a JavaScript peer.
These are synthetic authenticated sites in disposable Chrome profiles.
See the [commands, trial boundaries and timings](rsi/2026-12-26-recovery.md#waiting-for-a-sites-first-response).

## 2026-12-26 control during loss of the browser worker

In disposable Chrome, failed recovery writes had allowed a moved tab to
reappear as eligible for handback. With an independent exclusion record,
the tab survived two worker restarts without any handback offer or session
rules. A guarded peer made one verified save after explicit handback.
A separate failed-startup trial found a hidden stop control and a stop
that disappeared on the next worker. With the corrected popup and session
marker, the operator could stop, retry saving, release the old tab and
reconnect only with fresh consent. Persistent refusal of all storage writes
still requires manual review. See the [reproduction and paired results](rsi/2026-12-26-recovery.md#replacement-checkpoint-failure).

## 2026-12-26 matched workloads and idle recovery

Across 64 matched scenarios both builds preserved all 288 expected saves
and the simulated user's draft. Five active clients took longer on the
candidate in both series. A separate idle trial verified 120 rounds
before cancellation. A shorter run finished all 15 rounds and final
closes. See the [ordered measurements and limits](rsi/2026-12-26-integration.md).

## 2026-12-27 permission recovery and shared capacity

Four [permission storage trials](rsi/2026-12-27.md#permission-storage)
reproduced three premature saves across two grants and two lost
observation-only restrictions. Revised runs recorded zero premature
saves, retained both restrictions and required a new grant after handback.
Under [shared browser load](rsi/2026-12-27.md#shared-session-admission),
complete trials rose from 3/6 to 6/6 with the same rate limits.
The baseline includes one startup timeout. The
[counterbalanced workload study](rsi/2026-12-27.md#five-client-order-study)
found a large order effect from the shared rate budget. Both timing
series together verified 640 authenticated saves.

The [human control experiments](rsi/2026-12-27-recovery.md#preserve-a-selected-draft)
reproduced loss of an opening tab on focus and a selected draft on
disconnect. Both now remain available for release in the tested cases.
The [account change experiment](rsi/2026-12-27-recovery.md#approval-and-the-current-website-account)
also showed why a visible success or a later receipt cannot prevent a
wrong-account write. A transaction-time account check stopped both
controlled attempts.

Taking control during setup can precede the first navigation. In the
[worker restart check](rsi/2026-12-27-recovery.md#takeover-before-navigation),
the guarded blank tab survived but its release control was lost. The
revised build restored it without sending a site request. Separately,
a [missing close reply](rsi/2026-12-27-recovery.md#a-missing-close-reply)
caused a second removal request when a one-use connection left. Revised
cleanup sent one request and kept the unsaved draft through restart.

In a [connection turnover test](rsi/2026-12-27-recovery.md#disconnect-while-chrome-creates-a-tab),
65 real socket opens used 128 extension queue slots. Cancellation
expired before Chrome returned the tab, allowing one departed client
to navigate. The revised run used 65 slots. Only the surviving client
reached the local service, and no owner remained after close.

The [public clone and offline repair trials](rsi/2026-12-27-installation.md)
found that an empty cache could remove the previous dependencies on an
upgrade. Guided setup now verifies a replacement before swapping directories.
The fresh clone and a verified source ZIP both completed the SDK example.
The [packaged browser run](rsi/2026-12-27-recovery.md#integrated-preparation-and-release-checks)
passed 73 headless cases at `441ff6f`.

In [eight paired browser trials](rsi/2026-12-27-browser-rules.md),
late setup checks allowed restrictions on a changed page and debugger
attachment after selection. Revised checks prevented both in the tested
cases. Delaying one rule write caused four independent opens to time out
on the earlier build. All four revised peers opened in 10.403–10.907 s
with their own rules intact. The delays were injected.
The [combined package](rsi/2026-12-27-browser-rules.md#combined-package-at-8f6e924)
passed 84 headless scenarios and 1,158 Node checks on each local runtime.
