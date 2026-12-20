# Earlier development checkpoints

These notes describe earlier revisions. Follow [the current checkpoint](CHECKPOINT.md) for open work and qualification limits.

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

## Integration checkpoint · 20 December 2026, 04:01 UTC

[Earlier notes](DEVELOPMENT-LOG.md) preserve prior failures and revisions.
Review [integration results](INTEGRATION.md), [40 Chrome cases](PERSONAL-MATRIX.md),
[article collection](RECORDS-COMPOSE-TEST.md), [real local inference](EXTRACTION-STUDY.md)
and [profile lifetime](TEARDOWN.md). Production qualification remains open.

1. The `d2a74c5` rehearsal passed 567/568 Node tests. A parent fixture
   hit a SQLite writer between the peer edit and its takeover. `c6fd43e`
   groups both writes under the existing bounded admission and injects
   actual contention. Targeted tests and all 24 browser cases passed.
   Run the expanded [26-case suite](QUALIFICATION.md) again on fresh archives.
2. Three private synthetic [endurance](PRIVATE-ENDURANCE.md) runs started
   at 23:41, 00:14 and 03:38 UTC. At this checkpoint they had completed
   130/240, 76/300 and 8/240 cycles. Verify progress from the running
   controller and latest reports before doing anything. The first run
   updates `results/private-endurance.json` in place. Keep it unstaged
   until it ends. The other two use ignored
   `artifacts/platform/al-private-*-endurance.json`. Reconcile all exact
   ledger counts, controller exits, gaps, resource peaks and project removal.
   No restart or replay of uncertain effects.
3. Complete weighted scheduling, pressure, model-scope and runner tests.
   Repeat image, transfer and archive checks on the resulting sources.
   [Emulated amd64](AMD64.md) hit the 3 GiB outer memory limit during
   collection. Reserve sufficient headroom on a dedicated engine before
   retrying. Do not disrupt unrelated containers.
4. Verify both archives outside Git, minimum supported Node, site, SBOM,
   dependency signatures, security scans, examples, migration and rollback.
   Update [the implementation inventory](inventory.json) and get a fresh
   independent audit. Address actionable findings and rerun affected tests.
   Physical macOS validation needs controlled human participation.
   Keep public delivery, personal profiles and credentials out of qualification.

## Integration checkpoint · 20 December 2026, 05:45 UTC

[Earlier checkpoints](DEVELOPMENT-LOG.md) and [integration results](INTEGRATION.md)
retain previous failures. Qualification is still open.

1. `faba3a4` passed 632/632 Node tests and 27/28 browser cases. `c7c8857`
   moved the projection fixture inside the SDK's bounded post-navigation
   read path while checking the raw broker response and exact denials.
   The ordinary and forced late cases passed, with one and two reads.
   A fresh `e4e87b4` build passed 647/647 Node tests without skips. Its
   [28-case rehearsal](QUALIFICATION.md) is running.
