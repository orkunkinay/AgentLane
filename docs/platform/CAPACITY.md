# Paired isolated browser capacity trial

`deploy/worker/pool-capacity.mjs` runs one finite capacity arm inside a fresh
sandbox-capable worker container. It accepts only arm `1` or `2`. The parent
operator runs the two arms using the same immutable image and CPU, memory, PID,
tmpfs and seccomp limits. Run each arm in its own container with no published
ports, host bind mounts, external network, privileges or browser profiles.
No configuration file is accepted. Actual invocation and aggregate publication
are separate operator actions.

Feed the harness on stdin from the repository root, using the deployment's
existing qualified worker image and sandbox/security flags.

```sh
# Include the existing worker sandbox/seccomp, read-only root, UID 1000,
# no-new-privileges, capability drop, tmpfs, CPU/memory and PID flags.
# Use --network none and no host mounts or published ports.
docker run --rm -i [qualified-worker-flags] "$immutable_worker_image" \
  node --input-type=module - 1 < deploy/worker/pool-capacity.mjs
docker run --rm -i [identical-qualified-worker-flags] "$immutable_worker_image" \
  node --input-type=module - 2 < deploy/worker/pool-capacity.mjs
```

The brackets represent the already-reviewed deployment flags, not a literal
runnable configuration. The orchestrator must retain the image digest, exact
flags, exit code and complete stdout report for each arm. This document does
not authorize running Docker or selecting a different security configuration.
The harness checks Linux, UID 1000, `/app`, Docker presence, read-only root,
a tmpfs `/tmp`, a private cgroup root, finite cgroup memory/CPU/PID limits and
loopback-only interfaces. The effective resource ceilings are recorded in the report. Its guards
are additional checks, with deployment enforcement still the operator's job.
The harness deliberately creates neither a production proxy nor a privileged
setup helper. It cannot qualify the production egress boundary.

Both arms run the same eight tiny synthetic pages. Each has an independently
known heading and integer that appears after 250, 350 or 450 milliseconds.
The in-container server accepts only GET for eight exact loopback paths and
counts every main request. Each job gets a fresh sandbox-requested browser and
context through `launchFixture({stable: true})`, selecting the isolated engine
packaged in the production worker image. A trusted fixture adapter translates the fixed
public-origin grant into that loopback origin only. No real external origin,
model, authentication or paid inference is used.

The production `createPoolRunner` loop calls production `workOnce` and its live
resource admission without a capacity override. Only browser launch/navigation
and returned origin use the fixture adapter. Capacity is capped by both the arm's
queue configuration and production pressure sampling. Admission can prevent two
browsers from overlapping. The report records that restriction rather than
forcing slots or changing pressure values.

A completed job counts as verified only when its typed result matches both
independent expected values and its exact path has one GET. Its dispatch history,
created and claimed timestamps and completion time support per-job queue, service
and total latency. The report includes first/last completion, elapsed wall time,
verified jobs per minute, actual simultaneously confirmed browser instances,
opened/closed counts, pressure events and queue outcomes. Browser overlap is
counted only after launch returns a live backend and until teardown confirms
closure. A trial cannot pass if a browser exceeds the arm's capacity, remains
unclosed or a path receives duplicate main requests.

Resource samples run every 100 ms, single-flight and at most 1,000 times. They
include cgroup memory.current, memory.peak, memory.events, cpu.stat and pids.current,
plus advisory pressure, admission and reservation values. CPU is reported as the
difference between start/end cumulative counters. Use that delta with elapsed
time for interval CPU consumption. Samples can miss short PID/memory peaks;
memory.peak is a kernel lifetime peak that includes container setup. The initial
peak is retained so it cannot be mistaken for a reset per-job peak. Controller
CPU is recorded separately. No per-browser memory bound is inferred.

The work deadline is 90 seconds. Cancellation drains the production pool, with an
independent 110-second watchdog that exits the disposable controller if cleanup
cannot settle. A hard watchdog report is a failure, and the outer container
runtime must remove that container. Ordinary teardown closes loopback connections,
closes the queue and removes its own synthetic temporary directory. SIGINT/SIGTERM
request the same bounded drain. No process-group or unrelated process is killed.
The harness does not retry unknown or failed jobs or reconcile uncertainty.

Exit zero requires `status: "verified"`. Exit two distinguishes incomplete,
pressure-constrained, capacity-not-realized or telemetry-incomplete qualification.
Exit one reports a fixture, lifecycle, accounting, cleanup or precondition failure.
Unknown outcomes, duplicate requests, OOM kills and unconfirmed browser cleanup
always prevent qualification. A constrained two-slot arm can finish all eight
jobs serially and still does not qualify two-browser concurrency.

Use several counterbalanced pairs, such as 1–2 then 2–1, and retain every failed
or constrained arm. Do not compare a single cold container against a warm
long-lived worker. These measurements establish only this small read fixture's
capacity envelope under the recorded limits. They establish no arbitrary-site
throughput, human-input latency, managed-service comparison or model-cost claim.
Physical human non-interruption and the production HTTPS gateway remain separate
qualifications. Implementation checks cover syntax and report classification.
Operator probes are recorded separately below. No paired capacity result is claimed
here. `test/platform-capacity.test.js` checks report classification only.

An initial operator probe of the unfinished harness refused browser launch because
it selected the uninstalled default Playwright executable. The harness now explicitly
selects the image's packaged isolated engine, matching the profile-retention
qualification. That refusal remains a failed trial rather than a capacity result.
