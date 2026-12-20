# Platform implementation checkpoint

This is a local source effort. Start with [the inventory](inventory.json), the
[Stagehand comparison](STAGEHAND.md), the [research notes](RESEARCH.md) and the
[threat model](THREATS.md). A recorded passing test only covers its stated scope.
The version in source is 0.2.0. No store submission, push or personal setup is part
of this work.

## Current checkpoint · 20 December 2026, 08:16 UTC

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
