# Public collection workers

The isolated collection worker supports bounded deterministic extraction from one
operator-selected public HTTPS origin. Each job opens a fresh browser process and
context, navigates to a permitted exact pathname, reads visible semantic items,
and validates explicitly requested fields. It uses no model, profile imports or
credentials. GET/HEAD restrictions do not guarantee that a remote server treats a
request as free of side effects. Grant only public collection destinations.

Use a deployment with separate network enforcement such as `deploy/worker`.
The proxy must resolve and enforce public addresses. Browser routing alone is
insufficient to enforce server network isolation. Browser sandboxing remains enabled.
The worker itself opens no network control listener. The local queue and configured
OS identity provide authority, so mutually hostile tenants need separate principals.

Create an operator JSON configuration with exactly these fields. Optional
`leaseMs` defaults to 30000 and `maxJobs` to 4096.

```json
{
  "tenant": "public-collection",
  "origin": "https://www.wikipedia.org",
  "proxy": "http://egress:8080",
  "directory": "/state/fleet",
  "capacity": 2,
  "paths": ["/"]
}
```

The domain is illustrative. Do not infer that the example field schema fits its
current page. Review the destination and its collection permissions before use.
Paths accept no queries or fragments. Configuration changes require a fresh queue,
because the fingerprint binds tenant, destination, proxy, capacity, paths and limits.
Protect config and queue storage against other users and untrusted processes.

The following commands illustrate separate operator operations. Run them
inside the prepared worker environment with the job mounted read-only as
`/config/job.json`. The default Compose worker already runs the work loop.
Do not start a second listener in that container. Use a fresh shard to scale.

Run `node scripts/fleet.mjs --help` for the offline JSON command list. The CLI
rejects extra arguments, empty values and unknown flags before opening a queue.
Prefix relative filenames beginning with a dash with `./`. Use the local Fleet API
for legacy job IDs beginning with `--`. Commands do real work. There is no dry run.

```sh
node scripts/fleet.mjs init /config/fleet.json
node scripts/fleet.mjs submit /config/fleet.json /config/job.json
node scripts/fleet.mjs work /config/fleet.json --private-egress
node scripts/fleet.mjs health /config/fleet.json
node scripts/fleet.mjs status /config/fleet.json public-heading-001
node scripts/fleet.mjs result /config/fleet.json public-heading-001
node scripts/fleet.mjs timeline /config/fleet.json public-heading-001
node scripts/fleet.mjs pause /config/fleet.json
node scripts/fleet.mjs resume /config/fleet.json
node scripts/fleet.mjs cancel /config/fleet.json public-heading-001
node scripts/fleet.mjs revoke /config/fleet.json
```

