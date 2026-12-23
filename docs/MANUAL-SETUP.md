# Manual install: latest repository changes

For a matching source release, start with [agent-led setup](ONBOARDING.md).


The [Chrome Web Store version](STORE-SETUP.md) is recommended for routine use.
A manual unpacked installation lets you try repository changes before a store
release. Those changes may not have completed Chrome Web Store review and can be
less stable. Manual installs do not update automatically.

Both options require macOS, Chrome 134+, Node.js 22.13.0 or newer, the local native bridge and
a trusted local client. Visual use needs an MCP client. SDK applications use a separate scoped API and do not need an MCP conversation. Installing the extension alone is not enough.

## Download and load

1. [Download the main-branch ZIP](https://github.com/orkunkinay/AgentLane/archive/refs/heads/main.zip)
   and extract it, or clone the repository. Keep the extracted checkout in a permanent
   location such as `~/Developer/AgentLane`. Keep the checkout and Node executable outside Desktop, Documents and Downloads. A Chrome-launched host stalled before reading protected-location files in controlled macOS trials. See the [minimum-runtime and startup evidence](platform/MINIMUM-NODE.md). Chrome, the native launcher and MCP configuration refer to the chosen paths.
2. In a terminal in the checkout root, run `npm ci --ignore-scripts`. For the complete macOS source validation, build helpers with `npm run build:native` before `npm test`. This requires Xcode Command Line Tools. Helpers are local build artifacts and are separate from the visual extension/native messaging bridge.
3. In the Chrome profile you want to use, open `chrome://extensions`, turn on
   **Developer mode**, choose **Load unpacked**, and select the checkout's
   **`extension/` folder**, not its root.
4. Copy the 32-character ID on the AgentLane card. Use this ID for the local bridge;
   **do not use the store ID** for a manually loaded copy.

![Manual installation controls in a disposable Chrome profile, including Developer mode, Load unpacked and an example extension ID.](images/chrome-extensions.png)

*Disposable-profile screenshot. Copy your own ID, not the example in this image.*

Review Chrome's broad debugger permission and the screenshot/input disclosure.
Screenshots and typed input can reach your MCP client and AI provider. The
[security model](../SECURITY.md) and [privacy policy](https://orkunkinay.github.io/AgentLane/privacy/)
apply to both installation routes.

## Connect the local bridge

For a fresh installation, from the checkout root:

```sh
node scripts/install-host.mjs YOUR_32_CHARACTER_EXTENSION_ID
npm run doctor
```

Replace the placeholder with the manual extension's actual ID. Then follow
[store setup steps 3 and 4](STORE-SETUP.md#3-create-and-connect-the-workspace) to
accept the disclosure, create the workspace and configure your MCP client. The
workspace and agent setup are the same for both routes.

## Switching between store and manual installs

Finish active tasks first and check that no other Chrome profile depends on the
existing host registration. Disable the copy you are leaving; use only the intended
copy for the bridge. The installer refuses to overwrite an existing manifest.

Run `npm run doctor` and inspect the registration. After confirming that it belongs
to the installation being switched, preserve a backup and register the new copy:

```sh
AGENTLANE_MANIFEST="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/org.agentlane.browser.json"
cat "$AGENTLANE_MANIFEST"
mv -i "$AGENTLANE_MANIFEST" "$AGENTLANE_MANIFEST.before-switch"
node scripts/install-host.mjs YOUR_32_CHARACTER_EXTENSION_ID
npm run doctor
```

For manual installation, substitute the ID copied from its card. For a return to
the store version, substitute `mpiigaljakpfmmihkahppdaaccmpgmmk`. Keep exactly one
allowed origin. Do not broaden the allowlist, delete a live socket or stop another
profile's host. Finish its sessions before switching if a live host still owns the
socket. Retain the backup.

Open the intended extension, choose **Connect browser** or **Create agent window**,
and confirm **Connected**. Leave the workspace open, unminimized and unfocused.
If the checkout path changed, update your MCP entry to its new absolute paths.
Use a fresh `lane_open`; interrupted actions must not be replayed.

## Repair a moved or outdated bridge

Use this procedure when the launcher's recorded Node executable has disappeared or
its source checkout has moved. Repeating the installer alone is insufficient:
it deliberately refuses an existing native-host manifest.

1. Finish active sessions and stop the affected MCP clients. Reconcile uncertain
   website effects before reconnecting. Check whether another Chrome profile or
   browser uses the same launcher; do not replace a shared launcher during its work.
2. Keep the matching checkout at its intended permanent path, with Node 22.13+
   outside protected folders. Run `npm run doctor` there. Inspect the exact
   registration it identifies and confirm that its launcher belongs to this
   installation. Retain copies of the existing manifest and launcher for rollback.
   Preserve a custom `AGENTLANE_STATE_DIR` when reinstalling; do not delete state,
   journals or a live socket as a repair step.
3. Confirm the extension ID in the intended Chrome profile. Moving an unpacked
   extension folder can change that ID. Follow the manual loading steps above if
   necessary, and disable the old copy before reconnecting. Keep exactly one
   reviewed extension origin in the registration.
4. After checking the registration, move that manifest to a backup and reinstall
   from the current checkout. Replace both placeholders below. The manifest path
   must be the reviewed registration, not a guessed path from another profile.

   ```sh
   AGENTLANE_MANIFEST="/absolute/path/to/reviewed/org.agentlane.browser.json"
   mv -i "$AGENTLANE_MANIFEST" "$AGENTLANE_MANIFEST.before-repair"
   node scripts/install-host.mjs YOUR_32_CHARACTER_EXTENSION_ID
   npm run doctor
   ```

   The installer defaults to the standard Chrome registration directory. If the
   reviewed registration uses another browser or an explicit directory, pass the
   same supported `--browser` option or manifest-directory argument. Keep the backup
   if installation fails; inspect the failure before restoring the matching old
   manifest, launcher and source. Do not overwrite an earlier backup.
5. Reconnect the intended extension and restart the affected clients. Confirm
   **Connected**, then use a fresh `lane_open`. An interrupted action must not be
   replayed automatically.

## Update a manual installation

1. Finish active sessions. Preserve any local edits before updating.
2. For a Git checkout, run `git pull --ff-only`, `npm ci --ignore-scripts`, `npm run build:native` and `npm test` from its root.
   For a ZIP installation, download a fresh ZIP and update the existing permanent
   folder after preserving local edits. Keep the same folder path; selecting a new
   folder can change the unpacked extension ID and break bridge/MCP paths.
3. Open `chrome://extensions` and click **Reload** on the manually loaded AgentLane
   card. Confirm its ID still matches the native-host origin.
4. Restart the MCP server and reconnect the browser bridge so running processes load
   the updated local code. Create a fresh workspace if needed, confirm **Connected**,
   and request a fresh `lane_open`.

The store copy continues to update through Chrome and does not read extension code
from this checkout. A manual installation receives changes only when you update its
files and reload it.

## Optional source SDK

The [SDK guide](platform/SDK.md) describes deterministic semantic operations,
model adapters and objective execution. This is optional alongside the eight visual
MCP tools. Use matching 0.2.0 extension, bridge and SDK source with scoped protocol
v2. In **Browser settings → Optional SDK access**, read and accept the separate
version 4 disclosure. It covers page text, controls, screenshots, scrolling,
article grouping and local fingerprints for actions with application receipts.
Review it again if you used an earlier SDK preview. Leave it off for visual MCP
work. The trusted SDK application must still grant access to the exact browser
environment, roles, models and actions. Consent grants no access to unrelated tabs.

Existing source processes keep their loaded code until restarted. An SDK bridge
upgrade error requires matching components and a new scoped session, rather than
reusing an older connection. [Migration and rollback](MIGRATION.md#source-upgrade-and-rollback)
explains preservation of state and uncertain effects. Isolated Linux worker setup
is covered separately in the SDK and deployment guides. It does not attach to the
human's authenticated Chrome profile.
