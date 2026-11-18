# Comparative infrastructure measurements — 18 November 2026

These are disposable synthetic-browser experiments, not a universal product ranking.
Historical AgentLane-only results in neighboring directories are unchanged.

## Reproduce

```sh
npm run benchmark:all
# Match the primary measured campaign:
npm run benchmark:performance -- --competitors agentlane,playwright-mcp,chrome-devtools-mcp,stagehand,browser-use --clients 1,2 --trials 10 --seed 20261118
```

See [the guide](../../../benchmarks/README.md) for prerequisites, offline preparation,
filters, fault semantics and implementation limitations. Each dataset includes its
actual source hashes, commit, configuration and environment in metadata.json.
Artifact and source revisions are pinned in the tracked competitor/dependency locks.
Home/workspace paths in these exports are redacted; values, timings, failures and
source hashes are retained. No personal screenshots, cookies or desktop identifiers
are included. Reports were regenerated from the exported raw rows with the current
reporter; each trial's recorded source hashes identify the measured implementation.

## Primary campaign

[Interactive report](measured/comparison.html) · [raw trials](measured/raw-results.json)
· [statistics](measured/summary.json) · [environment](measured/metadata.json)

150/150 trials passed: five runnable implementations × ten independent trials for
performance at one client and screenshots at one/two clients. Hardware: Apple M4 Pro,
24 GiB RAM, Darwin 24.5.0, Node 24.18.0, Chrome for Testing 159.0.8154.6; Browser Use
used Python 3.13.0. The measured source commit was `834deed`.

Screenshot medians below are medians of ten independent **trial medians**, in ms;
brackets give the seeded 1,000-resample percentile-bootstrap 95% interval. Each trial
starts fresh browser/profile/framework processes. Repeated requests within a trial
are correlated and do not increase the independent sample count. Zero observed failures
in ten trials still permits a Wilson upper 95% failure bound of about 27.8%.

| Implementation / boundary | One client, ms | Two clients, ms |
| --- | --- | --- |
| AgentLane / MCP | 180.12 [179.65, 182.13] | 271.72 [270.67, 272.43] |
| Playwright MCP / MCP | 27.81 [25.75, 31.25] | 30.00 [25.38, 32.03] |
| Chrome DevTools MCP / MCP | 15.76 [15.35, 24.43] | 20.89 [17.91, 28.68] |
| Browser Use / native REPL bridge | 30.92 [15.42, 31.86] | 27.22 [24.86, 28.02] |
| Stagehand / native SDK | 64.02 [48.58, 64.94] | 108.87 [100.01, 109.80] |

AgentLane is slower for this screenshot fixture. Its normal 150ms capture-settling
cost is included. Native SDK and MCP timings have different protocol boundaries and
must not be pooled into one ranking. Stagehand uses one SDK connection and independent
Page handles; its count denotes logical tasks, not independent SDK clients. Screenshots
are pixel-checked; observation types and payload sizes remain explicit in raw rows.

At two clients, maximum sampled browser-tree RSS across the ten trials was 1,092,896
KiB (AgentLane), 803,344 (Playwright MCP), 798,400 (DevTools MCP), 786,992 (Browser Use)
and 1,170,784 (Stagehand). Corresponding separate framework-process RSS maxima were
165,920 / 320,144 / 574,288 / 292,672 / 0 KiB. **Stagehand's SDK runs inside the
excluded harness worker: zero separate-process RSS is not zero overhead.** These
are process sums sampled every 250ms, not precise physical memory or a total-framework
memory ranking. Per-trial CPU-time deltas and process samples are retained. Startup
CPU before sampling, short-lived processes, FDs and debugger-session counts are not
fully measured. No leak or CPU-efficiency claim follows from these short runs.

## Independent five-task campaign

A subsequent [50/50-pass campaign](five-measured/comparison.html) ran ten independent
five-task trials per implementation with seed 20261119, source `1550ae8`, on the same
machine/browser. It is kept separate from the earlier source revision rather than
silently pooled. Reproduce:

```sh
npm run benchmark:performance -- --competitors agentlane,playwright-mcp,chrome-devtools-mcp,stagehand,browser-use --scenarios screenshots --clients 5 --trials 10 --seed 20261119
```

| Implementation / boundary | Five tasks: median ms [95% bootstrap interval] |
| --- | --- |
| AgentLane / MCP | 554.42 [551.86, 560.42] |
| Playwright MCP / MCP | 43.30 [42.26, 45.54] |
| Chrome DevTools MCP / MCP | 26.40 [22.55, 28.27] |
| Browser Use / native REPL bridge | 30.86 [29.97, 32.11] |
| Stagehand / native SDK, logical Page tasks | 190.67 [190.04, 205.13] |

