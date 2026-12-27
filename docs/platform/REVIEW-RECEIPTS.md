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

Check the fixture and its server in isolation.

```sh
node --test test/review-receipts.test.js
node --check experiments/review-receipts.mjs
```

Then exercise both cases with a pinned browser.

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

Three Node tests passed. In [the four browser runs](results/review-receipts.json)
on 20 December 2026 the first fixture returned a boolean decision without a
request ID. The SDK denied the click and the ledger stayed empty. The corrected
fixture returns the exact approval ID after checking the proposed action.
One development run and two repetitions at `5c5bef8` matched both rows of the
table. The development run identifies its parent revision and the same fixture
hash as the two repetitions. Every successful case used exactly one review.
In all three asynchronous cases new reads were denied before the accepted
transaction finished. No ledger changed during cleanup.

This experiment does not establish application-specific transaction correctness,
universal prompt-injection containment, physical desktop non-interruption, provider
privacy or cross-tenant isolation. Production workflows need independently trusted
application receipts and reconciliation for uncertain effects. Never repeat a
mutation merely because the success label or connection is missing.

## Application verification

Use a protected action when a trusted service can identify one intended
operation independently of the page. Choose one opaque, nonsecret `receipt`
key per operation. Before issuing the grant, bind the key in your service to
the exact account, parameters, destination and expected business outcome.
Never accept a key, verifier address or scope from a model or page.

```js
const rule = {
  id: 'save',
  mode: 'click',
  role: 'button',
  name: 'Save',
  expect: { role: 'status', name: 'Saved' },
  receipt: 'reservation-41',
  approval: 'required',
  limit: 1,
};

async function verifyReceipt(request, signal) {
  // Application-owned read. Validate all grant identities and the exact
  // approved intent against the server's independently authenticated record.
  const state = await ledger.lookupExactIntent(request, { signal });
  return { id: request.id, key: request.key, state };
}
```

Include `rule` in `policy.actions` and pass `verifyReceipt` to `connectChrome`
or `createIsolatedSession` in the trusted operator process. `ledger` is your
read-only application integration. Reject ambiguous evidence or return
`pending`. Return `absent` only if the service definitively excludes a prior
commit and outstanding attempt. Missing data, errors or lagging replicas
cannot establish absence. The isolated production network policy still permits
only GET and HEAD. The writable synthetic fixture runs under a separate test
transport.

| Moment | Required evidence | If unavailable |
| --- | --- | --- |
| Before input | Exact operator approval and fresh `absent` for phase `before` | No input. Inspect the independent operation. |
| Exact marker visible, even before the first action | `committed` for phase `verify` | `RECEIPT_REQUIRED`. A marker cannot establish success. |
| After acknowledged input | Visible marker and matching `committed` | `unverified` with a verification error. Further input, scrolling and navigation stay blocked. |
| After restart | Same grant fingerprint and fresh evidence for the held step | No alternative action or later visible goal can skip the held step. |

`waitFor(rule.expect, 0)` performs a fresh marker read and, when it matches,
one application check. It never repeats input. Ordinary reads alone cannot
clear a protected hold. Explicitly check again after the application settles.
If a browser acknowledgement was lost, reconcile the unknown attempt using
[operator evidence](CHECKPOINTS.md). Never infer that a missing label permits
a second click.

The frozen request identifies `tenant`, `user`, `agent`, `objective`, `origin`,
`actionId`, `key`, `phase`, a fresh `id` and `expiresAt`. The response must
contain exactly the matching `id`, `key` and `state`. No page labels, images,
values, cookies or model instructions are sent through this channel. Each
check costs one operation and has at most 2.5 seconds within the remaining
grant and objective budgets. Marker polling and verifier timeouts are
separate. Observe `AbortSignal` and bound all service reads. A late answer
cannot authorize input. `receipt.checked` events contain the phase and a
confirmation flag alongside ordinary timing and session metadata.

Each protected control and marker is unique within the grant. Routine review
and repeat attempts are invalid. In Chrome, a receipt-enabled grant requires
a matching broker. The SDK creates a short-lived, one-use, owner-only digest
for each exact open, navigation, review or input request. The broker consumes
it before queue admission and still checks revocation, ownership and budgets.
The browser independently checks the action, approval and current frame.
A serialized grant alone cannot make the next mutation. A process with the
same OS authority can mint its own grant. Keep the operator, filesystem,
native host and verifier outside untrusted agent processes.

The challenge correlates answers. It cannot establish that an operator's
service is honest. A compromised site can still perform unrelated effects
from authorized input. Enforce idempotency or exclusive reservations in the
application even when using the broker check below.

### Account changes in another tab

The app supplies the tenant and user in the approval popup. The website
decides which account receives a request. In a shared Chrome profile a
second tab can switch accounts while the first tab still shows the old
account name. A fresh screenshot, an unchanged button and an approved
action can all be genuine in that situation.

**For an application you control**, create a server-side record of
the intended account, operation, exact inputs, expiry and destination.
At the write, authenticate the request again and compare its principal
with the intended account. In one transaction, reject stale or mismatched
requests, apply the authorized effect once and persist the result.
Return a conflict without changing either account on a mismatch. A
repeated request for the same intent from its authorized account can
return the existing receipt. Verify the outcome against that independent
record. This follows the [OWASP transaction authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html).

