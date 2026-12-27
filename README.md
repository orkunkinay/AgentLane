# AgentLane

<img src="extension/icons/logo.png" alt="AgentLane logo" width="120">

**Your AI agents want to use Chrome. So do you.**

I built AgentLane so you can keep writing while one agent checks the preview
and another reads the ticket. Each gets a separate tab in your signed-in Chrome.

On a Mac with Chrome 134+ and Node.js 22.13+, give **Codex CLI or Claude Code** this request.

```text
Help me set up https://github.com/orkunkinay/AgentLane for this client.
Follow docs/ONBOARDING.md and start with the dry run. Show me what will
change before installing. Leave Chrome permissions and sign-in to me.
```

[Agent-led setup](docs/ONBOARDING.md) requires the extension version to match
your checkout. If your Chrome card shows 0.1.1, use the
[store guide](docs/STORE-SETUP.md) for that build. To try the 0.2.0 preview,
you can [load its matching extension](docs/MANUAL-SETUP.md) with Developer mode.
Already connected? [Try a first read](#use-agentlane-if-it-is-already-installed).

Tabs share the profile's logins and account effects. You can pause a single tab,
take over for private input, or [stop access for this profile](docs/platform/STOP.md).
Changing accounts in one tab can affect a save in another, even when the
page still shows the earlier account. [Check the account at the write](docs/platform/REVIEW-RECEIPTS.md#account-changes-in-another-tab).
The shared agent window must stay unminimized and unfocused. Opening a held tab
for assistance focuses that window and pauses its other agents too.

> **0.2.0 source preview.** Review the [security model](SECURITY.md) before
> loading this extension. It requests broad debugger, HTTP(S) host and
> declarativeNetRequest permissions. The [recorded store submission](docs/store/submission-status.json)
> was 0.1.1. Check the installed version in `chrome://extensions` before
> relying on source-only controls.

| I want to… | Start here |
| --- | --- |
| Give a trusted coding agent a visual task | [Connect a local MCP client](#first-time-installation). Eight tools operate on the assigned tab in a separate window. |
| Build an application with explicit grants | [Use the typed JavaScript SDK](docs/platform/SDK.md). Combine deterministic actions, instruction resolution, visual checks, structured extraction and bounded objectives. |
| Collect public listings on a server | [Deploy isolated Chromium workers](docs/platform/DEPLOYMENT.md) with a private queue and restricted HTTPS access. [Run two event batches](docs/platform/RECURRING-EVENTS.md) with private receipts. |
| Recover an interrupted objective | [Inspect checkpoints](docs/platform/CHECKPOINTS.md) and [reconcile uncertain outcomes](docs/platform/OPERATIONS.md). A dispatched click alone does not establish success. |
| Integrate a separately confined client | [Delegate fixed operations over pipes](docs/platform/PORT.md) with a Python example. |
| Run offline terminal or staged editor jobs | [Use the optional background runtime](docs/BACKGROUND-RUNTIME.md) and [review its measured limits](docs/RUNTIME-VALIDATION.md). |

## Try the SDK without a personal profile

From this checkout with Node.js 22.13.0 or newer, run the disposable
Chrome examples. They use local fixtures and need no account, installed
extension or hosted model. The personal browser route is tested on macOS.

```sh
npm ci --ignore-scripts
node node_modules/playwright/cli.js install chromium
npm run example:platform
npm run example:objective
```

The [first example](examples/try-platform.mjs) opens a synthetic event,
[checks a heading, finds a button and verifies the result](examples/event-details.mjs)
before collecting three typed fields without model calls. The
[second](examples/try-objective.mjs) uses scripted model adapters, two
independent effects and a checkpoint. Try `node scripts/platform.mjs capabilities`
for machine-readable operations or `node scripts/platform.mjs schema` for
the grant format. Start coding agents at [llms.txt](llms.txt).

For a known next step, use `observe(undefined, { actionIds: ['details'] })`
to inspect a permitted subset of existing action rules without inference. Proposals follow
the listed order. Unknown or duplicate IDs are rejected. This
narrows the decision surface and does not add authority. Inspect the returned
proposal, execute it once and verify the application result. Controls sharing
multiple declared input rules require an explicit `execute(id)` decision.

[Architecture](docs/ARCHITECTURE.md) · [Capability comparison](docs/platform/STAGEHAND.md) ·
[Validation and limitations](docs/VALIDATION.md) · [Implementation inventory](docs/platform/inventory.json)

Preview the static [website](index.html) with `npm run site` at
<http://127.0.0.1:4173>. Check it with `npm run check:site`.

![Diagram: your keyboard and mouse control your usual Chrome window; the agent uses screenshots and tab-targeted input in a separate restored window, sharing the existing profile.](docs/images/how-agentlane-works.svg)

**Historical personal-browser result.** Normal Chrome 157 passed a visual
workflow, an existing Google sign-in check and 138 workflow rounds / 2,208 tool calls
in 120.7 seconds. The human confirmed active Chrome use without interference during
that run. Native dialogs, popups, individual Space transitions and arbitrary sites
are not universally isolated. [Read the evidence and failures.](docs/EVIDENCE.md)

> Upgrading from the former **Still** installation? Follow the [safe migration
> guide](docs/MIGRATION.md). Existing Chrome profiles and authentication stay in place.

## Use AgentLane if it is already installed

1. Leave the **AgentLane workspace** window open, **unminimized and unfocused**. Work in
   your usual Chrome window. The agent lane is an ordinary separate window; it is not
   an invisible desktop.
   For assistance, opening a held tab pauses peers in that shared window. Return to
   your usual window, then choose **Hand back to agent**. Peers need a fresh observation
   after the focus change. When offered, **Sign in … in my window** opens the approved
   origin in your usual window and can avoid this pause when shared sign-in is enough;
   flows requiring the original tab still need takeover.
2. Use a conversation with the AgentLane MCP tools enabled. After first-time
   installation, start a fresh conversation to discover the tools.
3. For a first read, allow `https://orkunkinay.github.io` under **Selected websites**
   before starting any task. Give your agent this request, then keep typing in
   your own window.

   ```text
   Use only AgentLane. Check your connection, then read the opening headline
   at https://orkunkinay.github.io/AgentLane/ in your own tab. Return the
   headline and its link. If blocked, stop. No desktop control, sign-in or
   changes. Close only your task tab when done.
   ```

   Check the answer against the [live page](https://orkunkinay.github.io/AgentLane/).
   Did you keep your place in your draft? Next time, try asking for a build
   number and its source on a preview you have permission to use.

On current source, the AgentLane toolbar badge counts tabs waiting for you.
Open the popup to see **Action needed**. When the site provides a verified
sign-in completion page, choose **Open for sign-in**, finish the challenge and
switch back to your usual window. AgentLane can return control then. Other
requests use **Hand back to agent**. [Workflow and benchmark](docs/AUTONOMY.md).

The bundled skill teaches the agent the product and its operating rules. If you
installed only the extension/MCP server, install the skill from this checkout:

```sh
node scripts/install-skill.mjs                    # Codex: ~/.codex/skills/agentlane-browser
node scripts/install-skill.mjs --target claude    # Claude Code: ~/.claude/skills/agentlane-browser
```

The skill is invoked as `$agentlane-browser` in Codex and `/agentlane-browser` in Claude
Code; either agent also picks it up from a plain request such as the prompt above. The
installer refuses to overwrite an existing skill. For another skills-compatible agent,
pass its destination directory explicitly or copy the
[skill folder](skills/agentlane-browser). The skill needs the AgentLane MCP tools; it does
not create a browser connection by itself.

**If the agent cannot see `lane_*` tools:** the current conversation does not have
AgentLane available. Check `codex mcp get agentlane` and start a fresh conversation with that
server enabled. Do not switch to native Computer Use as a fallback for this task.

## First-time installation

For the personal browser, use **macOS, Google Chrome 134+ and Node.js 22.13+**.
The following steps connect a visual MCP client. A trusted SDK application uses
the [matching source build](docs/MANUAL-SETUP.md) and its own grants. The
[Linux worker](docs/platform/DEPLOYMENT.md) runs a separate disposable
browser. Windows and other personal browser configurations are unqualified.
AgentLane does not replace a client's native desktop tools.

### 1. Prepare this checkout and the agent skill

Keep the checkout and Node executable outside Desktop, Documents and Downloads
on macOS. Chrome can stall before the host starts in those locations.
[Startup evidence and diagnostics](docs/platform/MINIMUM-NODE.md).
From a permanent checkout such as `~/Developer/AgentLane`, run

```sh
npm ci --ignore-scripts
node scripts/install-skill.mjs
```

The native launcher and MCP configuration point to this location.
For full local source validation, see [development checks](#development-and-reproducibility).

### 2. Choose an extension installation

**Chrome Web Store (recommended).** In the Chrome profile where you are already logged in, open
[AgentLane in the Chrome Web Store](https://chromewebstore.google.com/detail/agentlane/mpiigaljakpfmmihkahppdaaccmpgmmk),
click **Add to Chrome** and review Chrome's permission prompt. If the listing shows
**Remove from Chrome**, it is already installed. Pin AgentLane through Chrome's
puzzle-piece extensions menu for easy access. Developer mode is not needed for the
store installation.

The store extension ID is **`mpiigaljakpfmmihkahppdaaccmpgmmk`**. The extension alone
is not the whole setup: the checkout, local bridge and MCP server below are still
required. Follow the [illustrated store setup guide](docs/STORE-SETUP.md), including
[repairing an older unpacked installation](docs/STORE-SETUP.md#switching-from-an-unpacked-extension).

**Manual source build.** To try this checkout, follow the [manual installation and update guide](docs/MANUAL-SETUP.md) using its exact revision and matching helper.
This route uses Developer mode and Load unpacked, requires manual updates, and may
include changes that have not completed store review. Register its own extension ID,
which differs from the store ID. Both routes require the local bridge. Visual MCP use also requires the local MCP server.

Extension developers can also use the [contributor setup](CONTRIBUTING.md#extension-development).

Review the debugger permission before using a real profile. Chrome grants broad
browser access to the extension even though AgentLane exposes a narrow toolset.
Screenshots may contain private information and reach your configured AI provider.

### 3. Register the local browser bridge

For the store extension, run this from the checkout root (for an unpacked copy, substitute its own ID):

```sh
node scripts/install-host.mjs mpiigaljakpfmmihkahppdaaccmpgmmk
```

This registers a Chrome native messaging host that uses an owner-only local Unix socket.
It does not export authentication data or open a debugging TCP port. The installer
refuses existing files; if it reports an existing installation, inspect it before
replacing anything. [Recovery instructions.](docs/TROUBLESHOOTING.md)

### 4. Create the agent lane

Click **AgentLane** in Chrome's toolbar, or open it through the puzzle-piece extensions
menu. Under **Where can your agent start browsing?**, choose:

- **Selected websites** (default): direct opening and navigation must match a listed
  website. Fresh installations prefill `https://www.google.com`. Enter at least one
  HTTP(S) address, one per line.
- **Any website**: “Your agent can open any website using your existing logins.”
  Direct opening and navigation accept any HTTP(S) address without embedded credentials.

For Selected websites, an example list is:

```text
https://www.google.com
http://127.0.0.1:8741
```

The mode and websites are saved locally and survive popup reopening and browser
restarts. Existing saved lists are preserved. Empty or invalid older settings stay
in Selected websites mode and require a valid address; they never enable Any website.

You can enter a domain such as `www.google.com` or a full address. AgentLane adds
`https://` to a bare domain and saves just the website part of a page address.
The protocol, hostname and port must match; `localhost` and `127.0.0.1` differ.

<img src="docs/images/lane-setup.png" alt="AgentLane setup with Selected websites chosen, editable starting addresses, and the direct navigation policy explained." width="384">

<img src="docs/images/lane-setup-any.png" alt="AgentLane setup with Any website chosen and the existing-logins explanation." width="384">

Review the screenshot and input disclosure before accepting it. Leave **Optional
SDK access** off for visual MCP use. SDK applications need a separate decision
and a grant. The [privacy policy](https://orkunkinay.github.io/AgentLane/privacy/) explains the data path through your MCP client and AI provider.

Click **Create agent window**. You should see a separate Chrome window titled
**AgentLane workspace**. Keep that window restored and switch back to your own window.
These setup images show the unreleased source in a disposable profile with example websites.
**Connected** appears only after the local connection is confirmed. If installation
is incomplete, the panel shows **Not connected** and offers a retry.

![The redesigned empty agent window with instructions to keep it open and return to your usual window.](docs/images/agent-window.png)

In 0.1.1, Selected websites restricts direct opening and navigation. Links,
redirects and iframes can leave the list. Source 0.2.0 also restricts main
and embedded document destinations and suppresses common popup, modal and
download UI. Authorized [bounded file transfers](docs/platform/FILES.md)
remain available. Ordinary subresource traffic and account effects remain shared.
Read [browser boundaries](docs/BROWSER-BOUNDARIES.md), [session continuity](docs/SESSION-CONTINUITY.md)
and [physical acceptance](docs/PHYSICAL-ACCEPTANCE.md) for exact behavior and limits.

### 5. Connect Codex to AgentLane

Run these commands from the checkout root. They record absolute paths so the
configuration does not depend on your next terminal's working directory or PATH:

```sh
AGENTLANE_NODE="$(node -p 'process.execPath')"
AGENTLANE_PROJECT="$(pwd)"
codex mcp add agentlane -- "$AGENTLANE_NODE" "$AGENTLANE_PROJECT/src/mcp.js"
codex mcp get agentlane
```

The last command should report an enabled **stdio** server named `agentlane` whose
arguments point to `src/mcp.js`.

For **Claude Code**, run the following commands from the checkout root.
User scope makes the server available outside this checkout.

```sh
AGENTLANE_NODE="$(node -p 'process.execPath')"
AGENTLANE_PROJECT="$(pwd)"
claude mcp add --scope user agentlane -- "$AGENTLANE_NODE" "$AGENTLANE_PROJECT/src/mcp.js"
claude mcp get agentlane
```

Client registration confirms the MCP configuration. To check the source
bridge in a fresh conversation, use `lane_open` with `action: "status"`.
If no tab is owned and no recovery is pending, open the approved destination
and verify it with a fresh screenshot. For 0.1.1, follow the legacy open flow.

For another MCP client, configure an equivalent stdio server using absolute
paths for Node and the script.

```toml
[mcp_servers.agentlane]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/AgentLane/src/mcp.js"]
```

### 6. Start a fresh conversation and try it

Use the prompt in [Use AgentLane if it is already installed](#use-agentlane-if-it-is-already-installed).
You should be able to keep typing, clicking and scrolling in your usual Chrome
window while the agent operates its own tab. If anything steals focus or switches a
Space unexpectedly, record it as a failed isolation test and stop that workflow.

## A visual demo you can repeat

Start the local demo server in a terminal and leave it running:

```sh
node scripts/demo-server.mjs
```

1. In **your own Chrome window**, visit `http://127.0.0.1:8741/seed`. This establishes
   a synthetic localhost HttpOnly session and opens your typing workspace.
2. Add `http://127.0.0.1:8741` under **Selected websites**, or choose **Any website**.
3. In a fresh Codex conversation, paste:

   ```text
   Use the agentlane-browser skill to open http://127.0.0.1:8741/task.
   Confirm the synthetic session is recognized from the screenshot.
   Enter “independent visual input”, open Actions, save the note,
   scroll to the footer, then follow Continue workflow.
   Verify each result from screenshots and close your owned tab when finished.
   ```

4. Keep typing in your workspace, switch tabs, use other apps and change Spaces.
   The agent should operate only in its lane.

| Your workspace | Agent workspace |
|---|---|
| [![Human demo page with a typing area and a recognized synthetic session.](docs/images/human-workspace.png)](docs/images/human-workspace.png) | [![Agent demo page showing a saved note, a navigation link and a canvas animation.](docs/images/agent-workspace.png)](docs/images/agent-workspace.png) |

*Open either image to zoom. These are real demo-page screenshots captured with
synthetic data in a disposable profile. They illustrate the two workspaces; they
are not a recording or measurement of concurrent use. Test results are logged
separately in [EVIDENCE.md](docs/EVIDENCE.md).*

For a scripted two-minute repetition after setup:

```sh
node scripts/concurrency-demo.mjs http://127.0.0.1:8741 120
```

It reports completed tool calls and saves a final screenshot. Human observation is
still required to assess interference. Stop the demo server with **Ctrl+C** when
finished. The [seven-test acceptance protocol](docs/VALIDATION.md) includes keyboard,
pointer, window/Space, authentication, visual workflow, durability and ownership tests.

## Everyday operation

| Situation | What to do |
|---|---|
| Starting a task | Ask for the `agentlane-browser` skill (`$agentlane-browser` in Codex, `/agentlane-browser` in Claude Code) in a conversation with AgentLane tools available. |
| Finishing a task | The agent calls `lane_close`; the empty lane stays available. |
| Lane focused or minimized | Switch to your own window or restore the lane manually. The agent must not activate it. |
| Changing browsing policy | Finish/close agent sessions, open AgentLane, choose **Selected websites** or **Any website**, edit the list if selected, and click **Save starting websites**. The existing window is reused; no reload is needed. |
| Lane window was closed | Reopen AgentLane, click **Create agent window**, leave it unfocused, then ask for `lane_open` in the same conversation. Previous tabs and screenshot tokens are gone. |
| Browser bridge disconnected | With source 0.2.0, the agent checks `lane_open` status, resumes its surviving tab, and takes a fresh screenshot. Click **Connect browser** if automatic recovery fails. Store 0.1.1 uses the earlier open flow. |
| Stop all clients in this profile | Choose **Stop browser access**. Inspect incomplete actions and release the held tabs to yourself. New consent is required to reconnect. [Recovery steps](docs/platform/STOP.md) |
| `BACKGROUND_TAB_REQUIRED` | Select the existing **AgentLane workspace** start tab in the lane and switch back to your usual window. The agent takes a fresh observation before input. |
| Agent reports stale frame | Take a fresh screenshot before the next input. |
| Missing host or renderer timeout | Follow [troubleshooting](docs/TROUBLESHOOTING.md); do not copy cookies or switch to desktop input. |
| Sign-in or another manual step | In updated source, the agent requests a handoff. In AgentLane, click **Open this tab**, finish the step, switch to your usual Chrome window and click **Hand back to agent**. |
| Share a tab you prepared | In updated source, choose **Prepare a tab to share** in AgentLane, open and prepare the site, then wait for the displayed site to finish loading and choose **Offer tab to agent**. The agent can discover and adopt that exact tab. |

In 0.2.0 source, navigation and input require an unselected task tab. A handback,
an offer or a verified sign-in return can switch from a selected held tab to the
[workspace start page](docs/platform/TAKEOVER-SCOPE.md) without focusing its window.
The extension refuses a missing or ambiguous start page. On repeated capture
failures, explicit `allowLaneSelection` permits a temporary switch from the start
page to the owned tab and back. Only the final background capture can authorize input.

The lane window and browser bridge are separate. Opening the anchor page by itself
does not prepare a lane or connect its bridge; use the extension controls and wait
for **Connected**. Routine window/bridge recovery works in the same conversation.
The store extension updates through Chrome; editing this checkout does not change
its installed code. After updating the local bridge/MCP source, finish active tasks
and restart the MCP server; reconnect the browser bridge if its host was running the
old code. An already-running process keeps its old implementation. Extension source
development and manual reload steps are in [Contributing](CONTRIBUTING.md#extension-development).

AgentLane supplies `lane_open`, `lane_screenshot`, `lane_click`, `lane_type`, `lane_key`,
`lane_scroll`, `lane_navigate` and `lane_close`. Each logical owner controls at most one tab. Updated source adds status, explicit adoption,
contextual handoff and same-tab resume under `lane_open`. See
[Browser session collaboration](docs/BROWSER-COLLABORATION.md).
Pass only the fields advertised for the chosen action. For example,
`lane_click` uses `gesture: "hover"` and requires a fresh frame and coordinates.
Unknown fields and conflicting action options are refused before browser
dispatch. Older MCP servers could silently turn a misspelled hover into a click
or upload literal text alongside an ignored path. Refresh the MCP process
and its tool list after updating. See [file transfers](docs/platform/FILES.md)
for the accepted fields and limits.

The full viewport is 1100 × 760 pixels at scale 1. Input consumes a fresh
single-use screenshot token. Observation-only screenshots and accessibility
role summaries grant no input token. `Tab` is deliberately unavailable after a headed test
showed it could focus browser chrome; click the next field instead. The
[agent skill](skills/agentlane-browser/SKILL.md) gives the complete operating contract.

Standard HTML select dropdowns in owned tabs use an in-page picker, keeping their
options visible in screenshots without opening Chrome's native menu window. The
original select/options and form events remain in place; their appearance may
change. Native select support requires Chrome with `appearance: base-select`
(Chrome 134+). Other native pickers and dialogs remain unsupported.

## Isolation boundaries

AgentLane separates the input surface from the authentication store. It avoids OS input
injection and exposes no arbitrary JS, raw CDP, cookie extraction or human-tab
selection. Browser/native prompts and popups remain escape paths. Some sites use
tab-local storage or fresh/device-bound authentication that a new lane tab cannot
inherit. Tabs still share persistent profile storage and server-side account effects.
Read the [security model](SECURITY.md) before using sensitive workflows.

## Chrome Web Store release materials

The [public listing](https://chromewebstore.google.com/detail/agentlane/mpiigaljakpfmmihkahppdaaccmpgmmk)
showed 0.1.1 on 2026-11-18. The [submission snapshot](docs/store/submission-status.json)
records the previous day's status. Consult [store setup](docs/STORE-SETUP.md)
and check the actual installed version.

The upload ZIP contains only extension files. The native helper and visual
MCP server are separate installation steps. Build and review the candidate
using the following commands.

```sh
npm run package:extension
npm run assets:store
```

Outputs go to ignored `artifacts/chrome-store/`, including the versioned ZIP, SHA-256,
three 1280 × 800 screenshots, 128px icon and 440 × 280 promotional tile.
[Store metadata](docs/store/listing.json), [description](docs/store/description.txt)
and [reviewer setup](docs/store/reviewer-instructions.md) are maintained with source.
A prepared package is not a claim that the item is submitted or approved.

## Development and reproducibility

```sh
npm ci --ignore-scripts
# macOS with Xcode Command Line Tools, for the optional native helpers
npm run build:native
npm test
npm run format:check
npm run typecheck
npm run check:platform
node node_modules/playwright/cli.js install chromium
AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser
```

[Release checks](docs/platform/RELEASE.md) cover dependency validation, offline
archive inspection, notices, the SBOM and rollback. [Deployment checks](docs/platform/IMAGES.md)
cover locked worker packages, separate image scans and qualified environments.

The browser experiment uses a disposable Chrome for Testing profile. It does not
open your normal Chrome profile. For the headed macOS observer:

```sh
mkdir -p artifacts
swiftc experiments/observe-macos.swift -o artifacts/observe-macos
AGENTLANE_MCP=1 AGENTLANE_HEADED=1 AGENTLANE_OBSERVER=artifacts/observe-macos npm run test:browser
```

Headed browser launch/setup is outside the measured workload. `AGENTLANE_KEY_PROBE=1`
deliberately reproduces unsafe raw Tab traversal in a disposable test build; do not
use it during normal work. Generated test artifacts stay in ignored `artifacts/`.
Review them before sharing.

Check the setup UI, including missing-connection recovery and saving websites:

```sh
node experiments/setup.mjs
```

Check select dropdowns, including keyboard selection, dynamic controls, open shadow
roots, cross-origin iframes, strict CSP and conflicting styles:

```sh
node experiments/dropdown.mjs
AGENTLANE_HEADED=1 AGENTLANE_OBSERVER=artifacts/observe-macos node experiments/dropdown.mjs
```

The headed run requires the observer binary built above and verifies foreground,
pointer, window and Space stability while selecting options in a disposable profile.

Regenerate the six documentation screenshots with:

```sh
node scripts/capture-docs.mjs
```

The logo and toolbar PNG icons are generated from the supplied artwork in
`extension/icons/agentlane.png` with
`node scripts/render-icons.mjs`.

The screenshot generator uses a disposable Chrome for Testing profile and a temporary
local demo server, then removes both. The overview SVG is a diagram, not a screenshot. No
personal account screenshots or profile data are part of this documentation. The
store guide also includes a synthetic demo screenshot captured through AgentLane
with the store-installed extension; its provenance is recorded in [EVIDENCE.md](docs/EVIDENCE.md).

- [Migration](docs/MIGRATION.md) — former names, guarded local upgrade and manual Chrome reload.
- [Architecture](docs/ARCHITECTURE.md) — ownership, transport, rendering and failures.
- [Research](docs/RESEARCH.md) — seven architectures, Codex reports and prior work.
- [Evidence](docs/EVIDENCE.md) — exact results, failed experiments and limitations.
- [Compatibility](docs/COMPATIBILITY.md), [troubleshooting](docs/TROUBLESHOOTING.md),
  [roadmap](docs/ROADMAP.md) and [contributing](CONTRIBUTING.md).

MIT licensed. No code copied from Agent Lanes or Playwright; dependencies keep their
own licenses. Related work is credited in the research report.

## Coordination implementation and measured limits

The [implementation report](docs/IMPLEMENTATION-REPORT.md) covers the unreleased
0.2.0 broker, session capabilities, operation journal, human handoff and remaining
release blockers. [Reliability test results](docs/BENCHMARK-RESULTS.md) include
1/2/5/10/20-client measurements and fault-injection outcomes. They do not establish
arbitrary-site isolation or an advantage over other browser tools.

## Staged text workspace (experimental source feature)

To give a coding agent a persistent copy of selected text files, initialize a new
directory under a trusted parent. Run these commands from the checkout after
`npm ci --ignore-scripts`. Replace the paths with your own.

```sh
node scripts/workspace.mjs init /private/path/task-a /path/to/example.txt
node src/workspace-mcp.js /private/path/task-a
```

Use the second command as a separate stdio MCP server in your client configuration,
with absolute paths to Node and the script. Give each independent agent its own
directory. Deliberately configuring two servers with the same directory grants both
access to all its staged documents. The existing Chrome server is configured separately.

The server exposes `workspace_list`, `workspace_read`, `workspace_edit` and
`workspace_changes`. Read the current version before editing. After a disconnect
or version conflict, read the staged text again before deciding what to do.
Changes returns the imported and current text for review. The original file and
any open editor buffer are outside the write path. Integration into the source
tree requires human review and a separate edit.

Import accepts up to 32 UTF-8 regular files with distinct basenames, each at most
64 KiB. The database retains the imported and current contents on disk until you
remove the workspace. Use files suitable for disclosure to your MCP client and
its provider. Workspace tools accept document names only and run no commands.
Processes running as your OS user can access these private directories.

On macOS, `workspace_diff` runs the fixed system diff utility on two private
temporary copies and returns a unified diff. It uses a two-second timeout,
bounded output and a fixed environment. It removes the temporary directory
when the call finishes. An abrupt server termination can leave an
`agentlane-diff-*` directory in the OS temporary directory. Each server runs
one comparison at a time.

The [background runtime guide](docs/BACKGROUND-RUNTIME.md) covers multi-adapter
MCP configuration, durable staged jobs, emergency suspension, the VS Code Control
Center, offline shell execution and macOS window observation. These are opt-in
source features with their own setup and validation limits.

The [managed task runtime](docs/MANAGED-RUNTIME.md) runs batches of trusted commands
through a durable queue with automatic admission, optional Codex and Claude Code
profiles, macOS advisory controls and Linux systemd resource enforcement.
