# Browser execution architecture

The ownership unit is an interaction surface, not a macOS keyboard or a copy of a
user's credentials. A lane is a dedicated normal Chrome window in the existing
profile. Each adapter gets one host-assigned logical session and can own one exact tab. In 0.2.0,
the interactive MCP process preserves the session across transport loss. Opt-in
capability files preserve it across adapter/native-host restarts
while the extension retains its original capability. See [coordination](COORDINATION.md).

```mermaid
flowchart LR
  H[Human OS input] --> W[Human Chrome window]
  A[Visual agent] --> M[MCP stdio server]
  M --> U[Owner-only Unix socket]
  U --> N[Chrome native messaging host]
  N --> E[Extension worker / capability gate]
  E --> T[Owned agent tab / compositor]
  W --> S[Chrome profile storage]
  T --> S
```

## Execution paths

This is unreleased 0.2.0 source. The historical store 0.1.1 archive has a smaller
visual contract. Installed extensions and running hosts retain their own code
until upgraded. [Migration](MIGRATION.md) describes component matching.

The personal visual path has eight public MCP names in `src/mcp.js`. Each name
has a bounded schema; source options include handoff/recovery, structural
observation and explicit file transfers. These names are not the native broker's
operation set. The broker routes host-assigned identities and enforces admission,
queue limits and private journal semantics. Raw CDP, executable page code,
credential extraction and unrelated-tab selection are absent from the public API.

The [SDK](platform/SDK.md) in `src/platform` adds a trusted application path to the
same personal Chrome boundary. A private one-use grant binds the browser
environment, exact destinations, observation roles, named actions and budgets.
`chrome.js` mediates a scoped ephemeral connection. `policy.js` and `grants.js`
validate authority at broker dispatch. `session.js` composes deterministic work,
observation proposals, model planning, extraction and objective execution.
`inference.js` restricts each adapter's role/image inputs and usage budget.
No label reads, model authority or scrolling are enabled by default. Separate
optional SDK disclosure version 4 accompanies visual disclosure version 4.

