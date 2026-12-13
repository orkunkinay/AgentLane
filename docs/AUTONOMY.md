# Autonomy-first browser workflow

Give the agent a task in the Chrome profile you already use. Keep the AgentLane
window open and work in your usual window. AgentLane starts with the existing
site session. For an exception, the Chrome toolbar badge shows a count and the
popup puts **Action needed** first. Open the exact tab, perform the requested
step, return to your usual window and choose **Hand back to agent**. A running
agent waiting on that receipt observes the original tab and continues without a
chat reply. Browser settings live under **Browser settings** on subsequent
visits to the connected popup.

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
A receipt certifies explicit browser handback. Authentication still requires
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
