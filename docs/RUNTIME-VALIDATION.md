# Background runtime engineering report

## Outcome

The unreleased runtime connects owned Chrome targets, private staged workspaces,
VS Code, isolated Linux shells and displays, and an offscreen native macOS editor.
The original eight Chrome MCP tools remain available. Operator configuration
grants the resources for each runtime connection. The router discovers usable
adapters and prefers structured observation. The Attention Firewall checks
managed dispatches. Separate workers execute submitted document, terminal and
browser jobs after the submitting client exits. VS Code provides the human
review surface, takeover controls, job controls and emergency pause.

The checkout is a developer preview. The live tests below cover specific paths
on one Mac. Production qualification remains open for the full physical
acceptance matrix and for applications outside those paths.
[Setup and operator controls](BACKGROUND-RUNTIME.md).

## Measured on December 2, 2026

MacBook-class Apple M4 Pro, 14 logical CPUs, 24 GiB RAM, macOS 15.5 (Darwin
24.5.0), Node 24.18.0. The Chrome fixture used Chrome for Testing 159.0.8154.6
and a disposable synthetic authenticated profile. The tests did not copy a
personal profile or record typed human text.

| Headed Chrome clients | Successful synthetic submissions | Workload duration | Screenshot p50 / p95 | Summed process RSS after |
|---:|---:|---:|---:|---:|
| 1 | 1 | 2.98 s | 345 / 436 ms | 852 MiB |
| 2 | 2 | 4.49 s | 528 / 902 ms | 1,018 MiB |
| 5 | 5 | 10.56 s | 1,355 / 1,511 ms | 1,410 MiB |

One trial at each concurrency. All eight expected submissions arrived. The
10 ms observer counted zero changes to foreground application, foreground window,
pointer position or active Space during the three measured intervals. It began
after setup and could miss transitions between samples. RSS sums can double-count
shared pages. No physical keystroke logger or clipboard content reader ran.

The operator requested a repeat. The first version of the repeat harness waited
twice for the start signal. After releasing the extra wait, the Attention Firewall
refused the first screenshot for low free memory. This repeat ended with zero
completed submissions. The operator reported finishing typing without interruption.
That is an attestation to their experience during the typing interval. The
successful concurrency totals belong to the earlier run. The harness now waits
once. On macOS the admission check now includes purgeable pages when free pages
are scarce. Resource refusals before browser observation get bounded backoff.
The updated code has passed synthetic browser workflows. A fresh successful
coordinated physical workload on this revision remains outstanding.

## Recovery and responsiveness

The fault benchmark killed 100 real worker processes in an SQLite trigger after
a document update and before its job checkpoint. Every trial rolled back the
uncommitted edit, resumed the job, and produced the expected next version.
Process launch, kill and recovery together took 32.45 ms at p95. This measures
one recoverable transaction boundary. It cannot estimate recovery of browser
side effects, terminal commands, application restarts or model reasoning.

A second test alternated four idle and four active 2.5-second trials. An active
trial ran 64 single-step edits across two workspaces. Completion took 0.89–2.00 s.
Worker RSS samples ranged from 50.6 to 53.1 MiB. The mean of per-trial p95
intervals for a 10 ms Node timer was 11.244 ms idle and 11.259 ms active
(about +0.14%). This is a synthetic event-loop scheduling probe. The real editor measurements below cover API-delivered edits. Physical input latency remains unmeasured. [Raw samples](benchmark-results/2026-12-02/staged-jobs.json).

A separate offscreen Core Text benchmark rendered 20 synthetic documents with
22.96 ms median and 24.94 ms p95 end-to-end PNG generation. The mixed runtime
fixture verified concurrent operations in Chrome, SQLite and an isolated shell
in one timed sample of 752 ms. It also ran selected staged test files in a fresh
offline Node container. These figures are descriptive samples on one host.

## Foreground and throughput measurements

Three separate VS Code 1.147 launches ran 600 editor edits in total. In each
launch 100 edits ran at baseline and 100 ran while a headed Chrome fixture
performed 40 background input cycles. Median baseline and loaded edit latencies
were 0.953 and 1.001 ms, 1.044 and 0.949 ms, and 0.973 and 0.911 ms.
Across the 12 measured phases the observer registered zero foreground app,
foreground window, physical pointer, clipboard revision or Space changes.
VS Code delivered the edits through its editor API. Physical keyboard
delivery and end-to-end key-to-photon latency require separate measurements.
[Trial data and phase order](benchmark-results/2026-12-02/editor-load.json).

