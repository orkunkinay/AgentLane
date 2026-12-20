# Optional execution queue retention

The terminal, managed and browser execution queues store private job scripts and
results in `queue.sqlite`. These are separate from the browser broker journal and
the production Fleet queue. Finishing, cancellation and recovery clear script
columns where their existing state transitions require it. Results remain until an
operator explicitly retires the named job's payload. Nothing expires automatically.

```js
import { ExecutionQueue } from '../../src/execution-queue.js';

const queue = ExecutionQueue.openForOperator(privateQueueDirectory);
try {
  const report = queue.retirePayload(jobUuid);
  // report: { id, recorded, retired: true, checkpointPending }
  // Retry this exact ID after readers finish if checkpointPending is true.
} finally {
  queue.close();
}
```

This is a trusted local operator API, with no new CLI or agent tool. Select a queue
whose grant and filesystem ownership you have independently verified. A job must
be `completed`, `failed` or `cancelled`. Queued, suspended, running, cancelling,
`needs_review` and `outcome_unknown` jobs cannot be retired. Reconcile browser
unknown outcomes through the existing exact-attempt evidence procedure first.
Retirement never supplies reconciliation evidence or changes an outcome.

Retirement atomically clears only the exact job's script and result. It preserves
its UUID, instruction digest, outcome, attempt, timestamps, priority, checkpoints,
resource metadata and any reconciliation record. Submitting the same UUID cannot
repeat the work, and changed instructions still fail. Repeated retirement keeps
the original retirement timestamp and retries pending physical checkpoint work.
The retained metadata, including operator-provided resource names and evidence
digests, may itself be sensitive. Retirement does not free queue history capacity.

Each opened queue enables SQLite secure deletion and validates the ownership,
permissions and regular-file shape of existing SQLite sidecars. Existing queues
gain an additive retirement table after grant validation. No job is automatically
retired during migration, and old readers retain the existing terminal-state and
idempotency behavior. Secure deletion applies to deletions made by updated
connections. Older concurrently running code can still use its previous settings.

After committing logical retirement, the API requests a nonblocking
`wal_checkpoint(TRUNCATE)`. A reader holding an old snapshot can still see the old
result. `checkpointPending: true` means the checkpoint failed or remains blocked.
Close the reader normally and retry the same retirement. Never unlink live SQLite
sidecars or force readers out to manufacture a successful result. A false flag
establishes completion of this checkpoint attempt, not universal secure erasure.

Secure deletion does not retroactively erase historical free-page fragments left
by older queue versions, backups, snapshots, crash dumps, storage media or copies
already delivered to clients. Browser profiles, managed work directories and
exported files have separate lifecycles. Stop and reconcile affected workers before
separate offline storage maintenance. Protect backups and apply an independent
retention policy. Same-UID code remains trusted and can read these private files.

`test/execution-retention.test.js` uses disposable synthetic queues to verify all
three queue kinds, protected states, preserved reconciliation/deduplication,
additive migration, unsafe sidecar rejection, and a retained WAL reader followed
by successful retry. Sentinel scans cover the current database and live WAL or
rollback journal. They do not establish physical-media erasure or historical
fragment removal.
