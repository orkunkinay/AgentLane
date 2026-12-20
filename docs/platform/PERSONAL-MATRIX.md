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
| `authority` | 19 | Stop, stale settings and handback, navigation before input, witnessed clicks, pause and interruption, child tabs, late reads |
| `capacity` | 14 | Admission under socket pressure, independent resume budgets, cancellation, journal limits, capture bounds, shared tabs |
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
40 cases twice. [Both complete reports](results/personal-matrix.json) retain
failed cases, flags, revisions and extension hashes.

| Source | Passed | Sum of case durations | Findings |
| --- | ---: | ---: | --- |
| `7179578` | 38/40 | 484.532 s | Fixed transient burst did not exhaust the allowance. A peer's first capture was refused during navigation. |
| `7f4e471` | 40/40 | 647.803 s | All three pressure modes observed owner refusal. The restart and handoff scenario completed. |

The first run did not record per-click timing for the failed burst. The original
27 attempts could all be admitted if refill added three units over half a second.
The revised fixture requires measured owner refusal within 96 stale-frame clicks
and six seconds. It still fails if pressure cannot be demonstrated. The capture
change releases compositor capacity while waiting briefly for the first document.
See [the algorithm](../ARCHITECTURE.md) and [race tests](../../test/lane.test.js).
The second run took longer. Host load varied and the workloads changed, so the
timings do not isolate the cost of either change.