The `result` command explicitly returns private stored payload/result data.
The [optional worker restart policy](DEPLOYMENT.md#optional-worker-restart)
replaces a failed process within a bounded restart budget. It cannot clear
unknown outcomes, expired deadlines, pauses or revocations.
See [the controlled restart test](RESTART.md) for the expected state of
interrupted jobs and how to verify it locally.

Ordinary status, health and timelines omit content. Health verifies queue access
and its configuration fingerprint. It does not prove browser or proxy readiness.
Failures print a fixed diagnostic rather than private input or browser errors.
SIGTERM and SIGINT stop admission and abort the active browser operations.
If the CLI reports `BROWSER_LAUNCH_FAILED` or `BROWSER_CLEANUP_FAILED`, the
worker stops taking jobs and exits unsuccessfully. A five-second exit timer
limits how long a lingering transport can keep the CLI alive. Verify that the
supervisor has terminated the whole worker and its browser processes before
replacing it or reconciling affected attempts.

A job names an ID, permitted path and up to 16 fields. Each field selects a role and
zero-based index among visible semantic items. Roles are heading, text, listitem,
cell, status and link. Types are string, number and boolean. Booleans require exact
`true` or `false`. Numbers use decimal notation without locale separators. Missing
optional fields return null. Required fields default to true. Observation is bounded
to 96 items, names to 160 characters and the visible viewport. This is a deliberately
limited extraction interface. Schema success does not establish semantic truth.

Set `timeoutMs` between 1,000 and 300,000 to bound work after the first claim
(default 60,000). Optionally set `deadline` to an absolute Unix time in milliseconds
to include queueing. Fleet uses the earlier cutoff. Save that value with the job
ID before submission so a retry sends the identical request. A new expired job
returns `DEADLINE_EXPIRED` without starting a browser. If a queued job expires,
recovery records failure and blocks dependent jobs. A job that timed out after
dispatch may already have reached the server. See [Fleet](FLEET.md#execution-deadlines-recovery-and-bounded-scheduling)
for the clock and reconciliation rules.

Read permission comes from the operator configuration and validated job. Every
asynchronous browser boundary checks the lease before continuing. An expired,
cancelled, paused or revoked job cannot commit a result. A dispatch whose outcome
became uncertain retains its queue reservations. Stop old workers and inspect the
destination before explicit reconciliation.

```sh
node scripts/fleet.mjs reconcile /config/fleet.json /config/reconciliation.json
node scripts/fleet.mjs dispose /config/fleet.json public-heading-001
node scripts/fleet.mjs cleanup /config/fleet.json 1790000000000
```

Reconciliation records an operator decision. It does not replay a job. Retention
removes completed history older than the supplied Unix millisecond timestamp only
when dependency references permit removal. It also ends ID deduplication for removed
jobs. Unknown outcomes remain for review. Payload/result storage is bounded private
JSON and may remain in storage snapshots or backups. See [fleet semantics](FLEET.md).

For scripts migrating from an earlier checkout, supply an explicit decimal
Unix millisecond cutoff to `cleanup`. Omitting the argument now fails. Use
`dispose` or `purge` when a repeated submission must keep matching the old ID.
The optional audit cutoff for `purge` must be no later than the payload cutoff.
Reconciliation files accept exactly `id`, `outcome`, `attempt`, `epoch` and
`evidenceDigest`. Store notes alongside the evidence outside that file.

Capacity is capped at 16. The [continuous pool](POOL.md) refills each slot
independently. It checks gateway liveness before each private claim and stops
and drains on failure. Linux cgroup v2 pressure and quota samples guide admission.
Hard memory and CPU enforcement remains the deployment's responsibility. Independent read
jobs can run concurrently in separate browsers. Operators must configure process,
memory and CPU limits at the deployment boundary. No browser process is reused
across jobs. Polling, browser startup and conservative uncertain outcomes limit
throughput, so measure against the intended workload before increasing capacity.

The reusable trusted interface is `workOnce(fleet,config,options)` from
`src/platform/worker.js`. Applications submit validated jobs with
`submitCollection(fleet,config,input)`. A trusted injected launch factory exists
for synthetic fixtures. Keep that injection outside untrusted job/config data.
The controlled browser experiment translates the public configuration to a local
fixture only in experiment code. Production never enables that translation.

Validation commands are `node --test test/fleet.test.js test/fleet-worker.test.js`
and `node experiments/fleet-browser.mjs`. The recorded initial browser fixture
completed three verified extractions with no external requests. This establishes
local fixture integration only, with no uptime or throughput guarantee.

Dynamic pages receive up to 21 semantic reads across five seconds, bounded by the
job deadline. Missing required fields and temporary type mismatches trigger another
observation, without repeating navigation. Exhausting this readiness window records
a known failed extraction with `FIELDS_NOT_READY`. Browser/protocol failures after
dispatch retain unknown outcome classification. Cancellation or lost authorization
prevents subsequent reads and result commitment. Guard checks only read SQLite;
heartbeats write at one third of the lease duration.

`node scripts/fleet.mjs monitor /config/fleet.json` returns up to 128 recent job
metadata records, queue ages, active admission cost, configured and admitted slots,
CPU/memory pressure samples and retention status. It excludes page content.
The work loop emits JSON on stderr when a slot settles or enters or exits
pressure. Its events contain time, slot and status only. Use opaque job IDs for
private operator queries. Direct `work` without the flag is for existing trusted
deployments with their own network enforcement. The Compose image always
uses `--private-egress` and expects the private socket mount.
`node scripts/fleet.mjs ready /config/fleet.json` additionally starts and closes a
sandboxed browser without contacting the destination. It tests browser startup,
not proxy connectivity, DNS policy or destination availability. Use the controlled
deployment smoke test for those boundaries. Configuration input is bounded to
64 KiB, 32 levels and 10,000 JSON values, rejects reserved object keys, and accepts
only regular files without following symlinks.

Pressure sampling reduces capacity according to available memory (384 MiB per
admission slot) and CPU load before stopping admission at the hard thresholds.
Incomplete Linux samples reduce the total ceiling to one. Inspect
`resources.telemetry` in `monitor` for [sample validity](PRESSURE.md).
These conservative estimates are advisory and can underutilize a workload. They
are not browser memory guarantees and do not replace deployment resource limits.

Reconciliation now requires a reviewed JSON receipt with `id`, `outcome`, `attempt`,
`epoch` and `evidenceDigest`. Copy the exact attempt and epoch from current status.
The digest is a SHA-256 of the operator's independently reviewed evidence, retained
as an audit reference. It is not proof that the evidence is correct. A stale receipt
or missing digest fails closed. The receipt binds an exact attempt rather than
merely a reusable job ID. Queues created before capacity storage migrate to a
conservative capacity of one. Recreate a queue explicitly if its fingerprint-bound
capacity differs. The library rejects mismatched queue/config handles before any
claim or submission. Queue capacity cannot be enlarged by a worker's claim request.

The `dispose` command clears payload and result for a terminal job while retaining
its digest and audit metadata. This preserves deduplication for its ID. Unknown and
running jobs cannot be disposed. Disposal and cleanup use SQLite secure deletion,
but cannot erase filesystem snapshots, backups or already delivered results.
CLI failures include only a fixed error code and fixed diagnostic, with no raw
exception text. A zero command exit indicates the control command ran, not that a
browser objective succeeded. Inspect each job state and typed result separately.

For age-based private-data and old audit disposal with explicit SQLite reclamation,
run `node scripts/fleet.mjs purge /config/fleet.json CUTOFF_MS [AUDIT_CUTOFF_MS]`.
The JSON result distinguishes logical disposal from a completed physical WAL
checkpoint. Exit code 2 means logical disposal committed but checkpoint remains
pending, commonly because another reader holds a snapshot. Close the reader through
its ordinary lifecycle and repeat the command. Exit code 1 indicates command failure.
`node scripts/fleet.mjs retention /config/fleet.json` returns aggregate retention and
storage telemetry. These commands retain IDs/digests and never make an old job
eligible for replay. Unknown and active work remain protected. Backups and copies
require their own independent retention policy. See [fleet storage limits](FLEET.md).

For a stopped queue, use the [backup and restore procedure](BACKUPS.md).
The standalone `scripts/fleet-snapshot.mjs` utility consolidates committed WAL
data into a private snapshot. Save its manifest digest separately. Restore
requires an absent original queue path and lands paused. Keep supervisors
stopped and compare independent receipts and deletion decisions before resuming.
A pre-purge backup can reintroduce both private content and already executed work.

For a trusted local Prometheus textfile collector, run
`node scripts/fleet.mjs metrics /config/fleet.json`. It writes Prometheus 0.0.4
text to stdout. To atomically replace an owner-only local file, supply an existing
0700 directory and a `.prom` filename, for example
`node scripts/fleet.mjs metrics /config/fleet.json /private-metrics/fleet.prom`.
The file is written as 0600. The configured collector must run with the same
trusted OS authority or receive data through a separately reviewed arrangement.
AgentLane opens no HTTP endpoint and starts no periodic exporter. A one-shot
invocation performs no browser action. Existing operator supervision can invoke
it at the desired interval. A stale file remains after exporter failure, so alert
on the generated timestamp as well as collector success.

The fixed metric families describe current job counts, configured/admitted slots,
reserved cost, oldest queued age, pause/revocation state, resource samples and
retention. Lifecycle counters use only fixed state/recovery labels. They begin
when this queue's instrumentation is initialized and survive audit/result purge.
Existing queues start counters at migration time without estimating missing
historical events. Recreating the queue resets these counters. Before-dispatch
recovery and after-dispatch uncertainty are counted at the actual recovery boundary.
Failure transition counts do not establish website side effects or task truth.

Metrics include no tenant, job, attempt, worker or browser identifiers, URLs,
arguments, page content, results, arbitrary error text or model inputs. Local
`monitor` and `timeline` retain their existing separate operator-only inspection
roles. Resource memory values are host/cgroup accounting estimates rather than
per-browser RSS. Cgroup CPU usage is emitted where Linux `cpu.stat` is accessible.
PSI and load describe pressure rather than measured task CPU utilization. CPU
capacity rounds fractional quota to one minimum admission slot. When known,
`agentlane_resource_cpu_quota_cores` reports the effective quota including
fractions. `agentlane_resource_sample_conservative` is one when admission
is limited by incomplete accounting. Unavailable PSI channels are omitted.
No inference cost
is inferred from these values. Use browser/model accounting for those dimensions.

The output follows the official [Prometheus text exposition format](https://prometheus.io/docs/instrumenting/exposition_formats/)
and uses fixed, bounded labels following the [exporter guidance](https://prometheus.io/docs/instrumenting/writing_exporters/).
Tests reject synthetic private sentinels in output, validate sample structure,
verify aggregate recovery counts and preserve file permissions during atomic
replacement. This collector projection does not establish secure multi-tenant
aggregation across mutually hostile processes sharing an OS identity.

Each projection describes one queue and has no configurable identity labels.
Combining several queue files under one collector target would create duplicate
series. Keep their collector targets distinct or aggregate through an explicitly
reviewed external collector. AgentLane does not silently add tenant identifiers
to distinguish them. Counter initialization and reads may require normal SQLite
schema access, so this CLI remains a trusted operator tool rather than a read-only
filesystem sandbox.