With direct inactive-tab capture, 1, 2 and 5 clients completed in each of two
conditions. Ten idle-renderer clients completed all ten submissions in 11.97 s.
Their screenshot p50 and p95 were 2.47 and 2.74 s. The Chrome process tree
summed to 2.07 GiB RSS at the endpoint. Across those seven successful phases
the fixture received all 26 expected submissions and the observer recorded zero
changes in the five categories above. In the ten-client renderer-active trial,
five submissions reached the server before the firewall refused a screenshot for
memory pressure. The earlier ten-client trial also encountered a resource
refusal. Each configuration ran once per revision. [Direct capture trials](benchmark-results/2026-12-02/inactive-stationary.json)
and [earlier trials](benchmark-results/2026-12-02/stationary-chrome.json).

Four interleaved runs on the same headed screenshot fixture used two warmups and
eight measured captures per run. AgentLane had p50 values of 214 and 192 ms and
p95 values of 318 and 313 ms. The raw CDP control had p50 values of 45 and
59 ms and p95 values of 59 and 68 ms. All 32 measured captures succeeded.
AgentLane includes MCP transport, ownership checks and a 150 ms navigation
settling interval. The control measures a direct browser command.
[Screenshot samples](benchmark-results/2026-12-02/screenshot-comparison.json).

## Verified implementation boundaries

| Component | Exercised path | Remaining boundary |
|---|---|---|
| Chrome | Inactive-tab PNG and targeted input, navigation, bounded accessibility hierarchy, rich text, in-page select, HTML drag, exact-origin binary download and upload up to 64 KiB, separate companion identities and synthetic redirect-based authentication. A real submitted browser job continued after disconnect, verified its destination and frame, wrote once and rejected an ambiguous frame. | Tabs share account authority. Arbitrary native controls, opener-dependent sign-in, passkeys and unsolicited popups require handoff. The browser can change between observation and action. |
| Workspace and Git | Concurrent version-checked edits, unsaved-buffer review, ownership epochs, fault recovery, detached worktree with selected blobs, independent review branch and preserved dirty human worktree/index. | Integrating with a human branch or editor is an explicit human decision. An arbitrary checked-out build can execute repository code and needs isolation. |
| VS Code | Real extension host exercised unsaved buffers, version rejection, reviewed apply, undo and independent edits. Real TypeScript queries supplied diagnostics, definitions, references and symbols. An explicitly selected paused Node debugger supplied a bounded read-only stack. | Debugger launch itself may activate its source editor. AgentLane does not expose arbitrary debugger launch, extension commands or evaluation against the human window. |
| Terminal | Offline non-root container, independent PTY, bounded stdout/stderr streaming by byte offset, cancellation, nonzero exit, configurable scratch and environment. A separate worker finished a queued command after disconnect and stopped an ambiguous job after SIGKILL. | A pinned image and local Docker Engine are trusted. An operator-leased PTY retained a real shell variable across MCP disconnect, denied concurrent attachment and rejected an old input frame. Its earlier output is unavailable on reconnect. Shell jobs with uncertain effects require inspection. |
| Virtual display | Real Xvfb/xterm, independent input and pixels, freeze/resume, exclusive reconnection, stale-frame refusal and verified removal. Cleanup uses the immutable Docker container ID. | Linux graphical processes only. Mac applications and the human Chrome profile remain in their own sessions. |
| Native macOS | A never-ordered AppKit text view edited a staged document behind frame, version and ownership checks. The observed run recorded zero app/window/pointer/clipboard/Space changes. The native fixture exercised visible, covered, requested off-screen and minimized windows. | A later permission-granted run returned the selected synthetic application’s bounded AX roles and verified the window’s two-color marker when visible and covered. A two-window fixture exposed a checkbox only in the selected window. Identical window bounds were refused. The MCP capture consumed one permit and rejected reuse. One repeat encountered a memory admission refusal and a subsequent run passed. Arbitrary third-party mutations remain unqualified. [Granted-path trial](benchmark-results/2026-12-02/native-granted.json). The native editor owns its private text surface. [Permission and visibility outcomes](benchmark-results/2026-12-02/native-surfaces.json). |
| Control Center | Real VS Code dashboard displayed a staged preview, updated it after an edit, and created the emergency pause marker through a UI click. Connection status, action history, queue priority and scoped human handoff are backed by runtime state. | Emergency pause applies at managed dispatch boundaries. An issued side effect can finish. Same-user processes outside AgentLane retain their ordinary OS privileges. |

