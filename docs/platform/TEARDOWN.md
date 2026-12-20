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
fatal cleanup result as an ordinary cancelled shutdown. The CLI reports the fixed lifecycle code,
closes the queue and private relay and exits with a failure. A five-second exit
timer bounds lingering transport handles after the CLI receives a fatal error.
The supervisor still owns termination of the entire worker and its children.

There are explicit pre-dispatch limits. Existing operator cancellation, pause or
deadline recovery can release or requeue an attempt that has no website dispatch.
No fictitious dispatch marker is added to override that authority. After a launch
or cleanup lifecycle failure, operators must verify process/container termination
before resuming such work through another worker. A queue token cannot prove that
a generic browser process has exited or that data was physically erased.

Standalone startup joins and surfaces failed backend cleanup. In the SDK,
`session.closed` reports revoked authority. The next cleanup event reports
how the backend close promise settled. This also works when an abort or timer
starts cleanup without an awaiting caller. `session.cleanup.failed` includes
an allowlisted error code. `session.cleanup.complete` only confirms backend
acknowledgement. It cannot certify physical erasure or browser exit.
The session retains any rejection. Always await `session.close()` or async
disposal and supervise the isolated worker process.

Injected tests cover delayed and rejected close, abort/finally joins, a bounded
unresponsive close, setup failure, cancellation during launch, standalone startup,
opaque errors, unknown-effect precedence, pool shutdown and pre-handle launch
failure. Two independent Fleet connections verify that a delayed close retains
its heartbeat and capacity, failed cleanup remains unknown, cancellation cannot
publish provisional data, and exact evidence reconciliation releases capacity only
after a simulated independent termination receipt. See the
[profile lifetime fixture](#profile-lifetime-fixture) for real browser coverage.

## Home directories and operator cleanup

[Playwright creates temporary artifacts](https://playwright.dev/docs/api/class-browsertype#browser-type-launch)
and AgentLane uses a fresh context for each browser. Chromium can also consult
[platform configuration outside that profile](https://chromium.googlesource.com/chromium/src/+/main/docs/user_data_dir.md).
No real browser home, profile or user credentials should be passed to a worker.

- Standalone launches create a separate owner-only `al-isolated-*` directory
  for Chromium's `HOME` and `TMPDIR`. Normal shutdown verifies its type, owner,
  permissions, device and inode, then removes it after browser close. The
  application must supply a trusted absolute temporary root. Give each supervisor
  its own private temporary directory, provisioned before starting Node. That
  directory also contains Playwright's separate profile and artifact directories.
- The single-tenant Compose service sets `AGENTLANE_WORKER_TMPFS=1`. Only Linux
  `/tmp` on tmpfs, owned by the non-root worker with mode 0700, is accepted. The
  browser home and platform trust store live there across jobs in that container.
  Each launch still gets a fresh profile. Leave the variable unset for independent
  standalone launches. Application checks cannot establish who else can mount
  the same volume, so give each tenant a separate container, UID boundary and
  storage. Never mount the host's temporary directory or real certificate database.
- After a crash or unconfirmed launch, stop admission and terminate the entire
  affected worker process tree through its supervisor. Confirm termination, keep
  unknown job receipts, then remove only that worker's disposable storage. For
  Compose, remove the stopped worker container and recreate it with new tmpfs.
  Preserve the queue and gateway volumes. For standalone workers, remove the exact
  preallocated supervisor temporary root after confirming its owner and identity.
  Do not sweep similarly named directories in a shared temporary root. If the
  original root cannot be identified, quarantine it for operator review.
- Inspect independent application evidence before reconciling the exact attempt.
  [Docker removes tmpfs on container stop](https://docs.docker.com/engine/storage/tmpfs/).
  Host swap, snapshots, core files, backups and copies delivered to a caller
  remain outside that lifecycle.

## Profile lifetime fixture

Use a prebuilt [worker image](DEPLOYMENT.md#loopback-only-qualification) on a
local Docker engine. This fixture runs a standalone Node child in a read-only
network-disabled container. The child receives a fresh private temporary root.
It opens only a synthetic loopback heading. The parent records top-level counts
500 ms after each child exits. It never walks a personal browser directory.

```sh
docker --context "$AGENTLANE_DOCKER_CONTEXT" run --rm -i --init --network none \
  --read-only --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true \
  --security-opt "seccomp=$PWD/deploy/worker/seccomp.json" \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=1770 \
  --pids-limit 256 --memory 2g --cpus 2 --shm-size 256m \
  "$worker" node --input-type=module - < deploy/worker/profile-retention.mjs
```

On 20 December 2026 both [Linux arm64 runs](results/profile-retention.json)
left zero temporary entries after normal close and after cancellation followed
by joined close. The first image left a profile and artifact directory after
`SIGKILL`. The second image also left the new private browser home, three entries
in total. All three live directories had no group or other access. Both test
containers were subsequently absent from the engine. Counts record logical
directory presence only. They do not establish physical erasure or measure
unrelated filesystem locations.
