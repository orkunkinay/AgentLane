# Coordination and recovery in 0.2.0 source

This is unreleased source. The store's verified 0.1.1 package does not contain these
extension changes. Use a manual source build in a disposable profile for validation.
The local broker requires Node.js 22.13+. Do not replace a personal installation
merely to run tests.

![Implemented coordination and trust boundaries.](images/coordination.svg)

## One broker, explicit browser capabilities

The Chrome-launched native host remains the local broker. A kernel-held SQLite
transaction elects one host for a state directory. The lock dies with the process;
there is no heartbeat or PID-based lock takeover. Socket cleanup compares the
original inode. A live older host is still protected by a socket probe.

MCP callers never choose tab IDs or logical session IDs. The host supplies routing
identities; the extension owns the browser capabilities. Every debugger command
checks cancellation, control generation, window state and current tab membership.
A tab move event revokes ownership even if the human moves the tab back later.

```mermaid
flowchart LR
  A[Codex MCP] --> B[Native host broker]
  C[Claude MCP] --> B
  D[Cursor MCP] --> B
  B --> J[Bounded metadata journal]
  B --> E[Extension capability gate]
  E --> Q[Per-owner FIFO queues]
  Q --> T1[Owned tab A]
  Q --> T2[Owned tab B]
  Q --> M[Shared screenshot staging mutex]
  H[Human keyboard and pointer] --> W[Human window]
  W --> P[Existing Chrome profile]
  T1 --> P
  T2 --> P
```

Renderer-targeted input and navigation on independent tabs can overlap. Screenshot
capture, opening and closing share a FIFO mutex because the lane window has one
selected-tab surface. This is not parallel screenshot capture. Each client has one
in-flight socket request. The host has separate limits of 64 ordinary connections
and 64 ordinary pending requests. Verified returning owners can use up to two
additional connections and up to two additional pending status reads while
recovering their tabs. An ordinary connection can negotiate successfully while
its first operation is refused because the request pool is full. Ordinary
connections have five seconds to bind an identity or dispatch their first
operation. A newly admitted reserved connection has 400 ms to submit its
first accepted browser request. If the slot expires unused, the connection
closes and the owner can reconnect. An accepted request uses the normal
operation timeout. Ordinary connections and reserved connections with
accepted work keep their slots until disconnect.
If status confirms that the current workspace has lost the session's ownership
witness, the broker returns that status and releases its reserved connection.
The session can acknowledge the lost tab with `lane_close` on an ordinary
connection. Temporary tab or window lookup failures leave reservation
eligibility intact.
Only established peers affect the per-owner allowance. The adapter and lane
queues are capped at 128. The visual MCP adapter counts its active command
toward that limit. Cancelling an entry that is still waiting frees its
slot immediately. Live entries keep their order and original pause generation.
An explicit release may interrupt a stalled handback poll only when it is
the sole command. Cancellation after dispatch can leave an unknown outcome.
Check the site before considering any new action. Chrome can impose a
profile-wide tab edit lock during dragging. Only its explicit pre-dispatch
refusal is retried, with a bounded wait.

## Optional logical sessions across MCP/native-host restarts

The updated interactive stdio adapter keeps a private memory-only key by default.
Bridge or socket loss fences input and preserves the exact tab while the extension
worker and logical owner survive. The same MCP process can call status and resume.
Legacy and explicitly ephemeral programmatic clients retain the earlier disconnect
cleanup behavior. A transport disconnect never authorizes focus recovery. Use a
persistent file below for automatic capability continuity across MCP process restarts.

When pausing work on a recoverable browser session, call `lane_open` with
`action: "release"` to disconnect its browser socket while leaving the tab and the
MCP process open. This lets another owner use the slot. To return, call
`lane_open` with `action: "status"`, explicitly `resume` the surviving tab, and
take a fresh screenshot before input. An ephemeral browser connection refuses
release because disconnecting it can close its tab. Use `lane_close` when the
task is finished and the owned tab should be closed.

If a one-use connection drops, automatic cleanup only closes a background
tab in an unfocused, restored window. Selecting a tab can therefore leave
it available for **Release tab to me** even after leaving the window.
Use **Take control** before editing a tab yourself. Selection alone cannot
replace a handoff or prevent an explicit close request.

Create a separate private capability file for each logical agent:

```sh
node scripts/create-session.mjs "$HOME/.agentlane/sessions/research.json"
```

Set `AGENTLANE_SESSION_FILE` in that MCP server's environment to the absolute file
path. For example, add this to its existing Codex MCP configuration:

