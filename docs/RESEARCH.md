# Research and architecture decision

Naming note: this project was called Still during the initial research. Current
implementation references use AgentLane; the dated evidence log retains original
names and commands. The third-party Agent Lanes project is a separate project.

Status: experimental; no claim to have invented browser lanes. Sources accessed
2026-11-16. Findings from third parties are distinguished from local experiments.

## Inspection of available Codex interfaces

`cua_repl` exposes native app control and browser providers. Browser-native input
wrappers can throw on DOM-only providers. There is no exposed registration or
replacement API for that native backend. The browser host is unavailable in this
session. Chrome DevTools MCP is separately configured and currently fails due to
its cached profile being in use. A stdio MCP server is the supported integration
path ([Codex MCP](https://developers.openai.com/codex/mcp)). This changes the agent's
tool selection, not its reasoning model or native Computer Use internals.

## Verified reports

- [33662](https://github.com/openai/codex/issues/33662): Windows in-app browser
  window opening brings it forward. Different OS and provider from native macOS.
- [43817](https://github.com/openai/codex/issues/43817): native and extension
  failures in dynamic applications; reliability, not proof of an input invariant.
- [34942](https://github.com/openai/codex/issues/34942): simultaneous macOS login
  sessions confuse extension/native host discovery. Fast User Switching alone does
  not establish independently working agent sessions.
- [43724](https://github.com/openai/codex/issues/43724): background beforeunload
  confirmation reportedly activates a tab. Explicit focus calls are not the only risk.
- [53980](https://github.com/openai/codex/issues/53980): cross-Space blank rendering
  and new-tab Space switches. Rendering isolation must be tested separately.

## Underlying constraints

macOS WindowServer routes physical input in a graphical login session. Quartz
[CGEvent](https://developer.apple.com/documentation/coregraphics/cgevent) injection
and Accessibility actions do not create a second seat. Per-process posting still
shares application/window state, and does not create per-tab keyboard focus.
Spaces and extra monitors change placement, not input ownership. Another login
session/VM can provide a seat but does not inherently share Chrome storage or
working agent-host discovery. Virtual displays can improve rendering but a
private CGVirtualDisplay implementation is outside our supported API target.

Chrome separates browser UI/storage, renderer processes and compositor surfaces
([process architecture](https://www.chromium.org/developers/design-documents/multi-process-architecture/),
[RenderingNG](https://developer.chrome.com/docs/chromium/renderingng-architecture)).
Renderer input can be routed over [CDP Input](https://chromedevtools.github.io/devtools-protocol/tot/Input/)
and pixels captured through [Page](https://chromedevtools.github.io/devtools-protocol/tot/Page/).
This avoids OS pointer movement. It does NOT isolate profile storage, server-side
account state, browser permission UI, native menus or every activation path.
Targets, renderers, profiles and browser contexts are different boundaries.

The public [debugger extension API](https://developer.chrome.com/docs/extensions/reference/api/debugger)
exposes Input, Page and Emulation on an attached tab. It needs a conspicuous
permission; opening DevTools can detach it. A native messaging port keeps a worker
alive in supported Chrome versions. [Native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
provides an extension-origin allowlist and local length-prefixed JSON transport.
No TCP debugging listener is required.

Since Chrome 136, remote-debugging switches do not apply to the default profile
([Chrome security change](https://developer.chrome.com/blog/remote-debugging-port)).
Copying a live profile is neither a reliable snapshot nor a universal authentication
handoff: encrypted state, locking, sessionStorage, device binding and server session
revocation differ. We reject credential extraction, cookie export and concurrent
processes writing one profile.

## Competing architectures

Scores: H = strong, M = conditional, L = weak. These are design assessments, not tests.

| Architecture | Existing auth | Pixels | Input isolation | Complex sites/navigation | Consent/native UI | Security | Difficulty/performance | Portable/maintainable | Codex |
|---|---|---|---|---|---|---|---|---|---|
| AX/Quartz background process events | H | M, occlusion | L, one app focus | M/L | L | broad desktop access | medium/fast | macOS-specific | native tools |
| Extension target input in human window | H | M, inactive rendering | M, tab selection conflict | M | L | scoped API possible | low/fast | Chromium/public APIs | MCP |
| Dedicated window + extension input | H | M/H, occlusion testing needed | H at renderer layer | H for page UI, popups difficult | L | least-command broker, shared account | medium/fast | Chromium/public APIs | MCP |
| Remote CDP + copied profile/headless | L/M | H | H | H, device-bound auth uncertain | M | duplicates bearer credentials | medium/fast | high | MCP |
| Separate VM/login desktop + remote visual agent | L/M | H | H | H once authenticated | H in isolated GUI | larger isolation boundary, auth bridge hard | high/heavy | medium | remote tool adapter |
| Chromium fork: shared network/storage + independent compositor seat | H in theory | H | H if browser UI also isolated | H in theory | requires reimplementation | major audit burden | very high/fast | low maintenance | adapter |
| Extension + private virtual display + lane scheduler | H | H reported | H reported | M/H | native dialog escape remains | private API/launch dependencies | high/fast | macOS-specific | MCP |

## Existing implementations and decision

[Agent Lanes](https://github.com/ZipLyne-Agency/agent-lanes), inspected at
`4b67532cc81555a72520eed646a140ce7f16c972`, implements a Playwright extension fork,
window pools, scheduling, native bridge, focus tripwire and private virtual display.
Its docs report minimized/inactive rendering failures, occlusion flags and popup
activation. Those observations guide experiments; they are not our measurements.
No upstream code is copied into AgentLane.

[Playwright 42973](https://github.com/microsoft/playwright/issues/42973) describes
explicit active-tab/window-focus calls and upstream work (linked PR 43864). Its
[release notes](https://github.com/microsoft/playwright-mcp/releases) describe newer
background behavior with Chrome version conditions. Do not freeze a claim that all
current Playwright releases necessarily steal focus.
[BrowserMCP](https://github.com/BrowserMCP/mcp) also documents background screenshot
and hidden-tab work. The general abstraction already has active development.

Decision: implement a narrow public-API **visual capability lane**. A human prepares
a separate ordinary Chrome window once. The agent gets opaque handles only for tabs
it creates there; commands map to fixed CDP methods. It cannot select human tabs,
request foreground activation, execute arbitrary JS, or read cookie APIs. Start
with one serialized lane, no invisible display and no Chrome relaunch. Prove the
path before adding scheduling or a Chromium fork. Rendering failures must be
reported, never repaired by focusing the human's desktop.

Remaining hard boundary: renderer isolation cannot guarantee browser-chrome or OS
modal isolation. Strict zero-interruption for arbitrary hostile websites likely
requires upstream Chrome support for non-activating targets and isolated modal
surfaces. The implementation must not advertise that invariant as solved.

## Additional measured constraints from normal Chrome

A headed Tab key probe transferred window focus when traversal escaped page content;
AgentLane blocks Tab. Normal-profile testing also found a transient page-surface loss
immediately after navigation, and a global tab-strip edit lock while the human was
using Chrome. Avoiding unconditional active-tab edits is an architectural improvement:
renderer input need not repeatedly mutate browser UI selection. The
[Chrome tabs documentation](https://developer.chrome.com/docs/extensions/reference/api/tabs)
explicitly demonstrates retrying the tab-drag edit refusal; Chromium's
[ExtensionTabUtil declaration](https://chromium.googlesource.com/chromium/src/+/05fb2fe4ba88de0961e355d8ebaf321c21eb4c6b/chrome/browser/extensions/extension_tab_util.h)
notes editability checks across browsers in a profile. These are shared browser
control-plane constraints, even though the page input streams are independent.
AgentLane now skips unnecessary edits and waits boundedly for the explicit pre-execution
refusal. It never retries uncertain clicks, text insertion or page navigation.

The exact native Codex implementation responsible for every focus report has not been
established here: the browser host is unavailable and native code has no exposed
replacement hook. Our local experiments establish concrete Chrome triggers and the
supported MCP alternative, not a reverse-engineered account of closed app internals.

## 2026-11-18 — Coordination source review

Inspected primary docs and pinned upstream code before extending the broker. The
[decision record](decisions/001-coordination.md) describes alternatives and baseline
races. No upstream implementation was copied. Playwright, DevTools MCP and Agent
Lanes carried Apache-2.0 licenses; Browser Use/its harness and Stagehand carried MIT
licenses in these revisions. Future adoption still requires a license/notice review.

- Playwright `8124fc39233c4c349b9dbebd4abc4103738eae81`: extension README and
  `background.ts` show shared ConnectionBroker/TabRegistry and background mode.
  Management-page activation is a human UI action, not evidence of tool focus theft.
- DevTools MCP `343e6b1e82a80221d1e17ed9d46b174da7563075`: advanced-usage documents
  concurrent page routing. Selection differs from exclusive ownership; isolated
  profiles change the authentication boundary.
- Agent Lanes `4b67532cc81555a72520eed646a140ce7f16c972`: inspected `docs/why.md`
  and `extension/UPSTREAM.md`. Private display/window pools increase platform surface
  and were not adopted without independently measured benefits.
- Browser Use changed substantially: `browser_use/browser/session.py` was absent at
  `ccbdb8095fbaf903c748880a600054a34c7b6191`. Its
  [current REPL session implementation](https://github.com/browser-use/browser-use/blob/ccbdb8095fbaf903c748880a600054a34c7b6191/browser_use/repl/session.py)
  authenticates its worker connection and supports keep-alive. The associated
  [browser-harness daemon](https://github.com/browser-use/browser-harness/blob/4cccf3b8daf992227a6c9019ffbce5f7a2844280/src/browser_harness/daemon.py)
  uses narrow session-state/dedicated-target locks and replacement routing. Target
  discovery/replacement alone cannot establish AgentLane resource authorization.
- Stagehand `8901460d69e2aef8eb639daa0b2dda3fe2e47a8f`: browser configuration docs
  distinguish disconnect, close and keep-alive, with different hosted-session
  lifetimes. Hosted persistence is not proof of local default-profile recovery.
- [Chromium debugger implementation](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/extensions/api/debugger/debugger_api.cc)
  was inspected for profile/URL attachment checks and attached/detached errors.
  Target and debugger-session identities have different lifetimes. An attachment
  conflict does not authorize detaching another controller.
- [MCP cancellation](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/patterns/cancellation.mdx)
  concerns request lifetime, not rollback. The installed SDK's cancellation signal
  now reaches local socket fencing.

SQLite kernel locks were chosen over stale PID files/heartbeat leases: they avoid
PID reuse and split-brain stale-lock deletion without polling. Schema updates are
transactional; the lock database is separate from the committed operation journal.
No separate database server, extra resident broker or npm dependency was needed.
Per-target input concurrency was adopted after real MCP/Chrome fixtures verified
exact distinct submissions and preserved human fixture state. Capture staging stays
serialized. Comparative tool performance remains unmeasured.

## 2026-11-18 — Browser-enforced guard and continuity experiments

The next pass reproduced the 80-test/MCP/navigation/recovery/concurrency baseline
at `3e679f3` before behavior changes. See BROWSER-BOUNDARIES.md,
SESSION-CONTINUITY.md and PHYSICAL-ACCEPTANCE.md for implemented contracts.

Hypothesis: append a browser-enforced CSP sandbox while preserving scripts,
forms and same-origin authentication, rather than monkey-patching page APIs.
Fetch continueResponse and fulfillRequest prototypes applied Permissions Policy
but did not apply browser-side sandbox flags in Chrome 159: three JS dialogs,
one popup and one download were observed. A server-provided CSP sandbox suppressed
all of them. Tab-scoped declarative response-header rules also suppressed them
without server changes. This difference was measured, not assumed from header names.
Chromium's NavigationRequest::ComputeSandboxFlagsToCommit uses parsed response CSP;
this suggests different browser-side parsing paths, but that causal explanation is
an inference, not a bisected Chromium bug fix.

Primary references:
- [CSP sandbox](https://www.w3.org/TR/CSP/#directive-sandbox) and
  [HTML sandbox flags](https://html.spec.whatwg.org/multipage/browsers.html#sandboxing).
- [Declarative rules and priorities](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest):
  session rules, tabIds, modifyHeaders and rule ordering. New source uses host access
  to modify HTTP(S) responses. Original site CSP is appended to, not replaced.
- [Fetch interception](https://chromedevtools.github.io/devtools-protocol/tot/Fetch/):
  request/response stages and authentication cancellation. No response body buffering
  or authentication-data export was necessary.
- [Permissions Policy](https://www.w3.org/TR/permissions-policy/): finite feature
  restrictions, not a complete list of browser/OS prompts.
- [Chromium navigation implementation](https://chromium.googlesource.com/chromium/src/+/main/content/browser/renderer_host/navigation_request.cc):
  browser/renderer sandbox enforcement differs from renderer-only policy changes.
- [Chrome storage](https://developer.chrome.com/docs/extensions/reference/api/storage):
  trusted session memory survives worker termination but clears on browser/extension
  lifecycle boundaries; unlike local disk IDs it is not a cross-boot capability.
- [Actual worker termination testing](https://developer.chrome.com/docs/extensions/how-to/test/test-serviceworker-termination-with-puppeteer)
  and [WebUI Stop testing](https://developer.chrome.com/blog/eyeos-journey-to-testing-mv3-service%20worker-suspension).
  A Playwright worker-object event was not a valid termination oracle here. The WebUI
  Stop action plus absence of a prior global marker proved real worker-global loss.

Alternatives rejected: main-world API shims can be bypassed by hostile pages;
profile-wide Browser.setPermission/download overrides affect human permissions;
a separate profile loses the required authenticated environment; OS focus restoration
allows the original interruption; raw persisted tab IDs and page markers cannot prove
ownership. A proxy would introduce TLS interception and credential exposure. None was
adopted. Browser-session target witnesses plus mandatory human handback improved worker
survival without pretending to solve cross-boot target identity.

Costs: additional Chrome host permissions, changed modal/download semantics, bypassed
site service workers, restricted document MIME types, and per-request interception
overhead. OAuth popups/SSO chains/device ceremonies may need human review/release.
Notifications, other native pickers, security interstitials and OS sheets remain
unsupported universal-isolation boundaries. Actual graceful Chrome restoration and
SIGKILL/relaunch verify failure without ownership adoption, not seamless recovery.
