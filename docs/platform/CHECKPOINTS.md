# Objective checkpoints

A trusted operator opens `openCheckpoints({directory, secret})` from `src/platform/checkpoints.js`. Supply an existing owner-only directory and an explicit Buffer key of at least 32 bytes. Keep the key in operator secret storage. It is never written into the checkpoint directory. SQLite files use mode 0600 and full synchronous commits. A separate kernel-held SQLite lock permits one open store per directory. A second process fails closed until that store closes or exits.

Call `begin({id, policy, objective, goal, boundary})` with the stable operator identifier, a current `policyFor()` policy, objective text and `{role, name}` goal. Canonical HMAC fingerprints bind the identifier, objective, goal and all policy constraints, including action values, model IDs, identities and budgets. The SDK also binds the execution mode and, on Chrome, the browser environment ID in the boundary. Only expiry can change for renewal. Different constraints require a new objective identifier and independent authorization. Checkpoints neither grant browser access nor prove browser ownership. Local shared-browser reattachment still requires its existing ownership witness and human authority. Isolated workers require their own valid grant and fresh target.

An attempt exposes `attempt`, `state`, `steps` and `used(actionId)`. Call `before(actionId)` immediately before possible dispatch, then `committed()` only after successful acknowledgement. A definitive refusal with no possible effect permits `refused()` instead. An exception, timeout or disconnection cannot establish that condition. Record `verified()` only after a fresh observation satisfies the goal. The trusted SDK is responsible for this evidence. The checkpoint module cannot inspect website effects.

`ready` permits unused actions. `dispatched` reports recorded dispatch, with pending state checked internally before allowing another action. An acknowledged action remains used across controlled resume and cannot repeat. `verified` prevents further dispatch. Closing or crashing with pending dispatch produces `unknown`, which blocks further dispatch. Each `before()` creates a fresh attempt UUID. Always read `attempt` after `before()` when binding external evidence.

After closing the attempt, the operator can call `reconcile({id, attempt, evidenceSha256, state})`. Supply the exact unknown attempt UUID, an opaque external evidence SHA-256 and either `dispatched` or `verified`. This records an operator assertion and retains the action as used. Reconciliation cannot requeue or remove an action. It cannot establish application truth independently. The evidence stays outside the store.

Call attempt `close()` to release its in-process handle and store `close()` to release the kernel lock. The store retains at most 512 objectives with execution details and at most 65,536 objective identities including retirement tombstones. Action history is bounded by the policy action list and step budget. Operator retirement below reclaims execution details while preserving duplicate protection. There is no automatic eviction. SQLite holds only HMACs, UUIDs, states, counts, timestamps and evidence digests. It holds no objective text, labels, action values, URLs, instructions or model prompts. It uses rollback journals with full commits. The operator key and same-UID filesystem remain within the trusted boundary.

The tests include actual SIGKILL before and after dispatch acknowledgement, duplicate prevention, expiry renewal, changed authorization rejection, concurrent-store rejection, exact reconciliation and raw-file scans for synthetic private values. These tests establish checkpoint behavior on the test machine and do not prove recovery of a browser target or successful external effects.

## Dispatch and evidence across sessions

If the store cannot return metadata or finish closing an attempt, the SDK
keeps the primary objective outcome. It adds
`checkpointError: "CHECKPOINT_REFUSED"` to a returned receipt and emits
`checkpoint.receipt.failed` or `checkpoint.close.failed` with a fixed code.
If the operation already threw, the original error survives. A missing
checkpoint budget or attempt means those fields could not be read. Treat
the step count as a lower bound and stop scheduling new work for that run.

Restore storage access and inspect the same run with its original policy
and trusted store. A SQLite reader can block the final state update. The
failed handle is retired locally and the durable dispatch intent remains.
Opening the same objective again converts a pending dispatch to `unknown`
before offering the handle. This also applies without a process restart.
Reconcile the exact attempt with independent evidence before continuation.
A cleanup warning never authorizes replay.