2. `720cead` is the latest [worker build input](results/storage-images.json).
   A rejected duplicate start lost the gateway lock on both Darwin and
   Linux. The correction [passed three times on each](NETWORK-TESTS.md#concurrent-gateway-startup).
   Repeat scans near release. Preserve the frozen APK sets, sandbox,
   owner-only tmpfs and per-tenant network boundary.
3. Three [endurance runs](PRIVATE-ENDURANCE.md) are active. At 05:45 UTC
   they had completed 182/240, 110/300 and 42/240 cycles. The first writes
   `results/private-endurance.json`. Keep it unstaged until it finishes
   near 07:42 UTC. The others write private `al-private-*-endurance.json`
   files under `artifacts/platform`. Verify exact ledger totals, exits,
   gaps, resource limits and cleanup. Never replay uncertain effects.
   Qualify the final image separately. Keep the prior [amd64 limit](AMD64.md)
   visible and repeat the smaller offline guest only with sufficient memory.
4. [Scoped observation](ACTION-SCOPE.md), [weighted fairness](FAIRNESS.md),
   [absolute deadlines](FLEET.md), [restore hazards](BACKUPS.md) and
   [privacy checks](OBSERVATION-PRIVACY.md) have focused results.
   Continue the independent application receipt experiment, offline
   resolver exercise and stopped-queue snapshot tool.
5. Verify source and extension archives outside Git, minimum Node, website,
   examples, upgrade and rollback, notices, SBOM, signatures and scans.
   Update the [inventory](inventory.json), run an independent audit and
   address actionable findings. Physical Mac validation requires controlled
   participation. Public release and installation remain separate decisions.

## Integration checkpoint · 20 December 2026, 06:15 UTC

[Earlier checkpoints](DEVELOPMENT-LOG.md) and [integration results](INTEGRATION.md)
retain previous failures. Qualification remains open.

1. The clean `e4e87b4` checkout passed all 647 Node tests and all 28 cases
   after a prior raw projection refusal. `3d18fa5` adds both application
   verification paths to [the 30-case rehearsal](QUALIFICATION.md).
   A new private clean build is in progress.
2. [Receipt rules](REVIEW-RECEIPTS.md#application-verification) require a
   scoped operator callback, a trusted review and the exact visible marker.
   Both browsers passed three independent trials at `7e8ca41`. Chrome also
   passed after broker negotiation at `3c15521`. The [snapshot procedure](BACKUPS.md)
   and [real Linux resolver fixture](RESOLVER.md) have focused results.
3. The latest [worker image inputs](results/storage-images.json) are at
   `720cead`. Repeat scans near release. Preserve pinned packages, sandbox,
   private tmpfs and tenant isolation. The [amd64 guest memory failure](AMD64.md)
   remains open. Only run a smaller offline guest if resource headroom permits.
4. At 06:14 UTC three [endurance trials](PRIVATE-ENDURANCE.md) had completed
   197/240, 120/300 and 52/240 cycles. Keep `results/private-endurance.json`
   unstaged until the first finishes near 07:42 UTC. The others write private
   `al-private-*-endurance.json` files under `artifacts/platform`. Verify
   ledger totals, gaps, exits and cleanup. Qualify the current image separately.
5. Verify source and extension archives outside Git, minimum Node, website,
   examples, upgrade and rollback, notices, SBOM, signatures and scans.
   Update the [inventory](inventory.json), run an independent audit and
   address actionable findings. Physical Mac validation requires controlled
   participation. Public release and installation remain separate decisions.

## Integration checkpoint · 20 December 2026, 07:00 UTC

[Earlier checkpoints](DEVELOPMENT-LOG.md) and [integration results](INTEGRATION.md)
retain earlier failures. Qualification remains open.

1. The clean `3d18fa5` checkout passed 675 Node tests and 29 of 30 cases
   in [the rehearsal](QUALIFICATION.md). The outstanding setup race was
   corrected at `4c1969c`. The packaged extension passed three focused popup
   series. Update qualification to include the concurrent receipt test.
2. Both Chrome runs at `53606f5` with the `ec11afb` race fixture produced two
   POSTs for a single protected key. The broker reservation at `4267ff5`
   reduced this to one while allowing both independent operations in two
   runs. `164926d` retains the conflicting step across objective restarts.
   `46ed826` renews optional consent and requires the matching extension.
   Verify the candidate in fresh private builds, record outcomes and update
   the privacy and setup captures.
3. [Three bounded restart trials](RESTART.md) each produced two automatic
   restarts and one request per job. One unknown reservation stayed held.
   The [image inputs](results/storage-images.json) are at `720cead`. Repeat
   scans near release. Preserve sandbox, private tmpfs and tenant isolation.
   The [amd64 guest failure](AMD64.md) needs a smaller offline test if host
   resource headroom permits.
4. At 07:00 UTC three [endurance trials](PRIVATE-ENDURANCE.md) had reached
   219/240, 135/300 and 68/240 cycles. Keep `results/private-endurance.json`
   unstaged until the first finishes near 07:42 UTC. Later trials write to
   `artifacts/platform/al-private-*-endurance.json`. Verify ledger totals,
   gaps, exits and cleanup. Qualify the current image separately.
5. Run the mixed SDK and MCP private [virtual desktop](VIRTUAL-DESKTOP.md)
   fixture. Verify source and extension archives outside Git, minimum Node,
   website, examples, upgrade and rollback, notices, SBOM, signatures and
   scans. Update the [inventory](inventory.json), run an independent audit
   and address actionable findings. Physical Mac validation requires controlled
   participation. Public release and installation remain separate decisions.

## Integration checkpoint · 20 December 2026, 07:36 UTC

[Prior checkpoints](DEVELOPMENT-LOG.md) and [integration results](INTEGRATION.md)
retain earlier failures. Qualification is in progress. Do not install or publish.

1. Both pre-fix browser trials duplicated one protected application effect.
   [Five patched trials](results/receipt-race.json) retained one shared
   effect and two independent ones. SDK v4 consent, `scopedReceipts:2`,
   privacy copy, setup capture and twelve local website previews are current.
2. [Mixed Xvfb trials](VIRTUAL-DESKTOP.md#mixed-workloads-and-capture-admission)
   exposed rate refusals during fill and typing. `0232a9f` and `a69d6d1`
   pace observations before dispatch. The latter passed 12 trials. Compare
   read-only bursts using `6657132` against `07455d3` and `a69d6d1`.
   Physical macOS input and Spaces still need controlled human participation.
3. Clean `a69d6d1` passed 698 of 700 Node tests. `8b2883a` batches creation
   of completed editor jobs and passed three targeted runs. Check private
   process group cleanup after TERM and rerun the full suite. Its 31-case
   [browser qualification](QUALIFICATION.md) is in progress.
4. At 07:36 UTC the private worker trials were at 238/240, 148/300 and
   80/240. Keep `results/private-endurance.json` unstaged until the first
   finishes and the ledger, gaps, exits and cleanup are verified. Subsequent
   reports are under `artifacts/platform/al-private-*-endurance.json`. Test
   the current `720cead` image separately. Keep the [restart](RESTART.md)
   evidence and [amd64 failure](AMD64.md). Check host headroom before one
   smaller offline guest qualification. Refresh scans near release.
5. Recheck the personal matrix, Node minimum, offline archive, SDK examples,
   migration and rollback, extension, website, notice, SBOM and signatures.
   Update the [inventory](inventory.json) and arrange independent review.
   Reopen and address actionable findings before release qualification.

## Integration checkpoint · 20 December 2026, 08:16 UTC

[Prior checkpoints](DEVELOPMENT-LOG.md) and [release rehearsals](INTEGRATION.md)
retain failures. Source qualification continues. Keep all work local.

1. `a69d6d1` passed all 31 qualification cases. Two Node failures led to
   `8b2883a` and `164ccf3`. [Mixed virtual desktop trials](VIRTUAL-DESKTOP.md)
   passed 12/12 after pacing fixes. Read bursts and failed attempts are retained.
   No physical macOS claim. `c2e4289` preserves uncertain operations even on
   checkpoint cleanup failure.
2. [Both field comparisons](VERIFY-FIELDS.md) passed their 24 fixture checks.
   Report the stricter isolated pair failure too. `498de25` now rejects unknown
   mutation options before input. Verify the revised `examples/event-details.mjs`
   and its packaged copy during qualification.
3. Personal matrix `c2e4289` passed 39/40. The cause of an early response
   in the queued cancellation case is unknown. Six targeted runs with
   `0545c24` passed and the matrix rerun reached case 31. Keep both reports.
4. Phrase studies at `5d4e499` and `abac1b1` stopped in case one. The latter
   has unknown effects. Three trials at `4bbd5e4` passed. `0377e3a` records
   bounded failure stages and effect counts. A deliberate missing-engine
   trial refused before launch. Verify and record all runs. Independent
   ambiguity cases were frozen at `0c56fe6` before designing the comparison.
5. [Historical combined](PRIVATE-ENDURANCE.md) trial passed 240/240.
   At 08:16 the split, protected and locked arm64 runs reached 161/300,
   93/240 and 13/240. Check every `artifacts/platform/al-private-*-endurance.json`
   against its worker ledger, gaps, exit code and resource cleanup. Check
   available Docker VM memory before one guarded offline x64 rehearsal of
   the locked image. Retain the [prior failure](AMD64.md).
6. Repeat full Node and browser checks, verify offline extracted packages,
   Node minimum, upgrade and rollback, CI inputs, notices, site, SBOM,
   [inventory](inventory.json) and refreshed security scans. Arrange
   independent review and address actionable findings before qualification.

## Integration checkpoint · 20 December 2026, 08:49 UTC

Release blocked. The [two-owner handback experiment](TAKEOVER-SCOPE.md) observed a press raising an unfocused lane window on the selected tab. The remaining release and click were fenced. `03b2254` now refuses effects on selected or unknown tabs, including activation during the last tab read. Validate the guard in the private window manager, then make explicit handback and optional staging safe for background input. Requalify after changes. No physical desktop observer or personal profile.

The [40-case matrix](INTEGRATION.md) recovered on instrumented reruns after a waiter failure. [Returning fields](VERIFY-FIELDS.md) reduced redundant reads but missed one latency criterion. [The local ambiguity trial](AMBIGUITY.md) rejected the experimental classifier. Retain failures and avoid general cost or success claims. `fdc682c` made the private editing observer reviewable. Run the [predeclared editing cohorts](VIRTUAL-EDITING.md).

Keep the three private ARM endurance runs intact through their scheduled exits near 15:16, 15:39 and 17:46 UTC. Inspect every cycle, loss and cleanup. Check available memory before the offline AMD64 guest. Review source extraction integrity before installation, rebuild and qualify extracted archives, refresh package and image security checks, then commission independent inventory review. No push, release or installation. See the [prior checkpoints](DEVELOPMENT-LOG.md) and [inventory](inventory.json) for the exact remaining gates.

## Integration checkpoint · 20 December 2026, 17:04 UTC

The [shared-window failure](TAKEOVER-SCOPE.md) was reproduced, fenced and corrected. All three private Xvfb handback trials passed at `525363b`. The usual window retained focus after switching back. The guard also applies to capture staging. No physical macOS desktop observer was run.

The 15h and 12h split trials finished at [300/300 and 240/240](SPLIT-ENDURANCE.md) with independent ledgers, recovery and cleanup. The private locked-image arm64 run started at 07:45:35 UTC and needs its final 240-cycle ledger and cleanup check around 17:46. Do not restart it. AMD64 emulation is gated on measured VM memory and remains unqualified.

`525363b` passed 754 Node tests and offline source extraction with format 2 verification, but its browser qualification passed 30/31. The file fixture now uses the actual popup and passed its targeted test at `191233e`. The [editing protocol](VIRTUAL-EDITING.md) found a shared pre-dispatch denial. `11afecf` is being evaluated on the frozen paired protocol. The 40-case personal matrix is running at `1c22a88`.

Independent review requested the pre-install verification step, now in [the release guide](RELEASE.md). Refresh worker image advisories, finish qualification of the final candidate and its extracted archive, record evidence, review coverage and repeat independent review. No push, public deployment, real-profile setup or installation. See [inventory](inventory.json) and [older checkpoints](DEVELOPMENT-LOG.md).

## Integration checkpoint · 20 December 2026, 17:22 UTC

The fixed handback passed [three private trials](TAKEOVER-SCOPE.md), including the witnessed return to an inactive tab. [Selected observation](results/selected-observation.json) and [virtual editing](VIRTUAL-EDITING.md) have separate records. The [personal matrix](PERSONAL-MATRIX.md) is now 40/40. No physical macOS input test ran.

`9cd0f7b` passed 757 tests on Node 24 and produced identical extension and source ZIPs on Node 22.13 and 24.18. The source passed trusted external verification and offline installation. Its 31-case extracted qualification and the latest minimum-Node test suite still need their receipts. The corrected [release guide](RELEASE.md) places verification before installation.

The [15h and 12h runs](SPLIT-ENDURANCE.md) and the [bounded AMD64 emulation](AMD64.md) passed. All four [image inventories](results/current-images.json) were rescanned. The locked arm64 run started at 07:45:35 UTC and needs its final 240-cycle ledger, exit and cleanup check around 17:46. Do not restart it. Native AMD64 and live public networking remain unqualified.

Finish [inventory](inventory.json) review, record independent review findings and verify the delivery bundle. No push, publication, real-profile setup or installation. See [earlier checkpoints](DEVELOPMENT-LOG.md).

## Integration checkpoint · 20 December 2026, 17:39 UTC

The [independent review](FINAL-AUDIT.md) covers all 48 inventory records and the follow-up on aliased CLI paths. `f876f9c` passed 758 tests on both Node 22.13 and Node 24.18. Both external verifier receipts matched 1,033 files. The [earlier CLI evidence was corrected](INTEGRATION.md#verifier-invocation). No runtime changes since that build.

The [personal matrix](PERSONAL-MATRIX.md) passed 40/40 on identical extension bytes. The extracted 31-case run at `9cd0f7b` passed. A repeat on `f876f9c` is underway. Preserve its complete result. The [15h and 12h worker ledgers](SPLIT-ENDURANCE.md) passed. Do not restart the locked 10h run. Collect its final 240-cycle ledger and clean exit around 17:46 UTC.

Next, link both results and verify the final source delivery against `f876f9c`. [Remaining limits](FINAL-AUDIT.md#remaining-limits-and-release-decisions) include physical macOS participation, hosted CI, native AMD64, live egress, hostile tenants and real provider billing. No push, publication, real-profile setup or installation. See [earlier checkpoints](DEVELOPMENT-LOG.md).
