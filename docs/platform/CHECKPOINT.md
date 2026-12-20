# Platform implementation checkpoint

This is a local source effort. Start with [the inventory](inventory.json), the
[Stagehand comparison](STAGEHAND.md), the [research notes](RESEARCH.md) and the
[threat model](THREATS.md). A recorded passing test only covers its stated scope.
The version in source is 0.2.0. No store submission, push or personal setup is part
of this work.

## Current checkpoint · 20 December 2026, 05:45 UTC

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
