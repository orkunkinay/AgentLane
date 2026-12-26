# Fixed capabilities over child pipes

`createPort` from `agentlane/port` gives a trusted supervisor a small language-neutral
boundary for a confined child. The parent supplies its already-authorized
`BrowserSession`, its own spawned `ChildProcess`, and an alias map of fixed call
templates. The child can choose aliases and increasing request numbers. It cannot
provide URLs, instructions, action arguments, tab identities, model integrations,
approvers or handler functions. Existing SDK authorization remains mandatory.

```js
const child = spawn(pinnedClientExecutable, fixedArguments, {
  stdio: ['pipe', 'pipe', 'ignore'],
  env: privateMinimalEnvironment,
});
const port = createPort({
  session,
  child,
  capabilities: Object.freeze({
    begin: Object.freeze({ method: 'open', input: {}, uses: 1 }),
    read: Object.freeze({
      method: 'collect',
      input: { fields: [{ name: 'title', role: 'heading', type: 'string' }] },
      uses: 1,
    }),
  }),
});
const report = await port.closed;
// Reap the child through the supervisor's own process lifecycle.
```

The supervisor must confine its child separately. Granting ordinary shell,
filesystem, network, browser profile, broker socket or credential access would
allow bypass of a pipe protocol. This module creates no OS sandbox and does not
kill process groups. Give the child only the two inherited pipes within the
chosen sandbox. Stderr must be ignored or routed by the parent to a private
redacting sink. A piped stderr stream or extra IPC/descriptors is rejected.
Use a dedicated session because disconnect revokes and closes it. A child process
error, including an unavailable executable, closes the port with `peer-error`
and withdraws the session without invoking a delegated operation.

Templates support open, inspect, collect, collectRecords, waitFor, observe, execute, act, agent,
extract and stats. Named inputs match the capability catalog schemas. Execute
accepts only a fixed rule ID. Observation proposals cannot be supplied as a
client argument. A fixed `execute` template can request [`returning`
fields](VERIFY-FIELDS.md) under the same grant. Anyone allowed to run the alias
may receive all those values. Omit this option for metadata-only receipts.
Collection fields, including `returning`, and extraction schemas also receive
their semantic validators. The module clones and deeply freezes templates without
mutating or freezing the caller's objects. Accessors, executable values and
reserved object keys are rejected. All model/provider and action approval
configuration belongs to the preconstructed trusted session.

Requests and responses use UTF-8 newline-delimited JSON. Send one request and
wait for its response before sending another. The only accepted request keys are
`n` and `action`, in either order. Numbers start at one and increase by one.
Aliases contain a leading ASCII letter followed by ASCII letters, digits, `_`
or `-`, with a maximum length of 64. Duplicate keys, escaped aliases, additional
keys, stale numbers, skipped numbers and pipelined frames fail closed.

```json
{"n":1,"action":"begin"}
```

A successful reply contains the same `n`, `ok: true` and `result`. A missing or
exhausted alias returns `DENIED` with `mayHaveExecuted: false`. Failed operations
return only `FAILED` or `OUTCOME_UNKNOWN`, without raw exception details, then
close the port. Uncertain open/execute/act/agent outcomes set `mayHaveExecuted`.
This flag describes an uncertain in-flight effect. A false value does not mean
that earlier successful calls produced no website effects. There is no retry or
resume protocol. The parent must reconcile uncertainty through its existing
supervisor and session mechanisms.

Default bounds are 1 KiB per input frame, 32 KiB per reply, 64 KiB total input,
1 MiB total output and 64 requests. Operator limits may rise only to 4 KiB,
64 KiB, 1 MiB, 4 MiB and 1,024 respectively. Templates number at most 32 and
together fit within 64 KiB. Each has an independent finite use count. Limits
include wire JSON overhead. No screenshot operation is exposed. Inspect and
model results may still contain private authorized page data, so grant only
observations intended for that child and select narrow roles/fields.

Operations default to 30 seconds, reply writes and cleanup to two seconds, and
the whole port to one minute. Maximums are 60 seconds, five seconds and five
minutes respectively. Backpressure waits for the pipe write callback within the
write deadline. A stalled reader, malformed frame, exceeded budget, pipe loss,
peer exit, abort signal or parent `revoke()` stops admission and destroys both
pipes. Revocation and close are requested from the trusted session with bounded
cleanup waits. Late operation results are discarded. A cleanup timeout is
reported as `cleanupComplete: false`, requiring supervisor attention. It cannot
prove that a hung browser dependency ceased executing.

`port.closed` and `port.revoke()` return a content-free report containing reason,
request/success counts, byte counts, uncertainty and cleanup completion. The
parent remains responsible for reaping or terminating its own child using its
established process controls. No arbitrary PID or process-group kill is exposed.
This single-child design deliberately has no multiplexing, remote listener,
credential files, reconnect or automatic replay.