During development a navigation probe missed its expected iframe recapture once
and passed subsequent runs with its original assertion. A recovery-suite run
stopped at a screenshot admission refusal under memory pressure. The firewall
remained enabled. An independent rerun passed. It recovered the exact tab after
an MCP restart in 112 ms and a native restart in 746 ms, rejected a competing
lease and observed one server write for each of five mutation types. Another early debugger test sampled the debugger's own startup
focus change. The stack-read fixture now waits for the debug source to become
visible before measuring the observation itself.

## Outstanding acceptance

A coordinated successful physical typing run on the final build remains open.
The operator previously reported finishing typing without interruption during a
trial that stopped before a background submission completed. Production targets
for physical keystroke delivery, foreground latency and recovery across failure
classes still require more hardware, workloads and samples. Other open areas
include validation across additional external apps, general background input
in those apps, OS authentication sheets, browser opener flows, GPU and network
contention, power adaptation and interventions per 100 real tasks. The public
macOS APIs exercised here have separate permission and focus boundaries. There
is no implemented private graphical macOS login session or same-profile clone.
[Physical test protocol](PHYSICAL-ACCEPTANCE.md).

## Local release checks

At the earlier release check, all 98 Node tests passed, including SQLite queue concurrency, starvation and
immutable container cleanup. Formatting and the static site check passed.
That extension archive contained 19 allowlisted files, weighed 154,528 bytes
and had SHA-256 `a6adcb658c036e661e7249c1362ab097cefefeeb011cbd61c1f2c82d554d6f32`.
Setup ran against the extracted extension. The browser navigation fixture,
dropdown, document boundary and browser lifecycle checks passed locally.
The site documentation rendered at widths of 390 and 1440 pixels with no
horizontal overflow. The checkout has independent installation instructions.
No publication or update to the operator's installed extension took place.

## Implementation history

| Commits | Change |
|---|---|
| `f2924f2`, `c63980a`, `bc31a14`, `18434c7` | Operator grants, independent adapter discovery and observation routing |
| `2f86458`, `a2f40b1`, `0c951f8`, `a2e7ac6`, `588073a` | Durable staged, terminal and browser jobs, fencing and ambiguous-result handling |
| `bcf9519`, `44b2bcd`, `312c009` | Live buffer review, paused debugger observation and independent Git worktrees |
| `b65adb4`, `da3e8a4`, `b3c1829`, `9496b85` | Bounded transfers, direct inactive tab capture and authenticated companion targets |
| `584c30f`, `6b3e128`, `150fb6b`, `8bc8d52` | Supervised shells, output streams, virtual displays and reconnection |
| `1678f0f`, `b1bf682`, `ad4206b` | Native offscreen editing, permission tests and foreground editor measurements |
| `c1db878`, `5130f8a` | Immutable container cleanup and starvation prevention in durable queues |
| `29333bd`, `92dbd0f`, `d5b1229`, `a884d11` | Emergency pause, job controls, adapter-specific handoff and live dashboard |

See the [operator guide](BACKGROUND-RUNTIME.md) to configure the adapters and
repeat the tests in disposable profiles.

## Permission-granted follow-up and workload repeats

The public macOS permission requests were issued from the operator context.
Both flags subsequently read true from the runtime. The protected native
fixture verified a green-and-red marker in the selected window even when a
blue window covered it. A separately granted AX read returned a checkbox
from the intended window only. Ambiguous geometry caused a refusal. Minimized
capture remained unavailable. The MCP image permit was consumed once and
rejected on reuse. In a separate six-second run the observer counted zero
foreground application, foreground window, Space or clipboard revision changes
and 39 pointer-position changes. Their cause is unknown. That interval cannot
establish physical pointer isolation. [Protected operations](benchmark-results/2026-12-02/native-granted.json)
and [observer counts](benchmark-results/2026-12-02/native-granted-observer.json).

Ten headless clients completed all ten server submissions in each of two trials
with idle and active renderers. The trials lasted 10.82 and 9.86 seconds.
The headed heavy-load refusal above remains relevant. [Headless measurements](benchmark-results/2026-12-02/ten-headless.json).

