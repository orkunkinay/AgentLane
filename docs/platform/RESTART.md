# Worker restart qualification

Three independent [runs](results/restart.json) on Docker Desktop Linux arm64
each produced two automatic container restarts, three browser requests and no
duplicate requests. All three ended with two successful jobs and one unknown
job that retained its reservation. A separate operator check cancelled two
probe jobs and prevented further dispatch. The ledger is a synchronous file
written by the synthetic HTTP handler on a private volume, independent of the
queue's success records. It shares the worker's failure domain.

| Interrupted point | Supervisor behavior | Verified after replacement |
| --- | --- | --- |
| Live lease before dispatch, exit 71 | Restart, reopen queue, wait for expiry | A fresh attempt succeeded with one request |
| After the server recorded a request, before task completion, exit 72 | Restart, reopen queue, wait for expiry | Unknown attempt held, no second request |
| Remaining capacity | No further restart | Unrelated job succeeded once, revoked claim could not proceed |

The [runner](../../deploy/worker/restart-test.mjs) checks the rendered
[Compose policy](DEPLOYMENT.md#optional-worker-restart), applies it to a
disposable container with no external network, and checks the actual restart
count, boot sequence, exit codes, receipts and final state. It removes its own
container and volume. There were no remaining labeled resources after these runs.
The [fixture](../../deploy/worker/restart-fixture.mjs) exercises the worker's
claim and heartbeat logic, the collection loop and sandboxed Chromium. Both
planned exits occur after at least eleven seconds of uptime. The browser
adapter maps the allowed synthetic paths to a loopback server. No personal
profile, live origin, model or production queue participates.

Reproduce on a private local Docker context with a trusted
[worker image](DEPLOYMENT.md) already built. Supply the complete immutable
image ID, including the `sha256:` prefix. Allow two CPUs, 1 GiB and 256 PIDs.

```sh
node --test test/deployment.test.js test/restart-fixture.test.js
AGENTLANE_DOCKER_CONTEXT=desktop-linux node deploy/worker/restart-test.mjs "$WORKER_ID"
```

The result covers planned process exits under `on-failure:3`. It does not
establish recovery across host or daemon restarts, volume loss, public egress
failures or simultaneous controller loss. For abrupt termination and transport
failures see the [private deployment trials](PRIVATE-ENDURANCE.md). Confirm
external effects with independent evidence before [reconciliation](OPERATIONS.md).
