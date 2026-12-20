# Bounded document semantics

`extension/semantic.js` exports the self contained `semanticDocument(request)` function for a trusted executor's isolated world. The executor must authorize observation or action before invocation and validate target lifetime. This helper receives data arguments only.

Read requests supply an exact origin and `mode: "read"`. The result contains at most 96 visible named entries, integer viewport center coordinates, standardized roles, enabled state and a random ref. The isolated world retains each ref in a WeakMap keyed by its DOM element. References do not survive document navigation. Traversal stops after 4,096 elements. Labels are collapsed and limited to 160 characters. Input values, password controls, editable text, hidden elements, browser identifiers, URLs and child frame contents are excluded. Ordinary visible text can contain private information and prompt injection. Observation authorization and provider disclosure remain necessary.

Actions supply `mode: "click"`, `"fill"` or `"select"`, an exact origin, the observed `target` and an optional `value`. A link also requires an exact `destination` from the operator grant. Submit buttons default to the current document destination. A changed form or link destination invalidates the reference, even if the label and pixels are unchanged. Resolution requires a unique role/name pair, unchanged center coordinates and ref, visibility, an enabled control and a hit test. Fill supports text/search inputs. Select requires a unique enabled option label. Click supports buttons, checkboxes and same origin links without downloads or external targets. Browser input and application handlers can have account effects. A `performed: true` result establishes dispatch, while the caller must verify application success.

An unauthorized read returns null. A refused action returns `performed: false` before dispatch. Exceptions after an action begins must be treated as uncertain by the surrounding executor. Identical replacements receive a new ref and stale actions are refused. The executor must additionally bind observation identity and document/control revisions. Actions are refused when the traversal cap prevents a complete uniqueness check. Labels exceeding 160 characters are excluded. Closed shadow roots, frames, offscreen targets and native controls are unsupported.

On 2026-12-19, `node experiments/semantic-document.mjs` passed 28 fixture assertions in a CDP isolated world in disposable headless Chrome 159.0.8154.6. The fixture checks origin refusal, hidden/password exclusion, stale coordinates, changed labels, private value exclusion, fill, select duplicate target refusal, identical replacement, navigation, traversal limits, transparent ancestors, sensitive descendants and one-time-code exclusion and changed link and form destinations. Physical focus isolation and arbitrary websites remain unmeasured.


## Shared Chrome decisions

The owner can [stop browser access](STOP.md) from setup. Pending approvals
and screenshot witnesses are discarded. Old SDK targets are available only
for human release. A dispatched action whose reply was lost needs independent
outcome verification.

SDK access is a separate opt-in inside Browser settings. A private one-use ticket binds the personal browser environment, scope and exact operator rules at the broker. The SDK has no socket operation to approve an action. Chrome's packaged popup can grant or deny the displayed action for the exact target, request, surface and control epoch within 60 seconds. Navigating the tab, handing control back, reading a new observation or using another frame invalidates that approval. The broker stores no application input in the grant witness. A private digest remains in extension memory to compare the current frame. Reviews hold the proposed input in extension memory until invalidation, consumption or expiry. Identifiers and proposed actions are supplied by a local trusted application. They do not authenticate a separate human identity.

`node experiments/scoped-chrome.mjs` exercises the real native host, extension and scripted operator in a disposable profile. It verifies one fixture receipt, denial, stale popup decisions, replacement of an identical node, takeover, handback, pixel suppression and revocation while waiting on the compositor. The broker confirms a grant again before the extension's final ownership and dispatch checks. A revocation after that point cannot recall input already entering Chrome. Reconcile interrupted actions before continuing. Arbitrary page event handlers and authenticated server effects remain outside the browser grant's guarantees.

A defensive follow-up excludes transparent and offscreen descendant text and offscreen native labels. Input roles cannot override credential autocomplete exclusions. Control references also bind autocomplete, read-only/disabled/checked state and select option labels, values and enabled states, so an invisible option-value change requires a fresh observation. The isolated-world fixture passed 35 assertions in this cohort. Text traversal is capped at 512 text nodes per candidate. Application event handlers can still change behavior independently of these properties.


## Document and resource boundaries

Scoped browser protocol version 2 requires matching source components. The
broker greeting must advertise `grantBinding`. The trusted issuer makes the
one-use ticket only after verifying the pinned environment. Its digest includes
the broker generation and the extension's settings revision. The broker uses
its own values at claim time and checks them again during the session. An
unused ticket from before a restart or settings change also fails. The
extension checks its revision before executing a scoped command and before
returning observations. A title or session-list refresh cannot renew a grant.
Do not reissue a ticket automatically after losing an acknowledgement.

Direct browser grants name the exact documents, including
paths and query strings. Session rules block other main and child document
requests on the owned tab. Fetch interception also validates document URLs.
Network comparisons omit fragments. The current tab URL and isolated-world
location must match the full URL, including any fragment, for semantic work.
The screenshot fence also checks the tab URL before capture and after settling.
An unsupported rule prevents startup. A same-document URL change can still
change what the site displays, so an unexpected location suspends agent reads
and input. This restriction applies to scoped SDK ownership. Legacy personal
MCP uses its configured origin mode. Neither path filters ordinary subresources
or establishes a data loss prevention boundary.

The expanded isolated-world fixture passes 50 assertions. A shared traversal
budget of 32,768 work units bounds nested text, label and option scans in
addition to the 4,096-element cap. Oversized material is omitted or reported
as truncated. Mutations require a complete uniqueness check. Selects have a
256-option limit and native form getters prevent named controls from changing
how the form action is read. Browser style computation and layout can still
take time outside the JavaScript traversal budget.

