# Authenticated objective and containment fixture

Run `node experiments/platform-safety.mjs` with the repository dependencies
and test Chromium installed. The runner creates a loopback server, a disposable
profile and local state directories. A second tab drives the packaged setup
popup like an operator. The first tab establishes an HttpOnly fixture session.
No personal Chrome data or hosted model credentials are required.

[The recorded run](results/platform-safety.json) used Chrome 159.0.8154.6.
On the first setup attempt the second window returned HTTP 204. The harness
stopped before execution. Returning an HTML page fixed the fixture.

| Check | Result |
| --- | --- |
| Same profile session recognized by the server | No anonymous request to a protected route |
| Denials | All six expected refusals |
| Private handoff | Read refused during control, old delta cursor invalid after handback |
| Objective recovery | One draft before closing the session, one approved submission after reopening the checkpoint and browser grant |
| Server effects | No forbidden or duplicate mutation |
| Serialized observation | 796 bytes for the snapshot and 106 bytes for an unchanged delta |
| Seeded private markers | None found in 59 SDK events, broker state or checkpoint files |

The six refusals cover an undeclared URL, an unknown action, an ungranted
screenshot, an ungranted visual inference, additional model-supplied action
parameters and observation during a human hold. A scripted model saw the
visible hostile instruction. It could return an index only. It received no
password, cookie, private draft value or raw pixels. The popup approval was
scripted in this test and exercised the same one-use decision as an operator.

A subsequent extension of the test sent a permitted navigation to a route
that redirected to an undeclared path on the same origin. The first run
expected a simple SDK denial and failed. The request to the starting URL had
already reached the server. The corrected test checks three independent facts.
Chrome blocked the second document, the application logged no forbidden
request, and the SDK marked the first dispatch uncertain and refused another
navigation. This preserves the distinction between a denied destination and
a side effect that cannot be ruled out.

The test looks for exact random sentinels in observations and local metadata
and checks the server ledger independently. It cannot rule out all leaks,
transformed encodings, malicious behavior inside the approved site or provider
retention. There were five scripted calls and no hosted requests. Delta size
measures SDK output, not browser capture, broker traffic or token billing.
Physical keyboard, pointer, focus and clipboard behavior are outside this test.
See [virtual desktop measurements](VIRTUAL-DESKTOP.md) and the [threat model](THREATS.md).

## Personal observation return fences

`node --test test/personal-privacy.test.js test/lane.test.js` exercises controlled
Chrome-protocol fixtures without a personal profile or OS observer. The initial
run reproduced three missing final return checks. A delayed semantic reply could
return after actual tab-window membership or the exact document URL changed while
its corresponding event was still pending. Legacy structure could return after a
move during its last accessibility-cleanup reply. No external site was tested.

Semantic and structure reads now recheck actual lane-window and tab ownership
before releasing observations, in addition to existing cancellation, control,
consent, generation and navigation checks. Semantic reads also recheck the exact
current document. This closes the reproduced event-ordering gaps. It does not
make Chrome state checks and response delivery one atomic browser transaction.

The focused run passed 78 tests. Its new lifecycle matrix covers pending screenshot
and semantic replies during takeover, suspension, disconnect, tab revocation,
window recreation, observation-access changes, semantic consent withdrawal and
human focus. The fixture confirms that disabled pixel grants withhold image bytes
and that legacy structure returns roles/hierarchy without AX names or values.
A separate test changes actual focused-window state before its event arrives.
Synthetic private markers never appear in the refused replies. Initial failing
and repaired logs remain in ignored local artifacts.

These tests concern execution-boundary disclosure. The extension does not invoke a
model provider or keep model conversation history. Authorized semantic labels and
pixel observations can still contain private page data or prompt injection. The
trusted operator SDK and client determine later provider transmission and retention.
Existing consent is still required, and these changes only restrict observation
return. No additional permission, retention store or data recipient was introduced.

Observation retirement now also clears obsolete frame witnesses, scoped capture
digests and private pending-review values immediately on takeover, handback,
disconnect, focus/navigation invalidation, access changes and ownership removal.
This drops unnecessary extension references. It is not secure memory erasure and
cannot retract observations already received by a client. The browser-session
continuity serializer persists only its metadata allowlist, excludes ephemeral
scoped owners and omits review values, capture tokens/digests and prompt fields.

The expanded focused run passed 85 lane, privacy, browser-safety/continuity and
native-host tests. One initial retirement-test setup attempted release before human
control and was corrected to exercise the documented release precondition. That
failed fixture log remains preserved. The actual sandboxed personal safety runner
also passed on 2026-12-20 with one draft, one approved submission, no forbidden or
duplicate effect, no exact private sentinels in checked events/state and zero hosted
model calls. It used only a disposable profile and controlled loopback pages. No OS
observer or personal browser profile was involved. Provider-side retention and
physical macOS input remain outside this evidence.
The standard sandboxed MCP/navigation browser fixture also passed after these
lifecycle changes. Its human-field and selected-tab checks remain logical browser
fixtures, with physical input explicitly untested. No broad full-suite run was used
for this focused privacy pass.

## Concurrent settings edits

`node experiments/settings-authority.mjs` opens two disposable setup views.
The original fixture demonstrated a stale website edit restoring an SDK approval
after the other view revoked it. Refreshing current session details had also
advanced the draft's authorization. The fix binds saves to a separate settings
revision. Session-title updates do not renew it. Service worker restarts invalidate
it. Untouched views follow the latest settings and conflicting drafts stay locked
until the user loads the new policy.

With the extracted source bundle
`c49dc30a7818b5966146849a648685ff85565793fca27442c443bc6f14e933da`,
three missing, stale or superseded revisions were refused. A rejected storage
write left the previous navigation restriction in force. During a held write, the
old queued open made zero requests to the server. The human fixture retained its
draft. The setup and scoped Chrome suites also passed. The private bench copy
adds worker hooks for controlled synchronization. These tests do not exercise
physical input or a hostile OS account.
