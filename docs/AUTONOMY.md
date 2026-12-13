# Autonomy-first browser workflow

Give the agent a task in the Chrome profile you already use. Keep the AgentLane
window open and work in your usual window. AgentLane starts with the existing
site session. For an exception, the Chrome toolbar badge shows a count and the
popup puts **Action needed** first. Open the exact tab, perform the requested
step, return to your usual window and choose **Hand back to agent**. A running
agent waiting on that receipt observes the original tab and continues without a
chat reply. Browser settings live under **Browser settings** on subsequent
visits to the connected popup.

## Automatic return after sign-in

For a relying party you control, configure its exact, approved HTTPS completion
page as `returnOnSignIn` in an `authentication`, `security_challenge` or `sso`
handoff. Loopback HTTP is available for testing. Use a fixed page without a
query or fragment. The application must authenticate the intended transaction
and session before serving the completion document. Return HTTP 200 with
`AgentLane-Authentication: complete` and `Cache-Control: no-store` on that
document alone. A typical flow uses a 303 redirect from the completed sign-in
transaction to the GET completion page. Never use the header for a login,
public landing page, error page, or unauthorized account.

The existing popup opening action arms the check. The extension correlates the
exact GET with the guarded browser response, the top-level frame commit and the
settled tab. This runs on Chrome events even while the MCP client is idle.
App script, a familiar URL alone, iframe completion and same-document changes
cannot establish completion. Automatic return shares the existing ownership and
focus checks and invalidates the previous frame. If the lane is still focused,
the human still controls it. When they leave the lane, the agent receives a
normal returned receipt. Sign-in still needs a fresh observation before the
agent acts.

A missing marker, unsafe navigation, missing target, disconnect, access
change, or extension worker replacement can leave the tab awaiting explicit
handback. Deliberately taking control and ordinary handoffs keep their explicit
return. Chrome restart loses the browser witness and requires a fresh
authorized surface. A completion contract carries no credential values or
account identifiers into AgentLane.

## What changed

| Layer | Before | This change |
| --- | --- | --- |
| Chrome | The connection form preceded exact-tab requests. The existing badge counted requests. | Requests precede routine session controls. Connected settings collapse on reopen. The badge remains the standalone attention channel. |
| Interactive MCP | The caller had to arrange repeated status checks or rely on a follow-up turn. | `lane_open wait` observes the exact surface and intervention with bounded, backed-off status reads. Sleeping waits hold no browser operation slot. |
| Agent instructions | The skill told agents to stop at a login wall and elsewhere told them how to preserve exact tab state. | Check existing authorization and session state first. Preserve the tab and wait on its receipt when an exception remains. |
| Broker and queues | Browser ownership, operation outcomes, and durable job state were distinct. | The wait uses the current broker status path. The durable job runner and runtime registry retain their own admission and recovery contracts. |

The original path was a tab, screenshots and fresh-frame input through the
native bridge. Journaled ownership added recovery and exact-tab handoff added a
way to preserve tab-local state. The later runtime added separate scheduling
and authority for staged editing, terminals, native surfaces, browser
companions and durable jobs. That distinction matters when a user asks for a
whole-adapter hold. It also left the ordinary browser case carrying advice
about two controls when it needed only the Chrome control.

