# Stopped queue backup and restore

A queue backup is an older view of execution and retention. It cannot establish
that later work never happened or that deleted private data remains deleted.
Treat restoration as an operator-controlled recovery procedure. Keep workers and
their supervisors stopped throughout inspection. Opening a queue does not start
a worker, but a service restarted against an unpaused snapshot can claim stale jobs.

The [file checks](../../src/platform/sqlite-files.js) reject paths with broad
permission bits, links, wrong owners or nonregular files at the database or
its recovery files. Stores that can initialize themselves refuse an absent
main file beside an orphaned recovery file. These checks do not establish
that a set of files belongs to one snapshot. Use the recorded archive
digests. Protect the parent directory against concurrent changes.
See [SQLite's WAL guidance](https://sqlite.org/wal.html) and the
[stopped-store checks](../../test/sqlite-files.test.js).

Use this sequence for a stopped-queue drill with synthetic data before adopting
it for a deployment.

1. Pause admission and stop every worker, supervisor restart path, queue reader and
   writer for the selected tenant. Wait for process termination and preserve any
   uncertain application outcomes. Pause cannot recall an effect already in flight.
2. Record the source revision, queue identity, configuration fingerprint, snapshot
   time and file digests. Retain independent application receipts, occurrence IDs
   and later deletion decisions outside the snapshot being restored. Protect those
   records as private data too.
3. Copy only after all handles are stopped. Preserve the main `fleet.sqlite` and
   any matching `-wal`, `-shm` or `-journal` files as one frozen set. A nonempty WAL
   can contain committed data absent from the main file. Never manufacture a
   backup by deleting sidecars or copying a live main file alone.
4. Keep the archive untouched in private storage. Make a separate owner-only
   restoration copy for inspection. Opening SQLite can perform recovery and modify
   its files. Preserve mode 0700 directories and mode 0600 files, with the expected
   owner and no unreviewed links. Compare archive digests after the drill.
5. Before starting a worker, check SQLite integrity, tenant/fingerprint, persisted
   pause/revocation state, job IDs, attempts, epochs, unknown outcomes and retention
   decisions. A restored pause flag is only as recent as the snapshot. Require
   admission to remain paused regardless of its historical value.
6. Compare every potentially stale occurrence with independent receipts newer than
   the snapshot. Never dispatch a queued row simply to discover whether it already
   succeeded. Stop old workers before considering exact-attempt reconciliation.
   Resume only after the operator resolves the entire affected set.
7. Reapply applicable deletion and retention decisions to the restored copy before
   exposing results or admitting work. A successful purge of the original queue
   has no effect on an older archive. Retain or expire archives through a separate
   reviewed privacy policy. SQLite cleanup cannot erase filesystem snapshots,
   external copies or values already read by another process.

The existing reconciliation API accepts unknown attempts only. A stale queued row
whose effect succeeded after the snapshot cannot be marked successful through that
API. The drill preserves the independent receipt and explicitly cancels the stale
queued entry. Its ID and digest remain retained, preventing submission under that
same ID from executing again while that metadata is retained. Explicit cleanup
would end that protection. This records a cancellation in the restored queue,
with application success evidenced separately. It does not reconstruct the missing
original dispatch history. Unknown rows remain unknown, retain reservations and
require their existing operator reconciliation process. Cancellation or purge must
not be used to clear their uncertainty.

Do not change configuration fingerprints to make restoration open. The collection
worker fingerprint includes its configured directory and deployment settings.
Quarantine inspection with the trusted generic queue library is distinct from
moving a production worker configuration. This drill does not implement a path or
schema migration. Use matching reviewed software and the original identity for a
real recovery, with the destination chosen before workers are allowed to start.

## Exercised evidence

Run the following from the repository root.

```sh
node --test test/backup-recovery.test.js test/platform-fleet-retention.test.js
```

On 20 December 2026, all eight tests passed on macOS arm64 with Node 24.18.0.
Four are the new stopped-queue restore drill and four are existing purge tests.
The new drill exercises these boundaries.

| Controlled case | Observed result |
| --- | --- |
| A synthetic writer commits in WAL mode and is killed before close. Files are copied after its confirmed exit. | Main-only copy loses the queued job and persisted pause. The full stopped set restores both, passes SQLite integrity checking and refuses claims while paused. |
| A paused snapshot predates a completed synthetic local-file effect. | The restored job is queued. Independent evidence exposes the mismatch. No second dispatch occurs. Explicit cancellation preserves ID suppression before a reviewed resume. |
| Live private payload/result are purged after an earlier backup. | Live bytes no longer contain the synthetic sentinel. Restoring the old backup brings it back. Explicit restored-copy purge removes it again while retaining the completed ID. |
| An unknown dispatched attempt is backed up and restored. | Attempt identity, private evidence and charged capacity remain. Cancellation and purge cannot turn it into runnable work. |

Archive hashes remain unchanged after restoration and purge of the working copy.
Only private temporary SQLite queues, one synthetic Node writer and a local receipt
file participate. No browser, network, model, real account, live queue or user profile
is accessed. The fixture copies only stopped files. It does not qualify online
backup, interrupted rollback-journal recovery, cross-platform restoration, storage
hardware durability, encryption, hostile backup tampering or production service
manager behavior. It does not prove physical erasure from backups.

The database alone has no external knowledge that it is an old snapshot. Losing
newer occurrence IDs, deletion decisions or checkpoint tombstones can remove newer
duplicate protection. A verified backup format and a successful integrity check
cannot replace that missing execution evidence. Objective checkpoint keys, event
ledgers and other private stores have separate recovery requirements and are not
restored by this queue-only drill.
