# Background runtime developer preview

You can give an agent a copy of a document to edit while you keep typing in your
editor. A workspace worker can finish a submitted sequence of edits after the MCP
client exits. You can also enable the existing authenticated Chrome lane, an offline
Linux command environment, an isolated graphical display, a private offscreen macOS editor or scoped native window observation. Each grant is an
operator choice. These source features require the checkout and Node 22.13+.
They have separate installation and acceptance status from the Chrome Web Store release.

## Configure a runtime connection

Run `npm ci`. Create a private workspace from selected text files as described in
the README. Point a stdio MCP entry at Node with these two arguments,
using absolute paths: `src/runtime-mcp.js` and a JSON config file. For example:

```json
{"workspace":"/private/path/to/task-a","browser":true}
```

Keep the configuration under operator control. Give distinct agents distinct
workspace directories. Sharing a directory gives both clients access to every
staged document and job there. The Chrome grant requires the normal extension
disclosure, native bridge and prepared lane. Direct browser MCP clients continue
to work. In source builds, `lane_click` also accepts `gesture: "hover"` with a
fresh frame. Older hosts reject that operation.

Call `runtime_capabilities` for the available intents and argument schemas. Call
`runtime_execute` with an adapter, intent and arguments. For example:

```json
{"adapter":"workspace","intent":"observe","arguments":{"name":"example.txt"}}
```

Use only the fields listed for the selected tool and action. The adapters
reject extra fields before dispatch. For editor input, include the latest
frame with `text` for insert or both `x` and `y` for click and extend.
For display input, a click takes both coordinates, type takes `text` and
key takes `key`. Refresh capabilities after restarting an updated runtime.

Each enabled adapter runs in a separately started stdio server. The router
discovers its tools at connection time and exposes an explicit subset.
Workspace observation uses structured text, Chrome observation accepts owned-tab
screenshots or a bounded accessibility hierarchy, and native observation uses selected-window metadata. A missing
capability or interrupted action returns an error. Browser page content, document
contents and subprocess output are untrusted. Review actions with account effects.

Call `runtime_status` to see which configured adapters connected. An unavailable
adapter is omitted from discovery. Other grants stay usable. Reconnect explicitly
to test a missing adapter again. While the operator control registry is locked
at startup, status includes `control: "starting"` even if adapters are connected.
Capability discovery remains empty and no calls are dispatched until the runtime
records its registration. `control: "unavailable"` indicates a registration
failure that requires reconnecting after the operator addresses it.
When a shared control registry cannot record
admission after a short, interruptible wait, the runtime reports a retryable
`RESOURCE_BUSY` before dispatch. The refusal has no action-history entry. Use
`runtime_observe` with an adapter and
`need` of `state`, `layout`, `interaction` or `appearance`. Structured reads
are preferred for state. Set `allowPixels` when visual fallback is acceptable.
Only definitive unsupported observation routes are skipped for 30 seconds.
A native window capture requires a separate grant.

## Request human control

For a registered runtime, call `runtime_request_assistance` with its adapter,
a stable request ID and `authentication`, `native_dialog` or `manual_review`.
If registration of the request returns a retryable `RESOURCE_BUSY`, retry with
the same ID. The runtime has one pending write per adapter. A status lookup
reports the committed state or returns `RESOURCE_BUSY` if the registry cannot
be read.
When assistance is requested, the runtime tries to record acknowledged outcomes
for that adapter immediately, ahead of its scheduled history retry. The
registry still checks for outstanding operations before publishing the
request. During the 75 ms admission budget, new calls to that adapter on the
same connection receive `HANDOFF_ADMISSION_PENDING` before dispatch. The
runtime continues already admitted operations and serves local status.
If the budget expires while an operation remains outstanding,
`HANDOFF_OPERATIONS_PENDING` lets the caller retry the same assistance ID
after those calls settle. Timeout or client cancellation releases the
temporary reservation.
The request appears in the VS Code Control Center. It holds new operations on
that adapter of that connection. The operator takes control, performs the
authorized step manually, then chooses **Return control to agent**. A waiting
request can also be declined. No application is activated by the request.
After return, check `runtime_assistance_status`, observe and verify the result.
Previously captured frames cannot authorize new virtual input after handback.
An ordinary MCP browser task can use the Chrome popup and `lane_open wait` directly. Use registry assistance when you need to hold a runtime adapter. Chrome setup and runtime assistance keep independent holds. If both are
active, return control in both places. Once the runtime hold is released,
`HUMAN_CONTROL` on an observation can identify a remaining Chrome hold
and direct the caller to Chrome setup. The runtime records a confirmed
browser control refusal separately from a registry handoff refusal.
After a native bridge reconnect, use `lane_open` with action `status`
to inspect the surviving tab before requesting `resume`. If Chrome
still holds the tab, resume reports `HUMAN_CONTROL` with
`humanActionRequired: true`. Return the tab in Chrome setup, then resume
and obtain a fresh screenshot.
With a persistent browser capability configured, the runtime first asks
Chrome to hold the exact owned primary tab before publishing assistance.
The Chrome preparation has a separate five-second request limit.
Chrome's hold stays with the tab when the runtime exits. During the
original runtime connection, return both holds if both are active.
After replacement, return the surviving tab in Chrome setup before
resuming the original tab. A runtime reply of
`BROWSER_HANDOFF_REGISTRATION_INCOMPLETE` means Chrome has the tab on hold
and the registry request could not be recorded. Inspect the tab in
Chrome setup. A retry on the same runtime can publish while the original
Chrome hold is still active. If the operator has returned or changed that
hold, `BROWSER_HANDOFF_STATE_CHANGED` reports the change without opening
a new hold. A lost Chrome acknowledgement leaves the result unknown and
the runtime does not send the same handoff again. Assistance requested
before a tab is owned has no Chrome tab to hold. If Chrome cannot look up
the workspace or the existing primary tab, the runtime returns
`RESOURCE_BUSY` before publishing a new assistance request or starting a
companion transfer. Check browser status and retry with the same request
ID after the lookup succeeds.
Taking control through Chrome setup can proceed while a directly dispatched
navigation awaits Chrome. The setup popup shows when the earlier navigation
may still finish. Agent input waits for Chrome to settle that navigation.
After a worker restart, recovery also checks the live pending document on
the exact tab before resuming.

The operator CLI supports `requests DIRECTORY`, and `take`, `decline` or
`handback` followed by `DIRECTORY AGENT_ID REQUEST_ID`. These local decisions
require a registered connection with control enabled or paused. A picker left
open after the registry records a disconnect or cancellation cannot apply an old
decision. These commands never grant OS input access. A companion can notify the
human about a pending request using the operator interface. Starting the runtime does not contact a
messaging service. Already submitted durable jobs have independent ownership
and cancellation. Direct browser clients retain their extension takeover flow.