```toml
[mcp_servers.agentlane.env]
AGENTLANE_SESSION_FILE = "/absolute/path/to/.agentlane/sessions/research.json"
```

Use distinct files for simultaneous logical agents, even in the same client product.
The file contains a local bearer capability, not website credentials. Keep it private;
do not commit it. The broker stores only its hash, host-assigned client/session IDs,
a browser-environment binding and whether browser work was opened. At most 256
persistent identities are accepted. The file is never overwritten by the creator.

Chrome-local storage holds a random environment ID, specific to this extension
installation/profile. The broker connection also gets a fresh generation each start.
A live socket lease prevents two adapters from controlling one logical session.
Knowing a session ID is insufficient; reconnect requires its capability file.
This does not sandbox another process running as the same OS user that can read files.

On persistent disconnect, the extension immediately fences work and invalidates frames,
retaining the exact in-memory tab capability. Reconnect with the same file and call
`lane_open`. If that capability survives, the result says `recovered: true`,
`opened: false`, and `observationRequired: true`. The supplied URL is not navigated.
Take a new screenshot before input. A conflicting live client gets `SESSION_IN_USE`.

A terminated worker can reconcile a trusted Chrome-session witness against live
DevTools target identity, original window, unchanged settings/environment and retained
browser rules. It begins in HUMAN_CONTROL and requires explicit popup handback;
old screenshot tokens and operations are discarded. See [session continuity](SESSION-CONTINUITY.md).
Chrome restart/extension reload clears the witness: recovery fails closed with
SESSION_RECOVERY_FAILED. No disk tab-ID, URL or title adoption occurs. Explicit
lane_close acknowledges the loss before a fresh open; a new tab is not recovered.

## Operations, cancellation and unknown outcomes

The local journal contains at most 4,096 recent records: opaque IDs, operation name,
timestamp and state. No URLs, arguments, screenshot data, input text or website
responses are stored. Schema changes are transactional. Corrupt or unknown schemas
fail closed. Startup converts interrupted dispatches to `OUTCOME_UNKNOWN` (interrupted
read-only screenshots to `FAILED`). It never replays them.

At capacity a new admission retires the oldest settled record by insertion
order. Wall-clock timestamps are diagnostic only. In-flight operations stay
in place, and admission fails if no settled record can be retired. A receipt
reservation expires with its operation, including after an unknown outcome.
An application that needs a longer horizon must maintain its own ledger.
Run `node experiments/broker-retention.mjs` for the full-journal clock test.

```mermaid
stateDiagram-v2
  [*] --> RUNNING: durable record before forwarding
  RUNNING --> COMPLETED: browser acknowledgement
  RUNNING --> FAILED: confirmed rejection
  RUNNING --> OUTCOME_UNKNOWN: lost acknowledgement or interrupted mutation
  OUTCOME_UNKNOWN --> [*]: observe and explicitly decide; never auto-replay
```

`COMPLETED` means Chrome acknowledged the command sequence, not that a website saved
or committed. Browser dispatch, browser acknowledgement and website effect are three
different observations. A recorded operation ID is never replayed within the bounded
retention window; this is not an unlimited deduplication or exactly-once guarantee.
Screenshots can be recaptured; clicks, text, keys and navigation are not automatically
repeated. MCP cancellation before dispatch is safe; after dispatch it is uncertain
and fences the socket/session. Cancellation is not rollback.

