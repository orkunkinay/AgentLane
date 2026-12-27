# Scoped browser SDK

Use `agentlane/platform` from this source checkout with Node.js 22.13+ and ES
modules. [Type declarations](../../src/platform/index.d.ts) ship in the tree.
The package is private. No registry installation is required.

Choose [visual MCP](../../README.md#use-agentlane-if-it-is-already-installed)
for a trusted personal client that works from screenshots. Choose this API
for exact documents, fixed actions, bounded observations and optional models.
Use the [collection queue](OPERATIONS.md) for unattended public listings.
One session owns one surface. Use independent sessions for concurrent work.

## Try it without signing in

Run in the repository root. The demos start disposable Chrome for Testing,
a private native bridge and a local test page. They require no account,
hosted model, installed extension or access to a personal profile.

```sh
npm ci --ignore-scripts
node node_modules/playwright/cli.js install chromium
npm run example:platform
npm run example:objective
```

[Read an event](../../examples/event-details.mjs) waits for a heading, executes
a one-use proposal and collects a venue and price from the same observation
that confirms the change. It uses no model.
[Finish an objective](../../examples/try-objective.mjs) uses two scripted
adapters, verifies two server effects, extracts a typed record and reopens
a checkpoint. A fresh page need not display the earlier result. The scripts
check that a second tab's draft survives. They exercise synthetic browser
behavior and make no measurement of desktop input or model quality.

[Delegate three calls to Python](PORT.md#run-the-confined-example) uses
`agentlane/port` and a pinned, network-disabled container. Choose this pattern
for a separately confined child that needs only a few operator-defined calls.
The child has no grant issuer, broker socket or direct browser access.

## Start a session

**Personal Chrome.** Use the [matching source setup](../MANUAL-SETUP.md).
The browser owner must accept both disclosures, including **Optional SDK
access** in Browser settings, and authorize the site. SDK consent version 4
includes local operation fingerprints for receipt-protected actions.
Review it again if you used an earlier source preview. Keep the workspace
restored and unfocused. Confirm the intended profile and run
`node scripts/platform.mjs environment` from the trusted installation.
Pin the result in private operator configuration. Rediscovery on every run
could silently switch profiles. The SDK requests a one-use grant for this
environment. Do not expose the SDK process, native socket or grant directory
to untrusted code. A process with the same OS identity can have additional
authority. See [trust boundaries](../../SECURITY.md).

The person can [stop browser access](STOP.md) in setup at any time.
Treat connection loss during dispatch as uncertain. Close the client,
reconcile site effects and wait for the operator to authorize a new
connection before creating a fresh session. Unused tickets belong to
the previous broker and settings revision.

Keep the one-use connection open while waiting for handback. If it ends
during human control, the person can choose **Release tab to me** in setup
to keep the page and any unsaved work. The tab cannot be handed back to
the departed client. Setup also offers release if the browser refuses
automatic closure, for example while the window is focused.
A handoff receipt confirms transfer at that moment,
even if a completion callback immediately revokes the grant.

The following module uses a placeholder address. Substitute the operator's
exact HTTPS URL and the matching visible label and expected result. Run it
from inside this package, after configuring the environment as above.

```js
import { connectChrome, policyFor } from 'agentlane/platform';

export async function readListing(environment) {
  const origin = 'https://catalog.example';
  const ready = { role: 'status', name: 'Details ready' };
  const policy = policyFor({
    tenant: 'demo', user: 'operator', agent: 'reader', objective: 'listing',
    origin, urls: [origin + '/events'],
    readRoles: ['button', 'status', 'text'],
    actions: [{
      id: 'details', mode: 'click', role: 'button', name: 'Show details',
      expect: ready, // The browser owner reviews this action by default.
    }],
    budgets: { ms: 90000, steps: 1, operations: 40 },
    expiresAt: Date.now() + 90000,
  });
  const session = await connectChrome({ environment, policy });
  try {
    await session.open();
    const fields = [
      { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
    ];
    if (await session.waitFor(ready, 0)) return await session.collect(fields);
    const receipt = await session.execute('details', { returning: fields });
    if (receipt.status === 'already_satisfied') return await session.collect(fields);
    if (!receipt.returned) throw Error('Check the action. Do not click again.');
    return receipt.returned;
  } finally {
    await session.close();
  }
}
```

**Isolated Chromium.** Provision the [pinned browser](ENGINE.md) and
[private network boundary](DEPLOYMENT.md) first. Use
`createIsolatedSession({ policy, proxy, approve })`. The operator supplies
the exact internal HTTP CONNECT proxy address with a port. The browser uses
a fresh sandboxed process and context, with no personal credentials. The
origin must be a canonical public HTTPS domain on port 443. Reserved example
domains are rejected. Only exact document paths without query, fragment or
percent encoding are supported. Only GET and HEAD requests are allowed.
Subresources can still reach other paths on the same origin. Use a separate
tenant boundary and deny direct external network access at the OS layer.
An operator review callback must return the matching request ID and an
explicit decision in five seconds. Omit it to deny actions requiring review.
The [worker queue](FLEET.md) offers collection only.

## Define the grant

- Use distinct `tenant`, `user`, `agent` and `objective` identifiers. These
  labels scope an operator decision. Actual user authentication belongs to the
  operator. List 1–32 canonical URLs on one exact origin. Cap `expiresAt` at
  24 hours from issuance. Session time is separately bounded.
- With no `readRoles`, a grant may navigate and cannot read labels. Name
  precisely the roles needed for each action, `when` and `expect` condition,
  inspection, collection and goal. Supported roles are `button`, `link`,
  `checkbox`, `textbox`, `select`, `heading`, `text`, `status`, `listitem` and
  `cell`. Page text can include sensitive data.
- Each of up to 32 rules fixes one ID, mode, role, exact label and optional
  precondition and postcondition. Use `click` for buttons, links and checkboxes,
  `fill` for a fixed textbox value and `select` for a fixed option label.
  Links require an exact allowed `destination`. Declare form destinations
  explicitly. Keep sensitive input out of grants. One attempt per rule is
  allowed by default. `approval: 'routine'` is explicit preauthorization.
  Risky labels can still trigger review. Never derive permission from a page.
- For a consequential action, bind a unique `receipt` key, exact `expect`
  marker and trusted factory-level `verifyReceipt` callback. Protected rules
  always need approval and allow one attempt. See the
  [application ledger example](REVIEW-RECEIPTS.md#application-verification).
- The app sets `tenant` and `user` on the grant. Chrome can be signed into
  a different account. A switch in another tab can happen even after an
  approval. [Check the authenticated account when applying the write](REVIEW-RECEIPTS.md#account-changes-in-another-tab).
- `pixels` defaults to false. Trusted executors still take internal single-use
  frames before input. Returning a PNG requires explicit permission. Sending
  pixels to a model also requires its `vision` grant and `visual: true` on the
  call. Granting pixels can expose the entire visible viewport.
- No model is configured by default. Supply matching `models` in both the grant
  and session factory. Each granted model needs its own nonempty `roles`
  subset. See [adapters, usage and cost](MODELS.md). The model can choose an
  eligible control or abstain. The executor supplies operator values.
- Defaults are 120 seconds, 120 operations, 12 input steps, 8 model calls,
  24,000 tokens total and 1,024 output tokens per call. Reads, rechecks and
  reviews and application receipt checks consume operations. Token reservations are estimates. Missing usage
  stops further inference. A session and a durable objective have separate
  counters. The tighter remaining limit wins.
- Chrome can acknowledge a navigation while document events are still arriving.
  When the next operation is a semantic read, the SDK may repeat that exact
  projection up to twice after an explicit `OBSERVATION_REQUIRED` refusal with
  `mayHaveExecuted: false`. Each attempt spends an operation. The SDK emits
  `observation.retry` before each wait and checks cancellation and grant expiry.
  This never repeats navigation, screenshots, input or model calls.
  `waitFor` uses its own timeout and polling loop.

## Choose an operation

| Need | Method and result |
| --- | --- |
| Open or change a document | `open(url?)` once, then `navigate(url)`. Both require an exact grant URL. |
| Read visible state | `inspect({roles, since})` returns a snapshot or changes from a cursor. Respect `truncated`, `removed` and optional `order`. A changed document, scope or evicted cursor gives a new snapshot. |
| Reach offscreen content | Set `maxScrolls` to 1–100. `scroll('down')` or `scroll('up')` returns `moved`, `unchanged` or `refused`. Inspect again. Only top-level scrolling is supported. |
| Check a condition | `waitFor({role, name}, timeoutMs)` checks a visible marker. The default is two seconds. Zero checks once. Maximum 30 seconds. |
| Inspect pixels | `screenshot()` returns `{mimeType, data}` with base64 PNG. Do not log it. |
| Propose | `observe()` lists eligible proposals. `observe(instruction)` selects at most one. [Pass `actionIds`](ACTION-SCOPE.md) to constrain either form to an ordered subset. No input is sent. |
| Execute | `execute(proposal)` binds the exact observed control for up to five seconds, once. `execute(id)` resolves the named rule anew. |
| Read fields at confirmation | `execute(idOrProposal, { returning: fields })` requires `expect` in the grant or the call. Check both the action status and [field result](VERIFY-FIELDS.md). |
| Resolve intent | `act(instruction, options)` matches an exact rule name or mode and name without inference. Other instructions use a constrained model decision or a validated local choice. |
| Read known fields | `collect(fields)` converts by role and index or a unique prefix. Prefer this path for recurring layouts. |
| Read repeated listings | `collectRecords(fields)` needs an explicit `records` grant. It verifies each [visible article](RECORDS.md) separately and returns `{extent: 'viewport', records}`. A missing field refuses the batch. |
| Interpret a record | `extract(instruction, schema, options)` accepts a [strict bounded schema](EXTRACTION.md). Literal support alone cannot prove the association between fields. |
| Pursue a goal | `agent(instruction, {goal, runId, model})` verifies the goal and limits each rule ID to one use per objective. Supply `runId` exactly when using [checkpoints](CHECKPOINTS.md). |
| Request private work | Chrome only. `handoff()` suspends agent work. `waitForHandback()` waits for the browser owner. Observe again before continuing. |
| Operate and stop | `stats()` returns counters. `revoke()` cancels and withdraws authority. Always await `close()` in cleanup. Both are idempotent. |

Each session processes one call at a time. Concurrent calls fail with
`SESSION_BUSY`. Use separate grants and sessions for independent agents.
Pass `signal` for cancellation, `onEvent` for redacted lifecycle data and
`onUsage` for model accounting. A disconnect cannot recall a submitted input.
On cancellation or expiry, `session.closed` marks the end of authority.
Pending observations settle even when a backend ignores cancellation. A late
observation cannot return page data or authorize further input. Backend cleanup
is separate and must still be awaited.
`session.cleanup.complete` or `session.cleanup.failed` follows when backend
close settles. The latter includes a safe error code. An event sink can miss
events. Always await `close()` and follow [shutdown guidance](TEARDOWN.md)
if it rejects.

On a matching Chrome broker, `stats().captureAdmission` becomes available
after the first accepted queued operation. `admitted` counts those operations,
`rateLimited` counts how many waited for a refill and `rateDeferrals` counts
all refill waits. `queueMs` totals the rounded admission waits and
`maxQueueMs` is the longest. The counters cover this connection only.
They exclude refusals before admission and say nothing about browser success.
See [capacity and limits](ADMISSION.md). The isolated executor has its own
worker metrics.

## Interpret outcomes

`verified` means the requested evidence was observed. A protected rule needs
both the exact marker and a trusted committed receipt and reports
`evidence: 'application'`. Other rules check the marker alone.
`already_satisfied` means the evidence was already present and no input was sent.
`dispatched` confirms input
without a requested marker. `unverified` means acknowledged input with no
verified result. Wait for the expected marker or reconcile independently
before further input. A `refused` attempt consumed no confirmed effect.
Use independent application receipts for consequential actions.
[In the controlled trial](REVIEW-RECEIPTS.md) the UI displayed Saved with
zero committed updates in one case. In another, a transaction accepted
before revocation committed later.

For a protected write, check both `result.verified` and
`result.evidence === 'application'`. A marker alone can match after a
write to the wrong account. Even if the verifier detects that mismatch,
it cannot undo the write.

An objective may also stop as `blocked`, `budget_exhausted` or `unknown`.
Preserve the run ID, attempt and private checkpoint store. A checkpoint
receipt reports a prior objective, independent of the current document.
On error, inspect `error.code` and `error.details`. Never automatically
repeat `OPERATION_OUTCOME_UNKNOWN` or any request whose result was lost.
An optional `details.reasonCode` of `RENDERER_TIMEOUT` indicates a missed
Chrome deadline. It does not identify the cause or authorize a retry.
Close, check the service's ledger and follow the
[reconciliation procedure](CHECKPOINTS.md). After a stale proposal, ask for a
new observation. After a policy refusal, stop. See [troubleshooting](../TROUBLESHOOTING.md).

## Discover and validate offline

```sh
node scripts/platform.mjs capabilities
node scripts/platform.mjs schema
node scripts/platform.mjs check-grant < private-grant.json
npm run check:platform
npm run typecheck
```

[Operation schemas](capabilities.json) describe named arguments. The
[grant schema](policy.schema.json) covers shape. `policyFor` and the CLI
also validate cross-field constraints, expiry and URL normalization.
The browser, broker and operator still enforce live ownership and approvals.
The schemas confer no authority. See [execution semantics](SEMANTICS.md),
[reuse measurements](REUSE.md) and the [capability inventory](inventory.json).

For one-call semantic extraction scopes, see [extraction role narrowing](EXTRACT-ROLES.md). This option can reduce permitted model inputs without changing the session grant.
