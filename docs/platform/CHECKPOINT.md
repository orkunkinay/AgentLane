# Platform implementation checkpoint

This is a local source effort. Start with [the inventory](inventory.json), the
[Stagehand comparison](STAGEHAND.md), the [research notes](RESEARCH.md) and the
[threat model](THREATS.md). A recorded passing test only covers its stated scope.
The version in source is 0.2.0. No store submission, push or personal setup is part
of this work.

## Baseline

The working tree started clean at `853520d3803c493f48fff216c8e5ab7d26e0cabb`.
A disposable copy on Darwin arm64, Node 24.18.0, Playwright 1.65.1 and Chrome
159.0.8154.6 produced [these synthetic results](results/baseline.json). The
reliability harness saw a temporary dependency symlink. All recorded source
hashes matched the pinned revision. Use a fresh checkout and `npm ci` to reproduce.

| Command | Outcome |
| --- | --- |
| `npm test` | 244 passed, 4 skipped, 1 failure. The control registry was busy during handoff at experiments/runtime-handoff-admission.mjs line 121. |
| `npm run format:check` and `npm run check:site` | Passed |
| `AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser` | 30 renderer rounds, two navigation recaptures, synthetic field and selection preserved |
| `AGENTLANE_COUNTS=1,2,5 npm run test:reliability` | 6 cases, 16 server effects with idle and active renderer fixtures. One trial per case. |
| `npm run test:recovery` | Five interrupted submissions produced five effects, with no replay. |
| `node experiments/human-friction.mjs` | One challenge, one handback click, peer succeeded during hold. |
| `node experiments/capture-memory.mjs 3 20` | 60 frames in 12.026 seconds with warning pressure. Samples include shared RSS. |
| `npm audit` | One critical dependency finding in cross-spawn 7.0.6. The refreshed lock uses 7.1.2. [Advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m). |

Timings include uncontrolled host load. Desktop input and paid model inference
were outside this baseline. No use of a genuine account was required.

## Architecture audit

The local broker is the Chrome-launched native host. There is no separately
authenticated network relay in this checkout. The extension owns the target
map and control epochs. The private socket owns connection routing and the
bounded journal. The eight-tool adapter exposes pixels, role-only structure,
bounded document transfer and exact ownership recovery. A separate opt-in
runtime provides companion targets, a control registry, staged editor and shell
adapters, and durable workflows. The managed process queue runs trusted commands,
with independent resource admission. It does not authorize arbitrary browser
protocol calls. Keep those trust domains separate. See the [source map and
prior audit](../RESOURCE-AWARE-RUNTIME.md) and [ownership decisions](../decisions/001-coordination.md).

* Keep the focus, popup, capture and human control gates inside the browser.
  The native messaging host already serializes capture under memory pressure.
  A second general-purpose relay would duplicate identity and recovery state.
* Remove blocking power sampling from dispatch. Measure the delay of another
  control request during a slow sample. Hold the existing FIFO policy constant.
* Resolve natural language to a small set of authorized actions outside the
  browser. Validate each candidate against the current element, grant, isolated
  document, control epoch and single-use screenshot at execution. Never send
  executable code or caller selectors through MCP.
* Compare semantic, image and combined observations on the same tasks. Reuse
  only a validated choice of action. Never treat cached text, a screenshot or
  a model's success report as an execution grant or proof of a website effect.
* Give each server collection attempt a separate disposable sandboxed browser.
  Bound egress at the network and browser layers. Persist leases and outcome
  metadata separately from short-lived private task data. Preserve uncertainty
  after an interrupted dispatch and require evidence for any reconciliation.

## Resume discipline

Read `git status -sb`, recent commits and the latest inventory first. Check any
running worker and its private queue before resuming an interrupted job. Never
repeat an uncertain action. Recreate the disposable fixtures from source.
The personal installation, real browser and existing ignored evidence are
outside the test boundary. A final review must revisit every partial or blocked
row and retain the failures, including events that pass on a later run.

