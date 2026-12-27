# Troubleshooting

Run `npm run doctor` first. It changes nothing and checks Node.js, the native host
manifest (including the pinned extension ID), the launcher, the state directory
permissions and the socket, and prints a fix for each failure.

**Browser access stopped** means the profile owner revoked the connection.
Do not retry a mutation or reconnect on the owner's behalf. Open setup,
review any action that might still finish and release each held tab to
yourself. **Retry releasing tab** retries only cleanup. If Chrome could not
save a stop, retry saving or disable the extension before restarting.
Reconnecting requires new consent. See [profile stop](platform/STOP.md).

**Node.js not found by Chrome:** Chrome starts the host without your shell profile, so
nvm/asdf shims are not on its PATH. The installer records the exact Node that ran it;
the launcher falls back to Homebrew locations and then PATH if that file is gone, and
otherwise exits with a one-line message. Re-run `scripts/install-host.mjs` after
changing Node versions. Node.js 22.13.0 or newer is required.

**Other Chromium browsers:** `--browser=chrome-beta|chrome-canary|chromium|brave|edge`
selects the manifest directory; any other directory can be passed explicitly. The supported personal-browser route uses Google Chrome on macOS. Other
browsers require their own qualification. Linux isolated workers have a separate
deployment and test record.

**Stale socket after a crash:** the host now reclaims a socket that nothing answers on
and refuses to start, with an explanation, when a live host owns it.

**Not connected / ENOENT:** install the existing Chrome Web Store extension in the
intended profile and register store ID `mpiigaljakpfmmihkahppdaaccmpgmmk` with
`scripts/install-host.mjs`, then click **Connect browser**
or **Create agent window** in its popup. A failed connection retry reuses the window
it already created. Confirm `~/.agentlane/browser.sock` exists. GUI-launched Chrome may
not inherit your
shell PATH; the installer pins the absolute Node path. Moving the checkout requires
re-registering the manifest after reviewing/removing the old one.

**Window exists but “No browser connection” / “Browser bridge unavailable”:** the
Chrome window and the extension/native/MCP connection are separate. With 0.2.0
source, the extension retries a dropped bridge while the prepared window stays open.
Call `lane_open` in the same conversation to wait briefly and recover ownership. If
that fails or you use an older 0.1.1 extension, open AgentLane and click **Connect browser** or
**Create agent window**, leave the lane unfocused, then call `lane_open` again.
Take a fresh screenshot. The updated interactive MCP adapter can recover a surviving tab after a host restart.
A new MCP process needs its opt-in session file or explicit human reassignment. See
[session continuity](SESSION-CONTINUITY.md).

**“AgentLane could not open its browser journal.”** The native host started
and could not open its local operation journal. Run
`npm run doctor -- --browser-journal` using the same `AGENTLANE_STATE_DIR`
as the native host. The check distinguishes absent files, access problems,
unexpected file types, and damaged or unsupported journals. If SQLite
inspection is deferred, preserve the transaction files and retry when idle.
Review permissions and free disk space. Preserve damaged files for diagnosis,
then use **Connect browser** to retry the same window after resolving the issue.

**“Another AgentLane host is using this state directory.”** The host found
the broker lock held by another process. Use the Chrome profile already
connected to that state directory.

**`BROWSER_BROKER_CAPACITY`.** The message identifies the connection
limit or the in-flight command limit. The source broker supports 64 ordinary
connections and keeps two extra connections for verified returning owners.
Keep the same MCP process or configured session file when reconnecting.
Use `lane_open` status to inspect the surviving capability, including while
an earlier navigation is pending. Two reserved recovery-status requests can
run when 64 ordinary commands are in flight. Verified owners can use those
requests from either connection pool. Resume and other commands still
require ordinary command capacity. A verified recovery handshake can finish
in an ordinary connection slot that opens during negotiation. Ordinary
negotiation expires after five seconds. The updated client lets verified
returning owners wait in arrival order within the existing half-second
recovery negotiation window. If a slot stays busy past that window,
retry the connection after capacity opens. Established connections
keep their slots while connected.