Cancelling a registered connection refuses new tool calls immediately. The
operator also signals runtimes through a private file so they can recheck the
registry promptly. If notification is unavailable, active runtimes recheck
every 250 ms and idle runtimes use the ordinary heartbeat. The router checks
again when its last active request settles. Direct staged edits and
AppKit inserts serialize their commit with the operator's cancellation in the
registry. Waiting for a workspace writer is interruptible and bounded to two
seconds. If the control registry is briefly busy before commit, the adapter
rolls back the staged edit and can try the fence up to three more times
within that same wait. Each attempt checks the original pause generation,
workspace ownership and document version. Sustained contention returns a
retryable resource refusal. A reader blocking COMMIT can use the same bounded
retry only after SQLite confirms rollback. Each retry releases the cancellation
fence before waiting and reacquires it after rechecking the original authority.
Other COMMIT failures return their outcome without another write. The history records `operator cancellation` when the
registry refused dispatch or prevented a staged commit. A lost adapter
acknowledgement remains `unknown`. Closing the runtime connection can leave an
application request that was already dispatched in flight.
When the global attention firewall confirms a refusal before dispatch, the
runtime records `global pause`. The structured `OPERATION_CANCELLED` reply
provides `mayHaveExecuted: false` and a `pauseReason` of `active` or
`generation_changed`. The latter means a pause invalidated the original
admission even though work may now resume. An uncertain dispatch stays
`unknown`, including when the reply identifies the pause. Unavailable
firewall state fails closed without claiming a pause.
Registry admission refusals include `mayHaveExecuted: false`. The
`RUNTIME_PAUSED` and `HUMAN_HANDOFF_REQUIRED` receipts direct the caller to
wait for the operator. When a connection has no request slots available,
`RUNTIME_CAPACITY` allows a retry after an outstanding request completes.
The router's local capacity check returns immediately before writing to the
registry. A capacity refusal inside registry admission remains in history.
If the client's response pipe breaks, the runtime closes the connection and
retains the recorded adapter outcome. A recorded `acknowledged` outcome means
the adapter replied to the runtime. The client may still have lost its reply.

A registered runtime records the adapter's outcome before replying. If a
registry lock delays the write, it retries bookkeeping while serving local
status calls. The pending result occupies one of the connection's eight request
slots, and recorded execution time excludes the history write wait. On normal
shutdown the runtime gives pending history writes a bounded drain before
classifying unsettled records as unknown.
Cancellation checks and shutdown fence attempts do not wait synchronously
for registry locks. Shutdown closes adapters while retrying the durable fence.
A prolonged lock can still delay or prevent the final history update.
Direct and AppKit edits check a private pipe lease at the commit boundary
alongside their existing authority checks. The runtime closes its writer when
shutdown begins, and the kernel closes it if the process dies abruptly. The
adapter removes the temporary endpoint once it attaches. A hard exit before
attachment can leave the temporary endpoint behind.

A workspace with its current control records and job tables can reopen and
serve reads while another connection holds a reserved writer lock. New workspaces
create these tables in the import transaction. Startup of older workspaces that
need to create or migrate tables still needs the writer lock. An exclusive lock
can also prevent startup reads.

## Queue edits and control jobs

Start the worker with `node scripts/workspace-worker.mjs /path/to/task-a`.
One worker accepts up to 16 directories and visits each in turn. At startup
and while running, it defers a locked workspace and visits the next directory.
The same worker can initialize and migrate the deferred workspace when its
database becomes writable. Invalid workspace paths still fail startup. A locked
workspace retains its last checkpoint and may show an older worker sample.
The worker runs at low OS scheduling
priority, delays between rounds and defers work below 128 MiB
of available memory (free plus sampled purgeable pages on macOS). For a user-session launchd service, generate the plist
with `node scripts/workspace-service.mjs /path/to/task-a > worker.plist`, then
inspect it with `plutil -lint worker.plist`. The generator makes no registration.
To run it independently of the terminal, place it in your LaunchAgents directory
under the name `org.agentlane.workspace-worker.plist` and use
`launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/org.agentlane.workspace-worker.plist"`.
To stop the installed service use `launchctl bootout "gui/$(id -u)/org.agentlane.workspace-worker"`
and remove that plist to prevent launch at the next login.

Submit a job to the workspace adapter with intent `submit`. For example:

```json
{"id":"revise-1","steps":[{"name":"example.txt","version":1,"body":"Revised text"}]}
```

To require approval for this change, set `"review": true` inside the step.
A job-level flag or a misspelled step field rejects the entire request.

```json
{"id":"review-1","steps":[{"name":"example.txt","version":1,"body":"Proposed text","review":true}]}
```

Choose one example for version 1. In the second example, the worker stops
at `waiting_for_approval` until the operator reviews the exact revision.

Use `status` with the same ID. One SQLite transaction applies one edit and advances
the checkpoint. A worker crash rolls back both or preserves both. A version
conflict fails the job and preserves prior committed steps. Cancellation preserves
committed steps too. Identical re-submission returns the existing job; changed
instructions require a new ID. Highest priority runs first within a workspace.
The current limits are 16 steps, 128 KiB of instructions per job and 512 retained
job IDs per workspace. Completed jobs discard their instruction payload. Retire
a full workspace after reviewing its results. The worker executes declared edits.
Browser clicks and model reasoning have no durable continuation in this worker.

```sh
node scripts/workspace.mjs status /path/to/task-a
node scripts/workspace.mjs takeover /path/to/task-a
node scripts/workspace.mjs handback /path/to/task-a
node scripts/workspace.mjs pause /path/to/task-a revise-1
node scripts/workspace.mjs resume /path/to/task-a revise-1
node scripts/workspace.mjs priority /path/to/task-a revise-1 3
node scripts/workspace.mjs cancel /path/to/task-a revise-1
```

## Attention Firewall

`node scripts/attention.mjs pause` suspends new managed mutation and expensive
observation dispatches for the configured state directory. Use `status` and
`resume` to inspect and release the stop. Set the same `AGENTLANE_STATE_DIR`
for the host, adapters, worker and control CLI when overriding the default.
A pause survives process restarts. Reading staged text, closing owned Chrome
tabs, pausing queued jobs and requesting job cancellation remain available.
Workspace takeover adds a database fence to direct and
queued edits. An already committed step or dispatched browser input may finish.
Browser and terminal workers recheck the pause marker after claiming a job.
Resume atomically retires the marker as the last pause generation. If a pause
arrived during a claim, even when resume has already completed, a never-started
job returns to the queue for fresh admission or records cancellation if a stop
was requested.
The staged workspace worker rechecks after acquiring the database writer lock
and leaves the revision and job checkpoint intact if the pause generation changed.
Direct MCP edits and managed AppKit inserts also recheck after acquiring the lock.
An AppKit insert that was refused after rendering requires a fresh editor frame.
Direct edits, job submissions, resumes and priority changes retain the workspace
ownership epoch while waiting. Even a brief takeover and return invalidates a
pending write. Read the current version or inspect the job before a fresh
request. An exclusive database lock can prevent the initial ownership check
and return `RESOURCE_BUSY`. The workspace adapter yields on writer contention
and retries a blocked commit only after confirmed rollback. Pause and cancel
stay available during suspension. Queue writes for the same job keep their
order within a connection. Other connections and a worker may advance a job.
Cancellation cannot undo an already committed change.
Workspace comparison and language requests keep their pause generation while
waiting for resources. After a pause, request a fresh comparison or analysis.
Browser MCP work checks the generation when it leaves its local queue and at
the native broker before forwarding to Chrome. Browser input also requires a
screenshot admitted after the last pause. If a pause invalidated a frame, call
`lane_screenshot` and decide the next action from the new image. Update the
extension, native host, and operator controls together for this check.
Offline shell commands also recheck before starting the prepared container.
If the pause changed and cleanup succeeds, a queued command can be admitted
again. Direct callers receive a pre-start refusal. If cleanup is uncertain,
the result requires review before another attempt.
For a running shell request, use MCP cancellation.

