# Durable browser workflows

The independent browser worker retains the existing private SQLite queue and exclusive worker lock. It can finish a submitted workflow after its MCP client disconnects. It creates a new ephemeral lane for each job. An interrupted mutation remains uncertain and is never replayed automatically. Browser restart does not restore ownership from stored tab identifiers.

Workflows retain their existing `url` and one to twelve `steps`. They also accept `budgetMs` between 100 and 600000 milliseconds, with a default of 120000, and an optional `finalSha256` containing the expected final PNG digest. The execution budget starts when the worker begins the workflow. It excludes queue wait. The existing browser transport timeouts can stop an individual operation sooner.

`completed` preserves the existing meaning of acknowledged workflow dispatch. Read `result.verification.verified` separately. It becomes true only when the last step is an explicit matching `verify`, or an explicit `finalSha256` matches an additional final screenshot. Later steps invalidate earlier verification. The receipt verifies screenshot equality. A website's external side effects require application-specific evidence. Screenshot equality cannot establish a payment, message delivery or database commit.

A mismatched step precondition returns `needs_review` with `FRAME_CHANGED`. A mismatched final assertion returns `needs_review` with `POSTCONDITION_FAILED`. Budget expiry uses `BUDGET_EXCEEDED`, cancellation uses `CANCELLED`, and other browser failures use `BROWSER_OPERATION_FAILED`. Error messages and page text are excluded from these receipts. When a mutation call has an uncertain result, the job becomes `outcome_unknown`. Cancellation cannot undo an acknowledged earlier effect.

An operator can resolve an uncertain browser attempt after checking the owning application. Obtain the run UUID from job status, retain the evidence privately and calculate its SHA-256. Run the following command with those exact values.

```sh
node scripts/browser-worker.mjs reconcile QUEUE_DIRECTORY JOB_UUID RUN_UUID EVIDENCE_SHA256 completed
```

The final argument also accepts `failed` or `cancelled`. Reconciliation requires an exact `outcome_unknown` attempt, records the digest, run, resolution and timestamp, and never returns work to the queue. The receipt contains an operator assertion. AgentLane does not inspect the evidence file or independently verify that assertion. This command works without connecting to Chrome. It inherits the existing operator boundary of private files owned by the same OS user. MCP clients receive no reconciliation tool. Status retains the original result and exposes the reconciliation receipt separately.

Targeted tests cover final assertions, stale preconditions, uncertain dispatch, budget expiry, cancellation before dispatch and exact-attempt reconciliation. `experiments/browser-jobs.mjs` exercises client disconnection, a successful legacy final assertion, mismatch and cancellation during navigation in disposable Chrome. The managed runtime's surviving process attempts and cgroup accounting remain separate from browser target continuity. A production browser pool still requires dedicated tenant, filesystem and network boundaries.

## Local verification on 2026-12-19

The disposable `node experiments/browser-jobs.mjs` fixture passed twice. The expanded run checked `finalSha256` success, final mismatch, persistence after client disconnection, operator reconciliation and no extra fixture submissions. It recorded exactly two intended application commits, with an interrupted navigation classified `outcome_unknown` at progress two. These are controlled local results and do not establish hosted CI or arbitrary-site reliability.