**`BROWSER_JOURNAL_UNAVAILABLE` during a task.** Use `lane_open` with
`action: "status"` to inspect control. With the updated extension, host, and client,
`action: "handoff"` and `lane_close` can still act on the tab confirmed
by that connection. Human-controlled tabs require the human to close them.
On current builds, a screenshot or structure observation can still inspect
an exact tab confirmed by that connection. An observation-only screenshot
has no `frame`. Request another screenshot after recovery before using
input. Guarded screenshots and screenshots that allow tab selection require
a writable journal.
A response with `coordination.journal: false` carries a Chrome
acknowledgement without a durable receipt. When an earlier action has an
unknown outcome, inspect its effect before taking another action.
If the journal loses write access after a status or structure request has
started, the read result can still arrive with `coordination.journal: false`.

If a tool was interrupted during dispatch, its outcome is unknown. The backend does
not replay it. Inspect the website's state before deciding whether to repeat any
consequential action. Persistent bridge errors still require checking host registration
and socket ownership below; the client never starts Chrome or deletes a live socket.

**Store extension after removing an unpacked copy:** deleting the extension does
not change the native-host registration. The store ID is
`mpiigaljakpfmmihkahppdaaccmpgmmk`; compare it with the allowed origin printed by
`npm run doctor`. If it still names the unpacked ID, follow the
[store migration guide](STORE-SETUP.md#switching-from-an-unpacked-extension) to
inspect, back up and replace that registration after finishing active sessions.
Keep exactly one allowed origin; do not delete a live socket or widen the allowlist.

**Native host not found / forbidden:** Chrome's native messaging manifest must name
`org.agentlane.browser`, have an absolute executable launcher path and exactly the extension
origin. The default installer targets normal macOS Google Chrome. For another browser,
pass its native-host manifest directory as the second argument. No wildcard origins.

**EADDRINUSE:** another profile/host may own the socket. Do not delete a live socket.
Check local host processes first (`ps -axo pid,command` and search for `native-host.js`).
Let the host perform its guarded stale-socket recovery. A process listing alone
does not establish that a socket is unowned. Preserve a socket while ownership is
uncertain and inspect the diagnostic before retrying. A different short `AGENTLANE_STATE_DIR` must be
set consistently in both native launcher and MCP server for a second profile.

**Lane focused/minimized:** manually switch back to your work window or restore the
lane, then retry. The agent must never fix this by focusing/restoring windows itself.
No private virtual display or Chrome relaunch flag is installed automatically.

**Check window** means Chrome could not confirm the existing agent
window. Keep it open and choose **Check window again** in setup. This
reads current state without changing settings or opening another window.
The emergency stop remains available during an active connection.
If status reports `surfaceLookupUnavailable`, keep any pending handoff
receipt and check again. Once the same surface is confirmed, take a fresh
screenshot before input. Inspect the site before deciding how to proceed
after an uncertain action.

**Tab moved outside its lane** means the connection lost that tab. It
remains in the window where you put it. Moving it back does not grant
access. Check status and resolve any outstanding effects before starting
new work. Leave other sessions in the shared window running.
If the moved page stalls or still blocks destinations, preserve unsaved
text and check for pending submissions. Chrome may have rejected removal
of the debugger or tab rules. Open a fresh tab yourself for further work
once you have checked the result. Avoid reloading a form that might submit
again. If you intend to keep working in an agent tab, take control in
setup and use **Release tab to me** before moving it so you can see and retry a
failed release.

**Browser rules unavailable or unconfirmed** means Chrome could not
verify the tab's document policy. With `BROWSER_RULES_UNAVAILABLE` or
`BROWSER_RULE_UPDATE_TIMEOUT`, check setup for a held tab. Preserve any
work and choose **Release tab to me**. If release still needs confirmation,
wait for Chrome and retry release from setup. Do not repeat the opening
automatically. A delayed browser change can still take effect. With
`BROWSER_RULE_CAPACITY`, finish or release other work and save drafts
before starting a new Chrome session. Restarting Chrome ends tab recovery.

**Blank/stale screenshot:** report a rendering failure. Keep the lane restored. Try
the disposable harness to distinguish Chrome rendering from the target application.
Other Spaces and full occlusion need explicit validation. Never substitute a DOM
snapshot and call visual capture verified, or bring Chrome forward as a fallback.

**Renderer timeout** means Chrome missed a command deadline. The cause is
unknown. `RENDERER_TIMEOUT` alone gives no evidence of a focus change.
AgentLane fences the affected owner and requests debugger detachment.
Check the receipt and the application before closing that session. An
interrupted dispatch reports `OPERATION_OUTCOME_UNKNOWN`, sometimes with
`reasonCode: RENDERER_TIMEOUT`. Never repeat it on that basis. After
reconciliation, close only the affected session and open a fresh one.
Ask the browser owner to review a failed cleanup. Recreating the shared
window would revoke peer sessions too.

**Tab drag lock:** Chrome can refuse tab edits across all windows in a profile
while the human drags a tab. Already-staged actions avoid edits; create/switch/close
wait boundedly for the explicit refusal. Long drags may still return an error.
Do not retry uncertain page input or focus the lane to recover.

**Debugger detached:** Chrome DevTools or another extension may have detached AgentLane.
A target_closed event can reattach only to the same validated owned tab. Other
detach reasons require closing the session and creating a fresh one. Do not attach to a human tab or bypass Chrome’s restriction on another extension URL.

**Starting websites:** **Selected websites** restricts direct opening and navigation
by protocol, hostname and port. The historical 0.1.1 build restricts direct tool navigation only. Source 0.2.0
also restricts owned-tab document origins through browser rules. Subresources
remain outside that document policy, so it is not a network or data-loss boundary. **Any website** explicitly permits any HTTP(S) address without
embedded credentials. To change either mode or list, finish agent sessions and click
**Save starting websites**. No reload is needed. Settings persist across restarts;
older empty/invalid lists stay selected and require at least one valid website.
Only installations without saved configuration prefill Google.

**Settings changed elsewhere** means the saved policy changed or the extension
worker restarted while a draft was open. Check any unsaved addresses before
choosing **Load current settings**. Review the site list and **Optional SDK
access** again. A new decision about SDK access uses **Save browser settings**.
An unchanged, open setup view follows saved changes automatically. A conflicting
draft cannot overwrite a newer choice.

**Stale frame:** the rejected input was not dispatched. Take a fresh screenshot
before each click/type/key/scroll. Navigation or a prior input invalidates the token;
the error now reports the invalidating event when available. Capture recaptures
images spanning observed navigation and settles briefly, but navigation after its
return still requires another screenshot. Dynamic content may also move without a
navigation event. Do not blindly replay a potentially completed input.

**Updating a store installation:** Chrome updates the installed extension through
the Web Store. Editing or updating this checkout does not update that extension.
For a local bridge/MCP source update, finish active tasks, restart the MCP server
and reconnect the browser bridge if its host was still running old code. Keep the
store origin pinned while using the store copy. To opt into repository updates,
follow the [manual switching guide](MANUAL-SETUP.md#switching-between-store-and-manual-installs)
instead of changing the registered origin without reviewing active sessions.

**Extension development only — applying a source update:** unpacked extension workers keep their loaded code.
Finish existing sessions, click AgentLane’s Reload control at `chrome://extensions`,
prepare a fresh lane with the full origin list, and use a fresh MCP connection.
Changing files on disk alone does not update the running worker or MCP process.
This one-time code reload differs from routine window recovery: after the update is
loaded, closing/reopening the window does not require a new MCP process or chat.

**Tab key rejected:** this is intentional. Headed Chrome focus traversal activated the
agent window in the fixture. Click the next field or control using screenshot coordinates.
Browser shortcuts (Cmd+L, Cmd+T, etc.) are likewise unavailable; use lane navigation.

**Not authenticated:** check the browser status and the site's expected origin.
A login page alone does not identify a profile or account. If the human already
has an explicitly offered AgentLane tab, use status and adopt to preserve it. A shared tab keeps the
stricter of its existing access and the receiving session's access. When a
receiver inherits **Observe only**, the restriction follows that session
through reconnect and later adoption. To give a restricted session a fresh
page, use **Prepare a tab to share** and offer it. Use **Allow interaction**
in setup to grant input on the owned tab explicitly.
If you take control while AgentLane is still preparing that tab, use
**Release tab to me** to continue with it. An interrupted setup cannot be
handed back to the agent.
AgentLane also keeps a tab for review when an opening fails and Chrome
cannot safely close it. This can happen if you switch to the window
during loading, the tab becomes selected or Chrome loses the removal
reply. Check what the site received before requesting any new action.
Release the held tab in setup. Other tabs can still be available.

**A new tab appeared but opening failed.** Check `lane_open` with
`action: "status"` before continuing. The source build distinguishes
creation, setup and navigation failures.

- **Chrome could not confirm the new background tab.** Someone may have
  selected the tab, moved it, or loaded a page before setup finished.
  The same refusal can follow a failed lookup. AgentLane leaves the tab
  unclaimed. Preserve any work on it and request a fresh tab if needed.
- **Chrome did not confirm creation.** An inactive blank tab may appear
  later. AgentLane never sends the intended URL to it. Review the window
  manually. Repeated requests can leave additional blank tabs and
  consume capacity while Chrome is still answering.
- **Chrome did not confirm debugger attachment or tab setup.** For a
  new tab the requested navigation never started. AgentLane can clean up
  an unchanged, unselected blank tab. If setup still lists it, preserve
  any work and use **Release tab to me**. An unconfirmed reattachment
  on an existing page also needs human release. A late reply cannot
  authorize another action.
- **Chrome could not verify the browser rules.** Opening stops before
  site access when Chrome cannot list the current rules. A failed
  release can leave restrictions in place. Use **Retry releasing tab**
  when offered. Wait for confirmation before continuing in that tab.

If the message says the site navigation itself was interrupted, check
the site for effects before doing anything else. An interrupted
navigation may still complete.

If `lane_close` returns `OPERATION_OUTCOME_UNKNOWN`, Chrome may still
close the tab. Do not send another close. Save any unsaved work while
the tab is visible. If setup still lists it, choose **Release tab to me**.
This removes the remaining guards. It cannot cancel a removal already
sent to Chrome. Confirm the result before continuing.

To reproduce a delayed close safely, run
`node experiments/browser-close-unknown.mjs --stall` with disposable
Chrome for Testing. The fixture withholds one removal reply and tries
to open, observe and close a separate tab. It then verifies the first
tab was held for review and can be released with its draft intact.

Otherwise request a contextual handoff, use the exact tab shown by the popup and
verify authenticated state after handback. For browser-native flows the existing
same-profile sign-in button may help cookie-based sites. See
[browser session collaboration](BROWSER-COLLABORATION.md).

**Popup, file picker, passkey or permission UI:** unsupported isolation boundary in
v0.1. Stop the workflow and report it. Dialog dismissal through CDP is not a guarantee
that browser chrome never appeared. Historical 0.1.1 has no source file-transfer options. Matching 0.2.0 guards ordinary download UI and supports explicit bounded supplied-data uploads and same-origin downloads. Neither route authorizes arbitrary local-file reads.

**Worker restart:** source 0.2.0 reconciles only a Chrome-session witness plus live
target/window/policy identity, then requires human handback. A Chrome restart or
missing witness leaves orphan tabs for review, not automatic adoption. See
[session continuity](SESSION-CONTINUITY.md). Do not delete the journal or replay an
unknown mutation to force recovery.

**Codex still uses native Computer Use:** the MCP server is a separate toolset. Start
a session with AgentLane enabled and explicitly request lane tools. No supported hook was
found to replace `cua_repl` in this environment. Do not infer that a successful native
computer-use action passed AgentLane's ownership or isolation checks.

**Selecting an option switches windows:** older builds let HTML select controls open
Chrome's native menu, which can reorder macOS windows without changing Chrome's
reported focus flags. Finish active tasks, reload the extension manually, prepare a
new lane and use a fresh MCP conversation. The updated build renders standard selects
inside the page. If it reports a blocked native picker, stop that dropdown workflow;
do not retry with desktop input or focus restoration. Other native controls and
closed shadow-root pickers still need separate validation.

**Blocked authentication, download or dialog:** guarded 0.2.0 source suppresses
common browser UI and denies listed device/credential ceremonies. Review the
[browser support matrix](BROWSER-BOUNDARIES.md). Use explicit takeover/release;
handback does not relax CSP. A human reload after release may be required.

## Resource pauses

With matching source helpers, `RESOURCE_PAUSED` means the host refused
the operation before dispatch. A battery reserve or thermal limit can
pause a screenshot or a structured read even while status, handoff and
close remain available. Older helpers can label this `INVALID_REQUEST`
with a battery or thermal message.

For **battery reserve**, connect power. This limit applies when macOS
reports battery power at 5% charge or less. A running helper samples
power in the background on demand, at most once per minute. It may
still report the previous reading while a new sample is in progress.
For **thermal limit**, wait for the machine to cool. Neither condition
has a predictable short retry interval. After a pause, check ownership and use a fresh
observation before any input. The refusal only describes the current
request. Verify any earlier action with an unknown outcome separately.

## Optional SDK diagnostics

`BROWSER_BRIDGE_UPGRADE_REQUIRED` means the SDK needs matching scoped protocol v2
components. Chrome receipt rules need `scopedReceipts: 2` from the extension
and broker. Article grouping also needs `scopedRecords: 1` and an explicit
`records` grant. Check extension and source versions, finish old sessions, reload the
source extension and restart the bridge. Open a new SDK session after accepting
**Browser settings → Optional SDK access** version 4. The historical 0.1.1 archive supports
the visual MCP route, without this SDK capability. See [SDK setup](platform/SDK.md).

`CAPABILITY_DENIED` requires checking the operator policy, exact destination,
operation and current tab ownership. `APPROVAL_REQUIRED` requires the trusted
extension review or the isolated worker's operator callback. Page text cannot
authorize an action. `HUMAN_CONTROL` requires explicit handback before observation
or input. `GRANT_REVOKED` requires a new operator grant. Do not broaden permission
or switch to desktop control to work around these refusals.

`RECEIPT_CONFLICT` means another local request reserved this application
operation. This request sent no input. Never change the key to bypass the
reservation. Confirm the exact marker and [committed receipt](platform/REVIEW-RECEIPTS.md#application-verification)
or ask the operator to reconcile the earlier attempt.

`OPERATION_OUTCOME_UNKNOWN` requires checking the application's receipt before
considering another mutation. Objective checkpoints preserve action history and
block uncertain replay. Their metadata does not restore a lost browser target.
Keep checkpoint keys and private state directories available for reconciliation.
See [checkpoint recovery](platform/CHECKPOINTS.md) and
[upgrade rollback](MIGRATION.md#source-upgrade-and-rollback).

Linux isolated workers require their documented container, sandbox and network
boundary. A successful macOS Chrome test does not qualify a Linux server or a
shared personal profile. Use the [compatibility record](COMPATIBILITY.md) and the
SDK deployment guidance for the tested configuration and remaining limits.

## Native staged editor failures

The AppKit-named editor adapter now uses an offscreen CoreText helper. On macOS,
rebuild source-checkout helpers with `node scripts/build-native.mjs` after finishing
pending editor work, then restart the relevant runtime MCP process and request a
fresh `editorView`. The build does not update installed copies. Reusing coordinates
or frames from the older renderer is unsafe because font and wrapping can differ.

`EDITOR_RENDER_TIMEOUT` means the helper exceeded its three-second deadline.
`EDITOR_RENDER_UNAVAILABLE` means it could not launch. `EDITOR_OUTPUT_LIMIT` means
output exceeded its bound, and `EDITOR_RENDER_REJECTED` means a nonzero native exit.
`EDITOR_PROTOCOL_INVALID` means the helper result failed validation. Keep the safe
category and synthetic reproduction for diagnosis. Avoid logging staged text or
native output. A failure does not authorize retrying an uncertain edit. Inspect the
workspace version and obtain a fresh frame before considering another operation.
See the [native editor investigation](platform/APPKIT.md) for historical timeouts,
the CoreText change and finite validation limits.

## Source profile stop and native startup

**Stop browser access** in the source popup withdraws consent and disconnects
AgentLane agents for that Chrome profile. Already dispatched actions can still
finish. A held tab is release-only. Inspect incomplete effects, use **Open this
tab** when offered, then **Release tab to me**. Release held tabs before a new
consent decision and reconnection. If saving the stop failed, choose **Retry saving
stop**. Recovery or automatic handback cannot override the stop. Separate worker
fleets require their own operator cancellation controls.

The matching source requires visual consent version 4 and optional SDK version 4.
Reaccept the SDK disclosure after older acceptance only when you intend to enable
its expanded reads and controls. Explicit role, model, image and action grants
still apply. Use the trusted application SDK path for scoped execution, or the
MCP route for the eight visual tools. Neither route inherits the other's permissions.

The source popup distinguishes two five-second connection failures.
**Did not respond** means setup never reached the confirmation step.
**Did not confirm setup** means the host announced readiness and the
extension sent the disclosure, but the acknowledgement did not arrive
in time. The worker keeps the most recent startup error in memory so
reopening the popup can show it. A retry, stop or worker restart clears
that diagnostic. Neither timeout establishes why startup stalled.

Run `npm run doctor` in the checkout used to install the bridge. Check
the native registration, Node path and extension version. After resolving
the issue, choose **Connect browser**. This reuses the existing agent
window. Check the current tab before deciding whether an earlier website
action completed.

If the native process starts but no ready message arrives, check the Node executable,
checkout and launcher targets for Desktop, Documents or Downloads locations. Controlled
macOS arm64 trials reproduced pre-entry stalls there with identical bytes succeeding
in a private location. See [MINIMUM-NODE.md](platform/MINIMUM-NODE.md). This observation
identifies a location constraint on the tested machine, not a universal OS diagnosis.
Finish sessions and review existing registrations before relocating installed files.
Do not delete a live socket, grant Full Disk Access, or change Chrome security flags
as a shortcut. Use Node >=22.13.0 and preserve absolute path consistency.

## Background tab required

On `BACKGROUND_TAB_REQUIRED`, stop automatic recovery. The person selects the
existing **AgentLane workspace** start tab in the lane, then switches back to
their usual window. Leave the lane unminimized and unfocused and the task tab
unselected. Obtain a fresh observation. Do not activate the window, create a
replacement start page or repeatedly retry selection from an agent.

Explicit operator handback/offer and already-witnessed automatic sign-in return
may switch from a selected held task tab to the single verified existing extension
start document. Missing, changed, moved or ambiguous documents are refused. The
explicit `allowLaneSelection` fallback stages capture only from the start page to
the owned tab and back, without activating the window. Input requires a final fresh
frame after the target is inactive again. These checks do not certify physical
non-interruption across arbitrary sites or desktop states.

### Embedded frame preparation after an interception failure

The source preserves the first session failure when preparing an embedded frame
also fails. A browser safety interception error can therefore be the cause of a
later picker preparation refusal. Release the affected session for human review
and inspect the site's live state before continuing. No interrupted operation is
replayed.

Current source can continue after Chrome confirms removal of a previously
observed child in two narrow cases. An allowed document interception may lose
its request ID. A child being prepared may also lose its debugger connection
when Chrome detaches that exact session. Get a fresh observation before any
further input. If removal is uncertain or the session still reports failure,
stop and release it. Do not bypass a picker guard or retry a possible write.
Developers can run `node experiments/transient-frames.mjs` with and without
`--overlap` in a disposable profile. See the 2026-12-23 evidence entry.

## Linux CI browser sandbox failures

The CI jobs print a read-only host report from
`node scripts/linux-sandbox-diagnostics.mjs` after installing Playwright Chromium.
The report contains selected namespace settings and file metadata, without browser
launches or policy changes. Missing or unreadable facts appear as `unavailable`.
A present AppArmor profile does not prove that it applies to the selected browser.
A sandbox helper's mode and ownership do not prove compatibility or usability.
Browser launch failures remain fatal.

Distinguish the full Playwright Chromium used by extension fixtures from the
verified pinned headless engine used by isolated workers. A successful container
sandbox check does not qualify a host browser. The isolated engine filters its
environment, so a host fixture environment workaround cannot be assumed to reach it.

Ubuntu's AppArmor restrictions are one possible cause of `No usable sandbox`.
Compare the host report with the actual browser launch failure before selecting
a CI environment fix. Chromium documents
[AppArmor namespace restrictions](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md)
and the older
[SUID helper's compatibility requirements](https://chromium.googlesource.com/chromium/src/+/main/docs/linux/suid_sandbox_development.md).
The report does not authorize changing a developer machine's security policy.

On 26 December 2026, [both hosted Linux browser jobs](https://github.com/orkunkinay/AgentLane/actions/runs/51977383454)
reported restricted user namespaces and a Chromium sandbox startup failure.
The workflow pins jobs that launch host Chromium to `ubuntu-22.04`, a
[GitHub runner image](https://github.com/actions/runner-images) supported by
[Playwright](https://playwright.dev/docs/intro#system-requirements).
The latest Ubuntu image still runs the Node suite and the Python 3.11+
cost integration. Browser sandboxing, image checks and process limits remain
enabled. Before retiring the pin, recheck the site, extension, isolated
engine and confined Python client on the proposed image.

## Reading bridge diagnostics

`npm run doctor` checks the configured state directory and native registrations.
An accepting local socket establishes only that a process accepts connections.
It does not verify extension readiness, Chrome profile identity or the MCP client's
configuration. Use the intended client's `lane_open` status response for the next
connection check. Separate Chrome profiles can share registration paths while
running different extension sessions.

Doctor refuses linked, oversized or non-regular manifest and launcher files.
It bounds the socket probe and leaves stale sockets in place. A stale socket is
eligible for recovery only after the native host verifies its ownership rules.
Preserve active sessions and inspect the selected state directory before repair.
