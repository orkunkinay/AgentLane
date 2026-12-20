# Synthetic human responsiveness

Current invocations write new private reports under the ignored
`artifacts/platform/attention-latency-<unique>/report.json`, with the absolute path printed
once on stderr. Report directories are mode 0700 and files mode 0600. Existing
linked results below are reviewed historical snapshots. Running the command does
not modify them. Publishing a reviewed report is a separate operator action.
Without the historical Git object, the command records `baselineAvailable: false` and runs candidate-only trials. `--prepare-only` works outside Git and starts no browser or listener. A candidate-only report cannot establish a comparative improvement.


The prepared fixture compares pinned baseline `853520d` and the current working source with three paired repetitions. It counterbalances revision order as baseline/candidate, candidate/baseline, baseline/candidate. Each revision uses a fresh disposable Chrome profile, extension, native host and three personal MCP clients. Both run the same three rounds of screenshot plus visible Mark click per owner, checked against server receipts and visible counters. No inference or physical user interaction is involved.

Before launching measurements, reserve an exclusive local benchmark window through the coordinator. Run `node experiments/attention-latency.mjs`. `--prepare-only` verifies baseline extraction and configuration without opening a browser or listening on a network socket. The baseline is extracted through `git archive` into temporary storage and uses the installed dependency tree. No historical checkout or personal installation is changed.

Every trial collects a two second idle reference, then agent pressure. A human renderer surrogate repeatedly writes its draft while independent browser commands execute. Playwright round-trip fill times measure browser/harness responsiveness. A twenty millisecond timer inside the human page measures callback delay independently of the Playwright command queue. Separate in-page DOM update duration includes a layout read. Each phase retains raw samples and median, p95 and maximum. Idle and pressure have different durations, so sample counts are not directly comparable.

Chrome process CPU snapshots record CPU time for processes present at both boundaries, with a churn flag. Harness CPU, host load and free memory are captured separately. Host load cannot identify unrelated work, and process snapshots cannot account for exited Chrome processes. The fixture records uncontrolled external host activity as unknown. It measures tab activation events after the intentional human-tab setup, exact website effects and refusals. Any failed cell remains in JSON and makes the benchmark return a nonzero status.

The candidate source can contain concurrent uncommitted changes and records that state. The coordinator must freeze runtime edits during execution for a reproducible candidate. The result file records the candidate commit and baseline full hash. Pinned source and identical fixtures improve comparability, but shared host activity can still contaminate latency. This finite run cannot establish physical pointer, keyboard, clipboard, application focus or Space isolation. Those fields remain null.

Measurements completed on 19 December 2026 using macOS arm64, Node 24.18.0 and Chrome 159.0.8154.6 with fourteen logical CPUs. The candidate was `4d2c82ce5199fd600c33f92b4482b44eaf3ce80a`. Tracked runtime files were unchanged during the coordinated window. The dirty flag records untracked benchmark and research files. A small test-model download ran concurrently, with possible network and disk interference. Ordinary host activity remained uncontrolled. One minute host load at trial start ranged from 25.8 to 29.6, so these results are potentially contaminated and cannot attribute changes to AgentLane alone.

All fifty-four website effects completed exactly once, every owner produced three receipts, and no tab activation was recorded. No workload failure or refusal occurred. Chrome process churn was absent in the sampled intervals. Matched-process Chrome CPU consumption during pressure ranged from 0.69 to 0.87 CPU seconds. All raw samples, failures, CPU snapshots and host observations remain in [the result](results/responsiveness.json).

| Paired repetition | Revision | Pressure duration ms | Human fill median / p95 ms | In-page timer p95 ms |
| --- | --- | --- | --- | --- |
| 1 | Baseline | 1,556 | 21.0 / 70.4 | 11.7 |
| 1 | Candidate | 1,488 | 12.3 / 105.0 | 18.9 |
| 2 | Candidate | 1,717 | 18.4 / 128.6 | 22.6 |
| 2 | Baseline | 1,672 | 18.5 / 107.6 | 28.3 |
| 3 | Baseline | 2,056 | 23.2 / 296.4 | 37.8 |
| 3 | Candidate | 2,003 | 34.3 / 146.5 | 24.1 |

Idle fill medians also varied substantially, from 6.4 to 37.7 milliseconds on baseline and 8.1 to 16.3 milliseconds on candidate. Pressure timer tails and wall timings move in different directions across matched repetitions. The evidence supports preserved functional concurrency in this fixture. It does not demonstrate an overall responsiveness improvement or regression. Three short repetitions and substantial host load are insufficient for a causal performance conclusion. The separate injected telemetry experiment establishes that removing synchronous sampling removes that specific event-loop delay, which this browser workload does not isolate.

A future qualification should run under a quieter verified host envelope, add more paired repetitions and retain both cold and warmed telemetry cohorts. No scheduler change is justified by this noisy result alone.
