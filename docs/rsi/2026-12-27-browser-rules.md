# Browser rule changes during handoff and recovery

These [eight pairs of trials](../benchmark-results/2026-12-27/browser-rule-trials.json)
used Node 24.18.0 and disposable headless Chrome for Testing 159 on
macOS arm64. Each pair ran once in alternating order. Both sides ran
the same instrumented scenario, native host and client code. The old
extension was the extracted ZIP from `b86a8d6`. The revised sides were
isolated worktrees. The result file identifies each extension by Git tree
hash. All eight old runs failed their new assertions. All eight revised
runs passed. No real account or physical input was involved.

## Can a human interrupt a new tab before navigation?

The first four pairs delayed a real Chrome reply during setup. An
unchanged final page can conceal a debugger attachment or browser policy
change. Count successful rule additions and attachment attempts while
the operation is in progress.

| What happened during setup | Rules added before → after | Debugger attempts before → after |
| --- | ---: | ---: |
| An edited document replaced the blank during the rule lookup | 3 → 0 | 0 → 0 |
| The person selected the tab and left it selected | 3 → 0 | 1 → 0 |
| The person selected the tab, then returned to the start tab | 3 → 0 | 1 → 0 |
| The person selected and left the tab after rule installation | 3 → 3 | 1 → 0 |

Both versions sent zero requests to the intended destination. The earlier
worker verified the window but could still impose restrictions on a
changed document, or prepare the debugger on a selected tab. The revised
worker checks the document, selection, control and owner again before
installation. A single observed selection during preparation also rules
out automatic close, even if Chrome reports a background tab later.

All four revised runs kept the original tab for explicit release and
completed a fresh open and close. The draft survived. Already installed
rules remained until release. A person can still change a tab between
the last check and Chrome acting. A tab without guards cannot prove
continuity after worker loss. Review it manually.

The revised extension matches `033d570`. Run each scenario in a fresh profile.

```sh
node experiments/browser-creation-return.mjs --draft --rules
node experiments/browser-creation-return.mjs --select --rules
node experiments/browser-creation-return.mjs --active --rules
node experiments/browser-creation-return.mjs --select --guarded
```

## Can another connection open while a rule write is outstanding?

One client held a browser rule change during opening or human release.
A separate stdio MCP client requested its own tab. The fixture released
the first request or reply only after the peer returned or timed out.
Times include the peer's own browser work. Use
`node experiments/browser-rule-reply.mjs` with one flag per run.

| Flag | What was delayed | Old peer timeout | Revised peer opened |
| --- | --- | ---: | ---: |
| `--install` | Reply after Chrome added rules | 20.245 s | 10.907 s |
| `--release` | Reply after Chrome removed rules | 20.002 s | 10.403 s |
| `--pending-install` | Submission of the addition | 20.038 s | 10.483 s |
| `--pending-release` | Submission of the removal | 20.014 s | 10.439 s |

The first operations on the old build eventually succeeded. The test
cannot infer whether a real timeout would mean the same thing. On the
revised build, a fresh rule listing could establish a committed change
after ten seconds. The worker required the exact IDs, tab, actions and
conditions for installation, or evidence that the removal had completed.
An absent reply alone proved neither outcome.

When the write was still pending, an early release attempt sent no
duplicate update. The pending installation sent zero requests to its
intended page. After the change completed, human release kept the tab
and any draft. In each revised case the peer made exactly one page
request, retained its guards and captured and closed its own tab.
No rule ID was shared across the two tabs. The timing reflects a
deliberately delayed call. It cannot estimate how frequently a real
browser will lose a reply.

The rule update worktree used the changes integrated as `6df1239` and
`67f1b10`, tested independently of the selection changes. To repeat both
experiments on the combined source use `8f6e924`. To run a negative
control, point `AGENTLANE_TEST_EXTENSION` at a verified extraction
of the earlier extension, keeping the harness and transport fixed.
See [packaged checks](../platform/PERSONAL-MATRIX.md).

## Why reserve rule IDs?

[Chrome applies session rule updates atomically](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#method-updateSessionRules).
Each removal names rule IDs. A controlled test delayed a removal, replaced
the worker, released the original target, replaced the worker again, then
opened a peer. Before the fix the peer reused the freed IDs. Delivering
the delayed removal stripped its new guards. This schedule was simulated.
The real browser trials above did not force that sequence across workers.

The allocator now advances past both live IDs and the maximum in the
last successful browser-session checkpoint. This counter cannot grant
authority. See [session continuity](../SESSION-CONTINUITY.md) for
failure limits. In the live worker, an unresolved write blocks a second
change to that tab. A late refusal can permit one fresh cleanup of a
retired tab. A second refusal leaves cleanup unconfirmed.

```sh
node --test --test-name-pattern='missing rule write reply|a delayed rule list cannot' test/browser-stop.test.js
```

## Native startup during these trials

Set `AGENTLANE_FIXTURE_TRACE_DIR` to an empty private directory per run
to enable [timing traces](../../experiments/native-readiness-trace.mjs).
All 16 bridges reached confirmation. The fixture uses wall-clock
timestamps and rounds the launcher marker's modification time to
milliseconds. It runs extra instrumentation before the host entry point.

| Interval | Min | Median | Max |
| --- | ---: | ---: | ---: |
| Connect request to launcher marker | 175 ms | 248 ms | 449 ms |
| Launcher marker to Node preload | 35 ms | 139 ms | 300 ms |
| Node preload to host ready output | 142 ms | 399 ms | 728 ms |
| Host ready output to extension receipt of confirmation | 3 ms | 7 ms | 84 ms |
| Connect request to confirmation | 576 ms | 814 ms | 1,245 ms |

Compute totals within each run before taking the median. This sample
does not explain the [earlier startup failures](2026-12-27.md#integrated-browser-checks).
The five-second startup trigger remains unchanged. The 180-second
[Playwright launch failure](2026-12-27-recovery.md#packaged-checks-at-b86a8d6)
happened before the bridge was reached.

## Combined package at 8f6e924

The [complete packaged run](../benchmark-results/2026-12-27/personal-8f6e924.json)
passed 84 of 84 in 1,279.641 s of case time. Each child exited with
code zero and no signal. The ordered list matched the complete plan.
All 23 archive members matched the source. The 200,397-byte ZIP had
SHA-256 `57962b0a870d9a3fc45a2cc8a62ee7e71b78d38cd254b86647627628334798a1`.
These runs used instrumented copies in fresh headless profiles.
No build was submitted to the store.

| Group | Passed | Scenario time |
| --- | ---: | ---: |
| Authority | 51/51 | 725.399 s |
| Capacity | 26/26 | 398.065 s |
| Collaboration | 7/7 | 156.177 s |

The account change case took the longest at 32.875 s. Case sets
and host load changed across package runs. Do not use these totals
as a latency comparison. The earlier launch timeout remains a failure.

The same commit passed 1,158 of 1,158 Node tests on both local
runtimes, 24.18.0 in 142.508 s and 22.13.0 in 229.034 s. Both
passed the native build, type checks and source release checks
covering 102 dependency artifacts and 1,157 source files. Formatting,
platform and site checks also passed on Node 24.

With `AGENTLANE_TEST_EXTENSION` set to the verified extraction,
`node experiments/setup.mjs` passed, including disclosure enforcement,
an automatic native host restart with the same MCP client and a
disposable WebAuthn signature. The initial panel measured 590.58 px.
`AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser`
also passed with the selected human tab preserved. Neither check
measured desktop keyboard, mouse or Spaces interference.