For a [receipt rule](platform/REVIEW-RECEIPTS.md#application-verification),
the SDK checks the operator's ledger. The broker also reserves the operation
fingerprint in the dispatch transaction. Requests with different keys can
proceed independently. The extension receives neither the key nor its
fingerprint. Only the application can enforce idempotency across profiles.

`isolated.js` implements the compatible isolated execution path in fresh sandboxed
Chromium without the personal profile. `pool.js`, `fleet.js` and `worker.js`
provide bounded allocation, durable claims and collection. The public worker uses
exact public HTTPS origins and GET/HEAD requests through a constrained proxy.
OS/container networking must prevent direct egress around that proxy. Separate
private-network configurations require explicit operator setup and evidence.
This is a separate isolation boundary, with no inherited personal credentials.
See [deployment](platform/DEPLOYMENT.md), [fleet](platform/FLEET.md),
[pool](platform/POOL.md) and [egress](platform/EGRESS.md).

[Delegated ports](platform/PORT.md) expose fixed supervisor aliases over inherited
child pipes. `port.js` accepts increasing request numbers and fixed operations;
it does not grant arbitrary SDK access or create an OS sandbox. The supervisor
must confine the child away from profiles, sockets, grants and provider secrets.
A process sharing the operator's OS identity remains inside the local trust boundary.

## Lifecycle

1. Human installs the recommended Chrome Web Store extension or an optional manual
   copy, registers that copy’s exact origin with the native host (the store origin is
   `chrome-extension://mpiigaljakpfmmihkahppdaaccmpgmmk/`) and
   chooses Selected websites (default) or explicit Any website through the popup.
   Source 0.2.0 checks document destinations against exact origins through browser-held
   tab-scoped rules and Fetch; subresource traffic remains shared. Setup creates a separate unfocused
   window containing an anchor. No automatic Chrome restart or launch-flag change.
2. A native port starts `src/native-host.js`. It creates a 0700 directory and 0600
   Unix socket, then sends a readiness handshake. Setup reports a connection only
   after that handshake; failed connection attempts can reuse the same lane window.
   It refuses a live socket and only reclaims a proven stale socket under a kernel-held lock, preserving another profile's connection. Chrome's host manifest allows only the installed extension ID.
3. Each socket gets a host-assigned random session ID. Persistent sessions prove a
   private capability bound to a browser environment; one live socket lease is allowed.
   The eight MCP tools reject unknown fields, including `sessionId` and
   `tabId`. Callers cannot assign ownership. To adopt an extension-prepared
   tab, use the explicit offer and its exact origin. Other tabs are outside
   the MCP interface.
4. `open` requests an inactive blank tab in the lane. Before assigning
   ownership, it checks the creation reply and a fresh lookup. A selection,
   detach, replacement, conflicting owner, visible document change or failed
   lookup can veto the claim. These events cannot grant ownership. The
   worker leaves an unconfirmed tab untouched. On an accepted tab it attaches
   the debugger, enables Page, file-chooser interception, a fixed DPR=1
   viewport and focus emulation. It
   navigates and captures the inactive tab without selecting it by default.
   After direct capture errors an explicit `allowLaneSelection` opt-in permits
   guarded staging from the single verified live extension start page to the owned tab and back inside the unfocused lane. Input frames are captured after the target is inactive again.
5. Bounded per-owner FIFOs order operations. Independent renderer input/navigation
   can overlap. Direct screenshot readback and tab creation/closure share a mutex.
   Creation holds it through guard installation and dispatch of the initial
   background navigation. The site response waits on that owner's queue.
   Failed navigation cleanup reacquires the mutex and verifies the original
   owner, generation and tab before touching the target.
   Creation and removal each use the command deadline (10 s by default).
   An unconfirmed creation still consumes one of the 64 slots until Chrome
   replies or the window closes. A late creation reply only frees capacity.
   The extension will never navigate or close that unclaimed tab.
   For removal, the worker keeps the existing ownership evidence.
   A missing reply leaves the exact tab held for human release if it still
   exists. The worker ignores a late reply. Normal removal events still
   retire the tab. Only Chrome's explicit pre-execution tab-strip refusal
   allows another attempt. The deadline bounds that individual call,
   excluding the time spent in the queue, checking ownership or saving.
   Setup displays the guarded tab at dispatch. Taking control during this
   first navigation leaves a release-only tab with an uncertain outcome.
   The site may still respond. The interrupted opening cannot authorize
   handback, even after a worker restart. Later ordinary navigations can
   return to the established owner after explicit handback.
   Up to two owners can settle acquired images concurrently. Explicit staging
   keeps the mutex across its entire capture operation. Selected targets are refused for ordinary commands. Explicit Chrome tab-drag edit refusals wait boundedly.
   Every debugger dispatch rechecks ownership, cancellation, control/focus generations
   and window state. No windows are created during task execution.
6. If Chrome still reports a pending document after acknowledging a direct
   navigation, the next plain capture can wait for three short intervals of
   30, 60 and 120 ms within the first two seconds. It releases its capture
   slot between checks and rechecks ownership, focus and permissions. This
   preflight never issues a navigation or input. An unresolved document
   cannot produce a frame. Capture then tracks navigation revisions and waits
   150 ms for late navigation events. It allows at most eight attempts
   when navigation spans acquisition. Continuing navigation returns an
   observation error instead of granting a token. The returned
   metadata includes revision and capture attempt count, without page URLs or content.
   Screenshots return actual Page.captureScreenshot PNGs plus a single-use random
   frame token. Input requires that token; navigation events invalidate it. There
   is no atomic screenshot/input lock on dynamic websites; tokens detect reuse and
   observed navigation, not every possible visual change. Screenshot metadata also
   identifies the last acknowledged agent pointer movement and whether a paired
   mouse or key release was interrupted. An ambiguous release fences subsequent
   input and navigation until the owner retires the target. The persistent
   session witness records the pending release before submitting the down event.
7. Close removes only a validated owned tab. A one-use socket disconnect
   cancels work and requests cleanup. Persistent and transient owners
   suspend on disconnect. If no tab has been assigned yet, cancellation
   stays in effect until the pending work settles, with no new queue
   slot required. This covers creation and adoption of an offered tab.
   If Chrome has already created a blank tab, normal ownership and human
   control checks apply before cleanup. Human-controlled tabs survive
   disconnect. An already-delivered action cannot be rolled back.
   Explicit human handback requires a fresh screenshot.

## Public API mapping

| Agent operation | Browser primitive |
|---|---|
| screenshot | Page.captureScreenshot, fromSurface=true |
| coordinate click | Input.dispatchMouseEvent move/press/release |
| text | Input.insertText; no clipboard mutation |
| scroll | Input.dispatchMouseEvent mouseWheel |
| allowed key | Input.dispatchKeyEvent down/up |
| navigation | Page.navigate |
| owned surface creation | chrome.tabs.create in the prepared window |

`Tab` is deliberately absent: when renderer focus traversal reaches browser chrome,
our headed fixture observed window focus transfer. Enter, Escape, Backspace and arrows
are exposed; they are not proven safe under every page behavior. Browser shortcuts,
arbitrary Runtime/Network/Storage/Target commands and human-tab IDs are absent.
The extension itself necessarily holds broad debugger authority: it is trusted code,
not a Chrome-enforced least-privilege sandbox.

## Failures and recovery

A focused or minimized lane is refused. Window lookup failure blocks the
operation and preserves the other sessions. A positive tab move observed by
lookup or by a detach event revokes ownership and requests removal of that
tab's debugger and browser rules. Moving it back cannot restore ownership.
When Chrome reports a [replacement](https://developer.chrome.com/docs/extensions/reference/api/tabs#event-onReplaced),
the worker retires the removed ID and grants nothing to the added one.
After reading the browser rule list and again before attaching, it
checks the live window membership of the original owner. Listing rules,
attaching or detaching the debugger and requesting that the tab stay
loaded each have a ten-second reply deadline. A timeout cannot cancel
a request Chrome already received. A late attachment to a retired tab
triggers cleanup unless a detach was already confirmed or a replacement
owner holds that tab. While attachment is pending, a snapshot showing
no debugger cannot establish that release is final. An unconfirmed
reattachment leaves the previously live page available for human release.
On a rejected cleanup it retries once while no other owner holds the tab.
Removal re-reads session rules before submitting a new list of IDs.
Each [atomic browser rule update](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#method-updateSessionRules)
has a ten-second reply deadline by default. On timeout, a fresh listing
must prove the exact IDs, scope and content of an installation, or the
absence of the removed IDs and tab rules. Otherwise the worker blocks
further changes to that tab until it has proof or a definitive browser
reply. Other tabs can use fresh IDs. [Session checkpoints](SESSION-CONTINUITY.md)
reserve earlier IDs through worker restarts. A deadline cannot cancel a
Chrome request or guarantee completion of the entire queue.
This best-effort cleanup cannot guarantee that Chrome releases every
restriction. Explicit human release retains a separate retry handle.
Even failed-open cleanup checks the original owner again before closing a tab.
After checkpointing a resume, the worker rechecks the tab and control epoch
before reporting recovery. A user-cancelled debugger requires session
recreation. A target_closed detach can reattach only after validating that the
exact owned tab still exists in its lane. Chrome-prohibited extension URLs
are never bypassed.
Each CDP command has a 10-second deadline. Timeout fences its owner and detaches only
a still-current capability; independent sessions remain usable. The affected owner
requires explicit cleanup/recreation. The queue is not simply released to
continue mutating after an uncertain in-flight command. Only a transient inactive-page capture is retried, for up to eight read-only
   attempts. Clicks, typing and navigation are never automatically repeated.
   The bridge deadline is 30 s after admission. Captures and bounded document downloads can first wait
   up to 12 s in the [broker memory queue](BACKGROUND-RUNTIME.md#screenshot-memory).
   The updated worker records a single-use marker against the owner and its
   control epoch before admission. A takeover and handback invalidate it even
   if no pixels have been requested yet. Older workers lack this extra fence.

A scoped SDK connection can wait up to 1.75 seconds for the rate budget
on its first open. This happens before journaling or sending a command.
The broker checks the live grant, pause generation, socket, request
capacity and both rate allowances on admission. It spends the operation
budget and any required permit once at submission. If the wait expires
before dispatch, a new explicit request can still open the first tab
under a valid grant with a fresh permit. A browser reply cannot restart
admission. Existing tab navigation and input are never replayed.

Native messages are bounded at 1 MiB outbound and 16 MiB inbound. Normal
socket requests have a 128 KiB limit including the UTF-8 JSON envelope and
newline. Provisional overflow connections have a 4096-byte handshake limit.
The client serializes before claiming a tab or starting an operation timer.
A request that cannot fit returns `INVALID_REQUEST` without dispatch.

The local `startingPolicy` stores `{ mode: 'selected' | 'any', websites: [...] }`.
A truly absent configuration prefills selected Google. Legacy `websites`/`origins`
lists remain selected; empty or malformed data yields an empty selected policy
requiring correction. Any website is enabled only by an explicit `any` mode, never
by an empty list or wildcard. Both `open` and `navigate` use the same HTTP(S),
credential and policy validation. Only the setup page can save policy, and active
sessions prevent changes. Settings are saved even if the bridge connection fails.

Worker restart reconciles only a trusted browser-session witness against the exact
live DevTools target, window, settings/environment and retained browser rules. Human
handback is mandatory. Chrome restart clears session memory; no disk tab-ID adoption.
See [continuity](SESSION-CONTINUITY.md) and [browser boundaries](BROWSER-BOUNDARIES.md).
A crash can leave a socket. A kernel-held SQLite lock serializes current-host
startup/reclamation and releases on process death; a live legacy socket is preserved.
Corrupt/unknown journal schemas fail closed. There is no silent profile fallback or automatic focus repair.

After a native-port disconnect, the worker retries the bridge up to three times for
the same prepared window and accepted disclosure. The MCP client checks its actual
socket, and `lane_open` briefly retries connection setup before dispatching browser
work. A broken in-flight call
returns an unknown-outcome error and is never replayed. The updated interactive
adapter keeps a process-local key for bridge reconnects. A file-backed logical
session can also survive an adapter restart. Use `lane_open` with action
`resume` to reconcile a surviving capability without
navigating the supplied URL. Missing worker/Chrome capability state fails explicitly.
On native-port loss persistent owners are suspended; default owners are cancelled.
Interrupted journalled mutations are not replayed.

Removing the prepared window immediately revokes its session map and frame tokens.
Recreating it through the setup panel establishes a new generation. Queued work,
in-flight command continuations, asynchronous window checks and late timeouts from
the previous generation cannot act on or poison the replacement. Starting policy
persists. No window enumeration/adoption or automatic focus repair is added to MCP;
only the human's extension setup creates the replacement window. Merely opening
`anchor.html` does not create a browser bridge.

## Select picker presentation

A native HTML select menu can change macOS window ordering while Chrome still
reports the lane window as unfocused. The focus guard alone cannot detect that
transition. Owned targets now install a fixed isolated-world script before document
scripts, opting ordinary single-select controls into
[Chrome's in-page select picker](https://developer.chrome.com/blog/a-customizable-select).
Original nodes, options, values and trusted input/change events remain intact.
Only control presentation changes; page values are never read back through this helper.

The bootstrap handles dynamically inserted selects, navigations and open shadow
roots. It leaves multiple/size>1 listboxes alone. Cross-process child iframes use
[Chrome debugger flat sessions](https://developer.chrome.com/docs/extensions/reference/api/debugger#attach-to-related-targets):
only iframe children of an owned tab are attached, recursively prepared, then resumed.
These session identifiers remain internal. Human tabs and new popup tabs are never
adopted. Pending frame setup must complete before further lane input.

Browsers lacking base-select support fail before task navigation. A capture-phase
guard blocks native select activation if computed picker styles conflict and reports
a fixed failure through an isolated-world binding. No focus restoration is attempted.
Other native controls and closed shadow-root pickers are outside the verified fix.

## Browser-enforced guard and remaining boundaries

Before first navigation, tab-scoped declarative session rules append CSP sandbox and
Permissions Policy headers and deny unapproved document destinations. Fetch checks
requests/responses, cancels HTTP auth and rejects attachments/unsupported document
types. Native file choosers are intercepted. Common JS modals, print, beforeunload,
popups and downloads are suppressed; confirm/prompt behavior changes explicitly.
Only scripts/forms/same-origin authority are allowed by the added sandbox. Original
site policies remain. Service workers are bypassed in owned targets. Fetch-only CSP
injection failed to enforce browser-side sandbox flags and is not the security basis.

Rules persist across worker loss; session restoration validates their presence.
The original authentication/account effects remain shared. Notifications, security
interstitials, other native pickers, OS sheets and the browser's non-atomic
check/dispatch interval remain unsupported universal-isolation boundaries. See the
support/refusal matrix in BROWSER-BOUNDARIES.md. No focus restoration is attempted.

The setup popup updates from lifecycle events without a polling interval. Only its
trusted extension-origin sender can change access or pause/resume/release an owner.
Human takeover fences work before reporting readiness. The popup displays owned
session titles, never enumerating human tabs. Starting policy changes still require
no active sessions. See [coordination](COORDINATION.md) for exact guarantees and limits.

## Optional application runtime

The [background runtime](BACKGROUND-RUNTIME.md) starts an explicit set of
packaged adapters behind a common MCP entry point. It reuses the browser broker
for Chrome ownership and introduces separate grants for a staged workspace,
an isolated command environment, a private X11 display and native window metadata.
Staged durable edits checkpoint in the same SQLite transaction as their effect.
The optional control registry records connection health and bounded action metadata.

[Browser session collaboration](BROWSER-COLLABORATION.md) describes workspace and surface identity, explicit share offers, contextual human control, and the MCP protocol.


## Offscreen staged editor

The optional macOS staged editor renders workspace text through a bounded native
helper using CoreText layout and hit testing, CoreGraphics bitmap drawing and
ImageIO PNG encoding. Literal UTF-16 insertion uses Foundation string replacement.
It constructs no application, window, text view or text input context and does not
capture an existing application. The AppKit-named JavaScript adapter remains for
compatibility.

The helper computes a candidate result. The JavaScript workspace boundary still
authorizes observation and commits edits using the document version, ownership
generation, attention state and cancellation checks. Input consumes its single-use
frame before computation. A helper timeout or invalid response produces no automatic
retry. CoreText geometry differs from the historical TextKit renderer, so an upgrade
requires a fresh observation. [Runtime setup](BACKGROUND-RUNTIME.md#native-staged-text-editor)
and the [measured investigation](platform/APPKIT.md) describe build steps and limits.

## Verification, recovery and emergency stop

A dispatch receipt establishes that an operation ran. Application postconditions
and independent receipts establish the narrower task outcome. Semantic references
bind document identity and action semantics; internal screenshot checks detect
many visual changes. A browser still has a final check/dispatch race. An arbitrary
page handler or shared authenticated server can have effects beyond its visible label.
The executor cannot make a transaction out of those effects.

Objective checkpoints persist keyed scope, attempt, action and budget metadata
without raw page text or goals. Unknown effects block automatic replay. Retirement
can remove details while retaining replay tombstones. Fleet state retains collection
jobs and results under explicit operator cleanup. These stores have different
retention properties. [Checkpoints](platform/CHECKPOINTS.md),
[operations](platform/OPERATIONS.md) and the [threat model](platform/THREATS.md)
describe the enforcement and residual risks.

The trusted popup's **Stop browser access** withdraws stored consent and disconnects
AgentLane agents for that profile. Existing targets become release-only. The person
reviews incomplete effects and releases held tabs before a new consent decision.
Commands already entering Chrome may finish. Automatic handback and ordinary
recovery cannot override the stop. Separately hosted workers use their own controls.

Use the [implementation inventory](platform/inventory.json) and
[capability catalog](platform/capabilities.json) from the reviewed checkout. Fixture
success does not certify every website, browser version, desktop Space transition,
provider, tenant deployment or physical non-interruption. Model output, page content
and cached choices remain untrusted data. No release or hosted CI status follows
from local test results.

## Witnessed background selection

`extension/selection.js` binds the current owner, tab, control epoch, navigation,
window generation, focus epoch and selection slot. It validates one existing live
extension start document through Chrome runtime contexts and current tab state.
It does not infer authority from a title, cached ID or caller URL. Moved, changed,
missing or multiple start documents fail closed.

Input and navigation require an unselected target in an unfocused nonminimized window.
`BACKGROUND_TAB_REQUIRED` requests a human selection of the **AgentLane workspace**
start tab followed by return to the usual window and fresh observation. Automatic
recovery must not switch tabs. Explicit operator handback/offer or previously
witnessed automatic sign-in return can switch only from the selected held target
to that verified start document without window activation. Explicit
`allowLaneSelection` fallback can temporarily switch from the start page to the
owned target and back under the staging slot. A final input frame must be captured
with the target inactive. Browser races and native UI remain qualification limits.