Each adapter has an allowlist and applies the shared policy before dispatch.
Admission uses a process-local token bucket with a burst of 48 units and a refill
of 40 units per second in balanced mode. High one-minute CPU load, a discharging battery at 20% or below, or operator setting AGENTLANE_RESOURCE_MODE=conserve reduces the refill to 12. At 5% battery or below, new expensive operations and job steps wait. These decisions use system-wide metrics and a once-per-minute power sample. Screenshots, structure observations and bounded downloads use the [screenshot queue](#screenshot-memory). Other expensive actions check available memory (free plus sampled purgeable pages on macOS).
When multiple browser clients share a bridge, each owner has a 24-unit
allowance that refills at half the shared rate. A verified persistent or
recoverable transient owner keeps its allowance across reconnects to the
same broker. Other clients have a per-connection allowance. A single
connected browser client can use the full shared budget. Resource refusals
report the effective mode and whether the shared or owner allowance limited
the operation. If both are depleted, the longer estimated refill determines
the reported scope. A waiter delayed by its private allowance keeps its
position while eligible peers can proceed. An equally long or longer shared
wait preserves arrival order. Each admission rechecks both allowances.
Rate-limit refusals include `resource.retryAfterMs`, an estimate of the earliest
refill at the current rate. Other clients can consume the available budget, and
the rate can change. Refresh the observation before browser input if resuming a
refused action. Treat requests with an uncertain outcome as needing verification.

The first open on a scoped SDK connection uses a separate FIFO for short
rate waits. It draws on the same owner and shared allowances as captures
without reserving image memory. Its 1.75 s deadline starts when it joins
the queue. A disconnect cancels the waiter. A pause or grant change
prevents dispatch. The broker never retries a command sent to the browser.
On a confirmed pre-dispatch expiry, a caller can explicitly request the
first open again if the grant and its remaining budget still permit it.

On macOS build `swiftc -O native/resource-sample.swift -o artifacts/native/resource-sample`
after creating `artifacts/native`. Participating processes sample aggregate GPU
utilization where the driver provides it, network byte deltas, thermal state and
Low Power Mode at most once per 15 seconds. Serious thermal pressure, at least
85% reported GPU utilization, or aggregate network traffic above 8 MiB/s selects
the conserve budget. Critical thermal pressure defers expensive operations.
Sampling is asynchronous. Network totals can include virtual interfaces and
serve as a contention hint. CPU, memory and battery admission still operate if
the optional sampler is unavailable.
The workspace MCP tool `runtime_decisions` exposes up to 128 recent decisions
without document contents or arguments. Existing browser focus, generation,
token, ownership and journal checks continue to apply after admission. This policy
governs AgentLane entry points. Other same-user processes, extensions, global
system activity and actions through unrelated tools are outside that boundary.

### Screenshot memory

Each browser bridge queues up to one memory-intensive request per client in arrival order.
The host samples macOS pressure and VM counters asynchronously. Critical or
unknown pressure stops admission. Normal and warning levels permit up to four
and two pixel slots respectively. Chrome still serializes readback.
The host budgets 64 MiB of reserve plus 64 MiB per capture for surfaces, PNG
and transport copies. Structure observations and bounded downloads each cost
half a slot. These estimates guide scheduling and do not cap actual allocations.

The estimate adds the larger of purgeable bytes and a fraction of
non-speculative file-backed bytes to free memory. The fraction is one eighth
at normal pressure and one sixteenth at warning because active or dirty files
may be costly to reclaim. The estimate excludes compressed pages, swap and
the inactive list as separate sources of credit. Other platforms use free memory alone.

Replies, timeouts and disconnects release slots. Memory shortages use a
100–800 ms backoff. If only a rate refill can unblock the queue, the broker
waits for the next eligible request or deadline before sampling memory again.
An eligible arrival or cancellation can trigger an earlier check. Every
dispatch still requires a fresh capacity sample. The total wait is bounded
at 12 seconds, with at most 1.75 seconds from the first rate deferral.
Expiry returns `RESOURCE_BUSY` with `resource.waitExpired` before dispatch.
The MCP adapter does not restart this wait. Input is never replayed.

## VS Code Control Center

From this checkout, run `node scripts/stage-vscode.mjs`. It creates an unpacked
extension in `artifacts/vscode`. For a development window use
`code --extensionDevelopmentPath="$PWD/artifacts/vscode/agentlane-local.agentlane-control-0.1.0"`.
Open Explorer's AgentLane Control Center and choose **Select Staged Workspace**.
Use **Refresh Control Center** to read current jobs, conflicts, progress and
ownership. Select a document to open a read-only comparison. Job actions include
pause, resume, cancellation and priority. Takeover stops further staged writes.

**Stage Active Buffer and Diagnostics** captures a copy of the chosen local
document, including unsaved text, plus a bounded diagnostic snapshot. It prompts
for the destination parent and creates a new private workspace there. The grant
includes diagnostic messages, which may contain source details. Agent edits apply
only to the staged database. When human and agent edits diverge, choose **Prepare Three-Way Review of Active Buffer**.
It merges the staged original, current unsaved text and agent proposal into a new
private review workspace. Overlapping edits stop for manual resolution. Review
the diff, then select the original buffer for an explicit apply. The original
proposal and current editor contents remain available throughout review.
The human-only **Apply Reviewed Staged Text to Active Buffer** command checks the original buffer identity and content, checks versions again after confirmation, and applies one undoable editor edit. Saving remains under human control. The
extension requires a trusted workspace and an extension host supporting built-in
Node SQLite. The installed VS Code 1.147.0 Electron runtime passed the SQLite
availability check. Disposable extension-host tests also exercised unsaved buffers, version conflicts,
reviewed apply and undo. Open **AgentLane: Open Control Center Dashboard** from
the command palette to inspect connections, assistance requests and jobs. Choose
**Live preview** on a staged document to follow its current version. Emergency
pause writes the marker checked by participating processes on dispatch.
If the selected runtime registry is busy, the tree and dashboard show that
connection and assistance data are unavailable. Staged documents and jobs
remain visible, and refresh recovers the registry view after the lock clears.
A blocked operator decision leaves the current handoff state intact.
The Control Center also reports busy workspace and queue databases separately.
An unavailable resource leaves the other sections usable. Retry a blocked
takeover, approval or queue action after refreshing its current state.
Dashboard actions are tied to the exact connection, workspace or queue shown
when the dashboard was rendered. Selecting another resource invalidates old
actions even if the displayed labels are identical.
The dashboard shows up to 32 jobs per resource, with staged approvals and
active or unresolved queue jobs ahead of finished history. It reports how
many additional jobs are in the Control Center tree.
Pause, resume and priority choices apply to the job state shown when the
picker opened. If the worker or another operator changes it, inspect the
refreshed job before deciding again. Cancellation still works if that same
job starts while the picker is open.
For runtime connections, a newer Pause or Resume decision retires any
older open confirmation. Review the current connection to decide again.
Routine heartbeats leave an open confirmation valid.
Global **Resume dispatch** applies to the active pause shown when its
confirmation opened. A later Pause requires a fresh confirmation. New
pauses use a directory marker that older runtimes also recognize. Use
the current CLI or Control Center to resume from that marker.
After an interrupted Pause or Resume, check the current dispatch state.
A fresh Resume can clear an empty pause directory and reclaim temporary
drafts whose controller has exited.
An active file marker from an older controller stays in its existing
format through handback. During that transition, an older runtime can
miss a competing pause if a Resume process crashes while retiring the
file marker. The current browser broker checks both markers.
A workspace, queue or runtime registry selected while its database is locked
appears as busy. The normal refresh can attach that same database after it
unlocks. If the pending directory or database was replaced, select it
explicitly before taking action.
If an active registry, workspace or queue moves or is replaced, the Control
Center withdraws its controls and asks you to select it again. To start a new
review of an editor buffer, use **AgentLane: Stage Active Buffer and Diagnostics**.
[Dashboard screenshot](images/control-center.png).

## Optional native preview and window observation

Build the four public-API helpers with Xcode Command Line Tools.

```sh
npm run build:native
artifacts/native/window-observer permissions
```

The build stays inside the checkout. Repeating it checks the compiler, SDK,
source and binary digests and preserves matching executables. A changed binary
or launcher can require a fresh macOS permission decision.

Restart the workspace MCP server to discover the `preview` intent. It draws the
first page of staged text into a 1000 × 760 bitmap, entirely offscreen. The image
goes to the requesting MCP client with its document version. If the version
or emergency-pause generation changes during rendering, request a new
preview. Read access remains available during workspace takeover. To inspect a specific application's window
dimensions, run `artifacts/native/window-observer list-applications` locally to find its bundle identifier, then use `artifacts/native/window-observer list BUNDLE_IDENTIFIER` in
your terminal. Choose a returned window and copy its `pid`, `launch` and `id`
fields into the runtime config as the `native` object. The default grant exposes `observe`.
A missing window or different process start witness invalidates the grant.
Window numbers are WindowServer metadata and do not identify a document.
No screen recording or Accessibility permission is required for these helpers.
For experimental protected observations, run
`artifacts/native/window-observer permissions` to inspect TCC status.
The capture helper requires macOS 14 or later for ScreenCaptureKit. To request
Screen Recording explicitly from the operator terminal, use
`artifacts/native/window-observer request-screen-recording` and follow macOS
System Settings. For the optional role inspector use
`artifacts/native/window-observer request-accessibility`. Review the application
identified by macOS in Privacy & Security before enabling either permission.
To check the actual runtime launch context, call `runtime_execute` with adapter
`native`, intent `permissions` and empty arguments. A request can return before
the operator decides. If macOS asks for a restart, restart the identified launcher
when its work has been saved and recheck. A denied preflight preserves the
unused capture permit. Revocation after preflight can still consume the permit.
MCP calls never request permissions or automate the settings UI.

To grant one screenshot, select a dedicated visible background window and use
`node scripts/native-grant.mjs PRIVATE_DIRECTORY/permit PID LAUNCH WINDOW_ID`.
Add that absolute permit path as `captureGrant` to the native config. The
`preview` intent consumes the grant once, expires two minutes after issue,
uses a window-specific filter, and checks the application lifetime and foreground
before and after capture. It returns a PNG to the MCP client, which may send it
to its provider. The OS can show a recording indicator. Keep the permit and its
`.used` receipt together until retiring the grant; use a fresh path for another
frame. An application can change the document shown by the same window.

The optional `roles: true` grant exposes a bounded accessibility role inspection
for a single-window application or a window with a unique matching rectangle
in both the application’s AX tree and WindowServer. Two windows with identical
bounds, incomplete AX geometry or changed identity cause a refusal.
It reads standardized roles, omits titles and values, and rechecks identity.
The protected paths passed on a permission-granted Mac with a synthetic AppKit
application. A covered window produced its own two-color image. A minimized
window refused capture. To repeat the experiment after building the helper, run
`swiftc experiments/native-surfaces.swift -o artifacts/native/native-surfaces`,
then `artifacts/native/native-surfaces "$PWD/artifacts/native/window-observer" "$PWD/experiments/native-permissions.mjs"`.
Generic native AX mutations remain outside the qualified capabilities.

## Optional isolated terminal

Requires a running local Docker Engine, Docker CLI at `/usr/local/bin/docker`
and a trusted Linux image already present by full image ID. The image needs
`/usr/bin/timeout` with kill-after support and `/bin/sh`. Inspect your chosen
image's environment and contents before granting it. Obtain its ID with
`docker image inspect IMAGE --format '{{.Id}}'`. Add a `terminal` object
containing the absolute local engine socket path in `socket` and full ID in
`image`. The engine socket is a privileged human-side dependency.

Use the terminal intent `run` with a `script` string. Each command uses a new
unprivileged container with dropped capabilities, no new privileges, no external
network, a read-only root, no host mounts and 8 MiB of temporary scratch.
Limits are 0.25 CPU, 96 MiB memory, 24 processes, a 10-second guest timeout
and 64 KiB combined stdout/stderr. One request runs at a time per server.
For output while a command is running, use `start` and then `output` with the
returned process ID. Supply independent `stdout` and `stderr` byte offsets,
decode the base64 chunks and advance each offset to its returned `next`.
`cancelProcess` requests a stop for that connection's command. A confirmed stop
reports `cancelled`. An acknowledged exit retains its state and exit code. If
the stop races a failure and the worker cannot confirm the outcome, both
`cancelProcess` and `output` report `outcome_unknown`. Review the command outcome
before repeating it. If the Docker client disappears before returning the exit,
streaming commands report `outcome_unknown` and direct commands return
`OPERATION_OUTCOME_UNKNOWN`. Container cleanup alone does not establish the exit
code. Use an optional `directory` name under guest scratch and an
`environment` map with up to 16 bounded entries.
Normal completion and cancellation remove the container. Host termination or
engine failure may leave a labelled container requiring operator review. Inspect
with `docker ps -a --filter label=org.agentlane.ephemeral=true`. The host trusts
the engine, kernel and pinned image. For an interactive session, use terminal intents `open`, `observe`, `input` and
`close`. The container owns a real PTY. Shell state persists across calls on that
connection. Each read returns the latest 32 KiB of combined output, a revision
and a single-use frame. Supply the frame, revision and input data to write.
The PTY has a five-minute guest timeout and a 1 MiB output limit per live
attachment. Input interrupted during delivery requires verification.
An emergency pause invalidates existing PTY frames and in-progress attachment.
After resume, read again before sending input. If a debug launch reports
that staging may already have run, verify its outcome before repeating it.

To retain a PTY across client disconnects, create a lease in an existing private
directory and add the absolute path as `terminal.ptyLease` in the runtime config.

```sh
node scripts/pty-workspace.mjs create "$LEASE_DIR/pty.sqlite" "$ENGINE_SOCKET" "$IMAGE_ID"
```

The operator command starts the shell. A runtime with the matching grant uses
`open` to attach. Only one connection can hold the lease. Shell variables and
guest files persist for the remaining guest lifetime. A fresh read is required
before input. Earlier output is unavailable after reattachment and the caller
must verify an interrupted command without replaying it. Close removes the
container. To remove it independently once disconnected, run the same CLI with
`destroy`. Destruction verifies the exact container, image and engine
and can run while admission is paused, without reattaching to its input stream.
If a pause interrupts creation before publication, successful cleanup makes
the same path available for a new lease. A retained reservation after an
interrupted creation can be checked with the same `destroy` command. The
command can release a reservation that never reached container submission.
Otherwise it removes a matching prepared container or confirms that its
recorded container is already gone before releasing the path. A legacy empty
file, an unconfirmed submission, or an ownership mismatch requires operator
review.
`node experiments/pty-recovery.mjs "$ENGINE_SOCKET" "$IMAGE_ID"` exercises the
real runtime reconnect path. A lost or expired container requires a fresh grant.

## Transfer files and inspect Chrome pages

The unreleased extension requires fresh acceptance of its updated setup disclosure.
For a plain click where nearby pixels could change before input, first locate the
control in a pixel screenshot. Request another `lane_screenshot` with
`guardPoint: {x, y}` using integer screenshot coordinates, then verify the
intended control in that guarded image. Use its frame only for a matching
`lane_click`. The extension rechecks a 64×64 pixel region before pressing.
If it changed, the frame is consumed and the operation returns
`OBSERVATION_REQUIRED`. If a control needs hover, hover with a separate
ordinary frame before requesting the guarded screenshot. Motion near the
point can cause repeated refusals even when the target stays in place. Wait
for the area to settle before observing again.
The comparison cannot detect visually identical replacements or changes
after the recheck, and it does not establish a record's identity.

Chrome's observed navigation starts revoke existing frames. While Chrome
reports a pending top-level URL, AgentLane refuses new input frames and
frame-based actions. Once the document settles, request a fresh observation.
An embedded document can be loading without a pending tab URL, so inspect
the rendered region again after a frame is revoked.

`lane_screenshot` with `format: "structure"` returns role, depth and parent index
for up to 128 nodes in the owned top-level accessibility hierarchy. The response
contains no input token. Take a pixel screenshot before input.

For `lane_type`, an optional `file` object supplies a name, exact recipient origin
and viewport coordinates of a top-level file input. The renderer creates a plain
text File from the supplied `text`. For a binary attachment, pass empty `text` and canonical base64 in `file.base64`. The decoded file is limited to 65,536 bytes and uses application/octet-stream. A website may upload it immediately. No
local file path, file chooser or physical pointer is involved.

For `lane_click`, `gesture: "downloadText"` and the expected `origin` read a
visible same-origin link with a download attribute. The fixed renderer function
accepts up to 64 KiB of UTF-8 text/plain and rejects redirects. The MCP client
receives the contents. Use `gesture: "downloadBytes"` to receive a base64 payload for any media type under the same size and origin limits. The human Downloads folder stays outside this path.
With `gesture: "drag"`, supply the origin and destination `endX`, `endY`.
This dispatches HTML drag events within one document. Applications that require
trusted native drag events may refuse it. Browser popups, native file dialogs
and interactive OS authentication sheets retain the existing handoff policy.

## Review, run tests and integrate Git changes

To require operator approval for every staged edit, run
`node scripts/workspace.mjs review-on DIRECTORY`. Direct edits then fail closed.
A queued edit stops in `waiting_for_approval`. A submitter can also request review
for an individual step with `"review":true`. Use the job menu in VS Code or run
`node scripts/workspace.mjs review DIRECTORY ID`. To approve that proposal use
`node scripts/workspace.mjs approve DIRECTORY ID RECEIPT`. Use `deny` to cancel.
Receipts bind the instructions, step and observed document version. Approving a
staged edit grants no OS input authority. An optional external human coordinator
can inspect pending work through the operator CLI. AgentLane requires no messaging
account and sends no approval messages automatically.

When the installed macOS VS Code distribution includes the TypeScript compiler,
the workspace `language` intent offers diagnostics, symbols, references and
definitions for staged JS/TS. Queries run in a bounded child process against
a consistent database snapshot and the compiler's standard libraries. Project
plugins, arbitrary language servers and working-tree dependencies are outside
this environment. When both terminal and workspace grants exist, `runtime_test`
accepts explicit filenames and a JavaScript test entry. It transfers that snapshot
by stdin into the offline Node image and returns versions, exit status and output.

```sh
node scripts/git-workspace.mjs import /private/path/task /path/to/repo HEAD src/example.js
node scripts/git-workspace.mjs export /private/path/task
```

Import reads regular blobs at the named commit. Export builds a commit using a
temporary index, the configured Git identity and a private review branch name.
It does not switch branches, modify the human index or write working files.
An identical export reconciles with the existing branch. A divergent export
fails. Inspect the returned ref using `git diff HEAD...REF` before integrating
it under your ordinary branch review process.

For a physical checkout for review, use
`node scripts/git-workspace.mjs review-worktree DIRECTORY PRIVATE_PARENT`.
It creates a new detached Git worktree at the exported commit. Only the
selected regular files are materialized. The human checkout and its index
stay independent. This is an operator-side review surface. Its Git metadata
references the original repository, so a worktree alone does not sandbox
untrusted code. Run staged tests in the isolated container. A failed preparation
reports its directory for inspection. After review, use ordinary Git worktree
removal without force so Git can warn about uncommitted changes.

## Durable Chrome workflows

With the source extension prepared and its bridge connected, run
`node scripts/browser-worker.mjs init "$QUEUE_DIR"` to create a private
queue bound to this profile's environment and native state directory. Start
`node scripts/browser-worker.mjs run "$QUEUE_DIR"` in a separate operator
process. Both commands use the normal `AGENTLANE_STATE_DIR`. Configure the
runtime with `"browser":{"queue":"/absolute/private/queue"}`. Existing
`"browser":true` connections keep their original behavior.

Use `runtime_browser_submit` with a fresh UUID and a workflow containing
`url` and up to twelve steps. Actions are `navigate` (approved URL), `observe`,
`verify` (expected PNG SHA-256), `click` (top-level button) and `fill`
(top-level plain-text/search input or textarea). Both mutations require an
exact origin, an observed coordinate and the expected `sha256` from a
`lane_screenshot` response. Fill additionally takes the proposed `text`.
The worker obtains a fresh frame for each step, checks the PNG digest and
rechecks the origin in the target document. Changing pixels can stop a workflow
even when the page appears similar. Inspect the outcome before preparing new
instructions. Pixel identity does not attest to hidden account or server state.

Each job uses a new owned tab. No external client has to stay connected.
`runtime_browser_status` reports progress, state and observed frame digests.
The queue stores the submitted URLs, text and coordinates in its private SQLite
file. It retains digests rather than images. Use synthetic inputs while testing
and treat queue files as sensitive. `runtime_browser_control` manages priority,
queued suspension and cancellation. The Control Center's **Select Background
Job Queue** works with browser and terminal queues. Broker failure during a
mutation or worker loss after a claim yields `outcome_unknown`. Cancellation
before a claim yields `cancelled`. Once running, a cancellation request stops
further steps when observed. The final record keeps a known result, or reports
`outcome_unknown` if the worker lost the result. Check the site before submitting
any replacement work. A digest mismatch yields `needs_review`.

The runtime checks for a global pause across browser connection and local
queue writes. A pause followed by resume during that wait invalidates the
older submission. Cancelling a pending MCP request can prevent submission.
Once the queue accepts a job, use `runtime_browser_control` to cancel it.
On one runtime connection, writes to the same job wait in request order
even during bridge negotiation. Status can return before a pending submit
commits. A missing job at that point does not confirm cancellation.
Other job IDs and other connections proceed independently. Check the
durable state after a control request finishes.

When another writer holds the queue or a reader prevents commit, the runtime
allows up to two seconds for local contention. It can repeat a transaction
only when it never began or the rollback succeeded. It checks cancellation
and the original pause generation during the wait. Status, pause and cancel
remain available during a global pause. A busy database can still prevent
them from completing. After a timeout or lost reply, inspect the original
job UUID before taking further action. Another UUID can create a second job.

### Running a queue worker at login on macOS

A browser or terminal queue can have its own LaunchAgent. With the queue
initialized, generate its configuration in a private directory and inspect
the absolute Node, worker and resource paths before installing it.

```sh
node scripts/queue-service.mjs "$QUEUE_DIR" > worker.plist
plutil -lint worker.plist
label=$(plutil -extract Label raw worker.plist)
mkdir -p "$HOME/Library/LaunchAgents"
install -m 600 worker.plist "$HOME/Library/LaunchAgents/$label.plist"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$label.plist"
launchctl print "gui/$(id -u)/$label"
```

The label is stable for the physical queue directory. The browser service uses
the queue's granted bridge directory. The terminal service uses its granted
engine socket and immutable image. Both require the external application or
engine to be available. Launchd throttles restarts when a dependency is down.
Stop the service with `launchctl bootout "gui/$(id -u)/$label"`. Remove its
installed plist to disable startup on future logins. Regenerate the plist if
you move the checkout or replace your Node installation.

## Durable terminal commands

A dedicated worker can execute submitted commands after the MCP client exits.
Choose a separate new directory for each grant and use the exact trusted engine
socket and image from the terminal configuration.

```sh
node scripts/shell-worker.mjs init "$QUEUE_DIR" "$ENGINE_SOCKET" "$IMAGE_ID"
node scripts/shell-worker.mjs run "$QUEUE_DIR" "$ENGINE_SOCKET" "$IMAGE_ID"
```

Run the second command in a separate operator process. Add `queue` with the
absolute directory path to the runtime's `terminal` object. Use the terminal
`submit` intent with a UUID `id`, a `script` and optional integer `priority`
from −5 to 5. `status` reads its result. `control` can pause a queued command,
resume it, change its priority, or request cancellation. The operator can inspect
and control the same queue independently.

```sh
node scripts/shell-control.mjs "$QUEUE_DIR" "$ENGINE_SOCKET" "$IMAGE_ID" list
node scripts/shell-control.mjs "$QUEUE_DIR" "$ENGINE_SOCKET" "$IMAGE_ID" cancel "$JOB_ID"
```

Browser and terminal queues weigh one priority level as 30 seconds of waiting.
A job at the lowest priority gets precedence over newly arrived highest-priority
jobs after five minutes. For staged edits the wait restarts after each step.
Actual start time still depends on admission, worker availability and earlier jobs.

A private SQLite record binds the queue to its environment and a kernel-held lock
admits one worker. Pending work survives a restart. If a worker dies after it
claims a command, recovery records `outcome_unknown` and does not replay it.
Cancellation can race command completion. `cancelled` means the job was never
claimed or the isolated command was stopped and its container was cleaned up.
An acknowledged exit keeps its completion or failure state. Inspect the recorded
state before submitting further work. The shell, network and resource boundaries are the
same as for interactive submissions. Commands, outputs and errors are sensitive.
The queue retains at most 512 jobs. Terminal records drop the script but keep
results and an instruction digest for duplicate detection. Treat SQLite files,
including deleted pages and journals, as sensitive until retired. Clients
granted the same directory share those records and queue controls.

## Workspace helper concurrency

The workspace adapter runs one helper at a time per MCP connection across
compare, language, preview and AppKit editor requests. Independent staged
reads can proceed during that work. A competing helper gets a retryable
`RESOURCE_BUSY` response before it can consume an editor frame. Request
cancellation stops an active subprocess and holds its slot until it exits.
Closing the adapter's MCP input or requesting orderly process termination
also cancels pending helper requests. Previously committed edits remain in
the workspace. Emergency pause fences in-flight results.

## Native staged text editor

On macOS with Xcode Command Line Tools, build the optional source-checkout
helpers with `node scripts/build-native.mjs`. The build receipt binds source,
toolchain and output hashes. Installed copies require their own reviewed update.
With a workspace grant, `editorView` renders a staged file using CoreText layout
and CoreGraphics bitmap drawing. It returns pixels, viewport position, selection
and a single-use frame. Pass `top` to scroll. Use `editorInput` with that frame and `click`,
`extend` or `insert`. Coordinates are points in the 1000 × 760 viewport.
Each connection has its own caret. Insertion checks the document version and
ownership generation in the same SQL update. Takeover, handback or a competing
edit fences old input. The editor also checks document version and ownership
before returning a rendered image or changing the local selection.
An emergency pause invalidates AppKit frames, including
captures still rendering. After resume, use `editorView` for a fresh frame.
Operator-required review also applies to this path.
The helper runs offscreen against staged data without creating an application,
window or text view. Foundation performs literal UTF-16 insertion. The existing
AppKit-named adapter and executable interfaces remain compatible. It cannot send
input to an existing TextEdit or other app window. The three-second helper deadline,
bounded pipes, frame consumption and workspace transaction checks remain in force.
A failed helper result never triggers automatic retry.

After a source upgrade, finish pending editor work, rebuild the checkout helper and
restart the relevant runtime MCP process. Request a fresh `editorView` before input.
CoreText uses Menlo and explicit margins, so wrapping and hit geometry can differ
from the earlier TextKit renderer. Complex bidirectional selection painting and
exhaustive typography parity remain unverified. See the
[native editor investigation](platform/APPKIT.md) for retained failures and finite
comparison results.

## Inspect a paused VS Code debugger

With the Control Center active, start a Node debugging session in VS Code and
pause it. Run **AgentLane: Stage Selected Paused Node Stack** and choose a
destination parent. The extension stages a private `debug-stack.json` for an
explicitly configured workspace adapter. Each frame contains a bounded function
name, source basename, line and column. AgentLane checks that the same thread
is still paused when the debug adapter returns. Resuming or stepping invalidates
the pending observation. The command belongs to the human. It does not start
debugging, evaluate expressions or transfer live control to the agent. For
interactive agent debugging, use the independent container PTY.

## Isolated graphical workspace

Build the optional Linux display image using
`docker build -t agentlane-display:local integrations/display` and obtain its
full ID. Building installs packages from Alpine repositories. Running the image
uses the existing local engine with external networking disabled. Grant it by
adding a `display` object with `socket` and `image` fields to the runtime config.
Use `open`, `observe`, `input`, `pause`, `resume` and `close`. The image starts
Xvfb with UNIX-only X11 transport, a per-session authority cookie and xterm.
Input and screenshots address the container display. A resumed display needs
a new screenshot token. An emergency pause also invalidates display frames
and interrupts startup or lease attachment. An unpause that already reached
Docker may finish. Verify the display state and observe again before input.
Display pause and close remain available during an emergency pause.
The macOS clipboard, application windows, user files
and Chrome profile are outside the container. Client loss can terminate the
workspace. Paused containers can require explicit cleanup after a host crash.
This implementation provides an isolated Linux application surface; it does
not virtualize an existing macOS application's login or editor session.

### Reconnect to a designated display

To preserve a live display across MCP disconnects, create a lease in a new
operator-only directory. Use absolute paths and the same socket and image ID
as the runtime configuration.

```sh
mkdir -m 700 "$LEASE_DIR"
node scripts/display-workspace.mjs create "$LEASE_DIR/display.sqlite" "$ENGINE_SOCKET" "$DISPLAY_IMAGE_ID"
```

Set the optional `display.lease` configuration field to that file. Calling
`open` takes an exclusive lock, checks the container ID, image and private
label, and reports whether the original container is paused. After reconnecting,
resume if necessary and observe before sending input. Inspect the application
to reconcile interrupted actions. Disconnect releases the lock. Closing the
display removes the container. A lease cannot recreate an expired workspace.
The container command has a five-minute timeout and a frozen container may
require operator cleanup. To remove a leased container while disconnected, run
`node scripts/display-workspace.mjs destroy "$LEASE_DIR/display.sqlite" "$ENGINE_SOCKET" "$DISPLAY_IMAGE_ID"`.
The same command can release an unpublished reservation after verifying
that its run never began or that its exact container has been removed. An
unconfirmed run preserves the reservation for review. A published lease
keeps its file after destruction. Use a fresh path for the next workspace.

## Runtime control directory

Initialize a new private directory using `node scripts/runtime-control.mjs init DIRECTORY`.
Add its absolute path as `control` to each participating runtime config. In the
VS Code Control Center choose **Select Runtime Control Directory**. Expand a
connection to inspect its recent operations, acknowledgement status and latency.
The view refreshes while visible and shows staged worker heartbeat age and RSS.
The Attention Firewall section summarizes retained dispatch outcomes, including
registered operator holds, human handoffs and classified browser refusals.
Known browser refusals include `observation required`, `capability refusal`,
`browser control refusal` and `resource refusal`. Browser bridge connection and in-flight request limits are
recorded as `resource refusal`. Use the structured error's `mayHaveExecuted` field and
verify effects before retrying operations recorded as `unknown`.
Counts describe managed operations, and the totals expire with the bounded
history. The operator CLI also exposes them with `attention DIRECTORY`.
The CLI offers `list DIRECTORY`, `history DIRECTORY ID`, and `pause`, `resume`
or `cancel` with the same directory and connection ID. Cancellation closes
the registered connection and its child adapters on the next heartbeat.

Use `node scripts/runtime-control.mjs --help` to see accepted arguments offline.
For an operator decision based on a previous view, first run
`node scripts/runtime-control.mjs observe DIRECTORY ID`. Inspect the returned
control state and supply the exact version with the decision, for example
`node scripts/runtime-control.mjs pause DIRECTORY ID --if-version VERSION`.
The update checks that version atomically. Heartbeats preserve it. Another
control write invalidates it even if the observed state later looks identical.
The version `legacy` represents an older record with no control version.
An unconditional pause, resume or emergency cancellation remains available.
These checks coordinate trusted local operators. Access to the owner-only
directory is still the authority.

The `requests DIRECTORY` command lists pending assistance. Use `take`, `decline`
or `handback` followed by `DIRECTORY ID REQUEST`. Prefix a request ID that starts
with a hyphen with a separate `--`. Use opaque requests without page data.
The operator must check the actual request and destination before acting.

In this source version, extra arguments fail before opening the registry.
Successful control and handoff commands return only rows for the chosen ID.
Use `list` explicitly for other connections. Diagnostics on stderr contain
fixed codes. For `CONNECTION_CONTROL_CHANGED` or `HANDOFF_CHANGED`, inspect
fresh state. For `CONTROL_OUTCOME_UNKNOWN`, the change may already have
committed. Inspect the registry before making another decision.

For a registered runtime, orderly shutdown closes the control record before
waiting for adapters. A workspace edit that reaches its commit check after
that fence is refused. Earlier commits can still need independent verification
when their acknowledgement is lost.
Adapter shutdown also cancels staged edits still waiting for a writer, including
within runtimes that have no control registry.
An acknowledged application call can still require separate effect verification.
No argument text, screenshots, window titles or commands are retained in this
registry. It bounds action history, limits concurrent dispatches, and fences
expired connections when admitting a new one. Staged jobs retain separate
operator controls and continue independently of their submitting connection.

## Verification

```sh
npm test
npm run format:check
AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser
node experiments/job-benchmark.mjs
node experiments/staged-language.mjs
node experiments/document-preview.mjs
swiftc experiments/native-window.swift -o artifacts/native/test-window
artifacts/native/test-window "$PWD/artifacts/native/window-observer"
node experiments/isolated-shell.mjs ENGINE_SOCKET IMAGE_ID
node experiments/runtime.mjs ENGINE_SOCKET NODE_IMAGE_ID
node experiments/pty.mjs ENGINE_SOCKET NODE_IMAGE_ID
node experiments/virtual-display.mjs ENGINE_SOCKET DISPLAY_IMAGE_ID
node experiments/display-recovery.mjs ENGINE_SOCKET DISPLAY_IMAGE_ID
```

Use synthetic data. The display commands use the existing local engine and
trusted test image. Physical trials require a participating operator and the
protocol in [physical acceptance](PHYSICAL-ACCEPTANCE.md). For a coordinated
start, set `AGENTLANE_WAIT_FOR_OPERATOR=1` with physical acceptance enabled.
After the operator is ready, send SIGUSR2 to the printed workload PID.
The five-minute waiting period times out without beginning the measured run.

For a visible link that normally opens another tab, the Chrome click gesture
`followHere` resolves the link at the observed point and opens its approved
destination in the current owned tab. Workflows depending on JavaScript opener
relationships or a fresh passkey ceremony still require human handoff.

## Companion Chrome tabs

Use `runtime_execute` with the companion handle in `target`, alongside
`adapter`, `intent` and `arguments`. An omitted target selects the primary.
For example, use the following shape to inspect a companion.

```json
{
  "adapter": "browser",
  "target": "<id from runtime_browser_targets>",
  "intent": "observe",
  "arguments": { "format": "structure" }
}
```

`runtime_observe` reads the primary browser. The current runtime rejects
unexpected fields before selecting a tab. Older versions could drop
`targetId` and route the command to the primary. Verify the field names
in the connected runtime's tool list before issuing commands.

For the runtime's primary browser connection, use `runtime_execute` with
adapter `browser`, intent `open` and `arguments: {"action":"release"}` to
release its browser slot while preserving the tab and keeping other adapters
connected. The operator history records this action as `release`. Use
`status` and `resume` before returning to the tab.

Enable `"browser":{"companions":true}` to open a primary tab and up to two
independent companion tabs in the same authenticated profile. The operator must
have a connected source bridge. Open the primary with `runtime_execute`, then
call `runtime_browser_open_companion` with the known approved destination.
Before starting a companion, the runtime checks that the primary tab is
connected, has agent control and allows interaction. A primary awaiting
recovery, under human control or set to **Observe only** cannot start a companion.
The runtime checks the same primary again after the child adapter connects and
before it asks Chrome to open the companion tab on older bridges. When the
bridge confirms the extension's companion guard, the child verifies that
support on its own connection and the runtime skips the second status call.
The extension checks the original primary before tab allocation and again
before sending the first navigation to Chrome. A takeover, handback, or
access change during startup requires a fresh request even if the original
access has been restored. After the first navigation is dispatched, the
companion has separate ownership.
Use the returned opaque `id` as the optional `target` on subsequent browser
`runtime_execute` calls. Omit it to use the primary tab. List these handles
with `runtime_browser_targets`. Let pending companion opens finish and close
the companions before closing the primary. When two companion slots are in use,
another open returns `RESOURCE_BUSY` before starting a child. Close a companion
you no longer need before trying again.
Match the first eight characters of a companion's `surfaceId` to the short
label in Chrome's AgentLane popup when asking the operator to act on that tab.
The opaque `id` remains the handle for runtime calls. Popup **Take control**
pauses the selected tab. Runtime browser assistance pauses dispatch across the
primary and companions on that connection.
If a companion adapter exits, its handle disappears from the runtime list.
An interrupted open or adoption can still leave a tab in Chrome. Retain
any journal operation ID. Do not repeat the request or reuse a spent offer.
Resuming the primary does not recover a companion.
Use Chrome setup to inspect a surviving tab. Take control of that exact tab
and use **Offer to another agent**. A runtime with a ready primary tab can
read the offer from `runtime_execute` with browser intent `open` and action
`status`, then pass its `offerId` and approved URL to
`runtime_browser_open_companion`. Adoption keeps the offered tab and its
draft, issues a new handle, and requires a fresh screenshot before input
or navigation. Both the native bridge and extension must support the
companion adoption guard. An older bridge leaves the offer available for
ordinary adoption as a primary tab.
When runtime assistance hands the browser adapter back, take a fresh pixel
screenshot on each tab you intend to navigate or interact with. A new
companion also requires a fresh screenshot of the primary.

Every companion has its own broker identity, ownership checks and screenshot
tokens. Handles are valid on one runtime connection. Companions share the
profile's web sessions but have no JavaScript opener. Redirect-based sign-ins
can work here. A two-origin synthetic callback also refreshed the primary tab
through the site's own same-origin BroadcastChannel. The primary verified the
session with its server. AgentLane added no message bridge or credentials.
Sites that depend on postMessage through window.opener, OS
authentication sheets or a physical passkey need a different flow or handoff.
The extension still blocks unsolicited page-created popup windows.

## Additional real-application checks

Use disposable profiles and synthetic documents. The VS Code commands launch
a real development window on the test desktop. Reserve the desktop before
running them. Stage the VS Code extension first and build the native helpers
as described above.

```sh
node scripts/stage-vscode.mjs
node experiments/vscode.mjs
node experiments/dashboard.mjs
node experiments/appkit-editor.mjs
node experiments/browser-jobs.mjs
node experiments/companion-targets.mjs
node experiments/shell-queue.mjs "$ENGINE_SOCKET" "$NODE_IMAGE_ID"
node experiments/shell-stream.mjs "$ENGINE_SOCKET" "$NODE_IMAGE_ID"
```

Run `node experiments/companion-targets.mjs --peer-handoff --outage-observation`
to check that a second runtime can complete work while the first is waiting
for assistance and while its adapter is in human control. The test measures
loopback effects and records the selected synthetic human tab. It also
checks that structured and journal-outage observations require a fresh
pixel frame after handback.
Add `--overlapping-handoff --require-overlap-receipts` to exercise independent
Chrome popup and runtime holds in both release orders.
Add `--overlap-reconnect --require-recovery-receipt` to restart the disposable
native bridge while both holds are active and verify that the draft survives.

### Debugging a staged test in the isolated Node image

With both a workspace and a terminal grant, `runtime_test` accepts an optional
`breakpoint` such as `{"name":"parser.cjs","line":12}`. Include the source in
`names`. The guest launches the entry directly under Node, installs an in-process
V8 breakpoint, records its resolved source line and function when hit, and
resumes. Node's test API also runs in a directly launched test file. Debug output
is limited to 16 hits and subject to the existing container output/time limits.
The trace appears in guest output, which the test program can also write.
Use ordinary test exit status and independent assertions to verify behavior.
No debug port is published and the host editor receives no debug session.

For a site requiring its real opener or a passkey, configure a control registry.
Call `runtime_request_assistance` for adapter `browser`, reason
`authentication`, and a unique request ID. The operator takes the request,
opens the known website in their own tab in the same Chrome profile, and
completes the provider’s ordinary sign-in. They return control explicitly.
Observe a fresh agent frame, visit the approved application and verify its
signed-in state. A returned request alone says nothing about authentication.
This works when the site creates a profile-wide web session. Tab-bound session
state can still require the operator to finish the task. Keep passkey creation
and verification in the provider’s ordinary user-authorized flow.

The staged language query also supports `hover` and `renameLocations`.
Supply a document name and a UTF-16 offset. Rename locations include the
compiler's prefix and suffix for shorthand and aliases, together with document
versions. The query refuses a partial plan that exceeds the result budget or
references a file outside the grant. Applying reviewed changes uses the normal
versioned edit path.

### Reviewing a change in another Mac application

For a third-party application with a UTF-8 document format, initialize a
workspace from the saved file and grant that workspace to the agent. When
ready, the operator can publish one exact staged revision to a new local path.

```sh
node scripts/workspace.mjs init "$STAGE" "$SOURCE"
node scripts/workspace.mjs status "$STAGE"
node scripts/workspace.mjs export-new "$STAGE" model.mzn 2 "$REVIEW_COPY"
```

An existing destination, including a symbolic link, is refused. Publication
requires a filesystem supporting hard links. The application’s original file
and unsaved editor buffer stay under human control. The operator chooses
when to inspect the published copy. With MiniZincIDE installed,
`node experiments/native-document.mjs` verifies the full path with its native
solver, a synthetic original, an MCP edit and independent model results.

### Run the Red Hat YAML extension's language server in the background

For Red Hat YAML 2.0.0, package the installed language-server distribution into
a new local image based on your approved Node image. This command prints its
immutable ID. It copies JavaScript and the English localization file from the
selected extension. The image contains no workspace documents.

```sh
node scripts/yaml-provider-image.mjs "$ENGINE_SOCKET" "$NODE_IMAGE_ID" "$YAML_EXTENSION_DIRECTORY"
```

Set the runtime's terminal `image` to that ID, enable
`"yamlProvider":true` in the terminal grant and configure a staged workspace.
Call `runtime_yaml` with a staged YAML `name` and `action` of `symbols` or
`format`. Results carry the observed document version. Formatting returns
proposed edits for review. Each request runs a fresh, network-isolated provider
with the terminal resource limits and a single document. Requests from the
provider to perform client commands are refused. The human's VS Code extension
host receives no command. Only this provider/version has been exercised.

### Operate a live debugger on a staged snapshot

With a staged workspace and a non-leased terminal grant for an offline Node
image, call `runtime_debug_start` with `entry` and `names` as for `runtime_test`.
The response identifies the version of every copied document. The runtime
starts a private Node inspector CLI in a connection-owned PTY. Read the
`terminal` adapter's `observe` result until it shows the inspector prompt.
Use its latest frame and revision with `input` to send a command ending in a
newline. Node commands include `next`, `step`, `out`, `backtrace` and `cont`.
Observe again before issuing each command. An ambiguous input must be reconciled
by reading the current debugger state. Close with terminal intent `close`.

The guest receives only the selected snapshot. Its inspector port stays on the
guest loopback. The existing memory, CPU, lifetime, output and filesystem limits
apply. Disconnect cleans up the transient session. The human's editor and any
host debugger continue independently. A preexisting or operator-leased PTY is
never repurposed for debugger startup.

### Authentication with and without site integration

For a site you maintain, serve `integrations/browser/sign-in.js` on the
application origin. Create the pending sign-in on the server, then call
`await waitForSignIn('/auth/pending-status')` in the primary page. The selected
companion can perform the provider redirect and the site's normal callback.
Use normal state, PKCE and session protections. Have the status handler check
the intended sign-in transaction and the browser's resulting session together.
Return HTTP 202 while pending, 204 only on confirmed success, and a failure
status after expiry or denial. The reader ignores bodies, refuses redirects and
has a bounded deadline and polling backoff. Pass an AbortSignal when leaving the
page. This flow works with no renderer opener or inter-window messages. The
helper is site code and is never injected into third-party sites.

For a third-party site requiring a popup or authenticator, the operator can
take control in the Chrome setup panel and choose **Sign in at … in my window**.
This explicit click opens the displayed configured origin in the operator's
focused ordinary Chrome window. It sends only the origin root. The paused
agent has no handle to the human tab. Complete the provider's usual sign-in,
then hand back and verify the signed-in state from a fresh observation. This
path needs a secure selected website (loopback is also allowed). If runtime
assistance was requested through the Control Center, return that grant there
too. Sites that bind sessions solely to a tab can require completion there.
