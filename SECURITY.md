# Security model

AgentLane is a local trusted browser controller. It is not a sandbox against malicious
processes running as your macOS user, a malicious extension, a compromised Chrome,
or an agent that also has native computer/shell tools. It is experimental software;
review the extension before granting debugger access to a real profile.

## What is restricted

- No cookie/password/token extraction or profile replication implementation.
- No TCP listener. Native host extension-origin allowlist, owner-only directory and
  Unix socket. Different OS users cannot normally connect through those permissions.
- Each connection receives an unforgeable host-assigned routing identity. Optional
  persistent sessions require an owner-only bearer capability file, bind to the
  Chrome-local environment ID and permit one live socket lease; a caller cannot
  choose another session ID. See [coordination](docs/COORDINATION.md). Agents can operate only their own created tab or an exact guarded tab offered
  through the trusted extension popup. Unrelated and moved human tabs are outside
  the tool interface. One live lease and the extension control epoch fence writers.
  [Browser collaboration](docs/BROWSER-COLLABORATION.md) documents share authority.
- Fixed methods, bounded payloads and viewport coordinates; no agent-facing arbitrary
  JavaScript, arbitrary DOM reads, CDP passthrough, local-file selection, clipboard or OS-shortcut API. Updated source accepts narrowly scoped role summaries and text transfers described in the runtime guide.
- Moved tabs are detached, uncertain ownership fails closed, timeouts poison the lane,
  and disconnected queued mutations are cancelled. No best-effort focus restoration.

