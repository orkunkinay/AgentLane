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

## Optional offline utility

`scripts/fleet-snapshot.mjs` is an opt-in trusted operator tool. Existing queue
workflows do not depend on it. It uses built-in SQLite `VACUUM INTO` to create a
consistent self-contained database, including committed WAL data, rather than
copying an open main file. SQLite documents the [snapshot and durability behavior](https://www.sqlite.org/lang_vacuum.html)
and the [POSIX descriptor-close lock hazard](https://www.sqlite.org/howtocorrupt.html#_posix_advisory_locks_canceled_by_a_separate_thread_doing_close_).
The tool finishes raw file checks before opening SQLite and hashes files only after
that connection closes. It never closes an independent source-file descriptor while
holding its SQLite connection. [WAL locking metadata](https://www.sqlite.org/wal.html#read_only_databases)
may be created or updated by SQLite itself. Source queue rows, main database bytes
and committed WAL bytes remain unchanged in the measured test.

Stop all users of the selected queue, including supervisor restart paths, first.
The utility requires Node.js 22.13.0 or newer and the explicit `--stopped` acknowledgement. It cannot prove that
idle processes are stopped. The queue must already be paused or revoked and contain
no running row or outstanding lease token. Unknown attempts are allowed and remain
unknown. The selected private configuration must match the tenant, fingerprint,
capacity and lease/history limits. It does not install, stop or resume services. Its built-in-only configuration
normalization must match the existing worker fingerprint. It is not a replacement
for worker destination authorization. The standalone test compares normalization
with a queue created by the current worker, including default values.

All arguments are explicit absolute canonical paths, with no symbolic-link path
components. Source and destination-parent directories must already be owner-only.
Configuration, database, manifest and recovery files must be private regular files
with one link and the current owner. The destination itself must not exist.

```sh
node scripts/fleet-snapshot.mjs backup CONFIG_JSON SOURCE_QUEUE NEW_SNAPSHOT --stopped
```

Backup source must be the configuration's exact queue directory. The successful
stdout receipt includes `manifestSha256`, with no URLs, instructions, payloads or
results. Retain that digest independently from the snapshot. The snapshot contains
only `fleet.sqlite` and `manifest.json`; both contain private information or
metadata and remain mode 0600 in a mode 0700 directory. Do not open or modify the
snapshot as a working queue.

```sh
node scripts/fleet-snapshot.mjs restore CONFIG_JSON SNAPSHOT ORIGINAL_QUEUE EXPECTED_MANIFEST_SHA256 --stopped
```

Restore requires that separate expected digest, checks the manifest and database
size/hash, validates SQLite integrity and the original configuration identity, and
lands paused. Revocation stays revoked. Destination must exactly equal the original
`config.directory` and be absent. Archive any current stopped queue separately
before restoring. Changing configuration paths to bypass the fingerprint is refused.
No schema migration, attempt replay, uncertainty reconciliation or admission occurs.

The tool exclusively reserves a fresh private target root and stages inside it.
Complete files are fsynced and published with exclusive hard links, so concurrent
invocations cannot replace an existing target. The manifest publishes last. This is
not a claim of an atomic multi-file directory replacement. Failure can leave an
empty or incomplete private target; inspect it and preserve evidence before any
operator cleanup. A retry never overwrites it. Full filesystem durability and enough
free space remain operator prerequisites. `VACUUM INTO` can change SQLite row IDs,
so discard old list cursors after restore.

A digest detects corruption when compared with the separately trusted expected
value. It is not authentication against an attacker who controls that value or the
operator's account. Backups can contain data later deleted from the live queue and
can omit later completed effects. The separate application receipts, deletion log
and occurrence history described above must still be reviewed before resume.

Run `node --test test/fleet-snapshot.test.js` for synthetic utility qualification.
The tests cover original-path restore, unknown and revoked state, missing pause or
stop acknowledgement, running leases, digest corruption, link/permission refusal,
concurrent destination reservation, metadata-only CLI output and committed WAL
preservation after a stopped writer crash. No live queue, browser, network or
customer state participates. These checks do not establish automated rollback
detection or privacy erasure of older snapshots.

All nine utility cases and the eight related stopped-restore/retention cases passed
on 20 December 2026 with Node 24.18.0 on macOS arm64. The standalone CLI test copies
only the utility into a private directory without project dependencies and verifies
that its default configuration fingerprint matches a queue created by the current
worker. Other platforms and filesystem failure behavior require their own drill.
