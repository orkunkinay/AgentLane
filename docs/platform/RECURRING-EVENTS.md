# Finite recurring event batches

`examples/recurring-events.mjs` is a trusted local operator example for the existing
self-hosted collection queue. A supervisor explicitly invokes one bounded batch.
The example launches no browser, model, timer, remote write or recurring schedule.
The separately authorized existing worker processes its submitted jobs. Follow
[deployment](DEPLOYMENT.md) and [operations](OPERATIONS.md) for that worker.

The example collects visible HTML articles with four required fields. Each article
has one heading title and uniquely labelled `Event ID`, `Date` and `Venue` text.
Dates must be real calendar dates in `YYYY-MM-DD` form. Event IDs must be stable
source identifiers containing the accepted ASCII identifier characters. Configure
an authorized public HTTPS origin and exact paths whose markup fits this recipe.
The example cannot infer stable identity from a title or browser element reference.
Repeated titles with distinct event IDs remain separate events. A site's asserted
identity and values remain untrusted evidence. This example does not verify that
an event exists or enumerate offscreen content.

## Two explicit collection occurrences

Use the existing private worker configuration and initialize its queue once with
`scripts/fleet.mjs init`. Keep at most 16 distinct permitted paths in each manifest.
Create two manifests using the following helper in a trusted operator script.

```js
import { writeFileSync } from 'node:fs';
import { exampleManifests } from './examples/recurring-events.mjs';

const manifests = exampleManifests('/events');
for (const manifest of manifests) {
  writeFileSync(manifest.id + '.json', JSON.stringify(manifest), {
    flag: 'wx',
    mode: 0o600,
  });
}
```

These manifests describe sequence one and sequence two. Their occurrence IDs are
`events-occurrence-1` and `events-occurrence-2`. They are examples of separate
operator-authorized visits, with no automatic timing policy. A real operator
must choose identifiers that have never represented another occurrence in the
queue or ledger. The ledger binds each complete manifest on first use. Changing
its paths, order, sequence or IDs under the same batch ID fails closed.

Create an owner-only ledger directory separately. Invoke the one-shot command
with absolute paths chosen by the operator.

```sh
node examples/recurring-events-cli.mjs CONFIG_JSON LEDGER_DIRECTORY events-cycle-1.json
```

A pending summary means submitted jobs still need the existing worker. After the
worker settles them, invoke the identical command again. Submit sequence two only
after sequence one commits. Re-running an already committed manifest returns its
retained summary and cannot roll event state back. A fresh visit needs a distinct
occurrence ID. There is no atomic multi-job submission. On a partial submission,
repeat the same immutable manifest and IDs. Existing identical jobs return their
retained state. A known queue-full refusal leaves the unsubmitted occurrence
eligible for a later explicit call. Check queue-history headroom before the batch.
If it fills, free only unrelated reviewed history or stop for an operator decision.
Deleting an uncommitted occurrence to make space prevents this ledger from resuming it.

The ledger records a durable submission intent before calling the queue API. If a
process dies with that intent and the queue contains no receipt, the example stops
with `RECEIPT_MISSING`. It cannot distinguish a never-submitted job from a job whose
history was deleted. It never recreates that occurrence automatically. Preserve
both stores and inspect the independent operator evidence. Do not clear the intent
or change IDs merely to make the batch run.

## Publication and identity

The operator library is `openEventLedger({directory, config})`. Call
`ledger.batch(fleet, manifest)` with a matching current queue handle. Its return
contains bounded summary metadata only. `ledger.events()` explicitly reads the
private committed event view, `ledger.receipts()` reads committed receipt metadata,
and `ledger.audit()` reports retained receipt and decision counts. Close the ledger
after use. Applications may consume returned values locally. The supplied CLI
prints summaries and fixed errors only, without event content or raw exceptions.

The ledger stores each successful job receipt separately, including duplicate event
observations. Successful receipts can be retained as staged evidence before batch
publication. Conflicting receipts remain available privately for investigation.
The committed event view changes only when every job succeeds and every record
validates. Missing, cancelled, failed, blocked or unknown work cannot produce partial
current-batch output. A current pending batch leaves the prior committed view intact.
Within one batch, two differing records for the same `(origin, eventId)` stop
publication. Identical duplicates merge into one event while retaining both receipts.
Between batches, the higher operator sequence wins. Event dates may legitimately
move earlier or later, so date ordering does not determine update authority.

Unknown outcomes stop submission and publication. The example records the current
state, attempt and epoch for review. It never reconciles, cancels or reissues them.
Use the existing queue's exact-attempt reconciliation only after stopping old
workers and reviewing independent evidence. The ledger retains the resulting
receipt's reconciliation digest when available. Cancelled and failed occurrences
remain visible blockers. A new occurrence requires a separate operator decision.

## Storage, sharding and recovery

The ledger directory must already be mode 0700 under the current OS identity.
Its SQLite files are mode 0600. Symlink directories, symlink files, hardlinked files
and unsafe SQLite sidecars are refused. A kernel-held separate SQLite writer lock
excludes simultaneous ledger writers and releases on process death. Same-UID
processes remain trusted. This is not hostile-tenant isolation.

The ledger binds the complete normalized queue configuration fingerprint, including
its directory and deployment settings. It uses full synchronous transactions,
rollback journals and SQLite secure deletion. It stores private event data and raw
successful receipts as well as metadata. There is no automatic retention or erasure
claim. Maximums are 64 batches, 16 occurrences per batch, eight records per job,
16,384 unique event identities and 8,192 decision records. Hitting a limit stops
work. The existing queue's independent `maxJobs` limit also applies.

Use queue `purge` or `dispose` only after the needed receipts have been committed
or retained in the ledger. They preserve job IDs. Queue `cleanup` removes IDs and
ends queue deduplication. If an uncommitted occurrence loses its queue receipt, this
example stops permanently for that manifest. Committed manifests can still return
their local receipt without contacting the queue. Do not reuse their occurrence IDs
on another shard.

For rotation, finish the bounded shard, stop its workers and retain its immutable
manifests, private ledger and queue evidence. A new shard requires an explicit
operator namespace and never-used occurrence IDs. Its local ledger does not provide
global event deduplication. Retain and merge prior event views through an independently
reviewed local application transaction keyed by `(origin, eventId)`, using an operator-defined global
shard order together with each shard’s batch sequence. Sequence values are local
to one ledger and must not be compared across shards without that global order. This example provides no automated cross-shard merge or deletion.
Do not discard a shard containing unknown work or an unresolved submission intent.

Back up only a consistent quiescent set of queue and ledger databases, matching
configuration, manifests and any SQLite sidecars. Never unlink sidecars to force
recovery. Restoring an old backup can lose newer submission intents and receipts.
Do not resume collection until the operator reconciles everything newer than that
snapshot against independent evidence. Filesystem snapshots, backups and previously
read application data need their own privacy retention controls.

`node --test test/recurring-events.test.js` uses disposable local queues and injected
fixture workers. It covers two occurrences, repeated titles, duplicate receipts,
monotonic updates, partial submission, conflict refusal, uncertain outcomes, file
protection, concurrent writers, crash intent recovery and content-free CLI summaries.
It performs no network requests, model inference or real browser execution.