**For a third-party site**, avoid concurrent account switches. Use
separate browser profiles when different logins must stay independent.
If you cannot confirm the account, deny the request, take control and
review recent activity before deciding whether to continue. A warning
or a client-side check alone cannot enforce a server precondition.

Run `node experiments/browser-account-change.mjs` in a disposable
profile. The fixture uses one loopback origin, two synthetic logins
and the Chrome SDK. The operator switches the site's HTTP-only session
in another tab through the fixture UI. The server counts actual writes.
The first two cases intentionally use a service that saves to whichever
account is signed in. They demonstrate the limits of browser checks.

| Check | Switch | SDK result | Effects on intended / other account |
| --- | --- | --- | ---: |
| Visible Saved marker | While approval is open | `verified` by observation | 0 / 1 |
| Independent receipt | While approval is open | `unverified`, `RECEIPT_REQUIRED` | 0 / 1 |
| Receipt and server account check | While approval is open | `unverified`, marker absent | 0 / 0 |
| Same server check | After the independent preflight read | `unverified`, marker absent | 0 / 0 |
| Same server check | No switch | `verified`, application evidence | 1 / 0 |

Each case sends one POST to the save endpoint. The server returns 409
for both account conflicts, so the expected success marker never appears.
The SDK reports a verification timeout in those cases. A second SDK
attempt after each unverified result must fail before dispatch. The
fixture checks a separate unsaved draft throughout. It models the
account comparison in a synchronous handler. Production services also
need durable transactions, authorization and concurrency control.

### Shared Chrome reservations

Two agents can get approval and read `absent` before either operation reaches
the service. With separate SDK consent version 4 and `scopedReceipts: 2`,
the broker reserves the protected operation during admission. In the same
SQLite write transaction it checks the request ID, checks the reservation,
records the operation and rechecks the pause fence. A failed transaction
leaves no claim. Only after commit can the broker forward the input.

The fingerprint combines the browser environment, tenant, user, origin and
nonsecret receipt key. Assign the same key to the same business operation
across grants, agents, objectives, tabs and rule IDs. Give independent
operations different keys. No model, page or socket argument selects the
reservation. The key remains in trusted SDK and broker memory. The journal
retains only its scoped fingerprint. Do not put personal data in the key.

The losing request gets `RECEIPT_CONFLICT` with `mayHaveExecuted: false` and
`retrySafe: false`. These flags apply to that request alone. Another attempt
might have reached the service. Check the application's record. The session
holds subsequent input for the exact marker and a committed receipt. An
[objective checkpoint](CHECKPOINTS.md) preserves that hold across restart
without adding a local step. A refusal, cancellation or lost acknowledgement
after admission does not return the reservation.

The check lasts only as long as the operation remains in the 4,096-record
local journal. A busy profile can evict a terminal record quickly. A different
journal, another browser, an unprotected action or an independent service
request lies outside this boundary. Restoring an older database can also
lose reservations. No client-side check can promise exactly-once service effects.

### Browser evidence

[All recorded cases](results/application-receipts.json) use synthetic
loopback services. The review-only comparison at `7e8ca41` again showed a
success label with zero commits. Three independent runs at that revision
passed the six isolated and four Chrome cases each time. A fourth Chrome
run at `3c15521` passed after capability negotiation was added.

| Fixture | What the service and browser observed |
| --- | --- |
| `experiments/application-receipts.mjs` | A committed save verified. A forged marker stayed unverified. A delayed receipt released the hold without a second input. A pending or already committed operation with no label and a preexisting label with no receipt all sent zero inputs. |
| `experiments/chrome-receipts.mjs` | Each reviewed commit and pending case received one POST. The pending case blocked a second rule until independent confirmation. Denial and an outstanding attempt produced zero POSTs. The synthetic human draft survived. |

No live business service, hosted model or physical desktop was measured.
Run `node experiments/application-receipts.mjs` with the pinned test engine
and `node experiments/chrome-receipts.mjs` with the disposable Chrome rig.
Both run under [release qualification](QUALIFICATION.md).

### Concurrent approval experiment

Run `node experiments/receipt-race.mjs` with the disposable Chrome rig.
Two separately granted owners of different tabs, with distinct rule IDs
and objectives, both received real popup approvals. Each read an absent
receipt and waited for the other to reach a barrier before returning.
The loopback service counted every POST without deduplicating them.

| Broker revision | Runs | Same key, requests per run | Different keys, requests per run |
| --- | ---: | ---: | ---: |
| `53606f5` plus the `ec11afb` fixture | 2 | 2, both failed | 2 |
| `4267ff5` with admission reservation | 2 | 1 | 2 |
| `46ed826` with renewed SDK consent and verification hold | 3 | 1 | 2 |

In [all seven runs](results/receipt-race.json) the distinct-key controls both
verified. Each patched shared-key pair had one verified winner and one refused
input. The baseline showed two apparent successes. The fixture checked the
actual visible markers and service counts again after execution, preserved the
synthetic human draft and made no model calls. These instrumented Chrome
runs do not measure physical input or effects beyond the fixture.
