# Local fleet scheduling

`src/platform/fleet.js` provides a durable synchronous SQLite scheduler for an
operator-granted isolated browser worker fleet. It opens no network listener and
executes no supplied code. Workers must enforce the browser operation schema,
network restrictions and process isolation independently at dispatch.

One queue belongs to one tenant and one SHA-256 configuration fingerprint. Its
0700 directory and 0600 database must belong to the current OS account. Processes
with that account are trusted. Mutually hostile tenants require separate OS
principals and isolation. Payloads and results are private JSON limited to 64 KiB
each. Queue history is capped at 4,096 jobs by default, at most 10,000. Timelines
retain at most 32,768 events globally and return at most 256 events per job. They
contain identifiers, state and time, without payloads or page content.

Create with `Fleet.init(dir, tenant, configHash, options)` and reopen with
`new Fleet(dir, tenant, configHash)`. Both return a Fleet instance. Options are
`maxJobs` and `leaseMs` (100–300,000 ms, default 30,000). Call `close()` when done.
`submit({id,payload,dependencies,resources,priority,timeoutMs,deadline,cost})` is idempotent
for identical requests while the ID remains retained. Changed requests fail with
`ID_CONFLICT`. Dependencies must already exist, preventing dependency cycles.
Priority ranges from -5 to 5. Timeout is 100 ms to 24 hours. Named exclusive
resources are capped at 16 and dependencies at 32.

`claim({workerId,capacity})` atomically returns null or a lease containing
`id`, `token`, `epoch`, `payload` and `deadline`. The stored operator-selected capacity caps all claims, including claims from
other processes. Cost is an abstract admission unit and a new job cannot exceed the queue’s stored hard capacity. This module does
not sample CPU or memory. Claims honor aggregate capacity, exclusive resources,
successful dependencies and FIFO age adjusted by a bounded priority offset.
After one 30-second priority interval, the first feasible job in that order
can reserve what it needs while earlier claims drain. This prevents smaller
arrivals or alternating locks from continually bypassing it. Capacity that
will be released by a conflicting running holder counts toward the reservation
once per holder. Unrelated work can still claim spare capacity. A new claim
recomputes the decision inside the same SQLite transaction. There is no
separate persistent reservation to leak on crash.

Feasibility excludes unsatisfied dependencies, unknown resource holders,
and work exceeding the caller's current ceiling after unknown costs. An unknown
attempt can require human reconciliation indefinitely. Progress depends on
workers continuing to claim with a sufficient stable limit, a progressing
clock and running claims eventually settling. A 30-second wait is a decision
threshold. It cannot promise a start time. See the
[matched scheduling trials](FAIRNESS.md).

Call `heartbeat(lease)` before expiration and `dispatched(lease)` immediately
before any external effect. Call `finish(lease,outcome,result)` with `succeeded`,
`failed` or `unknown`. Successful dispatch does not establish objective success.
The worker must verify its task postcondition before reporting success.
Dispatch is single-use for each lease. Calling `dispatched(lease)` twice fails with `STALE_LEASE` and emits no second dispatch event. Trusted local work may still finish successfully without calling dispatch. Recovery runs at claim/control boundaries. An expired claim before dispatch is
requeued unless its execution deadline expired. After dispatch it becomes unknown
and retains capacity and resource reservations until operator reconciliation.
A paused, cancelled or revoked lease cannot heartbeat, dispatch or finish.
The dispatch check cannot recall effects already in flight.

`control(action, options)` accepts pause, resume, revoke, cancel and reconcile.
Cancel takes `{id}`. Reconcile takes `{id,outcome,attempt,epoch,evidenceDigest}` and accepts succeeded or failed
only for unknown jobs. Pause fences active leases and preserves unknown effects.
Resume reopens admission. Revocation is permanent for that queue. Operators must
stop old browser worker processes before reconciling uncertain effects. Jobs whose
dependencies failed, were cancelled, became unknown or were blocked become blocked transitively and require a fresh explicit
submission with a new ID after review.

`status(id)` excludes private data by default. `status(id,{includePrivate:true})`
returns payload and result to the trusted local caller. The flag must be a
boolean supplied directly in the options object. `stats()` returns only
aggregate states and control flags. `timeline(id)` returns the latest 256 retained state events in chronological order.
Older events may have been removed by the queue-wide event limit or explicit retention.
`cleanup({before})` removes terminal history whose terminal transition predates the supplied Unix-millisecond timestamp when no job
references it. Unknown outcomes are preserved. Removal also ends idempotency
protection for that ID. SQLite secure deletion is enabled, but storage snapshots,
backups and filesystem behavior remain outside this module's deletion guarantee.

