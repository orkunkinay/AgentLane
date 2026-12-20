# Continuous collection pool

Current invocations write new private reports under the ignored
`artifacts/platform/pool-hol-<unique>/report.json`, with the absolute path printed
once on stderr. Report directories are mode 0700 and files mode 0600. Existing
linked results below are reviewed historical snapshots. Running the command does
not modify them. Publishing a reviewed report is a separate operator action.


The trusted worker runner `runPool(fleet, config, {signal,beforeClaim,onEvent})`
maintains independent slots up to the configured capacity. A completed slot can
claim the next eligible job immediately while a slower slot remains active.
Queue capacity, exclusive resource reservations and lease validation still apply
inside each worker. Idle slots wait at most one second and wake when another
slot completes. They never replay an unknown attempt.

`beforeClaim()` is a trusted asynchronous private-gateway liveness check. It runs
before each claim and has a five-second timeout. A failure stops admission,
aborts active workers, and waits for every worker to settle before throwing.
The check itself must perform no consequential operation. Cancellation similarly
stops and drains all slots before returning `{worked,stats}`. Work that already
crossed dispatch may retain an unknown outcome. The worker's existing lease
heartbeats and all execution checks remain active.

`onEvent` receives content-free slot events with type settled, pressure or idle.
Settled events include the job's opaque ID and state. It receives no arguments,
URLs, result contents or raw browser errors. Operators must choose IDs that do
not encode private data. Callbacks have a five-second timeout. Treat callback failures as operator failures. The
`createPoolRunner(execute)` helper is for trusted synthetic tests and scheduling
trials and is not a package export or job configuration option.

Linux admission samples cgroup v2 memory limits/current usage and CPU quotas for
the current cgroup and ancestors. It uses the narrowest limits, with local memory
and CPU stall measurements. Complete accounting ignores host-wide load.
Ancestor resource ceilings apply, while leaf PSI avoids treating unrelated sibling
workload pressure as the worker's own CPU saturation. Other platforms retain
host sampling. [Incomplete Linux accounting](PRESSURE.md) keeps the host load
fallback. It limits the total to one slot even on an otherwise idle machine.
Quota fractions allow at most one minimum browser slot. Container enforcement
still controls actual CPU time, memory and process limits.

Memory admission budgets 384 MiB per slot. It stops below 256 MiB or five
percent available memory, at memory PSI some avg10 of 20 percent or higher,
or at CPU PSI full avg10 of 50 percent or higher. Fewer than 384 MiB also
round down to zero slots. This is a total ceiling. A fresh claim may precede
browser allocation, so free memory cannot establish which active browsers
have already allocated memory. At 600 MiB free a second browser waits even if the first
has already started. This can leave capacity idle. These thresholds need
workload tuning and do not establish a resource guarantee. Browser memory can
exceed the estimate, and the deployment must still enforce its limits.

Run `node --test test/platform-pool.test.js test/fleet-worker.test.js` for independent
slot refill, gateway failure with an active attempt, draining cancellation, unknown
lease preservation and synthetic cgroup accounting. Run
`node experiments/pool-hol.mjs` for the controlled head-of-line comparison. It
uses the same eight deterministic tasks and two slots in five counterbalanced
trials. The result is in [results/pool-hol.json](results/pool-hol.json).

The final recorded median was 361.37 ms for batch scheduling and 246.83 ms for
independent slots, a 1.46 ratio on this synthetic control trial. The earlier
invocation is retained in [results/pool-hol-initial.json](results/pool-hol-initial.json)
and measured 350.01 ms versus 260.82 ms (1.34 ratio) before callback timeout wrapping. This measures scheduling
behavior only. It uses timers without browsers, models or paid inference. It
establishes no production throughput, latency or cost comparison. Browser workload
measurements remain separate in [FLEET-SOAK.md](FLEET-SOAK.md).