Before establishing the bridge, setup requires an affirmative screenshot/input
processing disclosure. The accepted disclosure version is stored locally. The public
[privacy policy](https://orkunkinay.github.io/AgentLane/privacy/) describes screenshot
handling through the configured MCP client/provider and local settings/retention.

Browsing policy is stored locally as an explicit `selected` or `any` mode. Only a
fresh installation without saved configuration receives a selected Google default.
Older empty or invalid configurations remain selected with no permitted addresses
until corrected. The extension rejects non-HTTP(S) URLs and embedded credentials in
both modes. In source 0.2.0, tab-scoped declarative rules and Fetch interception
also check main/subframe document origins, including redirects/forms/links. Site
subresource traffic remains unfiltered; this is not a network/DLP sandbox. Store
0.1.1 only restricts direct tool navigation. Changing modes requires no active
sessions. See [browser boundaries](docs/BROWSER-BOUNDARIES.md) for permissions and
modal restrictions. Worker recovery requires a browser-session witness and explicit
human handback; Chrome restart clears that witness and fails closed. See
[session continuity](docs/SESSION-CONTINUITY.md).

The backend installs a fixed isolated-world presentation script only in owned tabs
and their child frames. It styles ordinary select dropdowns with Chrome's in-page
picker, retaining the original controls and events. This internal script exposes no
page content, selectors or evaluation API to the agent. It blocks picker activation
when conflicting styles would use native UI; unsupported browsers fail before task
navigation. In-page listboxes and human tabs are left unchanged. Closed shadow-root
pickers and other native controls remain unverified escape paths.

An authentication handoff can opt into return when a cooperating relying party
serves its declared completion document. The browser matches a new guarded
main-frame request, response and committed page and requires the lane to be
unfocused. Only the application can attest its authenticated transaction.
AgentLane handles a boolean completion marker and never reads the response body
or saved credentials. Deliberate takeover and worker recovery retain explicit
handback. [Completion contract](docs/AUTONOMY.md#automatic-return-after-sign-in)

## Local recovery metadata (0.2.0 source)

The 0.2.0 extension enables journaling only after the updated disclosure is accepted.
An older extension remains compatible but operates without journal retention; its
response metadata reports `coordination.journal: false`. The native host uses Node.js 22.13+ built-in SQLite for a kernel-held singleton lock
and a synchronous, bounded operation journal. A dead process releases its lock;
startup does not infer ownership from PID liveness. Journal records contain opaque
IDs, operation names, timestamps and outcomes, never arguments, URLs, screenshots
or typed text. On restart an interrupted dispatch is marked OUTCOME_UNKNOWN; it is
not replayed. COMPLETED means browser acknowledgement, not confirmed website effect.
Duplicate IDs are suppressed within the retained journal window (4,096 records),
not an exactly-once website guarantee. Owner-only files remain within the same-UID
trust boundary. Corruption fails closed; preserve the file for explicit review.

## Authority retained and risks

| Threat | Mitigation | Residual risk |
|---|---|---|
| Cookie export | No extraction commands; storage stays in Chrome | Debugger permission is broad; compromised extension could extract data |
| Page prompt injection | Narrow protocol and agent instructions | Screenshots can still induce authorized-looking harmful clicks |
| Human tab manipulation | Host identity + owned tab map + window check | Shared application/server state and named windows are not isolated |
| Focus theft | Separate window, no activation APIs, Tab blocked, focus guard | Browser/native prompts, popups, races and untested Chrome behavior remain |
| Local unauthorized process | 0700 directory, 0600 socket, manifest allowlist | Any process with the same UID is within the trust boundary |
| Stale screenshot click | Single-use token, navigation invalidation | Dynamic layout and check/dispatch races remain |
| Renderer/extension failure | Timeouts, detach, poison and explicit reset | Orphaned tabs/windows, stale socket after crash |
| Cross-origin exposure | Selected websites checks direct opening/navigation by exact origin; explicit Any website permits HTTP(S) | Redirects, links, iframes, resources and popups are not filtered |
| Download/upload | Source intercepts native file choosers and forbids native downloads on guarded documents. Text and binary uploads require a frame and an exact recipient origin. Downloads require a visible same-origin download link. | Websites can immediately consume supplied bytes. The client can retain returned download contents. Other browser UI and older releases have different boundaries. |
| Permission/auth flow | Stop and hand to human | Browser UI may already have activated before the stop |

Screenshots and typed text travel through the local MCP client and may be submitted
to its model provider. They can contain private account data. Local-only transport
does not imply local-only model processing. Core code does not write screenshots,
page text or input text to logs; experiment artifacts do contain fixture screenshots
and local observer metadata. `artifacts/` is ignored by Git. Do not attach real account
screenshots or browser profiles to bug reports.

Sharing authentication also shares *authority*: an agent can perform account actions
through visible page UI. Confirm consequential actions under your agent's normal
policy. The toolset cannot enforce whether a particular visible button is harmless.
It cannot prevent logout, server-side mutations or storage writes from affecting the
human's session. Existing tab-local sessionStorage, authentication-bound popups,
passkeys and fresh consent may need a human or may be unsupported.

Do not use AgentLane for arbitrary hostile sites or security-critical workflows until its
remaining browser-UI escape paths are addressed. No credential harvesting is needed
to validate the design: use the included synthetic HttpOnly session first.

## Uninstall

Disable/remove the extension, remove its `agentlane` MCP entry and the manifest
`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/org.agentlane.browser.json`.
Close only windows you recognize as AgentLane lanes. After its native host has exited,
remove `~/.agentlane/native-host` and any stale `~/.agentlane/browser.sock`. Do not delete Chrome
profile files. To report a bug, provide versions, a synthetic reproduction and redacted
logs. This repository has no designated hosted security-reporting service yet.

For a renamed installation, see [migration and legacy cleanup](docs/MIGRATION.md).
An active legacy socket/host must be preserved until its sessions finish; do not
remove a Chrome profile or broaden extension allowlists during migration.

## Browser policy grants and remaining escape paths

Unreleased source adds declarativeNetRequest and HTTP(S) host permissions to append
Chrome-enforced sandbox/Permissions Policy headers and restrict owned-tab document
requests. The extension's installation grant is broad; rules are tab-scoped and never
installed on unrelated human tabs. Browser rules outlive worker termination but are
cleared on browser restart. Restrictive headers already committed into a document
remain until navigation/reload, even after release. Orphans can retain guarded behavior
until reviewed and reloaded by the human. Disabling the extension does not undo a
document's already-committed CSP.

No universal prevention claim covers notifications, browser security interstitials,
color/date pickers, closed-shadow controls, extension bugs, OS authentication sheets
or the non-atomic check/dispatch interval. Permissions Policy is a finite feature
list, not a guarantee that all future browser prompts are denied. Same-origin script
execution/forms and account authority remain enabled. Do not infer network isolation
or credential redaction from document-origin controls. The finite acceptance observer
records counts only and is development instrumentation, never continuous monitoring.

## Optional background runtime

The workspace, Docker and native observation adapters grant different access.
The launching configuration selects each adapter and its resources. Treat the
private workspace database, unsaved text, diagnostics, rendered previews and
container output as data available to the configured MCP client. Granting the
same workspace to multiple clients grants shared read, edit and job control.
The local Docker Engine and trusted pinned image are privileged dependencies. A separate single-use native capture grant can disclose the selected window to the configured MCP client. Its grant lifetime, TCC requirements and window-versus-document identity boundary are documented in the runtime guide.
The per-process admission policy and emergency pause have a dispatch boundary.
Effects already in flight can complete. Scope, resource ceilings, retention and
cleanup are detailed in the [runtime security and setup guide](docs/BACKGROUND-RUNTIME.md).

The browser and terminal workers bind their queues to the operator-selected
environment. A kernel-held SQLite lock fences concurrent workers. Job
instructions can contain private text, URLs or shell commands. Files in each
queue directory, including SQLite journals and previously deleted pages, are
sensitive. An ambiguous external effect requires operator reconciliation.
The dashboard reads the private directories the operator selects. A process
with the same OS account and filesystem privileges is inside this trust
boundary. Use separate grants when clients should not share staged data or
queue controls. Chrome companions have independent broker ownership and share
the web account authority of the selected Chrome profile.


## Managed process queues

Managed execution is an explicit local operator grant to run trusted commands.
Jobs can act with the configured user's filesystem, environment, application and
account permissions. Protect the queue, profile, task manifests and outputs. The
queue retains prompts, arguments and bounded output during its documented
lifetime. Environment allowlists reduce incidental exposure. Arguments can be
visible to local process inspection. Avoid storing credentials in submitted
instructions or output.

Linux limits constrain processes in the verified workload cgroup. External
services and processes delegated to another manager retain their own authority.
macOS admission is advisory. A cancelled or interrupted command may already
have produced an external effect. The runtime preserves uncertainty and never
automatically replays a launched attempt without a verified result.