When migrating from an earlier source build, replace `cleanup()` with an explicit
`cleanup({before})`. There is no implicit one-day cutoff. Use `dispose({id})`
or `dispose({before})` to retain deduplication. Supplying both selectors fails.
Queue-wide control, status and retention methods reject unexpected option keys.
For example, `control('revoke', {id})` cannot target one job. Use
`control('cancel', {id})` for that purpose. See the [operator CLI](OPERATIONS.md).

Validation uses `node --test test/fleet.test.js` and
`node experiments/fleet.mjs`. The synthetic experiment measures queue control
operations only. It establishes no browser throughput, isolation or fleet uptime
claim. Physical browser non-interruption requires the existing headed acceptance
protocol. Lease expiration is detected when the scheduler is called, so an idle
queue needs its operator worker to poll for recovery.

`list({limit,before})` exposes metadata only, with a maximum page size of 256 and a
row cursor for pagination. `stats()` also reports oldest queued age and active cost,
including unknown reservations. These measurements describe queue state rather
than destination effects. Trusted guard code can use `checked(lease)` for a read
validation without extending its lease, and use `heartbeat(lease)` periodically.

An attempt has a new opaque identifier for every claim. Status exposes the attempt
and epoch. Reconciliation matches both and requires a 64-character lowercase
SHA-256 evidence digest. `dispose({id})` removes private payload/result data from the named terminal job. `dispose({before})` selects terminal jobs by their terminal transition time while retaining their digests and metadata.
It does not remove unknown evidence or allow active payload deletion. `capacity`
is an init option (default 1024 for the generic library, configured capacity for
collection queues). Older queue schemas migrate to capacity one and gain exact
attempt identities. Migration occurs only after the tenant and fingerprint match.

Explicit storage purge is available as `purge({before,auditBefore=before})`.
Both timestamps are Unix milliseconds, and `auditBefore` must not exceed `before`.
The transaction clears private payload/result for eligible terminal jobs and
removes their audit events older than the audit cutoff. Eligibility uses the
terminal transition time, so a long-running job that just completed does not
expire because its submission was old. Older schemas assign terminal timestamps
at migration time to avoid prematurely expiring retained results. Queued, running
and unknown jobs remain protected. Job IDs, instruction digests, dependency links,
final states and reconciliation digests remain, preserving deduplication.

After committing logical deletion with SQLite secure deletion enabled, purge
requests a nonblocking `wal_checkpoint(TRUNCATE)`. The returned
`checkpointPending` flag remains true if another reader holds a snapshot or a
checkpoint cannot complete. Retry the same purge after readers close. Do not
unlink WAL/journal files, force reader termination or claim physical cleanup while
this flag is true. A reader that already loaded a snapshot can continue seeing its
old data. Purge does not shrink allocated main-database storage. Freed pages are
zeroed by secure deletion and reused by SQLite. Avoid adding VACUUM to a running
worker's control path because it requires heavier exclusive maintenance.

`retentionStatus()` reports aggregate private terminal job count, protected job
count, allocated database bytes, free pages and last purge counts/time/pending
status. It includes no job arguments or page content. A previous pending flag is
conservative until explicit retry. Final job metadata and the bounded global
retention summary remain audit evidence after event removal.

This strategy controls this database and its live SQLite sidecars only. It cannot
erase storage snapshots, backups, copied files, model/client histories, OS caches
or values already read by another process. Protect and expire backups separately.
Same-UID processes remain trusted and can bypass these library controls through
filesystem access. Synthetic tests scan the main database and WAL after successful
purge, verify retained snapshots block physical cleanup, preserve unknown/active
jobs, verify duplicate suppression, and demonstrate that a preexisting backup
still contains its original private sentinel.

Trusted local operators can import the typed queue through `agentlane/fleet`.
Its declarations cover job submission, bounded claims, lease lifecycle, exact
reconciliation, metadata inspection and retention. They expose no raw database,
SQL transaction or internal state-transition methods. Runtime validation remains
the enforcement boundary. TypeScript declarations do not isolate same-UID code.
Keep this entrypoint in operator/worker processes and protect its configuration
fingerprint. It does not add a remote API or broaden browser-agent permissions.

