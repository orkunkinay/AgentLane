# AgentLane reviewer instructions

**0.2.0 is source preparation.** The recorded historical submission is 0.1.1.
These instructions make no current dashboard or publication claim. To review new coordination/disclosure controls, use a manual source
build and its own ID, not the store ID. The historical 0.1.1 source is at commit
`2aa926f`. See [coordination](../COORDINATION.md) and [manual setup](../MANUAL-SETUP.md).

AgentLane lets a person delegate browser tasks to a locally connected client
in owned tabs of the existing Chrome profile. It is an experimental macOS beta.
The upload ZIP contains only the extension. Install the local native helper
separately. The visual route also requires the local MCP server and a compatible
client. The scoped route uses a trusted SDK application and separate consent.
No paid service or test account is required.
Use a disposable Chrome profile and the included synthetic demo. Do not use real mail.

## Local prerequisites

- macOS, Chrome 134+ and Node.js 22.13+.
- A terminal and an MCP-compatible client. The project documents Codex and Claude Code,
  but any client supporting stdio MCP tools/images can use the server.
- Source: https://github.com/orkunkinay/AgentLane (MIT). Version 0.2.0 is declared
  in the current package.json and extension/manifest.json; this is not a store status claim.

Clone/download the repository and keep it at its installed path:

```sh
git clone https://github.com/orkunkinay/AgentLane.git
cd AgentLane
npm ci
npm test
```

For source 0.2.0, load the extracted candidate ZIP as an unpacked extension in a
disposable profile and register that exact extension ID using the isolated test
setup. The ZIP excludes the native helper and MCP server. Use the automated
fixtures below to create disposable native-host registrations without changing a
personal installation. The store ID `mpiigaljakpfmmihkahppdaaccmpgmmk` belongs to the
historical store item and must not be substituted for the candidate's unpacked ID.
See [manual setup](../MANUAL-SETUP.md) for an explicit installation in a dedicated
test OS account. Never overwrite another profile's registration or active socket.

Configure the MCP client to run the checkout's absolute Node/script paths:

```toml
[mcp_servers.agentlane]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/AgentLane/src/mcp.js"]
```

Optionally install the bundled screenshot-only operating skill:

```sh
node scripts/install-skill.mjs
# Claude Code instead: node scripts/install-skill.mjs --target claude
```

Start the synthetic localhost server from the checkout:

```sh
node scripts/demo-server.mjs
```

## Browser-only setup

Open AgentLane's toolbar panel. Confirm:

1. Heading: Where can your agent start browsing?
2. Selected websites is the default; a fresh installation prefills Google.
3. Add http://127.0.0.1:8741 as another selected website. Review the data-use disclosure,
   affirm its checkbox, then choose Create agent window. The bridge cannot connect
   without affirmation. The checkbox stays hidden after saved acceptance.
4. Connected appears only after native-host readiness. If the helper is absent,
   the panel reports Not connected and supports retry without duplicate windows.
5. Leave the lane restored and unfocused; return to the normal browser window.

In the human window visit http://127.0.0.1:8741/seed to establish a synthetic HttpOnly
localhost session. This is not a real account or exported cookie.

## Exercise the eight unchanged tools

In an MCP-enabled conversation ask:

```text
Use AgentLane lane tools and screenshots only. Open http://127.0.0.1:8741/task.
Verify the synthetic session is recognized from the screenshot. Enter a note,
open Actions, save it, scroll to the footer and follow Continue workflow.
Take a fresh screenshot before each input and close your owned tab when finished.
```

Tools: lane_open, lane_screenshot, lane_click, lane_type, lane_key, lane_scroll,
lane_navigate, lane_close. The screenshot is 1100x760; each input uses one fresh
frame token. No DOM selectors, arbitrary evaluation, cookie extraction, human-tab
IDs, OS shortcuts or desktop input are accepted through these tools.

While no sessions are active, switch to Any website and save. Reopen the panel:
the mode persists and the editable list is hidden. HTTP(S) URLs without embedded
credentials are permitted; non-HTTP(S) schemes are rejected in both modes. Source 0.2.0 Selected
websites restricts document navigation, redirects and embedded documents by exact
origin. Subresource traffic remains unfiltered.

