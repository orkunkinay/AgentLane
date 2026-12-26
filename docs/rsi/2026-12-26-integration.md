# Integration checkpoint, 26 December 2026

Start with the [baseline, design review and research](2026-12-26.md)
and the [recovery, concurrency and onboarding trials](2026-12-26-recovery.md).
The source remains 0.2.0. These are development archives. The installed
extension, native registrations and store submission were left alone.

## What changed the decision

An unresponsive destination previously stalled unrelated clients. The
peer finished within the watchdog in 0/6 attempts before the change and
6/6 after it. Its median time fell from 5,255.5 to 1,065 ms. Keep the
shorter lock around guarded dispatch. Keep independent action receipts,
explicit handback after recovery and a fresh observation before input.
A successful dispatch cannot tell us whether a remote service committed.
The other key failures involved stale ownership across worker loss,
invalid tool arguments reaching a browser and stop controls disappearing
when storage failed. See the linked trials for negative controls and
the limits of each fix.

## Matched workloads

A was b26fe8c and B was 152eb3d. The only subsequent change in the
extension, native and server trees through e2fadae was popup spacing.
The [single round](../benchmark-results/2026-12-26/final-paired.json)
and [repeated workload](../benchmark-results/2026-12-26/final-repeated.json)
preserve ordered observations, hashes, versions and pressure samples.
All 64 scenarios completed with 1,152 captures, 864 inputs and 288 saves
(144 per build). No duplicate, missing or unexpected saves appeared in
the authenticated fixture. The simulated user's draft and selected tab
survived. Both builds passed this workload. Failure injection above
distinguishes them.

Use macOS arm64, Node 24.18.0 and headless Chrome for Testing 159.0.8154.6.
Build the matching native helpers and ZIP for each checkout. For A, stage
`src extension native scripts package.json package-lock.json` from
`git archive b26fe8c` and `experiments` from `git archive 152eb3d` into
a fresh directory. Use the same 152eb3d harness for B. The staging area
without Git metadata reports a null revision. Verify the runtime sources,
all 23 extension members and sampler against the original builds.
Use the same dependencies and an empty report path for each invocation.

```sh
AGENTLANE_TEST_EXTENSION="$extracted_extension" \
AGENTLANE_RELIABILITY_REPORT="$report" \
AGENTLANE_RESOURCE_MODE=conserve AGENTLANE_COUNTS=1,2,5 \
nice -n 9 node experiments/reliability.mjs
```

Run ABBA then BAAB. Repeat in BAAB then ABBA order with
`AGENTLANE_COUNTS=5 AGENTLANE_ROUNDS=2`. Each cell shows A → B in ms,
the median of four runs. Capture p95 is computed per scenario before
taking the median. Total includes setup.

| Rounds | Clients | Renderer | Workload | Capture p95 | Total |
| --- | --- | --- | ---: | ---: | ---: |
| 1 | 1 | Idle | 2006 → 1631 | 536 → 497 | 3916 → 3073 |
| 1 | 1 | Active | 1814 → 2036 | 521 → 518 | 3643 → 3829 |
| 1 | 2 | Idle | 2056 → 1809 | 553 → 514 | 5760 → 4635 |
| 1 | 2 | Active | 2032 → 1905 | 587 → 530 | 4815 → 4770 |
| 1 | 5 | Idle | 3734 → 3840 | 1039 → 1059 | 10985 → 10175 |
| 1 | 5 | Active | 3660 → 3926 | 1004 → 1176 | 10718 → 12458 |
| 2 | 5 | Idle | 7192 → 7188 | 1077 → 1148 | 11701 → 12354 |
| 2 | 5 | Active | 6875 → 7025 | 1093 → 1108 | 10773 → 11680 |

The five-client active result prompted the second experiment. Median
setup went from 6,635 to 8,046 ms in the first series and 3,614 to
4,143 ms in the second. In the latter, input p95 fell from 115 to
104 ms and median ending RSS rose from 1,432,968 to 1,458,680 KiB.
These are small samples on a shared host with overlapping work. The
capture difference shrank with repetition. A general speedup or a
specific cause of the startup cost would require further evidence.

## Idle recovery

Run each revision's `node experiments/browser-idle-recovery.mjs` with
`AGENTLANE_TEST_EXTENSION` set to its extracted ZIP directory and
`AGENTLANE_IDLE_PORT_EVERY=5`. Alternate the released owner, restart
a client every third cycle and check a new process after each controlled
native port disconnect. Verify both server receipts, tab identity, draft
and selection each cycle. Recovery includes status and explicit resume.

- [40fcd3f](../benchmark-results/2026-12-26/idle-ports-40fcd3f.json)
  used `AGENTLANE_IDLE_CYCLES=180 AGENTLANE_IDLE_MS=120000`.
  We cancelled during the next idle interval for the revised deadline
  after 120 verified rounds in 4 h 04 min 55 s. There were 240 saves,
  40 client restarts, 24 port changes and 8 overlaps. Recovery p50/p95
  was 873.5/3,092 ms overall and 1,563/3,312 ms after a port change.
  Summed RSS snapshots spanned 405,584–1,027,056 KiB. The interrupted
  run exited with an abort and missed final close assertions.
- [152eb3d](../benchmark-results/2026-12-26/idle-ports-152eb3d.json)
  used `AGENTLANE_IDLE_CYCLES=15 AGENTLANE_IDLE_MS=60000`.
  All 15 rounds and final closes passed in 933.539 s with 30 saves,
  5 client restarts, 3 port changes and one overlap. Recovery p50/p95
  was 365/1,717 ms. Summed RSS snapshots spanned 882,256–1,019,088 KiB.

Different loads and idle intervals preclude a speed comparison. Forced
port loss does not measure spontaneous suspension or physical input.

## Hosted validation and next work

The [first hosted run](https://github.com/orkunkinay/AgentLane/actions/runs/51977383454)
passed source and extracted tests but Chromium reported no usable sandbox.
[0cfcada](https://github.com/orkunkinay/AgentLane/actions/runs/51978165170)
kept the sandbox enabled and moved browser jobs to Ubuntu 22.04.
An overloaded lease test also failed with STALE_LEASE. A 130 ms pause
reproduced it. Check the exact 99/100 ms boundary with a controlled
clock and keep the independent killed-process test.
[72f13b3](https://github.com/orkunkinay/AgentLane/actions/runs/51978524315)
then exposed a 609.58 px initial disclosure against a 600 px cap.
e2fadae tightened margins and padding, retained the text and type sizes
and added fallback font coverage. Local initial height went from 596.64
to 574.64 px. The packaged setup check, 12 site previews and all 975
local tests passed. The same 23-file archive (SHA-256
`7cf95e743a0754112587a7519fa0df3011390c0049a5cb4d975963059d951fbe`)
passed the MCP navigation probe, emergency stop, dropdown and recovery
checks. Type checking, formatting, platform inventory and release checks
also passed. Consult the exact revision's Actions run for hosted results.
A queued job supplies no evidence.

1. Check the final hosted Linux and macOS jobs. Recheck the popup with
   installed fonts and zoom before making any release decision.
2. Repeat the five-client trial on a quiet host. Measure startup stages
   separately from steady captures and compare memory over longer runs.
   Keep independent receipts and a concurrent human draft as gates.
3. Finish an uninterrupted long idle run and add natural worker eviction
   to the forced disconnect trials. Retain manual review when all
   recovery writes fail or an action's outcome is uncertain.
4. Use the headed observer protocol in [validation](../VALIDATION.md)
   on a dedicated desktop before making claims about focus, keyboard,
   pointer or Spaces. Real shared accounts can still conflict server-side.