An objective receipt with `status: "unknown"` also stops the port and reports
uncertainty, even when the SDK resolved its promise normally. A trusted SDK error
that explicitly declares `details.mayHaveExecuted === false` is treated as a
certain pre-dispatch refusal. Revocation is requested before waiting for any
error reply, so a stalled reader cannot delay withdrawal of session authority.
The input handler stays live while work runs and rejects a second frame that
arrives in a later chunk during the operation. Tests exercise both same-chunk
and delayed pipelining, an unknown objective, and bounded stalled error writes.

## Use the Python client

The [standard-library client](../../integrations/python/agentlane_port.py)
uses binary stdin and stdout. It needs Python 3.9 or later for the type syntax.
Keep stdout exclusive to the protocol. Do not log results or page text. A single
object handles sequential requests for the lifetime of one supervised process.

```python
from agentlane_port import AgentLanePort, PortError

port = AgentLanePort()
try:
    port.request("begin")
    receipt = port.request("details")
    if receipt["verified"]:
        venue = port.request("read")["venue"]
except PortError as failure:
    # Leave reconciliation to the trusted parent. Do not automatically repeat.
    raise SystemExit(2 if failure.may_have_executed else 1)
```

The client rejects concurrent calls, duplicate JSON keys, non-finite numbers,
oversize replies and mismatched request numbers. A lost or malformed reply
retires the connection with uncertainty. The parent still enforces all limits
against a child that ignores these conventions.

For a local protocol check without a browser or container, run
`python3 -IB integrations/python/test_port.py` and
`node --test test/platform-python-port.test.js`. The latter launches real Python
children with synthetic session methods. It checks Unicode results, denial
continuation, interrupted effects, late responses and client retirement. It skips
when `python3` is unavailable. These checks do not establish OS confinement.

## Run the confined example

Use a stable source directory and Node installation outside macOS Desktop,
Downloads and Documents. See [minimum-runtime checks](MINIMUM-NODE.md).
Use a local Linux Docker engine through its Unix socket. The default context
is `desktop-linux` on macOS and `default` elsewhere. Select an existing local
context with `AGENTLANE_DOCKER_CONTEXT` if necessary. The example reads that
context's endpoint and uses an empty Docker client configuration.

```sh
npm ci --ignore-scripts
node node_modules/playwright/cli.js install chromium
python3 -IB integrations/python/test_port.py
node --test test/platform-port.test.js
docker pull "$(cat examples/port-image.txt)"
npm run example:port
```

Review and rescan the [pinned Python image](../../examples/port-image.txt)
before use. CI checks the image against a fresh advisory database. The
[example supervisor](../../examples/try-port.mjs) will only run a locally
available digest. The parent owns a disposable browser, an authorized synthetic
origin and a one-use site rule. It runs the client as UID 65532 with no network
route off loopback, no host mounts, no Linux capabilities, a read-only root
filesystem, 64 MiB memory, a quarter CPU and 16 PIDs. It sets no-new-privileges
and disables Docker log persistence. Only the fixed demo source is passed by
value in the process arguments. Never put credentials or page data there.

The child tests its own confinement, requests the three permitted aliases and
attempts two denied calls. The parent checks the site receipt independently,
preservation of a draft in another tab, revocation and removal of its labelled
container. The child sees only the configured venue field from the final
collection. Its permitted actions may still cause site effects. The parent
controls the order only to the extent enforced by individual rules and browser
preconditions. Grant a single next action when sequence matters.

Treat the local Docker daemon and host as trusted. Containers share their
host kernel. Use separately isolated workers or machines for mutually
distrustful tenants. If the supervisor itself dies, reconcile its work and
inspect the exact labelled container before cleanup. A disconnect report
alone cannot attest to successful child termination.

## Evidence and limits

The [controlled run](results/port.json) used a locally built, extracted
22-file extension on macOS arm64 and Docker's pinned Linux Python image.
Each variant accepted three calls, refused two, preserved the other tab's
draft and produced one independently recorded site action. The child closed
its pipes after the fifth reply. The supervisor observed revocation and cleanup.
The second run selected the exact amd64 manifest and Docker platform under
translation. The browser and supervisor remained on arm64.

The first translated run stopped before a browser call because Python's
`statvfs` omitted the read-only flag. Both platforms' kernel mount tables
reported `ro` and both attempts to create an exclusive test file returned
`EROFS`. The fixture now requires both independent results. The report also
records the earlier setup and packaging failures. A candidate Alpine client
image had five high advisory matches and was discarded before use. The
replacement scan covered 35 Wolfi packages per platform at the recorded
database snapshot. No language package files were detected. This test
does not certify a native x86 host, a production tenant sandbox or future
advisory status.