Two owners can both see an absent application receipt before either acts.
For a protected input the broker serializes only the local admission check
and journal write. The first reservation wins. The second request receives
`RECEIPT_CONFLICT` without dispatch, even with fresh approval. The operation
fingerprint retires with its journal record. Check the application's ledger
before continuing. See [scope and evidence](platform/REVIEW-RECEIPTS.md#application-verification).

The 0.2.0 extension requires visual disclosure version 4 before normal setup.
The separate SDK disclosure is version 4 and is off by default. The native
handshake uses disclosure protocol 2 to enable journal retention. Legacy extensions remain usable without
new journal retention (`coordination.journal: false`); persistent sessions require
the updated extension. Upgrading the checkout does not reload an installed extension.

New adapters negotiate bridge protocol compatibility before dispatch. An older native
host returns `BROWSER_BRIDGE_UPGRADE_REQUIRED` without sending a browser action; restart
the native bridge and MCP process after updating source. With journalling enabled,
errors identify the journal operation ID with `operationIdSource: "journal"`. Inspect
one record locally with `node scripts/operation-status.mjs <journal-operation-id>`.
This read-only diagnostic is not proof of a website effect and never retries work.

If recording an acknowledgement fails, the caller receives the journal ID with
`OPERATION_OUTCOME_UNKNOWN`. The row can remain `RUNNING` until the next journaled
request or broker restart records the unknown result. A new request refused with
`BROWSER_JOURNAL_UNAVAILABLE` was stopped before dispatch. Inspect the website
before acting on the earlier operation.
If the current broker and extension confirm the exact tab, they can return
pixels or page roles during a journal outage. The result identifies itself
as observation only and carries no input token. Screenshot options that
allow tab selection or request a guarded point require a durable receipt.

For persistent sessions, the broker commits the opening marker with the receipt
before forwarding the request. A completed open or adoption separately records
verification for reserved admission. This verification survives operation-receipt
rollover. The extension still checks the exact browser and surviving tab before
recovery. A confirmed close or an open that was refused before execution clears
both markers atomically. A failed write rolls back the terminal receipt and marker
changes.

Schema 4 migrates verified ownership from retained, unambiguous acknowledgements
in existing journals. An older session without that evidence can establish it on
an ordinary connection by explicitly resuming its surviving tab. Older brokers
reject schema 4.

## Human control and observation-only access

When an agent asks for MFA/CAPTCHA or another human action, open AgentLane's popup.
The agent must not solve the challenge or focus its window as a workaround.

1. Use the handoff request shown with the short surface label. An operator can also choose **Take control** on an active tab.
2. Wait for **Your turn**. The requesting popup shows **Requesting control**
   while it waits for the worker. Other open setup views show **Pausing agent**
   once the worker fences new and queued operations. The current operation may
   still be finishing at that point.
   Already-dispatched effects cannot be undone; inspect the page before acting.
3. Choose **Open this tab**, then complete the human interaction.
4. Return to your usual window and choose **Hand back to agent**. Focus/minimization
   and ownership checks run again. A new screenshot is required. The agent cannot
   infer handback from changed page content.
5. A disconnected tab can be explicitly offered to another agent. **Release tab to me**
   removes debugger ownership and leaves the tab open. A released tab cannot be reclaimed by URL.

**Observe only** denies agent input, navigation and fresh website opens. A queued
operation is fenced when the policy changes. The agent can take screenshots, resume
its surviving tab, adopt a tab explicitly offered by the operator, or close an
agent-controlled owned tab. If a restricted session needs a new page, use
**Prepare a tab to share** in setup and offer it to that session. Choose **Allow
interaction** on the owned tab to restore input. Legacy sessions default to interaction
for compatibility. Chrome stores the restriction as local policy metadata for the
logical session. Agent arguments and page content cannot change it.

If Chrome cannot save **Observe only**, the restriction takes effect
immediately. Choose **Save restriction** in the popup before restarting
Chrome. The browser-session copy can survive a worker restart but Chrome
clears it on browser restart. **Hand back to agent** returns control and
preserves the restriction. Only **Allow interaction** restores input. If
Chrome reports a failed grant, check the current access in setup before
trying again. A new screenshot is required after a change.
The popup updates from lifecycle events; there is no health-polling timer.

<img src="images/human-handoff.png" width="320" alt="Human-control session panel in a disposable profile, offering explicit handback, release and observation-only access." />

*Actual 0.2.0 source UI from the disposable setup test; synthetic page only.*

## Limits and verification

Source 0.2.0 enforces selected origins on document destinations with browser-held
rules and Fetch, including redirects and child documents. It adds CSP sandbox and
Permissions Policy restrictions; these alter modal/popup/download semantics. Site
subresource requests and account effects are still shared. No raw JS, cookies or
storage tool is exposed. See [browser boundaries](BROWSER-BOUNDARIES.md) and the
[physical acceptance protocol](PHYSICAL-ACCEPTANCE.md). Chrome restart restoration
is a safe failure, not target adoption. Unsupported browser UI remains possible.

```sh
npm test
node experiments/setup.mjs
node experiments/dropdown.mjs
AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser
node experiments/reliability.mjs
node experiments/recovery.mjs
```

These use synthetic data/disposable profiles. Reliability tests cover 1/2/5/10/20
real MCP clients, exact distinct server submissions, human selected-tab/input
preservation and resource cleanup. Recovery injects a native-host loss after a real
server effect and before its acknowledgement. The lifecycle harness additionally exercises actual worker termination, renderer crash,
graceful Chrome restoration and SIGKILL/relaunch. Physical concurrency, real-account
compatibility and comparative baselines need separate evidence. See EVIDENCE.md and
benchmark documentation for measured results and omissions.

See [Browser session collaboration](BROWSER-COLLABORATION.md) for the current tool arguments and authentication workflow.