These results show the screenshot cost scaling of these particular configurations;
they do not establish complete task throughput, independent SDK-client isolation or
performance during physical human activity. The [final smoke](final-smoke/comparison.html)
also passed all 15 jobs after child working-directory isolation.

## Supplemental campaigns

| Dataset | Actual outcome | Interpretation |
| --- | --- | --- |
| [all-smoke](all-smoke/comparison.html) | 57 PASS, 22 NOT_TESTED, 5 UNSUPPORTED | Seven configurations, one trial per selected job; three separate AgentLane lifecycle specialist suites passed. Not a powered comparison. |
| [devtools-verified](devtools-verified/comparison.html) | 6/6 PASS | Corrected exact URL routing at 5/10 clients, three trials each; underpowered. |
| [twenty](twenty/comparison.html) | 5/5 PASS | One 20-task screenshot trial for each runnable implementation; not independent Stagehand SDK clients. |
| [six-mutations](six-mutations/comparison.html) | 36/36 PASS | Six configurations × six mutation labels, actual disconnect before/after commit, server count one, no harness retry. Labels share one controlled HTTP primitive, not six real-world applications. |
| [real-faults](real-faults/comparison.html) | 14 probes PASS, 1 ERROR | Actual owned renderer/browser crash and tab close. PASS records a fault response, **not recovery**. Stagehand renderer read exceeded the 90s infrastructure deadline. |
| [stagehand-crash-checkpoint](stagehand-crash-checkpoint/comparison.html) | 1 ERROR | Separate 15s infrastructure test preserves OUTCOME_UNKNOWN before termination. It is not an independent repeat at the 90s deadline. |
| [focus-verified](focus-verified/comparison.html) | 5/5 PASS | One headed stationary-desktop trial per runnable tool, zero observed app/window/pointer/Space notifications; not physical-human acceptance. |

After renderer failure Playwright returned a PNG without the original client marker;
after tab closure Playwright and Browser Use returned images without that marker.
Other completed fault reads failed explicitly. Browser crashes returned explicit read
failures. These are recorded observations, not recovery, cross-agent exploitation or
product bugs without an applicable ownership contract. The harness never selects a
replacement target to improve a recovery score. AgentLane's optional capability-file
configuration separately reattached its exact surviving target on MCP restart;
other products' native logical-session restoration was not evaluated.

All runnable configurations reused a synthetic login in the same pre-authenticated,
disposable browser context. No cookie export/copy was used. This proves neither
personal/default-profile compatibility nor shared-authentication security isolation.
Document-origin refusal was exercised only for AgentLane's claimed selected-website
policy. Absent competitor policy is UNSUPPORTED, not a security failure. Full credential,
network/DLP, prompt-injection, permission and alternate-tool policy tests remain incomplete.

## Failed development experiments remain visible

The [pilots](pilots/) directory retains terminal rows and metadata, including errors.
These runs are not silently pooled into the primary campaign:

- `first`: private HOME changed Playwright's cache lookup; infrastructure browser
  startup errors, fixed by passing the explicit owned cache path.
- `second`: incorrect Stagehand SDK initialization and cleanup race; adapter defects.
- `third`: corrected five-implementation smoke passed 20 jobs.
- `scaling`: DevTools client 1 URL matched the prefix of client 10; adapter defect.
- `scaling-corrected`: first exact-token parser missed parenthesized titled page lists;
  adapter defect, fixed and regression-tested before the verified six-trial campaign.
- `focus`: incorrectly assumed CSS-resolution screenshots and bit-identical headed
  colors. Native outputs used DPR 2 and small color shifts. Corrected checks record
  resolution, actual RGB and error; tolerance 6 cannot overlap the fixture's distinct
  marker colors (minimum channel-distance 13). The earlier focus-transition observation
  remains causally unclassified, not a clean focus pass or attributed product failure.
- `stagehand-crash-retained`: repeated 90s renderer timeout; observation remained
  pending, motivating the pre-read checkpoint. No automatic replay occurred.

## Not established

Agent-Lanes was researched at its pinned revision but not installed or timed: its
installer makes desktop-wide launchd/virtual-display/Chrome-launcher changes. No safe
disposable adapter exists here. Playwright extension mode and DevTools autoConnect to
a personal default profile were not exercised. Real keyboard/mouse/Spaces/multi-monitor
participation remains pending. Forty clients, exhaustive modal/security/fault timings,
all competitor restart recovery, full research/handoff workflows, long-duration leaks
and LLM reasoning are not evaluated by these datasets. The complete default ten-trial,
all-category, all-count matrix has not been executed; the actual campaigns above are
the evidence. See [physical protocol](../../PHYSICAL-ACCEPTANCE.md).

`SHA256SUMS` covers this reviewed export (excluding the checksum file itself).
The export keeps synthetic raw rows and metadata; private process logs and desktop
recordings are not published. Rebuilt reports do not change the recorded source
fingerprints or original execution outcomes.
