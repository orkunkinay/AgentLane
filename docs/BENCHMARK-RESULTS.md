# Guarded browser reliability results — 2026-11-18

This pass reproduced baseline `3e679f3` before changing behavior: 80 tests,
MCP/navigation, recovery and all ten 1/2/5/10/20-client scenarios passed, confirming
76 synthetic authenticated effects. Local raw data is retained below. No competitor
performance or universal physical-isolation claim follows from these measurements.

Environment: Apple M4 Pro, macOS Darwin 24.5.0, Node 24.18.0, MCP SDK 1.32.2,
Chrome for Testing 159.0.8154.6, unreleased extension source 0.2.0. Worktree/source
hashes identify the timed code; some documentation/test work ran concurrently and
normal workstation activity was not controlled. No dedicated benchmark machine,
randomized ordering or independent-trial latency confidence interval is claimed.
The main matrix predates the final witness-shape/release-persistence patch; later
lifecycle/unit tests and two repeat matrices exercise that patch. No hot-path speed
improvement is inferred from these different snapshots.

## Functional concurrency and descriptive timing

Final headless matrix: all ten scenarios passed, 76 distinct authenticated synthetic
commits, preserved human selected tab/input, no duplicates and zero owned sessions
after cleanup. Actual SDK stdio, broker socket/native framing and extension CDP are
used. Synthetic Lax authentication is recognized without cookie export. Renderer
activity is a surrogate, not a person. Four screenshots per client are correlated.

| Clients | Activity | Baseline screenshot P50 / P95 ms | Guarded P50 / P95 ms | Guarded scenario ms | Ending sum RSS MiB |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | idle | 209 / 213 | 202 / 213 | 979 | 1033 |
| 1 | renderer-active | 196 / 212 | 199 / 211 | 987 | 1040 |
| 2 | idle | 356 / 377 | 354 / 369 | 1748 | 1227 |
| 2 | renderer-active | 360 / 372 | 348 / 375 | 1722 | 1219 |
| 5 | idle | 917 / 969 | 902 / 959 | 4309 | 1749 |
| 5 | renderer-active | 911 / 979 | 889 / 930 | 4221 | 1763 |
| 10 | idle | 1827 / 1955 | 1811 / 1942 | 8525 | 2644 |
| 10 | renderer-active | 1826 / 1955 | 1794 / 1959 | 8496 | 2616 |
| 20 | idle | 3661 / 3859 | 3645 / 3839 | 17166 | 3980 |
| 20 | renderer-active | 3644 / 3845 | 3599 / 3708 | 16904 | 3733 |

Additional headless repetitions at 1/2/5/10 clients passed 36 effects each (72
additional effects). The following summarizes three runs' scenario-level screenshot
medians; it is not a pooled independent screenshot distribution.

| Clients | Activity | Median of run P50s ms | Minimum–maximum run P50 ms |
| ---: | --- | ---: | ---: |
| 1 | idle | 202 | 198–203 |
| 1 | renderer-active | 196 | 192–199 |
| 2 | idle | 354 | 339–358 |
| 2 | renderer-active | 353 | 348–362 |
| 5 | idle | 902 | 886–911 |
| 5 | renderer-active | 909 | 889–909 |
| 10 | idle | 1808 | 1792–1811 |
| 10 | renderer-active | 1811 | 1794–1811 |

Two process-tree snapshots sum RSS and lifetime-average CPU for owned browser/native/
MCP processes. RSS can double-count shared pages; it is not peak physical memory.
Lifetime CPU is not interval utilization. Background validation load can affect
wall-clock latency. These observations cannot establish efficiency gains. A separate
interval/peak/leak study and randomized repeated baseline runs remain needed.

The existing benchmark CLI smoke also completed screenshot and click groups with
three measured samples each (one warmup): zero attempted-call failures. Screenshot
P50 was 192.45 ms; click P50 4.64 ms. Native comparator samples were unavailable,
not failed or replaced with another backend. This tiny smoke test is not a performance
claim. [Calculated summary](benchmark-results/2026-11-18-guarded/micro-summary.csv).
Reproduce with `npm run bench -- micro --samples 3 --warmups 1 --operations screenshot,click --port 0 --out artifacts/benchmarks/new-smoke`.

## Headed acceptance and contamination

All eight headed functional workloads at 1/2/5/10 clients passed (36 synthetic
commits). **The final desktop observation is NEEDS_REVIEW**, not a clean isolation
pass: six intervals had no recorded changes, while two contained 49 pointer changes,
one foreground-app change and two foreground-window changes in aggregate. Space
notifications were zero. An earlier exploratory run also had one interval containing
52 pointer changes; it is not a clean run either. Aggregate counts cannot attribute
these changes to a person, the agent, setup or another application. They are neither
silently discarded nor classified as confirmed agent interference.

The separate headed adversarial-modal fixture measured zero foreground application,
window, pointer and Space changes during its bounded 1.2-second interval. Its
script attempted alert/confirm/prompt/print/popup, blob download, fullscreen, location,
microphone and pointer lock. All tested protected features were suppressed/refused;
file chooser/auth handling and explicit handback also passed. The forbidden-origin
server received zero redirect/frame/form requests. This is narrow evidence, not
coverage of all browser/OS surfaces. Notifications, native color/date controls,
security interstitials, child-frame lifecycle recovery and physical displays remain
outside the certified scope. Observer sampling is 10 ms and can miss shorter changes.