## Integration checkpoint · 19 December 2026

Use the inventory as an acceptance ledger. The current source adds the typed
`agentlane/platform` entry point, one-use environment grants, separate popup
consent, application predicates, exact operator actions, constrained model
adapters, bounded collection and extraction, checkpoint reconciliation and a
sandboxed worker queue. Eight personal MCP names are preserved. Read
[the machine inventory](capabilities.json), [session semantics](SEMANTICS.md),
[objective checkpoints](CHECKPOINTS.md), [fleet operations](OPERATIONS.md) and
[the deployment envelope](DEPLOYMENT.md). All commits are local.

* `6894a91` passed `npm run typecheck`, `npm run check:platform` and CLI tests.
  `74ad5e7` added queue-enforced capacity, disposal and attempt-bound reconciliation.
* The scoped Chrome fixture verified one accepted receipt, zero unauthorized
  effects, forged/stale decisions, revocation while queued and human takeover.
  An initial test raced the popup refresh. The new test directly verifies the
  concurrent settings refusal before waiting for the view to update.
* [Shared trials](SHARED.md) recorded 16/16 exact effects. [Paired responsiveness](RESPONSIVENESS.md)
  recorded 54/54 with no unexpected activation. Host load and a concurrent
  download limit interpretation. These headless tests omit physical controls.
* [Browser comparisons](COMPARISON.md) retain both timing cohorts, including
  AgentLane's slower results. [Local models](LOCAL-MODELS.md) records wrong
  selections and extractions. A revised extraction prompt regressed and was
  reverted. Two demo models give no production accuracy guarantee.
* The first integrated `npm test` ran all 327 tests with local native helpers.
  One AppKit observation failed to render under load. Preserve this result
  and check targeted plus full reruns before making any passing claim.
* Remaining work includes explicit negative browser fixtures, cache and
  autonomous recovery measurements, virtual desktop qualification, service
  deployment review, docs, refreshed assets, packaged checks and an independent
  review of all acceptance rows. No task used private accounts or installed a
  personal profile, native registration, skill or browser extension.

## Integration checkpoint · 19 December 2026, 22:47 UTC

The most recent integrated Node run passed 349 tests, with no skips or failures
on Darwin arm64 using the local native helpers. Earlier runs remain relevant.
An AppKit render timed out under load. A later run refused an editor operation
while its pressure sample was cold. The next integrated attempt passed those
cases but hit a 100 ms child lease and a transient macOS process-group visibility
error. See changes `a6d9b99`, `dcdc0ac` and `1c5adc7`. The current tests
bound concurrency to four files and preserve actual process death and effect
assertions.

* Protocol v2, `27c7229`, binds scoped Chrome authority to exact documents,
  including same-document changes. The [authenticated fixture](SAFETY-TESTS.md)
  verified one draft and one approved submission with no duplicate or forbidden
  effect. An allowed navigation that reached its first endpoint and was denied
  at the redirect remains uncertain. No retry was performed.
* `ff28d2c` adds exact one-use proposals. `d462451` preserves acknowledged
  receipts and pending verification. `92d4799` persists objective budgets
  and exact inference reservations. All 29 focused session and checkpoint
  cases passed, including a killed model caller.
* See [admission measurements](ADMISSION-REFILL.md), [cache decisions](REUSE.md),
  [virtual desktop trials](VIRTUAL-DESKTOP.md), [the 34-job worker trial](FLEET-SOAK.md)
  and [sandboxed HTTPS](DEPLOYMENT.md). These are separate measurement boundaries.
* The first integrated Chrome pass at `b104f1e` covered setup and bridge
  recovery, picker behavior, 30 renderer rounds, iframe and history recapture,
  document-policy denials and interrupted effects. Continue through lifecycle,
  reliability, the platform suite and an extracted build. The local transient
  report is under `artifacts/platform/browser-v2-checks/`.
