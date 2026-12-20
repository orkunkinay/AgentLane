import {
  Fleet,
  FleetError,
  type FleetLease,
  type FleetJSON,
  type FleetStats,
  type FleetPrivateStatus,
} from 'agentlane/fleet';
const fleet = Fleet.init('/private/operator/queue', 'tenant', 'a'.repeat(64), { capacity: 2 });
const input = {
  id: 'one',
  payload: { public: ['value', 1, true, null] },
  dependencies: [],
  resources: ['catalog'],
} as const;
fleet.submit(input).state satisfies string;
fleet.submit({ ...input, id: 'limited', deadline: Date.now() + 60000 });
// @ts-expect-error Absolute deadlines must use Unix milliseconds.
fleet.submit({ ...input, deadline: 'tomorrow' });
const claim = fleet.claim({ workerId: 'trusted-worker', capacity: 2 });
if (claim) {
  claim satisfies FleetLease;
  claim.payload satisfies FleetJSON;
  fleet.heartbeat(claim);
  fleet.dispatched(claim);
  fleet.finish(claim, 'succeeded', { verified: true });
  // @ts-expect-error The typed lease is immutable.
  claim.epoch = 42;
}
fleet.control('pause') satisfies FleetStats;
fleet.control('resume');
fleet.control('cancel', { id: 'one' });
fleet.control('reconcile', {
  id: 'one',
  outcome: 'failed',
  attempt: 'exact-attempt',
  epoch: 0,
  evidenceDigest: 'e'.repeat(64),
});
const status = fleet.status('one');
if (status) {
  status.attempt satisfies string | null;
  // @ts-expect-error Private payload requires explicit opt-in.
  status.payload;
}
const privateStatus = fleet.status('one', { includePrivate: true });
if (privateStatus) privateStatus satisfies FleetPrivateStatus;
fleet.list({ limit: 20 }).at(0)?.cursor satisfies number | undefined;
fleet.timeline('one').at(0)?.state satisfies string | undefined;
fleet.dispose({ id: 'one' }).disposed satisfies number;
fleet.dispose({ before: Date.now() });
fleet.purge({ before: Date.now() }).checkpointPending satisfies boolean;
fleet.retentionStatus().lastPurge?.checkpointPending satisfies 0 | 1 | undefined;
fleet.cleanup({ before: Date.now() }).removed satisfies number;
// @ts-expect-error Cleanup ends idempotency and requires an explicit cutoff.
fleet.cleanup();
// @ts-expect-error Select a single job or an age cutoff.
fleet.dispose({ id: 'one', before: Date.now() });
new FleetError('STALE_LEASE').code satisfies string;
// @ts-expect-error Reconciliation requires the exact attempt, epoch and evidence digest.
fleet.control('reconcile', { id: 'one', outcome: 'succeeded' });
// @ts-expect-error Cancel requires an ID.
fleet.control('cancel');
// @ts-expect-error Unknown is not a reconciled terminal outcome.
fleet.control('reconcile', {
  id: 'one',
  outcome: 'unknown',
  attempt: 'x',
  epoch: 0,
  evidenceDigest: 'e',
});
// @ts-expect-error Payloads cannot contain executable functions.
fleet.submit({ id: 'bad', payload: { run: () => 1 } });
// @ts-expect-error Raw database access is outside the supported operator API.
fleet.db.exec('SELECT 1');
// @ts-expect-error Internal transitions are not a public operator method.
fleet.transition('one', 'succeeded');
// @ts-expect-error An explicit cutoff is required for age-based purge.
fleet.purge();
fleet.close();