Two independent headless batches each attempted 20 searches, forms, multi-page
workflows, tab workflows and authenticated-session checks on synthetic loopback
sites. The first completed 99 of 100. The repeat completed 97 of 100 with three
explicit resource refusals and zero broker requests for human assistance.
No physical human or model was part of these trials. To reproduce, use
`npm run bench -- tasks --operations search,form,multipage,tabs,authenticated --task-samples 20 --warmups 0`.
The benchmark now retains broker error classifications without copying page
contents into the report. [Per-task results](benchmark-results/2026-12-02/synthetic-tasks.json).

A separate Chrome 159 experiment created an inactive tab with the owned
parent's `openerTabId`. Chrome recorded the tab relationship, but the child
renderer had a null `window.opener` and the parent received zero messages.
Run `node experiments/opener.mjs` to reproduce. Redirect-based companion
workflows remain the tested alternative. Browser flows requiring an actual
opener or an OS authenticator still require site support or human intervention.

Additional source commits include `3a77b60` and `b37beea` for protected
native operations, `cc561c4` for aggregate power and contention signals,
`039684f` for reconnectable PTYs, `a16e46d` for retained intervention
counts, `e1d0d4a` for three-way buffer review and `88cd844` for bounded
read-only admission waits. The three-way text merge ran with real Git and the
VS Code Electron Node runtime. The new merge command’s interactive review
still needs a full graphical acceptance trial.

## Final comparison and worker qualification

On this Mac ten headless clients submitted all ten forms with idle renderers
and again with active renderers. Commit `40bb6aa` lets two screenshot requests
wait for a stable page in parallel. Chrome image readback still runs one at a
time. Each row below represents one trial with ten clients. RSS is the sum of
Chrome process samples at the end and can count shared pages more than once.

| Ten-client fixture | Duration, before → after | Screenshot p50, before → after | Screenshot p95, before → after | RSS, before → after |
|---|---:|---:|---:|---:|
| Idle renderer | 10.82 → 5.32 s | 2.12 → 0.95 s | 2.21 → 1.07 s | 2.04 → 2.41 GiB |
| Active renderer | 9.86 → 7.54 s | 2.08 → 0.98 s | 2.29 → 2.91 s | 1.93 → 2.18 GiB |

The median and batch durations improved in both cases. The active-renderer
tail and endpoint RSS increased. Neither headless run measured physical
foreground responsiveness. [Before](benchmark-results/2026-12-02/ten-headless.json)
and [after](benchmark-results/2026-12-02/ten-headless-overlap.json).

The raw CDP control completed 100 of 100 scripted tasks. Median latency among
successful trials was 196 ms for the control and 585 and 629 ms for the two
protected batches. The control excludes the firewall, screenshot timing and
MCP ownership path. [Task-level observations](benchmark-results/2026-12-02/synthetic-tasks.json).

A real temporary user-session LaunchAgent read its queue after the submitting
MCP process disconnected. The fixture verified three steps and exactly one
server submission. A later digest mismatch stopped for review. The fixture
unregistered the service at the end. Repeat with
`AGENTLANE_TEST_LAUNCHD=1 node experiments/browser-jobs.mjs`. The terminal
plist passed a grant and argument round-trip through macOS plutil. The Docker
Engine socket was unavailable at this final service check. The earlier live
terminal queue and PTY recovery tests exercised the worker and container
directly. Terminal service startup through launchd still needs a live engine.

The final source archive contained 19 allowlisted files (155,068 bytes), SHA-256
`932ad6409963deb41d15ca6116c0f90626f97581b94a75c63c3f11454d3c65ab`.
The extracted archive passed setup and restart checks. The navigation,
browser lifecycle and recovery fixtures passed on the revised capture path.
See the [operator guide](BACKGROUND-RUNTIME.md) for build commands, permissions,
workspace grants, terminal isolation and worker installation.

All 104 Node tests, the formatter check and the three-page site check passed
locally at final validation. The Node suite includes terminal service grant
serialization. The physical trial still needs a simultaneous completed
background submission and a human keyboard witness.

### Terminal service follow-up

With Docker Desktop available, a temporary real terminal LaunchAgent completed
a queued command after client disconnection. The fixture checked the exact
output, idempotent submission, pause/resume and running cancellation.
`launchctl kill SIGKILL` interrupted a second command. Launchd restarted
the worker and the queue reported `outcome_unknown`; submitting the same ID
again preserved that verdict. The fixture booted out its service and removed its
private queue. Repeat with `AGENTLANE_TEST_LAUNCHD=1 node experiments/shell-queue.mjs "$ENGINE_SOCKET" "$IMAGE_ID"`.