Close the lane while a task is open, recreate it using AgentLane, then call lane_open
again in the SAME MCP process/conversation. Fresh ownership is required; previous
frames are rejected. A native-host disconnect never replays an interrupted input.

## Reproducible automated evidence

```sh
npm test
node experiments/setup.mjs
node experiments/dropdown.mjs
AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser
```

These experiments use disposable Chrome for Testing profiles and fixture data. The
setup test verifies explicit consent, persistence, three window recreations and
native-host restart using one MCP process. The dropdown test covers standard selects,
keyboard input, dynamic controls, open shadow roots, child frames, CSP and conflicts.
Optional headed focus observation is documented in docs/VALIDATION.md; a desktop-wide
observer also detects concurrent human mouse/window activity and cannot attribute it.

Native dialogs/popups, closed shadow-root pickers, arbitrary sites and Space
transitions are not universally isolated. If a native picker is blocked, stop that
workflow rather than using desktop input. No real Google/model API call is needed.

## Privacy and code review

Privacy: https://orkunkinay.github.io/AgentLane/privacy/
Security: https://github.com/orkunkinay/AgentLane/blob/main/SECURITY.md

- debugger: fixed screenshot/input/viewport/native-picker protection, scoped to created
  owned tabs and their child frames. All extension logic is in the ZIP.
- nativeMessaging: Chrome/local Node host/local owner-only Unix socket. No debugging
  TCP listener, hosted model endpoint or remote command/evaluation API is installed.
- Chrome local storage keeps policy, consent versions, random environment
  and stop markers and operator restrictions. Session storage keeps a
  browser rule ID counter, the exact target, control metadata and observation-only
  restrictions awaiting a local save. If the save fails, use **Save
  restriction** before restarting Chrome. A stop, disconnect, interrupted
  opening or unconfirmed close can retain temporary tabs for human release.
  No persisted screenshots or pending commands.
- The fixed isolated-world select bootstrap is packaged code, not remotely loaded code.
- Screenshot content can be sensitive and reaches the configured MCP client/provider.
  No developer screenshot history, telemetry service, ads or data sale is implemented.

After reviewing, stop the synthetic server and remove only the disposable test
installation per docs/TROUBLESHOOTING.md and SECURITY.md. Do not delete Chrome profiles
or personal installation files as part of testing.

Current 0.2.0 source additionally requests declarativeNetRequest and HTTP(S) host
permissions for tab-scoped document/modal rules. Browser-held sandbox/Permissions
Policy suppress common dialogs, popups and downloads. Source-only behavior and
compatibility trade-offs are in docs/BROWSER-BOUNDARIES.md. Worker reconciliation
requires human handback; Chrome restart fails closed. None of these changes alters
the historical 0.1.1 submitted ZIP. Do not submit a rebuilt archive under its old hash.

## Stop and release

In a disposable profile with a task open, choose **Stop browser access**.
The bridge disconnects. The old tab cannot be offered or handed back.
Review any effects already sent and choose **Release tab to me**. The tab
should stay open. Verify the next connection requires new consent and the
SDK checkbox starts unchecked. Run `node experiments/emergency-stop.mjs`
for the [controlled failure test](../platform/STOP.md), including a
failed save, retried release and three extension worker restarts.

For a single tab, run
`node experiments/browser-scoped-handoff-exit.mjs --during-receipt --restart`.
The test withdraws the one-use grant as soon as the application gets its
handoff acknowledgement. The popup must keep **Release tab to me**, reject
handback and preserve a synthetic draft through worker restart and release.
Use `--focused` instead of `--during-receipt` to check the same safeguards
when the browser refuses automatic closure in a human-focused window.
Use `--close --during-receipt` to check that closing the application
after confirmation leaves the operator in control.

## Optional SDK access and retained data

The Optional SDK access checkbox is separate and disabled by default. Enable it
only for a trusted test application. It allows bounded page text and control-label
reads, screenshots, bounded scrolling and named-control operations in that application's owned tabs.
SDK disclosure version 4 covers grouping visible labels by article and local
fingerprints for protected actions. Versions 1 through 3 require fresh consent.
Test with `node experiments/setup.mjs` and `node experiments/platform-records.mjs`.
Scrolling is disabled unless an operator sets a positive per-grant limit.
Input values, credential controls and editable contents are excluded from semantic
reads. Screenshots and ordinary page text can contain sensitive information.

