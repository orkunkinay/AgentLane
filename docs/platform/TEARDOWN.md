# Isolated browser teardown and capacity

Closing an isolated backend immediately fences further browser authority and
invalidates its frame. Every explicit close, abort listener, setup failure and
worker finally path joins the same close promise. A second call cannot treat a
pending first close as completed. Browser close rejection or a ten-second teardown
timeout returns the fixed `BROWSER_CLEANUP_FAILED` lifecycle error. A late library
completion does not reopen authority or clear that failed promise. The timeout
depends on a responsive Node event loop and does not replace OS supervision.

Public-worker observations remain provisional while their browser is closing.
`workOnce` retains its Fleet claim and heartbeat throughout teardown under the
original task deadline. Only after cleanup joins does it recheck the attempt,
epoch, deadline and cancellation state and publish terminal success. A second
connection cannot spend that capacity while close is pending. Failed cleanup after
dispatch retains `unknown` with no published result, holding its cost until an
operator reconciles the exact attempt with evidence after verified teardown. No
website operation is repeated to resolve cleanup uncertainty.

A failed actual `chromium.launch` attempt that returns no owned handle produces
`BROWSER_LAUNCH_FAILED`. Invalid grants, unavailable pinned-engine preflight and
cancellation before the launch call keep their ordinary classifications. Once a
launch attempt has failed, the library's internal close/kill effort cannot be
independently confirmed through the public handle API. The worker therefore stops
admitting work. It records an unknown resource outcome if its original lease still
permits settlement, without inventing a website dispatch.

The pool stops all local slots, awaits their teardown and propagates lifecycle
failure even when cancellation or another pool error already began shutdown.
Known uncertain effects retain `OPERATION_OUTCOME_UNKNOWN` in sanitized SDK errors,
with separate fixed lifecycle/termination metadata. Cancellation cannot disguise a
fatal cleanup result as an ordinary cancelled shutdown. The Fleet CLI already
returns a nonzero exit on pool failure. Its controlling supervisor must terminate
the worker/container if library child handles keep the process alive.

There are explicit pre-dispatch limits. Existing operator cancellation, pause or
deadline recovery can release or requeue an attempt that has no website dispatch.
No fictitious dispatch marker is added to override that authority. After a launch
or cleanup lifecycle failure, operators must verify process/container termination
before resuming such work through another worker. A queue token cannot prove that
a generic browser process has exited or that data was physically erased.

Standalone startup now joins and surfaces failed backend cleanup. Automatic SDK
expiry/abort callbacks still intentionally suppress their immediate rejection;
the session retains the rejected close promise. A standalone owner must await
`session.close()` or async disposal and supervise its isolated worker process.
`session.closed` reports revoked authority and does not certify physical teardown.
No change to that automatic-expiry event contract is included in this patch.

Injected tests cover delayed and rejected close, abort/finally joins, a bounded
unresponsive close, setup failure, cancellation during launch, standalone startup,
opaque errors, unknown-effect precedence, pool shutdown and pre-handle launch
failure. Two independent Fleet connections verify that a delayed close retains
its heartbeat and capacity, failed cleanup remains unknown, cancellation cannot
publish provisional data, and exact evidence reconciliation releases capacity only
after a simulated independent termination receipt. These tests launch no browser
or container. Real image startup, normal cleanup and worker shutdown need fresh
image smoke/recovery runs. Existing live endurance images and sessions were untouched.
