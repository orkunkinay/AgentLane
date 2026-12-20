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
Use a dedicated session because disconnect revokes and closes it.

Templates support open, inspect, collect, waitFor, observe, execute, act, agent,
extract and stats. Named inputs match the capability catalog schemas. Execute
accepts only a fixed rule ID. Observation proposals cannot be supplied as a
client argument. Collection fields and extraction schemas also receive their
semantic validators. The module clones and deeply freezes templates without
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