A successful input acknowledgement can outlive cancellation, memory pressure,
expiry or a failed read. If a required follow-up observation fails, the session
returns `performed: true`, `verified: false`, `status: "unverified"` and a safe
`verificationError`. A timeout has code `TIMEOUT`. The session blocks another
mutation with `VERIFICATION_REQUIRED`. Use `waitFor` on the exact expected marker
or inspect the page. For ordinary rules a matching observation lifts the fence.
A [protected rule](REVIEW-RECEIPTS.md#application-verification) also needs a
trusted committed receipt. Use `waitFor` or resume the same objective for
that check. Passive reads and other visible goals cannot clear the hold.
The policy fingerprint binds the receipt key. Each application check also
consumes an operation from the active objective. A session with
a lost acknowledgement instead reports an unknown outcome and stays fenced.
Check the application directly before starting any new work.

In Chrome, `RECEIPT_CONFLICT` means this request never reached browser input
but another operation reserved the same receipt. The SDK holds further
mutations for the exact marker and committed receipt. A checkpoint retains
the attempt and consumes its action ID. The local step count stays unchanged.
On resume the objective can verify the result without claiming a local click.
For an external checkpoint implementation, implement `conflicted()` to retain
this verification requirement atomically. Without that method the SDK
refuses a protected step before asking for approval.

An objective stores the action fingerprint for an outstanding verification.
After reopening the same run, the SDK checks the expected marker before
selecting another step. Each rule ID can be used at most once per objective,
including when its per-session limit is higher. Multi-step tasks that use the
same UI repeatedly need individually verifiable operations or explicit control
by an application. Use a different run ID only for a new authorized objective.

A verified objective receipt identifies its evidence. `"observation"` means the
goal was seen in this invocation. `"application"` means that the goal's marker
and its independent application receipt matched. `"checkpoint"` returns an earlier completion
or an operator reconciliation and makes no assertion about a replacement page.
Use `inspect` or `waitFor` for fresh evidence. Operators building an independent
executor can use `awaiting` and `stepVerified(id)` to record intermediate evidence.
Only record this after the required fresh observation and any independent
application checks. Existing stores migrate in
a transaction and require the latest relevant acknowledgement to be checked
again. SQLite retains the action fingerprint and no marker text.

## Objective budgets

The first use of a run ID starts its own wall-clock deadline using
`policy.budgets.ms`. Waiting for a human, closing a client or obtaining a new
grant for the same objective does not reset it. A session has its own budget
too. Once either is exhausted, stop issuing work. An objective receipt's
`budget` reports its deadline, operations charged inside the objective,
mutation attempts, model calls, reported tokens and whether usage is unknown.
Opening the browser and unrelated work outside `agent()` consume the session
budget only. A definitive refusal still spends an attempt. `steps` counts
acknowledged actions separately.

The trusted executor calls `chargeOperation()` before a budgeted browser
request. It calls `reserveModel(estimate)` before model inference and
`recordUsage(request, inputTokens, outputTokens)` with the exact reservation
UUID and provider usage afterwards. The estimate is an admission check.
Providers may exceed it. The store records actual usage and rejects over-budget
results. It cannot cap a provider's bill once a request has left the process.

A process killed in inference leaves an outstanding reservation. No replacement
can infer again on this objective until the operator obtains the real usage from
the provider. With the same trusted checkpoint handle, match the request to
`outstandingInference` and record those counts. Never estimate a missing receipt
or enter zero to unblock execution. If usage cannot be established, retire the
run for review. Stores predating budget accounting permit verification of
existing objectives but cannot authorize a new action or inference for them.


## Operator retention and retirement

`retention()` returns `{detail, tombstones, live, detailLimit, identityLimit}`.
Operators can retire a closed objective using
`retire({id, attempt, evidenceSha256, disposition})`. Bind the exact last attempt
UUID and a SHA-256 digest of private external evidence or a retention decision.
Keep that evidence outside this store. The returned receipt is
`{attempt, disposition, replayBlocked: true}`. It is an operator assertion.

The default disposition is `"retired"`. It accepts verified objectives and unused
ready objectives only when they have no pending dispatch, required verification or
outstanding inference usage. A stale attempt UUID, live handle or previously retired
ID is refused. Expiry never establishes that a side effect failed or an inference
request was unbilled. Reconcile those receipts first. If reconciliation is impossible,
the operator may explicitly choose `"abandoned_unknown"` with exact attempt and
evidence digest. This records abandonment without claiming a successful task or
known provider usage. No automated retention process should choose that disposition.
It cannot resume the objective or recover provider charges. It permanently blocks
that run ID just like ordinary retirement.

Retirement transactionally removes action history, budgets, usage reservations and
prior evidence rows. It retains the keyed identity, a deliberately incompatible scope
sentinel, last attempt, disposition, evidence digest and retirement timestamp. The
objective becomes a tombstone. `begin()` refuses its ID under any policy, objective
or renewal. Do not create another store or ID to repeat an uncertain objective.
Retirement frees one of the 512 detailed slots. The 65,536 identity ceiling includes
tombstones and fails closed. Exact duplicate prevention for unlimited arbitrary IDs
cannot use bounded storage. Long-lived services must retain this ledger and plan an
explicit new namespace with application reconciliation when reaching that ceiling.
Deleting the directory, losing the secret or restoring an older backup loses newer
duplicate protection. Retention is not authorization to do any of those things.

`compact()` requires no live handles and returns `{compacted: true}` after SQLite
`VACUUM`. It preserves all tombstones. The store enables SQLite secure deletion and
uses full synchronous commits with rollback journals. Compaction rewrites live pages
and can need temporary disk space comparable to the database. It is an operator
maintenance action, with no automatic retry. Logical deletion and compaction cannot
guarantee erasure from SSD wear leveling, filesystem snapshots or backups. Apply
private backup retention separately. No webpage text, inputs or URLs were stored in
these tables in the first place.

Opening a safe existing WAL-mode database converts it to rollback-journal mode
through SQLite. Existing WAL, shared-memory and rollback-journal files must also be
regular, singly linked, owner-only files before opening. Never remove SQLite sidecars
to force recovery. Schema version zero migrates to version one without inferring
missing execution or budget evidence. Unknown future versions fail closed. Older
readers still see a retained objective row with an incompatible scope and therefore
refuse a retired ID. They may count tombstones toward their older 512-row ceiling,
which safely prevents additional work. Use matching upgraded clients for reclaimed
capacity. Keep the database, sidecars and secret together during recovery.
