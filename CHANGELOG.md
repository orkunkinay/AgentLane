# Changelog

## 0.2.0 — unreleased source

- **Client compatibility.** The eight visual tools reject unexpected
  fields and conflicting options before dispatch. Use `gesture: "hover"`
  for hover. An ordinary click still defaults to `gesture: "click"`.
  Refresh tool discovery after upgrading. See the
  [input regression results](docs/rsi/2026-12-26.md#browser-input-intent).
- An initial navigation waiting for a server lets other owners proceed
  after the guarded dispatch. Taking control during that wait preserves
  the tab for release and reports an uncertain outcome. Review the site
  before repeating any interrupted operation.
- [Session recovery](docs/SESSION-CONTINUITY.md) distinguishes an
  unavailable window check from a confirmed removal. Moving a tab
  withdraws its ownership even if the tab returns. When Chrome cannot
  save a withdrawal, stop access and review the affected tabs.
- [Stop browser access](docs/platform/STOP.md) revokes the bridge for the
  personal profile, even while settings load or startup fails. Retry a
  failed save before restarting Chrome. Renew consent only after reviewing
  and releasing old tabs. See [upgrade and rollback](docs/MIGRATION.md).
- [Installation and migration](docs/ONBOARDING.md) now check for missing
  dependencies, preserve customized client registrations and verify
  removal before discarding setup records.

- [Agent-led onboarding](docs/ONBOARDING.md) configures Codex or Claude Code from
  a trusted checkout with resumable stage checks, read-only MCP verification,
  verified ZIP acquisition and a separate offline SDK smoke.

- [Background handback](docs/platform/TAKEOVER-SCOPE.md) now refuses
  input and navigation on selected tabs. An explicit return can switch
  from the held tab to the verified workspace start page. Offers wait
  for the displayed origin to finish loading. Capture staging returns
  to the start page before issuing a fresh input frame.
- [Source verification](docs/platform/SOURCE-INTEGRITY.md) checks the
  exact extracted tree, generated notices, software bill of materials
  and expected revision before installation.

- [Browser admission](docs/platform/ADMISSION.md) now waits briefly for
  rate capacity before capture. A ready peer can pass an owner waiting for
  its own refill. Scoped sessions report their own admission waits.
  The broker never replays dispatched input.
- A [scoped JavaScript SDK](docs/platform/SDK.md) with TypeScript declarations,
  grant schemas and a local capability catalog. It combines deterministic
  controls, semantic and image observations, single-use proposals, outcome
  checks, structured extraction and bounded objectives.
- [Optional typed fields](docs/platform/VERIFY-FIELDS.md) on `execute` use the
  observation confirming new input. The SDK rejects unknown options on
  `execute`, `act` and `agent` before input.
- [Application receipt rules](docs/platform/REVIEW-RECEIPTS.md#application-verification)
  require a trusted service check before and after reviewed input. The SDK
  holds subsequent input while verification is outstanding, including on resume.
  The Chrome broker reserves each protected receipt across agents while
  the journal retains its operation.
- Named model permissions, usage and cost accounting, validated routine reuse
  and [operator checkpoints](docs/platform/CHECKPOINTS.md). Unknown operations
  require reconciliation. The [fixed-call pipe](docs/platform/PORT.md) can
  delegate selected calls to a separately confined process.
- [Self-hosted collection](docs/platform/DEPLOYMENT.md) uses disposable
  sandboxed Chromium, a separate egress gateway, a private SQLite queue,
  deadline and resource-aware leases, cancellation and aggregate metrics.
  A [recurring event example](docs/platform/RECURRING-EVENTS.md) preserves
  individual receipts and publishes complete batches.
- The [optional worker restart policy](docs/platform/RESTART.md) limits
  automatic restarts and preserves the hold on uncertain operations.
- Fleet keeps its claim until [browser cleanup](docs/platform/TEARDOWN.md)
  completes. Launch and cleanup failures stop admission. The
  [queue API](docs/platform/FLEET.md) and CLI require an explicit cutoff to
  remove job history and reject unexpected control arguments.
- The [stopped queue snapshot utility](docs/platform/BACKUPS.md) consolidates
  committed WAL data and restores with an independent manifest digest.
  The restored queue stays paused for operator review.
- Explicit [bounded transfers](docs/platform/FILES.md), role summaries and
  guarded clicks in the existing eight visual MCP tools. The optional SDK
  can group visible fields by article under an explicit grant.
- Updated quickstarts, threat model, source and website packaging, installed
  dependency notices, CycloneDX SBOM and archive verification.

- Browser-held tab-scoped document allowlists and sandbox/Permissions Policy headers;
  preemptive common modal/popup/download restrictions, attachment rejection and HTTP
  auth cancellation. Adds declarativeNetRequest and HTTP(S) host permissions.
- Browser-session ownership witness and actual-worker reconciliation requiring human
  handback; actual Chrome restart/crash remains a verified safe failure.
- Real worker/renderer/browser faults and finite count-only headed acceptance observer;
  physical-human mode and manual protocol remain unattested until a person participates.

- Per-owner operation queues with a shared screenshot/tab-management mutex.
- Per-command ownership, cancellation and focus-generation fencing; tab moves revoke
  ownership immediately. Renderer failure fences its owner rather than every agent.
- Correlated transport replies, bounded client/request/adapter queues and MCP cancellation.
- Kernel-backed broker singleton locking and a bounded SQLite metadata journal. Unknown
  mutation outcomes are never replayed; duplicate IDs are refused within retention.
- Opt-in capability-file logical sessions survive MCP/native-host restarts while the
  extension retains the original capability. Concurrent leases and environment changes
  are rejected. Worker/Chrome registry loss fails closed; disk tab IDs are not adopted.
- Explicit human takeover/handback/release and session observation-only access in the
  extension popup, updated from lifecycle events rather than a polling timer.
- Visual disclosure version 4 covers operation metadata, role summaries,
  guarded clicks and transfers. Separate SDK disclosure version 4 covers
  grouping, scrolling and local operation fingerprints. Earlier SDK users
  must opt in again. The native disclosure handshake remains version 2.
  Node.js 22.13+ is required for the local broker.
- Synthetic 1/2/5/10/20-client tests, server-side-effect acknowledgement-loss injection,
  expanded CI and security regressions. See docs/EVIDENCE.md for measured boundaries.

No 0.2.0 package has been submitted or published to the Chrome Web Store by this work.

## 0.1.1

Existing Chrome Web Store beta and the documented source/manual installation routes.
The original submission hash/status is retained in docs/store/submission-status.json.
