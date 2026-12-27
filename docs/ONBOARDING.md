# Agent-led installation

Give your coding agent the [AgentLane repository](https://github.com/orkunkinay/AgentLane)
and ask it to install AgentLane and configure its own client. The agent-facing
entry point is [llms.txt](../llms.txt). The [setup manifest](../scripts/setup-manifest.json)
lists the supported clients, stages, and system requirements.

**Choose the right route first.** On macOS you need Chrome 134+ and Node.js
22.13+. If installed, find the ID and version at `chrome://extensions`.
The guided installer compares the version you report with the checkout's
[manifest](../extension/manifest.json).

- **Using the store extension?** If the versions match, continue below. If the
  card shows 0.1.1 and your checkout is 0.2.0, follow the separate
  [store setup guide](STORE-SETUP.md) for the store build.
- **Want the source preview?** The optional [unpacked route](MANUAL-SETUP.md)
  uses Developer mode, the checkout's own `extension/` and that copy's ID.
  You handle updates. Review the [permissions](../SECURITY.md) first.

If an existing setup works, keep it in place. Before switching installations,
read the [migration instructions](STORE-SETUP.md#switching-from-an-unpacked-extension).
Never substitute the source version or another extension's ID to pass the check.

## Install in personal Chrome

1. Clone the canonical GitHub repository into a permanent user-owned location such
   as `~/Developer/AgentLane`. Review the source and select the intended revision.
   Keep the checkout and Node executable outside Desktop, Documents and Downloads.
2. From that checkout, run `node scripts/setup.mjs setup --client codex --dry-run --json`.
   Use `--client claude` throughout for Claude Code. Review the preview and follow the reported
   next action. Running the setup command without dry-run authorizes the named
   client's user-scope configuration changes. A fresh checkout can report
   `DEPENDENCIES_MISSING` on the dry run. The setup step installs locked
   dependencies. `EXTENSION_CONFIRMATION` means it needs your Chrome card details.
3. In the intended Chrome profile, load the checkout's `extension/` directory
   through **Load unpacked**, or use the matching Web Store build. Chrome requires
   the user to review extension permissions. Read its ID and version from that
   profile's `chrome://extensions` card, then run:

   ```sh
   node scripts/setup.mjs setup --client codex --json --extension-id ID_FROM_CHROME --extension-version VERSION_FROM_CHROME
   ```

4. Open AgentLane from the toolbar, review the screenshot and input disclosure,
   choose the site's access policy, and click the displayed **Prepare** or **Connect**
   control. Keep the AgentLane workspace restored and switch back to your usual
   window. Rerun the same command with `--wait 120` to allow time for this step.
5. When the report says `ready`, start a fresh coding agent session and call
   `lane_open` with action `status`. The installer uses this same read-only
   request through a fresh MCP process. It checks tool discovery and waits for
   a ready workspace without visiting a site, observing pixels or sending input.
6. [Read a public headline while you write](../README.md#use-agentlane-if-it-is-already-installed).
   Check the result against the source. Keep sensitive sites out of this first task.

The checkout and extension versions must match. The installer treats ID and
version as operator-confirmed because it does not enumerate browser profiles
or read their settings. The live check verifies a ready bridge and workspace.
It does not independently attest which Chrome profile or extension version is
connected. For the older Web Store route use [store setup](STORE-SETUP.md).
The store extension can update independently of the local source. Use the
[manual source guide](MANUAL-SETUP.md) for a nonstandard browser or client path.

## Status, retries and removal

Run `node scripts/setup.mjs --help` for commands and options. Add `--json`
for a single versioned report with stage state, a stable problem code,
the affected destinations and a recovery instruction. Exit 0 means a successful
check, completed removal or successful plan. Exit 2 means work remains. Invalid
arguments exit 64. The first blocked prerequisite stops the run.

A successful personal dry run lists missing registrations and skills in
`result.changes` and marks their stages `planned`. An empty list means the
local components match. Run status to check the live connection. A focused
or minimized workspace needs your usual window active and the workspace
restored. If the broker is full, let a task finish or release its connection.
An upgrade message means the running bridge cannot confirm the required
protocol. Finish tasks before reconnecting the matching components.

| Stage | Prerequisite and evidence | Recovery |
| --- | --- | --- |
| Discovery | Operator-selected checkout and explicit client | Select the canonical repository and intended client. |
| Compatibility | Node 22.13+, macOS and Chrome 134+ for personal setup | Upgrade the prerequisite or choose SDK mode. |
| Download | Reviewed local source or a separately verified source ZIP | Use the acquisition command below. |
| Dependencies | Locked dependency versions and successful MCP or browser startup | Use approved npm connectivity or retry offline with a populated cache. |
| Extension | ID and matching version from the intended profile | Load or reload the extension through Chrome. |
| Native bridge | Exact extension origin, executable owner launcher and observed bridge status | Preserve mismatched registrations and use the manual repair guide. |
| MCP | Exact configured stdio command and successful tool discovery | Resolve conflicts through the selected client. |
| Skills | Installed skill tree matches the source | Back up a customized or older skill before replacing it. |
| Permissions | The extension accepts status and reports the workspace ready | Complete the disclosure and leave the workspace restored and unfocused. |
| Verification and ready | MCP discovery plus read-only bridge status, or a disposable SDK smoke | Restart the client session after successful personal setup. |

`status` and `doctor` inspect the current setup. Include ID and version for
personal checks. `repair` retries the same additive checks as `setup`. Each run
checks existing components before writing. The setup lock serializes installer
writes. If a process dies and leaves a lock, inspect its recorded PID and any
child before removing the abandoned lock and retrying. An entry installed
immediately before a crash can be reused if it matches. Setup can only remove
entries with a completed ownership receipt.

Finish active sessions before removal. Run `uninstall --dry-run` with the same
client, ID and version, then `uninstall --revert` to remove unchanged owned
entries. Uninstall does not require Chrome to remain installed or meet the setup
minimum version. It still requires the selected client CLI and the existing
path safety, matching extension version and ownership checks. Setup, repair and status retain Chrome's
installation/version checks. Chrome registration, client entry and skill are
checked separately.
The native registration is retained while the other client uses it or the
bridge socket exists. Close the workspace and rerun removal for the original
installing client once both clients have stopped using it.
The shared launcher, browser data, existing installations and journals remain
available for manual inspection. Remove the extension from its Chrome profile
separately. For versioned changes, review the [upgrade and rollback
guide](MIGRATION.md). The installer preserves conflicting registrations, MCP
entries and skills rather than updating them implicitly.

## Download a verified source ZIP

The install command runs from source. The project does not require an npm
publication or a remote shell pipeline. For a ZIP from an approved HTTPS host
or offline delivery, use a separately trusted checkout and obtain the archive
digest and Git revision independently:

```sh
node /trusted/AgentLane/scripts/acquire-source.mjs /absolute/agentlane-source-0.2.0.zip EXPECTED_SHA256 EXPECTED_COMMIT /absolute/new/AgentLane
```

The first argument can be a direct HTTPS artifact URL. Redirects are refused.
The acquisition command bounds the download and extraction, checks the digest
and verifies the exact extracted tree against the expected revision before
installation. It requires Python 3 for ZIP validation. The digest is the
external trust input. See [source integrity](platform/SOURCE-INTEGRITY.md).

## Disposable SDK and restricted networks

```sh
node scripts/setup.mjs setup --mode sdk --offline --json
node scripts/setup.mjs setup --mode sdk --browser-path /absolute/trusted/chromium --json
```

SDK setup checks an installed pinned engine or the locked Playwright browser
cache. If neither is available, it reports installed browsers found at standard paths.
An explicit executable should be independently verified and compatible
with the locked Playwright version. The smoke launches a sandboxed browser with a
disposable context and checks a synthetic page. Personal Chrome, MCP registration
and production worker deployment are separate. Follow the
[isolated engine](platform/ENGINE.md) and [deployment](platform/DEPLOYMENT.md)
guides for production workers.

Setup checks the installed versions of every required runtime package in the lockfile,
including transitive dependencies. A partial installation reports missing dependencies
during a dry run and is reinstalled by setup. Optional and development packages
are outside this runtime check.

A fresh checkout can install npm packages with lifecycle scripts disabled.
`--offline` requires the complete lockfile's artifacts in the configured npm
cache. If you see `DEPENDENCY_CACHE_MISS`, seed that cache for the current
revision or, with approved network access, rerun without `--offline`.

Finish active tasks before upgrading a checkout. Guided setup and repair
install into a private directory beside `node_modules` and check the locked
runtime versions there first. An npm failure leaves the previous dependencies
in place. A successful repair replaces the whole directory, so keep custom
files elsewhere. Running `npm ci` directly still clears `node_modules` first.

The swap takes two renames. A crash in between can leave the earlier tree
under `.agentlane-deps-*/previous`. If setup reports
`DEPENDENCY_RESTORE_REQUIRED` or an abandoned lock, verify the setup process
has stopped and inspect both locations before removing anything. Preserve
any concurrent installation. If `node_modules` is absent, restore the
known previous directory with its matching checkout before starting clients.

Setup does not download a browser. For `BROWSER_UNAVAILABLE`, if downloads are
allowed, install the browser for this checkout and repeat the SDK check.

```sh
node node_modules/playwright/cli.js install chromium
node scripts/setup.mjs setup --mode sdk --offline --json
```

When the Playwright CDN returns HTTP 403, use a pre-provisioned
browser from your trusted environment, seed the matching browser cache from an
approved build, or use the documented organization-managed Playwright download
host and custom CA configuration. Preserve TLS and the Chromium sandbox.
A custom Playwright mirror relies on your organization's artifact integrity
controls. The production isolated engine checks its pinned bytes independently.
See [Playwright browser provisioning](https://playwright.dev/docs/browsers).

## Evidence and scope

Use `node --test test/onboarding.test.js` for disposable installer and
acquisition checks. The personal fixture substitutes client CLIs in a temporary
home and checks the transition to waiting when no Chrome bridge is connected.
On macOS arm64, separate temporary homes also passed real CLI setup, repair and
removal with Codex CLI 0.179.0 and Claude Code 2.1.346. Registry and certificate
refusals use synthetic npm diagnostics in the regression suite.

Run `node experiments/setup-smoke.mjs` with the Playwright Chromium fixture installed
to check positive status through the native host and real extension. Physical input, real-profile consent and browser permissions remain to be
qualified independently. For the latter use the headed [acceptance protocol](VALIDATION.md).

### Rehearse both registrations on macOS

Run `node experiments/onboarding-journey.mjs` from the checkout with both client
CLIs on PATH, Chrome in Applications, the Playwright Chromium fixture available
and npm registry access. This developer experiment uses temporary HOME, npm
cache, source and browser directories. It installs locked npm dependencies with
lifecycle scripts disabled. It copies the generated native manifest into the
disposable browser's own registration directory and accepts the fixture disclosure
only there. It launches the commands read from both client registrations through
the MCP SDK, verifies two independent synthetic saves and checks removal after
browser shutdown. This exercises client configuration and the transport without
a model conversation, live credentials or personal Chrome permissions.

Add `--migrate` to start from a synthetic Still installation. The test
previews migration, applies it twice, checks that the custom skill was
archived once and verifies the replacement registration with Codex.
Guided setup must then propose zero changes for Codex. Reverting setup
must leave the migrated MCP entry, host manifest and skill in place.

For Python applications, the [optional MCP probe](../integrations/python/MCP-PROBE.md)
checks the official Python SDK against the Node server and can run two
clients in a disposable browser alongside a JavaScript peer. The
[standard-library Python port](platform/PORT.md#use-the-python-client)
uses the separate supervised workspace interface.