**Actual physical-human acceptance remains pending.** The finite count-only observer
never records keys, titles, coordinates or raw desktop identifiers. Physical mode
permits deliberate tab/app/Space changes and requires an operator's action notes and
attestation for causal review. Do not reuse historical human reports for this source.
See [physical protocol](PHYSICAL-ACCEPTANCE.md).

## Real faults and operation effects

- Actual extension-worker Stop/global loss: same live target reconciled, mandatory
  popup handback, old frame rejected, no recovery navigation/replay.
- Actual renderer Page.crash: explicit failure without foreign ownership.
- Actual graceful Chrome close/relaunch with session restoration: synthetic cookie
  recognized, but session witness cleared; no target adoption and logical recovery
  returned SESSION_RECOVERY_FAILED. Nine test pages existed after restoration;
  this count is not exact resource survival.
- Actual own-browser SIGKILL/relaunch: no ownership adoption, safe failure.
- Existing native/MCP restart and five mutation acknowledgement-loss cases passed;
  message/record/order/form/delete each committed once. Form loss occurred before
  server commit, other four after commit, all before client acknowledgement. No
  automatic replay occurred. Arbitrary sites do not gain exactly-once semantics.

Extension reload/update, machine restart, every possible fault timing and extended
real-client/physical-human workloads are not all measured. Safe failure is reported
honestly rather than claimed as seamless Chrome restart restoration.

## Validation, packaging and retained failures

83/83 tests pass on Node 24.18.0 and Node 22.13.0. Setup/takeover, approved cross-origin
select, MCP navigation, recovery, boundary and actual lifecycle tests passed.
The final local ZIP has 18 allowlisted files and SHA-256
`533108d09510428e663caa3e14fd073de0c3fd7077393fe1c92cfb18ce527b7d`;
its extracted setup flow passed. This is not the submitted 0.1.1 archive.
Site/style/whitespace and desktop/mobile visual checks passed; current setup/store
preparation captures use synthetic data. CI jobs were added but no new hosted result
is claimed. No new source was pushed or installed in personal Chrome by this pass.

Retained failures: Fetch-only sandbox allowed dialogs/popup/download; worker-object
restart-event oracle was invalid; initial lifecycle capture was temporarily unavailable;
strict policy blocked a previously unapproved select iframe; an incomplete witness
unit fixture failed shape validation; desktop repeats were contaminated. Fixes did
not disable origin/focus/ownership checks. See [report](IMPLEMENTATION-REPORT.md).

## Raw synthetic evidence and reproduction

- [baseline.json](benchmark-results/2026-11-18-guarded/baseline.json)
- [concurrency.json](benchmark-results/2026-11-18-guarded/concurrency.json)
- [headed.json](benchmark-results/2026-11-18-guarded/headed.json)
- [repeat2.json](benchmark-results/2026-11-18-guarded/repeat2.json)
- [repeat3.json](benchmark-results/2026-11-18-guarded/repeat3.json)
- [lifecycle.json](benchmark-results/2026-11-18-guarded/lifecycle.json)
- [modals-headed.json](benchmark-results/2026-11-18-guarded/modals-headed.json)
- [mutation-recovery.json](benchmark-results/2026-11-18-guarded/mutation-recovery.json)

```sh
npm ci
npx playwright install chromium
npm test
node experiments/browser-boundaries.mjs
node experiments/lifecycle.mjs
node experiments/setup.mjs
node experiments/dropdown.mjs
AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser
npm run test:recovery
npm run test:reliability
```

Run headed observation only with the finite observer/protocol in
PHYSICAL-ACCEPTANCE.md. All fault injection targets disposable profiles. Baseline
and earlier 0.2.0-pass measurements remain available in the prior Git revision and
`docs/benchmark-results/2026-11-18/`; they are not overwritten or promoted to new
physical evidence.

## Reproducible external comparisons — additional 18 November 2026 campaign

The new [comparative evidence index](benchmark-results/2026-11-18-comparative/README.md)
preserves raw rows, source/artifact pins, failures, statistics and locally viewable
reports. It adds to the historical results above. Reproduce with:

```sh
npm run benchmark:all
```

The primary campaign passed 150 independent trials across AgentLane, Playwright MCP,
Chrome DevTools MCP, Browser Use and Stagehand. AgentLane was slower in the tested
screenshot workload (one/two-client median 180.12/271.72ms; see the index for equivalent
boundaries, all competitors and confidence intervals). Supplemental actual-fault,
mutation, 20-task and headed campaigns are separately identified and underpowered.
Agent-Lanes remains NOT_TESTED because its desktop-wide installation cannot safely
be automated in this disposable harness. One Stagehand renderer-fault read timed out
and remains ERROR; probe PASS never means recovery. Physical-human acceptance and the
full default matrix remain unexecuted. [Methodology and commands](../benchmarks/README.md).

A subsequent [five-task campaign](benchmark-results/2026-11-18-comparative/five-measured/comparison.html)
passed 50/50 additional independent trials (ten per runnable implementation). Its
separate source revision, medians and intervals are recorded in the evidence index.
AgentLane's five-task screenshot median was 554.42ms [551.86, 560.42]; this is not
a full-task latency or physical-human interference measurement.