## Minimize label access

The [SDK](SDK.md) defaults to no label access. An operator lists the roles
needed by the session and a separate nonempty subset for each model. Each
read may narrow this list. The Chrome broker and extension check the subset
before reading and filter the response after ownership checks. The isolated
backend also requires an explicit role set. The browser projects roles before
collecting labels and applying the 96-item limit. The element and traversal
limits still cover the document. Mutation checks continue to check the full
target and relevant preconditions. Projection does not redact screenshots.

Inspection, field collection, marker checks, exact rules and proposals
request only the relevant roles. Inference routes limit model context.
Reusable intent decisions inspect the granted context to detect structural
changes. If planning context is truncated, the SDK clears prior choices and
can read again once using the action, condition and goal roles. It discards
the first list. A model never chooses from a still-truncated control list.
The SDK reports `OBSERVATION_INCOMPLETE` and performs no input. A verified
goal already present needs no model. An unavailable or ambiguous exact
instruction cannot be reassigned to a different rule by inference.

`node experiments/semantic-document.mjs` found a heading after 120 unrelated
labels. The full 96-item list omitted it. The narrower Chrome transport and
isolated browser both excluded an unrequested paragraph in
`node experiments/semantic-projection.mjs`. With 120 unrelated list items
before its buttons, `npm run example:objective` performed two narrower reads,
verified two exact requests and reopened the completion with zero new calls.
Both planning choices and extraction used scripted responses. These tests
measure filtering and decision behavior, without measuring model accuracy.

## Executing an observation

`session.observe()` returns the available proposals. Supplying an instruction
selects at most one. Pass the full object to `session.execute(proposal)` for
a one-use decision about that exact control. A new proposal set, an execution
attempt, navigation, handoff, expiry or session closure invalidates the set.
The session checks the token, operator rule, control identity, position and
revision again after reading the document. The proposal must still be fresh
when the input frame is ready, within five seconds of issuance. A required
human review then has its own independent deadline.

Passing `session.execute("rule-id")` explicitly resolves the current document
again. It can match a newly rendered control. Both paths obtain a fresh
single-use screenshot and apply the same grant, approval and outcome checks.
Neither path accepts model-supplied input values or destinations.

SDK dynamic expected conditions travel through the Chrome adapter for both review
and execution. The broker validates the bounded role/name condition against the
grant's read roles. A fixed operator condition cannot be overridden. Without a
fixed condition, the dynamic condition adds a refusal precondition and conveys no
additional action authority. The exact reviewed request includes this condition;
changing it invalidates the approval. The isolated document rechecks that the
expected marker is absent immediately before input, including accessibility-label
changes that leave screenshot pixels identical. A no-effect refusal consumes the
frame and action attempt budget. Seven grant tests and the disposable scoped
Chrome fixture cover authorization and this dispatch race.

## Reaching offscreen content

Set the optional grant field `maxScrolls` to an integer from 1 to 100.
Omitting it denies scrolling and preserves earlier checkpoint scopes.
`session.scroll('down')` or `session.scroll('up')` consumes one frame,
one scroll attempt and one step. It moves the owned top-level document by
80% of its viewport height, capped at 608 CSS pixels. It has no coordinate,
distance, frame-selection or window-selection argument. A site may react to
scrolling, including by making requests. Obtain a fresh observation before
choosing another action. Scrolling invalidates outstanding proposals.

A successful receipt distinguishes `moved` and `unchanged` by comparing the
immediate vertical offsets. An unchanged offset may also reflect a scroll
lock or nested scroll area. A stale frame can return `refused`. A missing
acknowledgement fences subsequent input. Internal PNGs stay hidden from
callers without a pixel grant. The separate version 4 SDK disclosure covers scrolling and grouping
visible text into [article records](RECORDS.md). Versions 1 and 2 require
a fresh decision in personal Chrome. The eight visual MCP tools retain their existing contract.

[Disposable Chrome 159 measurements](results/viewport.json) from
`node experiments/platform-scroll.mjs` exercised both backends with a
synthetic 1300-pixel document. Each reached an initially invisible button,
refused stale and over-budget work, verified one effect in an independent
server ledger and returned to the top. A second tab's draft and scroll
offset survived. This fixture used an instrumented disposable profile
and a loopback isolated browser. It does not exercise nested scrolling,
physical keyboard or pointer behavior, or public network isolation.

Isolated SDK operator callbacks receive the exact action including its dynamic
expected marker. Their review signal is cancelled on parent cancellation, session
expiry or the five-second review deadline. An uncooperative callback cannot keep
the action pending indefinitely or authorize a later dispatch. After approval,
the SDK reads the current semantic state and refuses a changed revision, control
identity, label, position or newly present expected marker before submitting input.
The isolated executor still performs its own final screenshot and target checks.
This additional observation consumes the ordinary operation budget. Chrome popup
review uses its existing executor-enforced review lifetime and exact request binding.

## Optional SDK receipt consent renewal

Optional SDK disclosure version 4 requires a fresh separate decision for earlier SDK users and covers local operation fingerprints for duplicate detection. Visual disclosure stays at version 4.

Receipt-enabled Chrome grants require matching extension and broker support for scopedReceipts:2. The local broker stores one additional SHA-256 fingerprint derived from the browser environment, tenant, user, origin and operator-chosen nonsecret receipt key. It links the fingerprint to the operation for duplicate detection and removes it with that terminal operation record under the existing 4,096-record journal limit. Raw fields are not stored in this fingerprint record. A trusted verifyReceipt caller receives operation IDs and phase, without page content. This is local bounded duplicate detection, not anonymization or a global exactly-once guarantee.