### Cross-workload responsiveness and recovery

A separate headless Chromium process inserted synthetic text and read it back
during two sets of three complete background workloads. Each set included two
loaded phases and two idle phases per workload. A 30 ms wait separates samples.
The browser workload exercised the two-origin companion and opener-based
handoff. The terminal workload recovered a leased PTY after killing its MCP
runtime. The mixed workload overlapped browser input, a terminal command and a
staged edit, then ran a guest debugger breakpoint. All loaded workloads
completed, and all renderer text readbacks matched.

| Background workload | First idle / loaded p95 | Repeat idle / loaded p95 |
|---|---:|---:|
| Browser sign-in fixtures | 4.32 / 25.50 ms | 5.89 / 2.42 ms |
| Terminal PTY recovery | 3.53 / 1.87 ms | 4.25 / 1.74 ms |
| Chrome, workspace and terminal | 6.54 / 2.54 ms | 6.96 / 2.02 ms |

Percentiles pool samples within each condition and include fixture startup.
Phases varied in duration. The machine was shared, and the first set overlapped
other development work. The browser workload exceeded the 5% target in the
first set. Its repeat did not reproduce the spike. The measurements mix driver
scheduling, IPC and renderer latency. Physical key-to-display latency and the
5% target for real foreground work remain unqualified. Run
`node experiments/load-matrix.mjs "$ENGINE_SOCKET" "$IMAGE_ID"`.
[First set](benchmark-results/2026-12-02/renderer-load-matrix.json) and
[repeat](benchmark-results/2026-12-02/renderer-load-repeat.json).

Three more recovery cohorts each killed 100 separate workers. Every staged
SQLite job reached the expected content, version and terminal state after
reconciliation and duplicate submission. Kill-and-reconcile p95 was 30.95 ms
before the document write, 29.97 ms during checkpoint update and 28.30 ms
just after commit. The 300 successful trials cover these three transaction
boundaries on this Mac. Other failure classes have separate evidence, including
the terminal LaunchAgent preserving an uncertain command for review.
Run `node experiments/transaction-recovery.mjs`.
[Individual recovery timings](benchmark-results/2026-12-02/transaction-boundaries.json).

The local suite now passes 105 tests. Source formatting and site checks passed.
MiniZincIDE 2.8.3's native solver returned 2 from the operator's original and
3 from a separately published version created through MCP. This qualifies a
document-based path for this application. AgentLane still cannot certify the
behavior of arbitrary Accessibility actions or third-party extension commands
on the human's desktop. A private graphical macOS VM was deferred by the
operator. The private Linux display and managed native text surface remain
available independently.

### Chrome sign-in, interactive debugging and an external extension

Chrome for Testing 159.0.8154.6 ran two distinct synthetic sign-in workflows
in a disposable profile. A cooperating application's companion completed its
two-origin redirect and one-time redemption. The primary tab confirmed the
server-backed session through the packaged same-origin status reader. It had
no renderer opener and exchanged no callback messages. The operator path took
control, selected the sign-in origin in the setup UI and used a real renderer
popup in an ordinary tab. A disposable software authenticator registered a key
and signed a fresh challenge there. The fixture independently checked origin,
challenge, RP hash, presence and verification flags, and signature. It never
requested a personal credential. This establishes the browser protocol path.
Physical Touch ID and individual production identity providers remain
unqualified. The new archive contained 19 allowlisted files, 155,788 bytes,
SHA-256 `1604982b6ebc088e2ddc98c0199adc7483be155e550f50c1a03511132f0d5664`.
The setup, opener, signed assertion and restart checks passed on extraction.

The isolated Node debugger started at the first staged source line, stepped to
the next line, returned a backtrace and refused stale input before cleanup.
The Red Hat YAML 2.0.0 server returned an actual document symbol and a proposed
formatting edit from a separate image. The staged text stayed intact and the
fixture refused an ungranted file. An initial resource-pressure refusal was
retained during development. Successful runs used the same admission policy.
The Node suite passed 106 tests, formatting passed and the three-page site check
passed locally. Repeat with `node experiments/live-debug.mjs "$ENGINE_SOCKET" "$NODE_IMAGE_ID"`
and `node experiments/yaml-provider.mjs "$ENGINE_SOCKET" "$YAML_IMAGE_ID"`.
[Configuration and usage](BACKGROUND-RUNTIME.md).
