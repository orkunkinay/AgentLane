# Installation migrations

## Switching between installation routes

For the recorded Chrome Web Store installation route or a switch from an unpacked copy, use the
[store setup and bridge-ID migration guide](STORE-SETUP.md#switching-from-an-unpacked-extension).
The store ID is `mpiigaljakpfmmihkahppdaaccmpgmmk`. Removing an unpacked extension
does not update the native-host registration. Developer mode is not required for
the store installation, and the legacy script below does not migrate the origin
to the store ID.

For a switch from the store version to a manual copy, follow the
[manual switching guide](MANUAL-SETUP.md#switching-between-store-and-manual-installs).
Both directions require the exact destination extension ID and finished sessions.

## Source upgrade and rollback

For a source ZIP, first [verify the fresh extraction](platform/SOURCE-INTEGRITY.md)
from a trusted checkout using the expected revision. Format 2 includes the generated
notices and software bill of materials. Regenerate older distributions from their
reviewed source before applying the new integrity check.

A selected task tab can now produce `BACKGROUND_TAB_REQUIRED`. Keep the existing
**AgentLane workspace** start tab available. Select that start tab, switch back
to your usual window and let the agent observe again. Clear stale client code
that repeatedly tries input or selects a peer after a refusal. The eight MCP
tool names remain unchanged.

The repository contains version 0.2.0 source. The recorded store submission is
version 0.1.1 in [submission-status.json](store/submission-status.json), dated
2026-11-17. That record and the later installation captures are historical evidence.
Check the actual installed extension version in `chrome://extensions`. Neither the
record nor a newly built ZIP establishes current store review or publication status.

Keep a known working source revision and its matching dependency lockfile before an
upgrade. Finish active sessions, preserve local changes and record which extension
ID, native launcher and MCP configuration belong to that installation. Update the
extension, bridge and client together using [manual setup](MANUAL-SETUP.md).
Node.js 22.13.0 or newer is required. The eight legacy `lane_*` tools remain available.
Scoped protocol v2 and the [optional SDK](platform/SDK.md) require matching source
components and separate consent in **Browser settings → Optional SDK access**.
An older extension cannot provide those SDK operations.
Use a build with `grantBinding` in the scoped browser greeting. Earlier
development tickets cannot cross this update. Restart the native host and
create a fresh session after reviewing outstanding operation receipts. A
change in settings or a broker restart invalidates even unused tickets.
SDK consent version 4 adds local operation fingerprints for protected actions.
Versions 1 through 3 leave SDK access disabled. Review the new optional disclosure
before accepting. The existing visual disclosure and starting policy are
preserved. Existing grants without `maxScrolls` or `records` cannot use those
operations. The [record collector](platform/RECORDS.md) requires a matching
extension and native broker with `scopedRecords: 1`. Flat collection is unchanged.

When updating an SDK preview, use the catalog's exact option names for
`execute`, `act` and `agent`. These calls now reject unknown or mistyped
options with `INVALID_REQUEST` before planning or input. Keep application
metadata outside these objects. Use `expect` for an action and `goal` for
an objective. Only `execute` accepts [`returning`](platform/VERIFY-FIELDS.md).
An earlier SDK could ignore an unsupported key and still perform the action.

For [receipt rules](platform/REVIEW-RECEIPTS.md#application-verification),
use a matching extension and native host with `scopedReceipts: 2` and a trusted
`verifyReceipt` callback in your application. Version 1 lacks the shared
reservation check. Replace the SDK and broker together. Journal schema 4
gains an auxiliary index with automatic expiry alongside each operation.
Existing operations have no retroactive reservations. Reconcile in-flight
work before upgrading. Keep the same receipt key when resuming an objective.
Never drop the receipt requirement on downgrade to make an action runnable.

Newer setup builds provide [Stop browser access](platform/STOP.md).
A local stop marker prevents older pending saves from reviving consent on
stop-aware builds. Earlier versions may ignore that marker. Before a
downgrade, stop the clients, inspect uncertain actions, release held tabs
and disable the extension. Resolve any failed save first. Keep earlier
builds disconnected until a trusted operator has checked their website
policy and disclosure decisions. Never rely on an older build to honor
a newer stop or reconstruct held tabs after an extension reload.

In earlier development builds an omitted `readRoles` field allowed a broad
observation. It now means no label access. Declare the minimum roles for
each rule, condition, goal and data field. Give each model its own nonempty
`roles` subset. The broker rejects mismatched grants before browser work.
The scoped protocol accepts an optional narrower role list on each read.
Check a new grant with `node scripts/platform.mjs check-grant < private-grant.json`.
Do not broaden a grant or allocate another run ID to resume an old objective.
Preserve the normalized policy, including earlier implicit defaults, only
after operator review. If the scope changes, reconcile the earlier attempt
before starting new work. [Checkpoint retirement and rollback](platform/CHECKPOINTS.md#operator-retention-and-retirement)
cover permanent ID reservations and older readers.

To roll back, finish sessions and retain all private state for review. Restore the
known working source and lockfile in the original installation path, run `npm ci --ignore-scripts`
and its documented build and tests, reload the matching unpacked extension, then restart its bridge and
MCP clients. Use a fresh lane. Do not reset a dirty checkout or delete journals to
make an older version start. Unsupported journal versions fail closed. Select a
new private state directory for an incompatible older bridge, configured consistently
in its launcher and client, while preserving the previous directory and its receipts.
Do not replay an interrupted operation. Reconcile its effect in the application first.
Switching extension IDs also requires reviewing the exact native-host registration.
No Chrome profile, authentication database or unrelated tab belongs in rollback.

## Historical path: the former Still installation to AgentLane

The remainder documents the earlier local rename of an unpacked development build.
Its same-ID reload steps apply only to that legacy rename, not to store installation.


The display name is **AgentLane** and the technical prefix is **agentlane**.
The repository URL and the eight `lane_*` tool names do not change. This is a
product/identifier migration, not a new Chrome profile or authentication handoff.

## Identifier map

| Area | Former installation | AgentLane installation |
|---|---|---|
| Extension display name | Still — visual browser lane | AgentLane |
| Lane window title | Still agent lane | AgentLane workspace |
| npm metadata | `still-browser` | `agentlane` |
| MCP registration / server identity | `still` | `agentlane` |
| Skill invocation / directory | `$still-browser`, `skills/still-browser` | `$agentlane-browser`, `skills/agentlane-browser` |
| Native messaging host | `org.still.browser` | `org.agentlane.browser` |
| Host manifest | `org.still.browser.json` | `org.agentlane.browser.json` |
| State directory | `~/.still` | `~/.agentlane` |
| Unix socket | `~/.still/browser.sock` | `~/.agentlane/browser.sock` |
| Environment variables | `STILL_*` | `AGENTLANE_*` |
| Icon / overview source | `still.svg`, `how-still-works.svg` | `agentlane.svg`, `how-agentlane-works.svg` |

For example, use `AGENTLANE_STATE_DIR`, `AGENTLANE_MCP`, `AGENTLANE_HEADED`,
`AGENTLANE_NAVIGATION_PROBE`, `AGENTLANE_DEMO_PORT`, etc. Runtime code does not silently
fall back to deprecated environment variables. Custom state directories/configuration
need explicit review; the automatic migrator refuses unsupported custom settings.

## Preview and apply the local migration

From this checkout, on macOS:

```sh
node scripts/migrate-installation.mjs
node scripts/migrate-installation.mjs --apply
```

The first command is read-only. The second was authorized and run during the historical migration described below. It changes the local installation.
The tool is safe to rerun when its files still match; it refuses to overwrite a
conflicting AgentLane skill, launcher, host allowlist or custom MCP policy.

It performs these scoped changes:

1. Reads only the two named native-host registrations, product launchers, product
   skills and named Codex MCP entries. It does not inspect Chrome profile databases,
   cookies, passwords, history or tabs.
2. Adds `org.agentlane.browser.json` with **exactly the existing extension-origin
   allowlist**. No wildcard, additional extension principal or Chrome permission is
   added. The unpacked extension stays in the same `extension/` directory, so this
   migration does not change its path-derived ID. Do not move the checkout or load a
   second copy under a different directory during this migration.
3. Creates owner-only `~/.agentlane` and a pinned Node launcher there. The new socket
   appears when the renamed extension actually connects; installing files does not
   prove the running extension changed.
4. Preserves the legacy launcher as `~/.still/native-host.pre-agentlane`, then pins
   future legacy launches explicitly to `~/.still` using `AGENTLANE_STATE_DIR`.
   This prevents an old worker reconnecting to the new socket namespace after source
   files have changed. An already running process keeps its existing code and socket.
5. Installs `$agentlane-browser`, registers and verifies the new `agentlane` MCP
   entry, then removes only the old `still` registration from future discovery.
   It does not terminate an already running MCP process or edit unrelated MCP entries.
6. Moves the old installed skill—including custom files—into a unique owner-only
   archive under `$CODEX_HOME/skill-backups/agentlane-migration-…/still-browser`
   (`~/.codex/skill-backups/…` by default), outside the discoverable skills directory.
   The path is printed locally. Nothing is discarded or committed from that archive.

An unchanged replacement MCP entry is verified in place. Each apply
checks its own inspected registration again before writing it. Avoid
concurrent edits while applying because the CLI check and write are
separate operations. If registration or verification fails, the old
entry and skill remain discoverable. If removal of the old entry cannot
be confirmed, the old skill stays in place. Files already installed
remain available for a reviewed rerun.

Guided setup recognizes the current launcher and an MCP entry pinned to
the exact default state directory. If an earlier migration created a
single-line pinned launcher, preview migration again before applying
the update. The tool recognizes the old template for this checkout
and runtime. Inspect any conflict before continuing. Preserve custom
policies, state directories and the exact extension allowlist. See the
[disposable migration rehearsal](ONBOARDING.md#rehearse-both-registrations-on-macos).

## Historical manual Chrome step for the unpacked rename

**The personal-profile extension was not reloaded by the migration. Its loaded name
and worker are not claimed to have changed.** The screenshots in this checkout were
regenerated and verified in disposable Chrome only.

1. Finish existing agent tasks and close their owned tabs through `lane_close` where
   available. Leave human-owned tabs alone.
2. In your existing authenticated Chrome profile, open `chrome://extensions`. Find
   the existing card (it may still say **Still**) and click **Reload**. Do not remove
   the extension, create a fresh profile or load another unpacked directory.
3. Verify that the **same extension ID** is now labeled **AgentLane**. Its permissions
   are unchanged. If the ID differs, stop: do not edit `allowed_origins` to guess one.
4. Open the AgentLane popup, re-enter the complete **Starting websites** list, and
   choose **Create agent window**. Worker reload intentionally does not adopt old
   tabs or restore in-memory settings. Confirm **Connected** appears.
5. Keep the new **AgentLane workspace** open, restored and unfocused. Manually close
   only old windows you can confidently identify as former agent workspaces. Do not
   close a window containing human work merely because an old tab title mentions Still.
6. Start a fresh Codex conversation. Verify `codex mcp get agentlane` and invoke
   `$agentlane-browser`. Existing conversations can retain their old tools/skill text
   until they end; removing a registration does not update a live conversation.

The protocol tool names remain `lane_open`, `lane_screenshot`, `lane_click`,
`lane_type`, `lane_key`, `lane_scroll`, `lane_navigate` and `lane_close`.

## Retiring compatibility files later

The migrator **does not kill processes, move/unlink sockets or delete the old state
folder/host registration**. In this local installation, legacy host and MCP processes
were observed running before and after migration and the old socket remained present.
This is intentional protection for in-flight work, not a second recommended setup.

After the Chrome reload and after all old conversations have ended, inspect the old
socket owner, for example on macOS:

```sh
lsof "$HOME/.still/browser.sock"
```

Do not use `killall`, `pkill Chrome`, `rm -rf` or move an active socket. Once no old
process owns it and the new AgentLane connection is verified, you may archive/remove
only the known compatibility files: the old `org.still.browser.json`, legacy launcher,
its `.pre-agentlane` backup and an unowned stale `~/.still/browser.sock`. Keep any
unrecognized files and customized skill archives. Cleanup is optional and was not
performed automatically. No Chrome profile directory belongs in this cleanup.

## Verification and intentional old-name references

- New MCP registration was launched through the official SDK: it reports server
  identity `agentlane` and the unchanged eight tool names. No personal-page action
  was needed for this check.
- New and old native-host allowlists match exactly. New state directory is `0700`
  and native registration is `0600`. Existing legacy processes were not stopped.
- Renamed skill source and installed copy match and pass the skill validator.
- Disposable browser tests exercise the new host ID, new environment variables,
  native readiness, setup UI, screenshots/input, navigation recapture and cleanup.
- Migration tests keep a real Unix socket live across migration, preserve customized
  skill contents, check retry/idempotence, and reject unsafe destinations, mismatched
  allowlists and custom MCP tool restrictions.
- GitHub repository description was updated through existing administrator access.
  Repository name, URL, visibility and remote Git refs were not changed; no commits were pushed.

Remaining old product names are intentional in this document, migration code/tests,
archived local compatibility files and dated [EVIDENCE.md](EVIDENCE.md) entries. Those
entries retain the exact names, commands and file paths used during the experiment.
Ordinary English “still” (including “still-owned”) is unchanged. Third-party **Agent
Lanes / Agent-Lanes** references, URLs and upstream commit hashes are unchanged.
Git history has not been rewritten. Regenerated documentation images describe the
current disposable build; they do not retroactively rename a historic test run.
