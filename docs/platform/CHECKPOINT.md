# Platform implementation checkpoint

This is a local source effort. Start with [the inventory](inventory.json), the
[Stagehand comparison](STAGEHAND.md), the [research notes](RESEARCH.md) and the
[threat model](THREATS.md). A recorded passing test only covers its stated scope.
The version in source is 0.2.0. No store submission, push or personal setup is part
of this work.

## Current checkpoint · 20 December 2026, 07:36 UTC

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
