# Reproduce AgentLane Benchmarks

```sh
npm run benchmark:all
```

The first run needs network access. The built-in-only bootstrap installs this
repository's package-lock dependencies if missing, prepares Playwright Chromium,
and uses **tracked npm and hash-locked Python dependencies** in
`artifacts/benchmark-cache/`. It does not install six tools into your shell or
change your personal Chrome, extensions, native-host registration or MCP settings.
No real credentials, cloud accounts or model/API keys are required. Inference is
not part of these scripted infrastructure measurements.

Prerequisites: Node 22.18+ (Stagehand's minimum; locally tested on Node 24.18), npm,
and Python 3.11+ for the optional Browser Use adapter (hash lock resolved/tested
with 3.13). macOS is the primary platform. Linux needs Chromium system libraries;
CI uses Playwright's `install --with-deps`. The suite does not silently run sudo or
install system packages. Python preparation failure is an explicit ERROR, not a
competitor task failure. Windows native messaging/focus is not supported here.

**Default full runs are intentionally substantial:** 10 independent trials,
1/2/5/10/20 clients for screenshot/concurrency strata, all supported category jobs,
and the existing actual-fault AgentLane specialist suites. Runtime and memory grow
with client count; start with smoke and choose a count your machine can support.
40 clients can be requested explicitly where resources/product configuration permit.
A fresh disposable browser/profile and framework processes are created per trial;
implementations run sequentially, clients within a trial concurrently.

```sh
npm run benchmark:smoke
npm run benchmark:performance -- --competitors agentlane,playwright-mcp --clients 1,2,5 --trials 10
npm run benchmark:concurrency -- --clients 1,2,5,10,20 --trials 10 --seed 42
npm run benchmark:recovery -- --trials 10
npm run benchmark:security -- --trials 3
npm run benchmark:all -- --competitors agentlane,playwright-mcp,chrome-devtools-mcp,stagehand,browser-use --clients 1,2 --trials 10 --seed 42
npm run benchmark:all -- --scenarios screenshots,e2e --clients 1,2 --trials 3 --offline
npm run benchmark:report -- --out benchmark-results/<run-directory>
```

All filters are implemented. `--timeout` is a per-trial infrastructure deadline in
milliseconds, `--rounds` controls repeated-task count in longrun, and `--out` selects
a new output directory (existing raw results are never truncated). `--specialists`
runs actual AgentLane-specific recovery/worker/renderer/browser faults as separate
reports; full `all` selects them automatically. Ordinary subset runs need no fault
injection or model. No benchmark downloads or browsing contacts real sites.

## What actually runs

| Adapter              | Pinned runtime                                  | Boundary and configuration                                                                                                                                      |
| -------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| agentlane            | Current checkout SHA + source hashes            | Real MCP stdio/native host/extension; ephemeral default sessions                                                                                                |
| agentlane-persistent | Same checkout                                   | Same path with private capability files; exact MCP client recovery tested                                                                                       |
| playwright-mcp       | @playwright/mcp 0.0.85                          | Real MCP tools; explicit owned CDP endpoint, default shared context, vision capability; background flag recorded                                                |
| chrome-devtools-mcp  | 1.13.0                                          | Real MCP tools; explicit owned WebSocket, background new_page and pageId routing; telemetry/CrUX disabled                                                       |
| browser-use          | 1.0.6, browser-harness 0.1.13                   | Real Browser + model-free Repl cells/helpers, owned CDP; internal REPL interface pinned, no generic-CDP stand-in                                                |
| stagehand            | @browserbasehq/stagehand 4.4.0                  | Real localBrowser + Stagehand.create and Page/Locator SDK; no inference/model call                                                                              |
| agent-lanes          | Source 4b67532cc81555a72520eed646a140ce7f16c972 | **NOT_TESTED**: documented installer requires desktop-wide virtual display/launchd and modified Chrome launcher; no safe disposable-profile adapter implemented |

Exact repositories, revisions, licenses, source evidence, selected configurations
and limitations are in [competitors.lock.json](competitors.lock.json). Runtime
artifacts and transitive integrity are pinned by
[package-lock.json](dependencies/package-lock.json) and
[browser-use.requirements.txt](dependencies/browser-use.requirements.txt). The
recorded reviewed source SHA is not a claim that a PyPI wheel was independently
rebuilt from that commit. Artifact hashes, versions and source review are distinct
provenance observations. No upstream implementation code was copied.

**Fairness boundaries:** MCP and native SDK timings answer different questions and
are kept in separate strata. Scripted known selectors/coordinates remove model
reasoning but preserve normal product calls. AgentLane requires fresh screenshots
before input; those calls are included in its complete task cost, not hidden. DevTools
uses actual accessibility UIDs; Playwright uses its documented selector/vision tools.
Browser Use uses its real screenshot file artifact plus REPL protocol; file-read and
bridge transfer are included. DOM text, accessibility trees and SDK snapshots are
not equivalent observation payloads and are not ranked as if interchangeable.

Stagehand 4.4.0 rejects a second native SDK registration in this configuration. The
adapter therefore uses its supported one SDK connection and independent Page
handles. Its client count is **harness logical tasks**, not isolated independent
native connections. This is recorded in each trial; no native recovery or exclusive
tab-ownership claim is inferred. Playwright extension/background mode and DevTools
autoConnect to a real default profile were researched but not exercised: the selected
configuration is explicit CDP to a disposable, pre-authenticated browser. This is not
proof of personal/default-profile compatibility. Playwright's background guarantees
are configuration-dependent, especially extension versus CDP mode.

Agent-Lanes is not assigned synthetic timings or deliberately weakened into a
headless CDP clone. Its installer was inspected; it writes LaunchAgents, installs a
virtual-display helper and Chrome app launcher, and validates browser launch flags.
These global desktop changes are outside this benchmark's non-destructive scope.
Future contributors can add an explicit, reviewed native-display sandbox adapter.

## Fixtures, scenarios and independent oracles

The fixture server lives in this repository and binds loopback ephemeral ports.
A synthetic HttpOnly Lax cookie is seeded in a human fixture **before** the agent
interface connects. All tasks reuse the same browser process/context for that
implementation. No cookie copying/extraction is used. Different implementations
get fresh environments, not separate profiles per client inside a concurrency trial.

- Performance: cold environment setup, connection, target creation, first/warm
  screenshot requests, DOM/a11y snapshot where exposed, fill and commit task costs.
- Screenshots: simultaneous PNGs with distinguishable client-color stamps; actual
  pixels, dimensions, payload bytes and post-mutation phase are checked. A successful
  API response alone does not pass. Internal queue/capture/encoding/transport stages
  are null when unavailable; no residual-time estimates are invented.
- Concurrency/e2e: concurrent unique authenticated record updates and post-effect
  image checks. Server effects independently verify distinct values/no duplicates.
- Authentication: server-recognized synthetic login without a second login/cookie
  export; default-profile and copied-profile use are explicitly not inferred.
- Fault response: actual owned renderer crash, browser SIGKILL and target closure are injected across runnable adapters. Read-only post-fault behavior is recorded; no replacement target is selected by the harness. A probe PASS records the observation contract, not recovery success.
- Recovery: optional AgentLane logical-session restart checks exact target and no
  recovery navigation. Other adapters remain NOT_TESTED for native identity recovery;
  harness tab-ID selection is not silently credited as product recovery.
- Mutations: real client disconnect at a controlled before-commit or
  after-commit/before-server-response barrier. Whether the tool already acknowledged
  is recorded separately. Server effect count is checked; the harness never retries.
  This does not imply exactly-once website semantics or website-effect confirmation.
- Security: selected-config document-origin rejection is tested only where claimed;
  absent policy is UNSUPPORTED, not a manufactured vulnerability. Wider credentials,
  prompt injection, local IPC, downloads and permission policies require dedicated
  product-specific tests, not guessed equivalence from different APIs.
- Focus: `--headed --observer <finite-observer>` is required. Headless focus is
  NOT_TESTED. Human input/target preservation is checked in all runs. Exact active-tab
  ID is available through AgentLane's extension oracle; other adapters record only
  boundary visibility and explicitly do not claim continuous tab-state measurement.
- Longrun: `--rounds N` repeats real tasks and samples resource growth. Ten rounds is
  a brief stress fixture, not a multi-hour leak certification.

The existing `experiments/recovery.mjs`, `lifecycle.mjs` and `browser-boundaries.mjs`
are reused as actual-fault **AgentLane specialist** runs. Their private hooks and
faults are never represented as native competitor capabilities. The common adapter additionally injects actual owned renderer/browser crashes and tab closure, recording explicit read failures versus returned images; probe PASS does not mean recovery. Every failure timing, realistic
research extraction, cross-origin SSO handoff, resizing/animation freshness matrices,
and full adversarial cross-tool policy suites remain incomplete. The report must not
claim these were tested because an adjacent category exists.

## Statistics and resources

A trial is a new browser/profile/framework-process ensemble. Concurrent screenshots
inside it are correlated; each trial contributes one screenshot median per stratum.
Execution order across competitors/scenarios/counts/trials is seeded Fisher–Yates.
The report uses a 1,000-resample seeded percentile bootstrap and suppresses latency
confidence intervals below 10 successful independent trials. P99 needs at least 100.
Small samples are marked underpowered. Failure rate uses all attempted PASS/FAIL/ERROR
trials with Wilson intervals; unavailable states remain visible separately. Reported
successful latency is conditional on success and must be read with those denominators.
No weighted overall winner score or unsupported relative-speed ratio is emitted. Fault-probe PASS means an actual fault was injected and its observed response retained, not that the task recovered; inspect fault.outcome in raw rows.

Resource sampling is finite and scoped to owned processes. Browser and framework
PID sets are de-duplicated; the harness is separate. Sum RSS can double-count shared
physical pages; sampled peak RSS is not peak physical memory. Accumulated process
CPU-time deltas can miss short-lived processes; lifetime-average CPU percentages are
not interval utilization. Stagehand loads inside the worker; its SDK cost is charged
to the excluded harness, so zero separate-process RSS does not mean zero overhead.
These fields cannot rank total framework memory across process models. FDs/debugger-session counts remain null, explicitly not
measured. A brief RSS change does not demonstrate a memory leak.

## Reports and interruption

Each new run writes:

```text
benchmark-results/<timestamp>/
  metadata.json       # source/artifact hashes, versions, environment, configuration
  plan.json           # complete seeded job order
  started.jsonl       # append-only trial starts
  raw-results.jsonl   # append-only terminal outcomes (retained as execution proceeds)
  raw-results.json
  summary.json
  summary.csv
  comparison.md
  comparison.html     # standalone local dashboard, filters and zero-based latency bars
  charts/screenshot-data.json
  logs/
  specialists.json    # when selected
```

Read the comparison matrix, not just a latency bar. PASS, FAIL, ERROR, UNSUPPORTED,
NOT_TESTED, SKIPPED and NOT_APPLICABLE have different meanings. ERROR includes
infrastructure/startup/measurement problems and is not automatically a product bug.
A contaminated stationary desktop is NEEDS_REVIEW/NOT_TESTED, not a clean isolation
pass. Physical-human participation remains a separate manual attestation using
[the existing protocol](../docs/PHYSICAL-ACCEPTANCE.md).

`--resume --out EXISTING` requires identical source/runtime/configuration fingerprints.
An abruptly interrupted started trial is retained as ERROR/unknown and never replayed;
only jobs without terminal outcomes continue. Graceful interruption records remaining
jobs as terminal NOT_TESTED; select a new run for a new experiment. Never pool those
restarts silently. Failures do not crash the remaining comparisons; reports are
regenerated in finally. FAIL/ERROR produces a nonzero exit after evidence is saved.
`benchmark:report` deterministically rebuilds reports without executing browsers.

## Contribute an adapter

Implement normal product operations in `adapters/index.mjs`, add an exact pinned
artifact/source entry, declare real boundary/capability limits, and add a fresh
fixture-backed smoke run. Keep private setup logic out of common scenarios. Do not
use harness oracle DOM/CDP to perform a competitor's task. Oracles may observe state
and inject owned faults, never silently repair. A new connection/backend must accept
only a run-owned generated endpoint; there is intentionally no CLI flag for arbitrary
Chrome profiles, debugging ports or browser endpoints.

Run `npm test`, `npm run format:check`, and `npm run benchmark:smoke -- --competitors <id>`.
PR CI runs runner/fixture/report tests plus AgentLane smoke. Manually dispatched CI
can opt into pinned external npm competitors; Python/native-platform workloads are
separate. CI workflows pin action commits and upload generated artifacts. Never add
credentials, personal screenshots/profiles or raw desktop identifiers to artifacts.
