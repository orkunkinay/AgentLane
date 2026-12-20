# Private pooled worker endurance

The optional `deploy/worker/private-endurance.mjs` qualification runs the real
production Compose pooled CLI worker in a disposable project. Both runtime
containers use `network_mode: none`, read-only filesystems, capability drops and
no-new-privileges. The worker retains its production two-CPU, 2 GiB, 256-PID ceilings
and one browser slot. Only the synthetic TLS server namespace receives a temporary
loopback address through the previously qualified setup helper. No host route,
host trust, personal profile, external site or unrelated Docker resource changes.

Build fresh local tags using [the private gateway commands](DEPLOYMENT.md#loopback-only-qualification).
Keep the same shell variables and use the approved local Docker context. Run
a bounded pilot as follows.

```sh
AGENTLANE_PRIVATE_CYCLES=2 AGENTLANE_PRIVATE_INTERVAL_MS=100 \
  node deploy/worker/private-endurance.mjs orchestrate "$worker" "$fixture" "$gateway"
```

The extended explicit invocation defaults to 240 cycles and a 120-second cadence.
It stays in the foreground tool session and schedules no automation.

```sh
node deploy/worker/private-endurance.mjs orchestrate "$worker" "$fixture" "$gateway"
```

The fixture submits a delayed read and waits until the independent HTTPS ledger
records arrival. It then SIGKILLs only its worker, restarts that worker and restores
the ephemeral test certificate. The interrupted job must become `unknown` and its
request must not repeat. Operator reconciliation binds the exact job, attempt,
epoch and ledger evidence digest. The fixture marks that uncertain read failed,
then runs independent safe objectives with unique job IDs. Each ID is submitted
twice. The server must see exactly one request per successful objective.

Each cycle checks CLI status and typed result against its independent sequential
HTTPS heading, reads CLI monitor metadata and records cgroup memory/CPU/pressure
and PID counts. The host controller's RSS is separate. Each execution writes
a new, private `artifacts/platform/al-private-*-endurance.json` report and
prints its name. Updates are atomic. The current fixture checks Prometheus
success and recovery metrics against the ledger after each cycle. It records
scheduling gaps and avoids a catch-up burst. Host
sleep can extend the run and is not treated as a passed availability interval.

SIGINT or SIGTERM causes controlled failure recording and cleanup after current
bounded Docker commands return. An abrupt host/process loss can prevent cleanup.
The saved report contains the exact disposable Compose project identity for manual
recovery review. Never repeat an uncertain operation or remove unrelated resources.
On ordinary completion the fixture removes its own TLS helper, Compose containers
and named state/gateway volumes. Those volumes contain synthetic fixture jobs only.

Three short pilots passed actual kill/restart, unknown preservation, exact evidence
reconciliation, two later verified objectives and duplicate prevention. The final
pilot report is retained in `results/private-endurance-short.json`. No application
side effect was replayed. The long run remains pending until its completed report
and cleanup receipts exist. This qualification does not establish hostile-tenant
isolation, Internet service availability, physical noninterruption or model quality.

The earlier combined-image trial started at 23:41:24 UTC on 2026-12-19 with harness revision
`ec5a7810d5c496f0293f51f808bb79cb80d290b6` and worker image
`sha256:5fa25f8a63392cacda80b69c1209a953ee82ae6d62d41a51a5dc4294d205f248`.
Its live project is `al-private-d85761db-c4b3-4fe8-8a81-a543fdda7140` and foreground
tool session is `1001`. The expected finish is approximately 07:42 UTC on December
20, extended by any host-sleep gaps. The controlled kill/restart/reconciliation and
first safe objective passed. The report is in progress. It gives no eight-hour
acceptance yet. Read the atomic JSON for current completion,
resource measurements and failure state. The raw log is retained under ignored
`artifacts/platform/private-endurance-240.log`.

The split worker and gateway pilot also passed a controlled termination and
recovery, three verified collections, three duplicate suppressions and three
metrics checks. A longer trial at `7ef94ec` started on 20 December 2026 at
00:14 UTC, targeting 300 cycles at a 180-second interval. It uses the locked
arm64 packages and stable browser. Keep it separate from the earlier
combined-image run. Only an observed completion, verified ledger and cleanup
count as a pass.