* Finish the SDK guide, operating examples, compatibility and enforcement review,
  sustained worker trial, local static-site validation and packaged gates.
  Review unresolved inventory rows with a fresh independent reviewer. Do not
  change installed state, upload a package or treat this checkout as published.

## Integration checkpoint · 19 December 2026, 23:21 UTC

* The first extracted trial passed eight of ten suites. [Boundary diagnostics](BOUNDARIES.md)
  retain an intermittent failed owner after a blocked form. The concurrent
  scoped fixture revision exhausted its query allowance while exercising new
  charged refusals. The corrected allowance and exact changed-marker and approval
  tests passed in `9e103eb`. Packaging now rejects nested provenance confusion,
  linked sources and drift, with eight focused tests at `01a44cd`.
* [Model accounting](MODELS.md) verified the pinned calculator with sockets
  forbidden. [Queue retention](FLEET.md) verified purge, an older reader and
  independent backups. [Bounded viewport steps](SEMANTICS.md#reaching-offscreen-content)
  verified two independent offscreen actions with exactly two server effects.
  Setup validated optional consent v2, preserving the prior visual disclosure.
  Forty-nine targeted SDK, broker, grant and worker tests passed along with
  type, capability and site checks at `97228f7`.
* Continue with network isolation for the worker, controlled HTTPS endurance
  evidence, file-control regression verification, the SDK guide and source entry
  points. Rerun the full packaged candidate and independent inventory audit after
  integration. Previous extracted ZIPs predate the updated consent and controls.
  No push, install, publication or physical desktop observation was performed.

## Integration checkpoint · 20 December 2026, 00:31 UTC

The original AppKit timeout was reproduced in 3 of 30 requests. The
[CoreText replacement](APPKIT.md) at `07a855c` passed 60 repeated calls and
eight MCP control scenarios at the same three-second cap. Rebuild the
checkout's native helpers for final tests. Do not change the installed helper.
`68ef1a7` tightened isolated approval expiry and bound the dynamic condition.
`f254ee5` rechecks tab and document authority on observation return.
`6a50dff` added private, one-shot fleet metrics. The [model routing trials](LOCAL-MODELS.md)
retained the wrong effects and the first interrupted run. No general-purpose
router was inferred from this sample.

* The earlier combined worker matched 20 critical and 601 high package
  findings. Do not deploy that image. The locked [worker and gateway](IMAGES.md)
  recipe at `15d2906` passed both package scans with Trivy 0.77.0. The Linux
  arm64 sandbox and private HTTPS fixture passed. The amd64 binary refused
  Docker user-mode emulation. Native amd64 remains unqualified. Run the
  [release checks](RELEASE.md) again for the final candidate and refresh the
  advisory DB once it reaches its next update.
* The [earlier trial](PRIVATE-ENDURANCE.md) writes its synthetic running
  report to `docs/platform/results/private-endurance.json`. Preserve that live
  file. A separate 15-hour trial began on 20 December at 00:14:59 UTC,
  revision `7ef94ec`, targeting 300 cycles with 180 seconds between starts.
  It writes `artifacts/platform/al-private-501b6992-197d-4cf0-90d6-c58bc846e097-endurance.json`.
  Its raw log is `artifacts/platform/candidate4-sustained.log`. Verify both
  reports, their exact independent request ledgers, exits, host gaps and
  cleanup before recording endurance results. Do not relaunch interrupted
  objectives without reconciliation.
* Continue with SDK usage, examples, public documentation, security and
  integration review. Rebuild store assets and inspect actual rendered output.
  Rebuild the packaged extension after all extension changes. Retest archived
  source outside the checkout, including type declarations, release checks,
  scans and a full serial browser pass. Update every remaining inventory row
  and commission an independent final audit. No releases were published.

## Integration checkpoint · 20 December 2026, 01:34 UTC

Start from the 42-row [inventory](inventory.json). Source qualification at
`1e48902` uses a separate private checkout. The integrated extension contains
22 files and has SHA-256
`cf4f3e9adef3bd64ab8d99c94617b5cdf6f4c3f4b51429d16ad68cc59986bb2e`.
This is a local candidate. Confirm a fresh digest after further changes.
Do not install or publish the build.

* [Stagehand evidence](STAGEHAND.md) distinguishes the annotated tag object
  from its peeled release commit. The [paired model comparison](MODEL-COMPARISON.md)
  retains the failed assertion in the first run, incorrect choices and both
  incorrect venue extractions. New scoped reads default to zero roles. The
  [objective example](../../examples/try-objective.mjs) verifies two site
  effects, proceeds through a narrow projection and reopens a completed run.
  [Retirement](CHECKPOINTS.md) preserves permanent replay exclusions.
* The [minimum runtime](MINIMUM-NODE.md) passed 428 tests in its recorded
  snapshot. On this Mac, identical Node binaries and synthetic scripts could
  stall when launched from Desktop by Chrome. Use a private checkout and
  runtime outside protected folders. Do not change security settings, trust
  attributes or timeouts. The installer and doctor now give advisory warnings.
* The [Python client](PORT.md) passed with arm64 and translated amd64 clients
  on the extracted bundle. The [network fixture](NETWORK-TESTS.md) and
  [full-system amd64 guest](AMD64.md) have distinct qualifications. Native
  amd64, a real multi-tenant deployment and physical macOS remain unverified.
* The website and consent captures are current. `npm run test:site` verified
  12 local layouts and keyboard controls. `npm run package:site` emitted 33
  public members. Never serve the repository root or include private artifacts.
* At 01:30 UTC the two private trials above were running with 55 and 26
  completions and no recorded failures. Preserve the first report until exit.
  Do not infer endurance from this intermediate count. Review final ledgers,
  scheduling gaps, resource samples and cleanup. Requalify the release images
  separately because both trials use earlier revisions.
* Continue the integrated browser and source-archive rehearsal, deployment
  and image checks, user entry points, current security evidence and final
  review. Refresh the inventory after each verified change. Preserve failed
  trials and record the precise scope of every claim.

## Integration checkpoint · 20 December 2026, 02:20 UTC

* The [43-item inventory](inventory.json) covers the new [record API](RECORDS.md)
  and two tested paths to explicit grant revocation. See `d6af3bc` for 20
  synthetic article cases. Two fixture setup failures and a hidden suffix
  failure are retained. The matching personal, isolated and synthetic queue
  results have zero inference calls. The public worker needs a fresh private
  [Compose trial](RECORDS-COMPOSE-TEST.md) on current images.
* `ff110cd` prevents stale setup drafts from restoring withdrawn SDK access.
  `8714d92` binds even unused tickets to the broker and settings revision.
  The first test revision reused an already occupied connection and a
  duplicate variable name. The corrected protocol tests passed 34 cases.
  Four Chrome suites passed on a development bundle before the final
  settings notification ordering change. Requalify after integration.
* `2c06418` fixes deadline extension, duplicate dispatch, transitive blocking
  and terminal age. See the [timing results](FLEET.md). The [scalar study](EXTRACTION-STUDY.md)
  used a fake adapter for preflight. Real model coverage needs a separate run.
* The earlier `1e48902` integrated preparation passed 445 of 446 Node checks.
  The missing website asset in the synthetic syntax fixture was corrected in
  `8a94640`. Nineteen of twenty packaged suites passed. The browser workflow
  failed on unsettled navigation. `45b65ed` passed two targeted repeats.
  Rebuild from a private staging checkout for the next complete rehearsal.
* At 02:13 UTC the two private endurance trials remained in progress at 76
  and 40 cycles. Only their final checked ledgers can establish results.
  Continue with emergency browser control, event receipts, docs, store
  previews, independent release verification and the final audit. Nothing
  was installed in a personal profile, published, deployed or pushed.
