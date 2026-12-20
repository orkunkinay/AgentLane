# AgentLane 0.2.0 source review

**20 December 2026 · local candidate.** The browser and worker checks cover
specific synthetic workloads. The personal route is for trusted local clients
sharing an account. The worker route is for isolated, allowlisted collection.
There is no general production certification or public release.

The [inventory](inventory.json) maps all 24 requested sections to 48 records.
Its statuses apply to the acceptance text and limitations together. The
[capability matrix](STAGEHAND.md) compares the baseline at `853520d` to the
implemented alternatives. The [paired trials](COMPARISON.md) include a slower
AgentLane median. The [local model tests](MODEL-COMPARISON.md) include failed
extractions. Neither result supports a general superiority claim.

## Independent review and corrections

Separate read-only reviews covered checkpoint handling, browser selection,
release integrity and remaining inventory. The integration review through
`bbf824b` revisited the corrected defects and the results of unsuccessful
runs. A further review examined `acb9dfc`, `f876f9c` and `3e4b250`. These were
independent implementation reviews within this project, with no external
penetration test or publisher audit.

| Finding | Correction and evidence |
| --- | --- |
| A checkpoint cleanup error could mask an uncertain dispatch. | `c2e4289` and `b4c265d` keep the checkpoint fenced and preserve the primary outcome. See [checkpoint behavior](CHECKPOINTS.md), [store regressions](../../test/platform-checkpoints.test.js) and [session regressions](../../test/platform-session.test.js). |
| A resumed click could bring the shared window forward. Rejecting the click alone also blocked valid handback. | [Reproduced and corrected](TAKEOVER-SCOPE.md). Dispatch requires an unselected target. Handback verifies the workspace start document and returns to it before resuming. Three consecutive private display trials passed. |
| The selection review lacked a passive capture check. | [Selected observation evidence](results/selected-observation.json) covers the read-only case, focus changes and withheld pixels. [Delayed sharing](results/offer-readiness.json) separately checks that a loading page cannot be offered early. |
| One five-owner run hit a shared limit before dispatch. | The [20-run ledger](VIRTUAL-EDITING.md) retains the refusal. The paired control and candidate each completed 120/120 effects. The pacing change preserves limits. The result is a tie. |
| Release instructions allowed installation before checking extraction. The status checkpoint was stale. | [Release steps](RELEASE.md) require a trusted external verifier and independently expected revision. The [checkpoint](CHECKPOINT.md) separates completed checks from deployment work. |
| Review of the raw local logs found exit zero with no verifier output on an aliased path. | The [follow-up](INTEGRATION.md#verifier-invocation) includes the failed assumption, re-extractions, command regression and a CI receipt requirement. Both Node versions returned equal positive receipts for the corrected build. |

The reviewed runtime is `f876f9c1111c9fe0610f947e472a89ec7be63e2f`.
The [release checks](results/release-checks.json) bind tests and archives to
that revision. Node 22.13.0 passed 758/758 in the checkout and Node 24.18.0
passed 758/758 in the extracted tree. The [personal matrix](PERSONAL-MATRIX.md)
passed 40/40 on the same extension bytes. All [31 extracted browser and
example cases](results/qualification-31-final.json) passed. See [integration
evidence](INTEGRATION.md) for prior failures. The local delivery receipt lists any subsequent
documentation and evidence changes. Authenticate the delivered archive
independently before use.

## Remaining limits and release decisions

| Record | Evidence and boundary |
| --- | --- |
| OWN-02 | [Private desktop editing](VIRTUAL-EDITING.md) recorded no unexpected focus, clipboard, pointer or foreground changes in the sampled runs. Physical macOS input, Spaces, native dialogs and other applications need the [controlled human protocol](../VALIDATION.md). No personal desktop was recorded. |
| HOST-02 | [Split-arm64 trials](SPLIT-ENDURANCE.md) used a private TLS fixture and actual CLI workers. [AMD64](AMD64.md) passed a bounded full-system emulation smoke. Native AMD64 and deployment-specific scaling, credentials and tenant isolation require operator tests. |
| SEC-008 | [Network denial](NETWORK-TESTS.md) and [resolver fixtures](RESOLVER.md) cover controlled namespaces. Live egress, DNS, firewall policy and separation of untrusted principals require verification on the destination host. |
| BENCH-02 | Scripted adapters and local inference measure task truth, calls, reuse and failures. No paid inference, real invoices or physical interference rates were measured. |
| SEC-015 | The design uses local connections and private queues. It deliberately omits a remote relay and public debugging service. |
| REL-01 and SEC-014 | [Image package scans](IMAGES.md) reported no high or critical matches on the recorded snapshot. Hosted CI, independent publisher authentication, deployment and store review remain separate. Rescan before release. |

No additional concrete high or critical issue was identified in the reviewed
scope after the corrections. Keep the [threat model](THREATS.md) and
[security assumptions](../../SECURITY.md) with the deployment. Do not expose
local sockets or shared personal profiles to unrelated tenants. Preserve
unknown outcomes until an authorized operator reconciles independent evidence.