The toolbar badge needs no additional permission and is quiet while the user
works elsewhere. A user who wants it always visible in Chrome can pin the
extension. OS notifications would add a permission and a second surface.
The badge can go unnoticed while Chrome is hidden. [Chrome toolbar action](https://developer.chrome.com/docs/extensions/reference/api/action) · [Chrome notifications](https://developer.chrome.com/docs/extensions/reference/api/notifications)

## Intervention policy

1. Observe the task's expected site and check the current owned capability.
   Use an exact offered tab when the task refers to that tab. Recover a
   surviving capability before creating another one. Treat a lost reply to an
   external mutation as uncertain and inspect the site's state before any retry.
2. Use a shared site session or an authorized in-page flow when the account
   and recipient are clear. If the user already confirmed Chrome filled the
   intended account and authorized submission, a single guarded submit on
   the verified origin can use the existing browser UI. Verify the result.
3. Request the smallest unresolved step once. Use the reason for that step,
   keep the original tab, and keep independent work moving. Wait on the receipt
   while the host has an active turn. On `returned`, reconcile a disconnected
   owner if needed, take a fresh observation and verify the task state.
   `waiting` leaves the original request active. `ended` means it no longer
   matches the active surface and intervention. Recheck status to diagnose why.
4. Use explicit approval for consequential actions or missing authorization.
   Use human Chrome controls for native account selection, passkeys, MFA,
   CAPTCHA or protected popups. User takeover and revocation remain available
   in the popup. A new Chrome process loses the exact live target witness.

`lane_open wait` accepts the handoff response's `id` as `surfaceId` and its
`intervention.id` as `interventionId`. Calls default to 20 seconds with a
1–25 second polling budget. An in-flight status read uses the existing transport
deadline. Wait has one slot per MCP process. Other requests can run between reads.
A receipt certifies that browser control returned. Authentication still requires
application evidence. No Pigeon integration is required.

## Authentication limits and fallbacks

- An active shared cookie works across ordinary tabs in the fixture. Tab-local
  sessions require an explicit offer of the exact managed tab or sign-in there.
  Chrome-wide private tab discovery would grant access beyond that offer.
- A configured environment ID can detect the wrong environment. It identifies
  the Chrome installation, so the website must still establish account identity.
- The public extension API and DevTools Autofill domain expose no saved-password
  picker API to this extension. The CDP domain covers address and test-card
  operations. A masked field or `:autofill` cannot attest saved credential
  provenance, chosen account, or submit destination. For native account selection
  use Chrome's own picker. An authorized website-rendered account chooser can
  be used as ordinary page UI when the intended account is known.
  [Extension API reference](https://developer.chrome.com/docs/extensions/reference/api) · [CDP Autofill](https://chromedevtools.github.io/devtools-protocol/tot/Autofill/) · [Autofill pseudo-class](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/:autofill)
- Existing in-page SSO can proceed on approved origins with clear authority.
  For a site you maintain, its existing [sign-in status helper](../integrations/browser/sign-in.js)
  can verify a server-side transaction and resulting session. Guarded popups and
  authenticators may need same-profile sign-in from the usual Chrome window.
  Handback does not change browser guards. [Browser support matrix](BROWSER-BOUNDARIES.md)
- Passwords, cookies and tokens are neither read nor exported by the new wait
  or popup. Inputs and screenshots still follow the existing disclosure and MCP
  authority. The implementation adds no new credential or account-preference store.
- An exited agent needs a host wake mechanism. A new adapter can reconcile the
  same Chrome tab only with an existing persistent capability and live witness.
  The optional runtime registry still needs its own explicit return if it also
  holds the adapter. The redesign reduces coordination for an active direct MCP
  turn. It moves the bounded wait into MCP and leaves host scheduling unresolved.

## Human Friction Benchmark

Run `node experiments/human-friction.mjs`. Add `--capture` for screenshots of the ready and action-needed states in `artifacts/`. For a comparison, export revision
`53e7998` to a separate directory, make its existing npm dependencies available,
and run the current harness with
`AGENTLANE_BENCH_SOURCE=/path/to/baseline node experiments/human-friction.mjs --baseline`.
Each run creates a disposable Chrome profile and exercises the extension, Unix
broker and stdio MCP. The baseline driver checks status after the handback click.
It receives timing from the test harness, so it represents a polling or
coordinated client that knows when to check. The redesign parks a live call
before the click. Both verify one challenge submission and one task effect.

The test's clicks and timings belong to a Playwright operator surrogate.
It calls the known fixture tab directly to avoid a headless Chrome window
selection artifact. Its count excludes opening the toolbar popup, selecting
the task window and switching back. It does not measure real attention time,
unnecessary chat questions or physical desktop focus. The collaboration and
browser suites separately exercise exact-tab selection and concurrent renderers.

Three paired runs on macOS, Node 24.18.0 and headless Chrome 159.0.8154.6,
with order reversed for the middle pair, produced these results.

| Metric | Pulled revision | Redesign |
| --- | ---: | ---: |
| Existing-cookie task, interventions per run | 0 | 0 |
| Authorized site-prefill submit, interventions per run | 0 | 0 |
| Synthetic challenge, interventions and measured clicks per run | 1 / 2 | 1 / 2 |
| Median surrogate interaction time (individual trials) | 176 ms (285, 165, 176) | 130 ms (130, 126, 149) |
| Challenge-to-task completion | 3/3 | 3/3 |
| Live MCP wait returned the matching receipt | unavailable | 3/3 |
| Independent agent completed while the first tab was held | 3/3 | 3/3 |
| Unexpected duplicate challenge submits or task effects | 0 | 0 |
| External messaging adapters used | 0 | 0 |

The two paths required the same mechanical actions. The small timing sample
does not establish a human speedup. The measured gain is a completion signal
for a live agent without an externally scheduled status check. The revised
fixture also checked that an unanswered request remained pending, its badge
did not increase, and unrelated or retired receipts could not return control.

Other scenario coverage comes from `experiments/session-collaboration.mjs`
(cookie reuse, tab-local adoption, prefill failure, reconnect, stale frames,
unexpected origin and ownership fences), `experiments/setup.mjs` (setup,
browser restart, real opener and a disposable WebAuthn signature), and
`experiments/browser.mjs` (concurrent renderer work and navigation). These
fixtures do not establish third-party saved-account discovery, a full provider
matrix, physical focus isolation, or automatic task resumption after Chrome or
agent-host restart. Real provider accounts, native autofill selection,
wrong-profile sign-in and long-term unattended waiting remain outside this
comparison.

The runtime handoff restart experiment passed with
`--require-restart-guidance --require-durable-handoff --require-retry-fence --verify-handoff-stall`.
It preserved four held tabs and their drafts across runtime replacement and
checked publication failure and uncertain acknowledgement. The experiment's
bare invocation expects older behavior and fails its guidance assertion on
both the pulled revision and this revision.

## Product surface audit

| Surface | Disposition |
| --- | --- |
| Setup, browser policy and disclosure | Configure once. A saved site policy has security consequences and stays an operator decision. The connected popup collapses settings on open. |
| Routine notifications | No new prompts or OS notification permission. The existing badge clears when the live verified return completes. |
| Auth takeover | The verified same-tab path omits the second click and the alternate sign-in button. Generic sites keep a manual fallback. Deliberate takeover, release and observe-only remain explicit. |
| Agent input and recovery | Keep per-tab identity, fresh frames and ambiguous-outcome fencing. No human confirmation for observation, shared session reuse or recovery of a verified live capability. |
| Sessions and profiles | The host binds owner keys to environments and allocates lanes. A user must choose the profile grant where account authority differs. A login wall cannot justify switching profiles. |
| Runtime registry and VS Code | Use direct browser MCP for ordinary sign-in. Keep explicit registry decisions for staged publication and whole-adapter holds. Chrome and registry holds can still require separate returns for an intentional dual hold. |
| Durable jobs, CLI and diagnostics | Keep workers, status, installation and lease commands as operator tools. They do not enter the ordinary browser flow. Emergency pause and its generation fence remain applicable to mutating work. |

## Continuation across agent turns

The extension owns the browser dependency. Its existing status exposes the
exact surface and intervention. When an opted-in client disconnects, the
recovered browser capability still has to pass the existing identity and
handback checks. Persisting a task's intent, continuation and authorizations
belongs to its host. An MCP tool completing, or a Chrome state change, does
not itself schedule a host turn.

For a host that already owns an explicit task queue, the smallest future
adapter is a continuation record holding the host thread reference, browser
capability reference and intervention ID. Wake only the matching task after a
verified receipt. Use the host's own lease or idempotency check before scheduling,
then re-read the browser and verify current task state. The Codex App Server
exposes thread resume and turn start to a client that already controls the
thread. This does not grant a third-party MCP server permission to wake an
arbitrary existing turn. AgentLane ships no automatic host launcher or
cross-host task store in this change. Pigeon remains optional.
[Codex App Server](https://learn.chatgpt.com/docs/app-server)

## Follow-up measurements

The headed comparison used the earlier `d1242e3` source for manual handback and
the new source for verified return. Use `--manual-handback` and `--automatic`
with the current harness. Each run opened the exact tab through the popup,
completed the local application's challenge, and switched back to the usual
test window. The measured clicks include opening the tab from the popup and
completing the challenge. Opening the popup itself and switching windows are
common to both paths. Runs changed order for the middle pair.

| Metric, three runs per path | Manual | Verified return |
| --- | ---: | ---: |
| Authentication interventions per task | 1 | 1 |
| Measured clicks per task | 3 | 2 |
| Explicit handback clicks per task | 1 | 0 |
| Completed after switching back without handback | 0/3 | 3/3 |
| Completed original task | 3/3 | 3/3 |
| Independent agent completed during hold | 3/3 | 3/3 |
| Duplicate challenge submissions or task effects | 0 | 0 |

Surrogate action times were 199, 220 and 180 ms for manual return, and 161, 172
and 176 ms for verified return. They are browser automation timings. The
eliminated procedure is the return click. A separate
`--automatic --missing-proof` run loaded the same completion URL without the
marker. The agent stayed paused until manual handback, then completed.
An `--automatic --no-live-wait` run verified that Chrome returned ownership
and updated the popup before the original MCP client requested the receipt.
This proves a browser event can resolve the dependency while the connection
is idle. The tool host still decides when to continue the task.

The general headed browser acceptance run with the macOS observer first
recorded two foreground-process transitions and seven front-window transitions,
so it failed. An isolated repeat recorded zero changes at 10 ms sampling over
30 concurrent renderer rounds. Neither run certifies physical human use or
focus during a real third-party authentication ceremony.

### Native password test

`node experiments/chrome-password-manager.mjs --headed` used installed Google
Chrome 159.0.8154.58 with a separate disposable profile for each case. Setup used
Chrome Password Manager's **Add** dialog. The local sign-in site had ordinary
blank inputs and checked the submitted credentials on its server.

| Saved test accounts | Account identities visible through the rendered page | Chrome autofilled both fields | Authentication result |
| --- | ---: | --- | --- |
| 0 | 0 | No | No submit |
| 1 | 1 | Yes | Server verified the saved-credential sign-in |
| 2 | 1 | Yes | No submit because the intended choice was ambiguous |

Two identities in Chrome's vault produced one visible identity and a populated
form. That is enough to observe the current page field where the site renders
it. It cannot enumerate the saved-password chooser or establish that the
autofilled account is the one the operator intended. Profile isolation was
exercised through fresh disposable profiles. Signed-in Google and Microsoft
selectors need approved provider test identities and configured clients. Those
were unavailable in this run. Google documents its own chooser behavior and
Microsoft documents `prompt=select_account` for registered clients. Those
provider flows do not grant a generic Chrome extension access to the saved
password list. [Chrome Password Manager](https://support.google.com/chrome/answer/95606) ·
[Google identity behavior](https://developers.google.com/identity/gsi/web/guides/features) ·
[Microsoft prompt behavior](https://learn.microsoft.com/en-us/entra/identity-platform/msal-js-prompt-behavior)

### Workspace contention follow-up

The earlier assertion could see an active pause because the retry raced the
fixture's pause and resume operations. Both pause outcomes refused the edit,
but the test intended to exercise the generation change after resume. The
fixture now waits after SQLite rollback and before readmission until the parent
has completed the pause cycle. The peer write and production authorization
checks remain in the experiment. Ten consecutive runs verified the expected
generation refusal and the other four contention cases.
