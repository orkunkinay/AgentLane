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
# Set immutable_worker_image to the verified local worker image ID.
# Use a Docker context pointing at the dedicated local test engine.
umask 077
run_dir=$(mktemp -d)
for arm in 1 2 2 1 1 2 2 1; do
  file=$(mktemp "$run_dir/arm-$arm-XXXXXX")
  rc=0
  docker run --rm --init --network none --cgroupns private \
    --user 1000:1000 --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true \
    --security-opt "seccomp=$PWD/deploy/worker/seccomp.json" \
    --tmpfs /tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700 \
    --env AGENTLANE_WORKER_TMPFS=1 --pids-limit 256 --memory 1g \
    --cpus 2 --shm-size 256m -i "${immutable_worker_image:?}" \
    node --input-type=module - "$arm" < deploy/worker/pool-capacity.mjs > "$file" || rc=$?
  printf '%s %s %s\n' "$arm" "$rc" "$file" >> "$run_dir/results"
  if [ "$rc" -ne 0 ]; then break; fi
done
```

Keep each output locally along with the image digest and exit status.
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
`test/platform-capacity.test.js` checks classification only.

An initial operator probe of the unfinished harness refused browser launch because
it selected the uninstalled default Playwright executable. The harness now explicitly
selects the image's packaged isolated engine, matching the profile-retention
qualification. The failure is included alongside the completed trials.

## Measurements on 20 December 2026

[All eight results and the failed startup](results/pool-capacity.json) use
Linux arm64 under Docker Desktop. The worker was built at `fbf5e1a`.
Four pairs ran in alternating order with the corrected `8b83ea7` harness,
one fresh container per run. Each completed exactly eight jobs, issued eight
main requests and closed eight browsers. Every two-slot run confirmed two
overlapping live browsers. The sampled advisory ceiling fell to one in all
four. No measured run recorded a cgroup out-of-memory event.

| Trial | First run | One slot, seconds | Two slots, seconds |
| --- | --- | ---: | ---: |
| 1 | One slot | 7.509 | 5.440 |
| 2 | Two slots | 7.065 | 7.549 |
| 3 | One slot | 7.322 | 7.085 |
| 4 | Two slots | 8.138 | 6.073 |

| Summary | One slot | Two slots |
| --- | ---: | ---: |
| Median batch duration, seconds | 7.415 | 6.579 |
| Median queue delay across 32 jobs, seconds | 4.479 | 3.578 |
| Median cgroup CPU per batch, seconds | 6.855 | 7.204 |
| Highest cgroup memory peak, MiB | 476.5 | 493.8 |
| Highest sampled cgroup PID count, including threads | 94 | 171 |

Medians of even-sized sets average the middle two values. Durations cover
work inside the already running container. The raw per-sample series remains
local. Published fields include per-job results, maxima, counter deltas and
each original stdout digest. Host load and cached image pages varied.
One pair was slower at two slots. Measure real queue delays, memory and
failure rates on the intended workload before changing capacity.
