# Private pooled worker endurance

The optional `deploy/worker/private-endurance.mjs` qualification runs the real
production Compose pooled CLI worker in a disposable project. Both runtime
containers use `network_mode: none`, read-only filesystems, capability drops and
no-new-privileges. The worker retains its production two-CPU, 2 GiB, 256-PID ceilings
and one browser slot. Only the synthetic TLS server namespace receives a temporary
loopback address through the previously qualified setup helper. No host route,
host trust, personal profile, external site or unrelated Docker resource changes.

The short smoke remains `private-smoke.mjs`. Run a bounded endurance pilot with

```sh
AGENTLANE_PRIVATE_CYCLES=2 AGENTLANE_PRIVATE_INTERVAL_MS=100 \
  node deploy/worker/private-endurance.mjs orchestrate "$(cat artifacts/platform/private-pool-image.txt)"
```

The extended explicit invocation defaults to 240 cycles and a 120-second cadence.
It stays in the foreground tool session and schedules no automation.

```sh
node deploy/worker/private-endurance.mjs orchestrate "$(cat artifacts/platform/private-pool-image.txt)"
```

The fixture submits a delayed read and waits until the independent HTTPS ledger
records arrival. It then SIGKILLs only its worker, restarts that worker and restores
the ephemeral test certificate. The interrupted job must become `unknown` and its
request must not repeat. Operator reconciliation binds the exact job, attempt,
epoch and ledger evidence digest. The fixture marks that uncertain read failed,
then runs independent safe objectives with unique job IDs. Each ID is submitted
twice; the server must see exactly one request per successful objective.

Each cycle checks CLI status and typed result against its independent sequential
HTTPS heading, reads CLI monitor metadata and records cgroup memory/CPU/pressure
and PID counts. The host controller's RSS is separate. Results live in
`results/private-endurance.json` and are atomically replaced after each cycle.
A detected scheduling gap is retained; the fixture avoids a catch-up burst. Host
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
