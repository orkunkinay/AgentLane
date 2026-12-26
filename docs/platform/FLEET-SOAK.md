# Isolated collection soak

Current invocations write new private reports under the ignored
`artifacts/platform/fleet-soak-<unique>/report.json`, with the absolute path printed
once on stderr. Report directories are mode 0700 and files mode 0600. Existing
linked results below are reviewed historical snapshots. Running the command does
not modify them. Publishing a reviewed report is a separate operator action.


Run `node experiments/fleet-soak.mjs` from the repository root. The experiment
creates a private temporary queue and a loopback HTTP fixture, with a maximum of
two sandbox-requested headless Chromium browser instances. Each job gets a fresh
browser and context. The production origin in the validated grant is translated
to loopback exclusively by this experiment's trusted launch adapter.

The fixture serves 32 distinct paths. Each contains a heading and a numeric field
that appears after 100–400 ms. The experiment checks every exact extracted heading
and number, one main document request per job, and one dispatch record per job.
It reopens the queue after 16 successes. An injected browser closure after navigation
must preserve unknown outcome, and three later worker attempts must not repeat it.
Only an exact attempt/epoch reconciliation releases that reservation. A separate
10-second delayed field with a two-second deadline must fail or retain uncertainty,
with exactly one navigation and dispatch.

The report at [results/fleet-soak.json](results/fleet-soak.json) includes total elapsed
time, verified successes, latency distribution, controller CPU, sampled peak owned
descendant RSS and CPU, concurrency, recovery states and final queue counts.
Process samples retain aggregate numbers only. RSS covers browser descendants plus
short-lived sampling processes. The `ps` CPU percentage is a sum of process lifetime
percentages and cannot be interpreted as interval CPU utilization. Controller maximum
RSS is separately recorded. Browser-process concurrency counts top-level browser
instances and excludes their renderer subprocesses.

This is a finite local integration experiment. It exercises neither the production
egress proxy nor the container network envelope and contains no paid model calls.
The sandbox is requested by the backend, without independent OS sandbox attestation.
It provides no physical keyboard/focus, multi-tenant isolation or long-term uptime
guarantee. Keep failed trials in the invocation log and report them explicitly.
The result file records one successful invocation and does not establish a population
performance comparison or a performance claim against other frameworks.

The separate `test/fleet.test.js` SIGKILL fixture uses real child processes before
and after dispatch. It now gives the claim a five-second lease, receives a complete
newline-delimited exact attempt receipt, kills the process, and waits for the stored
lease expiration before recovery. Its prior 100 ms lease could expire between claim
and dispatch under suite contention, producing a child error before the intended
kill. The strengthened fixture captures bounded synthetic stderr and exit metadata,
retains exact attempt and single-effect assertions, and enforces a readiness watchdog.

The 2026-12-19 macOS arm64 / Node 24.18.0 invocation verified all 32 normal jobs
in a 34-job trial. Total duration including both fault cases was 28.62 seconds.
Normal-job latency was 1.52 seconds at the median and 1.91 seconds at p95. Peak
sampled owned descendant RSS was 473,584 KiB across two browser instances. Queue
reopening preserved all jobs. The browser fault became unknown without replay,
then received an exact reviewed reconciliation. The deadline case ended failed.
Final state was 32 succeeded and two failed, with no held capacity and no duplicate
main-document requests. These are controlled fixture measurements only.

The updated SIGKILL fixture passed three consecutive targeted invocations, including
one while the bounded browser soak was running. The complete fleet test file passed
its first invocation after the timing change. Full repository integration is a
separate check and must be reported by its own completed run.

## Repeated lease recovery timeline regression, December 26

A deterministic synthetic queue test advances a clock through 140 expired
predispatch leases, then dispatches and completes the next attempt. Before the
fix, the 256-event timeline ended at `running` and omitted the final dispatch and
success because it selected the oldest events. It now selects the latest retained
256 events and returns them in chronological order. Run
`node --test --test-name-pattern='bounded timeline' test/fleet.test.js` to reproduce.
This validates diagnostic history under repeated recovery. It does not establish
browser reliability or physical input isolation.

## Process recovery campaign, December 26

Run `node experiments/fleet-process-recovery.mjs` with Node.js 22.13+.
The experiment uses disposable SQLite queues and forked Node workers, publishes
an owner-only report under `artifacts/platform/`, and removes its queues and child
processes on completion. It uses no browser, Docker or installed integration.

On macOS arm64 with Node.js 24.18.0, all 20 scenarios passed. Eight workers were
killed before dispatch and eight after dispatch. Each queue reopened after the
kill. Predispatch work acquired a distinct attempt with the same absolute deadline.
Postdispatch work remained unknown, refused a replacement claim and required
reconciliation against the exact attempt and epoch. Every original lease was
rejected when attempting to finish after recovery. Two further killed-worker
cases exhausted their execution deadline before reopening, producing failed and
unknown states respectively. Two live children attempted completion after
operator cancellation and both received `STALE_LEASE`.

The measured eight-crash groups took 8,899 ms before dispatch and 9,820 ms after
dispatch under concurrent local campaign load. These include process startup and
intentional lease-expiry waits, so they are experiment durations rather than
throughput or latency benchmarks. An earlier 18-scenario run also passed before
the deadline cases were added. No runtime defect was demonstrated by these cases.
They establish queue persistence and fencing across process boundaries, without
establishing browser cleanup, external effect uniqueness or host-crash durability.