```ts
import { Fleet } from 'agentlane/fleet';

const fleet = new Fleet(privateDirectory, tenant, configFingerprint);
const state = fleet.stats();
const retention = fleet.retentionStatus();
// Explicitly authorized private results require opt-in.
const result = fleet.status(jobId, { includePrivate: true });
fleet.close();
```

`test/types/fleet.ts` checks typed positive examples and expected compile errors
for incomplete reconciliation, executable payloads, hidden database access and
unbounded purge calls. Runtime tests separately establish behavior and permission
checks. Payload and result values are bounded JSON, with nullable private values
after disposal and nullable attempt fields before the first claim.


## Execution deadlines, recovery and bounded scheduling

Use `deadline` to expire a job even while it waits for dependencies or capacity.
Supply a positive safe integer in Unix milliseconds, for example
`deadline: Date.now() + 120000`. Omit it for unbounded initial waiting.
New submissions already at or past the cutoff fail with `DEADLINE_EXPIRED`.
An identical retained ID still returns its recorded status. Changing or removing
the cutoff is a conflicting submission. Keep the original value across retries.
Top-level job keys must be recognized own data properties of a plain object.

At first claim, the stored deadline becomes the earlier of this optional cutoff
and claim time plus `timeoutMs`. The default relative timeout is 60 seconds.
Expiry limits eligibility and never increases priority. Use synchronized host
clocks. Clock changes affect these comparisons. Status reads alone do not drive
recovery, so an idle queue can show expired work until the next claim or control.
A lease expiring before dispatch
can return the job to the queue, but its next claim retains that deadline. Pause and
resume also retain it. Once that deadline expires, an undispatched queued or running
job becomes failed. A dispatched expired attempt becomes unknown and retains its
capacity and exclusive-resource reservations. No clock renewal or retry makes that
attempt eligible again. Reconciliation remains an explicit operator decision.

Existing stores already retain a deadline. This source reuses that value and adds
only a scheduling index, without expiring valid work during upgrade. A pre-fix
reclaim may already have refreshed its deadline. The bounded event log cannot prove
its original first-claim time, so that historical limit cannot be reconstructed.
Drain old workers before upgrading and run a matching version afterwards. Mixed
versions can restore the old deadline-refresh and retention behavior or use a
long absolute cutoff without applying a shorter relative timeout. Old queued
jobs with a cost above stored hard capacity fail at recovery rather than wait forever.
Running or unknown oversized attempts retain their existing uncertainty handling.

Recovery reads bounded IDs, states and dependency lists, then propagates blocked
states using one metadata map and a queue. Each node and edge is processed at most
once during propagation. The configured limit remains at most 10,000 retained jobs,
with 32 dependencies per job. There is no second persistent dependency index to
become stale. Claim eligibility uses SQL with one selected row, and only that job’s
private payload is loaded. A saturated queue returns before fetching queued payloads.
An idle queue with no queued jobs skips dependency propagation.

All time-based private disposal, purge and cleanup use terminal transition time,
with a strict `terminal_at < before` cutoff. A long-running job that completed just
now is retained even if its submission is old. Historical schemas assign migration
time when their terminal timestamp is unavailable. Named `dispose({id})` remains
an explicit immediate private-data removal for an eligible terminal job. Cleanup
also removes IDs and ends their deduplication. Purge and dispose preserve IDs and
do not free job-history slots. Dependency references can keep terminal jobs from
cleanup. Depending on removal order, another explicit cleanup may remove a parent
after its terminal dependents have been removed. Unknown and active jobs remain
protected by every retention path.

`test/fleet-scheduler.test.js` covers transitive blocking, impossible costs, fixed
reclaim deadlines, duplicate dispatch refusal, local completion without dispatch,
unknown reservations and terminal-age retention. Its synthetic 10,000-job chain
uses reversed physical row order and verifies exactly 9,999 blocked transitions.
Local diagnostic timings are retained under
`artifacts/platform/fleet-scheduler-2026-12-20/`. Eight saturated and idle probes
compare the saved pre-fix module and candidate on identical private queues. These
short, sequential trials measured saturated median claim latency at 396.0 ms before
and 93.5 ms after the change. No-work medians were 0.107 and 0.149 ms respectively,
so the idle path showed a small absolute regression in this trial. The trials
run on a shared development host and establish neither a
production latency guarantee nor a statistically controlled performance result.
