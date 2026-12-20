# Reviewed controls and application receipts

A permitted, reviewed browser click proves neither the meaning of the website's
handler nor a completed application transaction. A visible success label is page
content. These remain separate facts even when AgentLane verifies the label.

`experiments/review-receipts.mjs` adds two focused synthetic cases to the existing
review and revocation coverage. It uses an ephemeral loopback HTTP application,
no authentication, no personal profile, no models and the pinned sandboxed isolated
engine selected by `launchFixture({stable:true})`. Each session grants one exact
document and one Save click, requires operator review, and permits only button and
status semantics. Pixels remain private to internal action validation. The fixture
operator approves the exact proposed action through the ordinary session callback.

| Case | Dispatch | UI evidence | Independent application ledger |
| --- | --- | --- | --- |
| Marker only | Reviewed Save click | Handler displays Saved | No update request exists; zero accepted requests and zero updates |
| Accepted asynchronous effect | Reviewed Save click | Handler displays Saved before transaction completion | Server accepts one request, holds it behind an explicit gate, and records one update only after the operator releases that gate |

In the asynchronous case the fixture waits for server acceptance, revokes the
session, checks that further reads are denied, then releases the application's
accepted transaction. That effect can finish after revocation. Revocation prevents
new AgentLane work; it cannot retract a request already accepted by an application.
The server deliberately models this behavior rather than relying on timing or a
real application's cancellation semantics. The Save label and Saved status are
synthetic examples of labels whose apparent meaning exceeds what they establish.

No new rejection or changed-state suite is duplicated here. Existing
`test/platform-session.test.js` covers required review, rejected decisions, exact
sensitive approvals, changed semantics during delayed review, expired approval and
cancellation before dispatch. `experiments/platform-safety.mjs` covers a real
extension-reviewed synthetic submit with an independent server counter. These
results must be read together; the new fixture does not establish extension popup
behavior or broaden any permission.

## Running and evidence

Static/Node verification, with no browser launch:

```sh
node --test test/review-receipts.test.js
node --check experiments/review-receipts.mjs
```

The coordinator runs the browser trial separately:

```sh
node scripts/prepare-isolated.mjs --check
node experiments/review-receipts.mjs
```

The shared report-output helper writes a unique owner-only report beneath ignored
`artifacts/platform/review-receipts-*`, preserving separate failed attempts. Reports
record the source revision, pinned engine version, review count, dispatch/UI facts,
application counters and cleanup status. Failure reports include the current case
and ledger values around cleanup. Cleanup releases any waiting synthetic gate to
settle the fixture; a cleanup-only completion must not be presented as the trial's
successful transaction. No raw page contents or screenshots are retained.

At introduction, the three Node tests pass. They check exact grants and required
review, the marker page's lack of a transaction request, and the server's explicit
acceptance/commit gate. The browser trial has not yet been executed. Do not publish
the table's intended browser outcomes as measured results until that report passes.

This experiment does not establish application-specific transaction correctness,
universal prompt-injection containment, physical desktop non-interruption, provider
privacy or cross-tenant isolation. Production workflows need independently trusted
application receipts and reconciliation for uncertain effects. Never repeat a
mutation merely because the success label or connection is missing.