Run `node experiments/receipt-race.mjs` for the synthetic two-owner test.
Matching extension and broker support for `scopedReceipts: 2` is required.
Both owners approve the same protected operation. The test service must see
one request. With two distinct keys the service must see two. The broker
retains a fingerprint with the operation for local duplicate detection. The
[receipt guide](../platform/REVIEW-RECEIPTS.md#shared-chrome-reservations)
lists the fields, lifetime and limits of this check.

An SDK review request appears in the trusted popup with the exact action, control
and supplied input. Approve once or deny it. Approval binds the exact request and
expires within 60 seconds or the grant lifetime. State changes invalidate it.
The extension compares an in-memory screenshot digest before dispatch. An accepted
action still requires an application outcome check. The ordinary MCP tools keep
their existing visual contract and do not gain this SDK interface implicitly.

The app supplies the displayed tenant and user. They do not authenticate
the current website account. Run `node experiments/browser-account-change.mjs`
to check the popup warning and its association with both decisions.
The [account-switch fixture](../platform/REVIEW-RECEIPTS.md#account-changes-in-another-tab)
uses synthetic logins and contrasts marker checks, independent receipts
and server enforcement.

The configured local application receives SDK observations. OpenAI and Anthropic
adapters require explicit application configuration and credentials. No hosted
AgentLane model service is supplied. Provider policies and client retention apply
separately. Screenshot hashes returned to MCP are diagnostic metadata. The broker
retains bounded operation metadata and resource accounting without page contents.
Pending reviews and screenshot comparison data remain in extension memory.

The optional self-hosted collection worker uses dedicated disposable Chromium with
operator-configured network access. It never copies a personal profile. Its private
fleet directory retains job configuration, extracted results, events and leases.
Explicit cleanup defaults to eligible terminal jobs older than 24 hours and retains
dependencies and unresolved outcomes. Removing records does not securely erase
SQLite transaction files. This worker is separate from the store ZIP and does not
require a model provider for deterministic collection.

Run `node experiments/semantic-document.mjs` for the bounded semantic fixture.
Source consent tests, scoped Chrome integration and worker deployment validation
must be reviewed alongside the candidate's exact build evidence. No result here
asserts that the historical submitted 0.1.1 archive includes these features.

## Source scope and retention checks

For the candidate 0.2.0 source, verify the separate Optional SDK access version 4 disclosure. Accepting the visual disclosure alone or an earlier SDK disclosure must leave SDK access disabled. A grant without readRoles must return no labels. Each configured model must explicitly list its permitted roles and any image permission. Scrolling starts disabled and requires an explicit positive per-grant limit. The eight visual MCP names retain their existing contract.

Use synthetic labels to verify incomplete control lists stop planning. Proposal execution resolves the current authorized control. It must reject a stale reference, changed destination or changed precondition. A popup approval lasts at most 60 seconds or grant expiry. Decision expiry and deletion are distinct. Review data can remain in extension memory until invalidation, consumption, cleanup or session termination. Internal screenshot rechecks still occur for action grants that withhold returned pixels. They compare the page and do not redact it or verify server success.

Read SDK.md and CHECKPOINTS.md under docs/platform for the optional objective journal. It stores protected scope and operation metadata. Operator retirement removes execution details while preserving permanent duplicate-prevention tombstones. SQLite deletion does not promise secure erasure. The store extension does not install this journal, the worker pool, Chromium or its network isolation. Same-user local processes and shared authenticated account effects remain within the trusted operator boundary.

Before release, run the documented source consent, scoped Chrome, planner and checkpoint tests against the exact candidate checkout. Preserve raw failures and bind evidence to the candidate hash. This checklist does not establish live provider quality, physical desktop non-interruption or published store status.

## Source background selection

Keep the task tab unselected in the unfocused, unminimized lane. On
`BACKGROUND_TAB_REQUIRED`, the person selects the existing **AgentLane workspace**
start tab and returns to their usual window, then requests fresh observation.
Ordinary agent recovery must not change selection. Explicit handback/offer or an
already-witnessed sign-in return can select only the single verified existing
extension start document. Missing, moved, changed or ambiguous cases are refused.
Explicit `allowLaneSelection` fallback switches from that start page to the owned
tab and back. The final input frame is captured after the target is inactive again.
These source checks do not establish general physical non-interruption.
