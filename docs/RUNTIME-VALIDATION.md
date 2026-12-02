# Background runtime engineering report

## Outcome

A common MCP connection can now operate an owned Chrome tab, persistent staged
documents, an offline container shell, a separate Linux graphical workspace and
a narrowly granted macOS window-metadata observer. The existing browser bridge
continues to own browser routing and its eight public tools. The local worker
executes versioned document jobs after client disconnect. The VS Code extension
provides human controls over staged work and registered runtime connections.

The source is a developer preview. Production qualification remains open for
arbitrary applications, complex authentication, real-world editing sessions and
the full physical acceptance matrix. The store release and installed clients
have independent capabilities. [Setup and operator controls](BACKGROUND-RUNTIME.md).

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
(about +0.14%). This is a synthetic event-loop scheduling probe. Human editor
latency and the requested under-5% foreground responsiveness target remain
unmeasured. [Raw samples](benchmark-results/2026-12-02/staged-jobs.json).

A separate offscreen Core Text benchmark rendered 20 synthetic documents with
22.96 ms median and 24.94 ms p95 end-to-end PNG generation. The mixed runtime
fixture verified concurrent operations in Chrome, SQLite and an isolated shell
in one timed sample of 752 ms. It also ran selected staged test files in a fresh
offline Node container. These figures are descriptive samples on one host.

## Verified implementation boundaries

| Component | Exercised path | Remaining boundary |
|---|---|---|
| Chrome | Real extension, native messaging, Unix socket and MCP. Roles, screenshot tokens, renderer hover, rich text, same-document HTML drag, same-origin plain-text download and text attachment. A synthetic server received the upload body once. | Binary disk transfers, unmapped native controls, opener-dependent sign-in, native drag gestures and arbitrary sites need separate implementations or validation. Browser/account state is shared. |
| Staged workspace | Separate connections rejected stale edits. A killed worker rolled back an incomplete transaction. Exact-step approval receipts, operator-required review, pause, cancellation and takeover have regressions. | Staged jobs support versioned text edits. A submitted browser workflow or shell command cannot continue from this queue. |
| Git | Imported selected regular blobs. Export created an independent branch and preserved both a dirty human worktree and a different staged index. Repeated identical export reconciled; divergent export failed. | Human integration is explicit. No checkout-wide merge or arbitrary repository build runs on the host. |
| VS Code and language tools | Staged extension package, real installed Electron Node SQLite, real TypeScript diagnostics, definitions, references and symbol searches against synthetic staged files. | The sidebar, active-buffer capture, review and version-checked editor apply require full graphical extension-host acceptance. Live debugging, arbitrary language servers and third-party extension commands remain open. |
| Terminal | Real local engine. Non-root UID, read-only root, empty IPv4 routing table, ephemeral scratch, stderr and exit codes, output limits and cancellation. Real PTY retained shell variables, rejected stale input and inspected a paused Node program through its in-container debugger. | The engine and image are trusted. Per-container limits do not cap other user tools. PTY recovery after losing the controlling MCP process is unsupported. |
| Virtual display | Real Xvfb and xterm. Separate display, cookie, screenshot, X11 input, application outcome, stale-token rejection, process freeze, resume and cleanup. A real second MCP client was denied concurrent ownership, reclaimed the paused container after disconnect, read its retained file, rejected an old frame and verified final deletion. | Linux environment only. Mac apps and authenticated Chrome do not share its process namespace or login state. |
| Native macOS | Public window geometry for an operator-selected process lifetime and window ID. A never-ordered synthetic AppKit window returned its dimensions. The ScreenCaptureKit and AX paths compiled; the process reported both TCC permissions denied. Single-use capture grant and expiry tests passed. Pointer, frontmost PID and clipboard change count matched at the two endpoints. | Endpoint comparisons are weaker than continuous observation. Window IDs do not identify documents. Protected pixel and AX role success paths still need a permission-granted machine. Generic native AX mutations and macOS Space isolation remain unqualified. |
| Human control | Stdio tests exercised registry pause, resume and action history. A private state-directory marker blocks new managed dispatches. VS Code exposes job, ownership and connection controls. | The firewall is application admission control. In-flight effects can finish. It does not mediate unrelated same-user processes. Foreground escalation is human-operated. |

During development a navigation probe also missed its expected iframe recapture
on one run. The same probe passed on subsequent runs with its original assertion.
That timing failure remains relevant to the browser check/dispatch boundary.

## Outstanding acceptance

Physical simultaneous typing across the full matrix, live VS Code debugging,
external-app mutation and capture permissions, OS authentication sheets, foreground
clipboard attribution, battery/GPU and network contention, intervention rates
per 100 tasks, and equivalent cross-product baselines require further evidence.
No universal zero-interference, 99% recovery or foreground latency guarantee
is established by these tests. [Physical test protocol](PHYSICAL-ACCEPTANCE.md).


## Verification and implementation history

The Node suite passed all 94 tests. Formatting, static site validation, the
navigation-enabled browser fixture and extracted extension setup passed locally.
The published build was not updated. The real Docker display reconnect test
runs separately from the Node suite. The setup guide lists the commands for
repeating these measurements with disposable fixtures.

| Commit | Change |
|---|---|
| `f2924f2`, `c63980a` | Operator-configured application routing and shared dispatch checks |
| `2f86458`, `a2f40b1`, `0c951f8` | Durable staged jobs, worker recovery and version-specific approvals |
| `e80de9b`, `7228ed6`, `7dd2de6` | VS Code buffer integration, language queries and independent Git review branches |
| `584c30f`, `8741528` | Isolated PTYs, tests and debugger exercise |
| `3d9290a`, `1495ef8` | Control Center runtime controls and resource budgets |
| `150fb6b`, `8bc8d52` | Isolated graphical execution and exclusive reconnection |
| `30dba9f`, `0592e53` | Native capture grants and target-scoped Chrome document actions |
