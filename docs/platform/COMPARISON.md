# Controlled Stagehand baseline

Executed 2026-12-19 on macOS arm64, Node 24.18.0, disposable headless Chrome for Testing 159.0.8154.6 and npm Stagehand 4.5.0. Installation used `--ignore-scripts` in an ignored prefix. No real model, provider key, Browserbase session or telemetry endpoint was configured. The scripted inference callback selects the fixture Submit button ID from the supplied accessibility snapshot and returns fixed extraction truth after checking that the heading appears in the prompt. This measures plumbing and deterministic execution. It cannot measure model intelligence, inference cost, extraction generalization, prompt injection resistance or task success on arbitrary websites.

The shared fixture exports `startFixture()` returning `origin`, `receipts` and `close()`. It binds an ephemeral localhost port, renders a labelled Name input and Submit button, and records exact expected names through POST `/receipt`. The moved variant adds 180px padding above the form. Each trial independently checks the server receipt count after one mutation. The six trial sequence alternates layouts and exercises deterministic click, natural language act through the scripted callback, and observe followed by replay of its action. Every trial also extracts the heading through the callback. Six receipts were recorded for six submitted actions, with no duplicate observed.

| Trial | Mode               | Moved | Entire workflow ms | Receipt count |
| ----- | ------------------ | ----- | ------------------ | ------------- |
| 0     | Deterministic      | No    | 472.77             | 1             |
| 1     | Act                | Yes   | 993.93             | 2             |
| 2     | Observe and replay | No    | 409.63             | 3             |
| 3     | Deterministic      | Yes   | 509.54             | 4             |
| 4     | Act                | No    | 854.42             | 5             |
| 5     | Observe and replay | Yes   | 445.66             | 6             |

Setup took 3342.89ms. Overall lifecycle took 8061.45ms. Six extraction checks passed and sixteen scripted callback invocations occurred. These single sequence timings include navigation, fill, dispatch, receipt verification and extraction. They provide no statistical performance comparison. Headless execution provides no physical human non interruption evidence. The local cache option has no managed Browserbase cache available.

Two initial harness attempts failed after a real deterministic click. The first used an unavailable locator `waitFor` method. The second supplied raw JSON Schema where the TypeScript SDK expects a Zod schema. Both disposable lifecycles were closed and their failed reports preserved in ignored artifacts. The final harness uses independent server receipts and Zod. These were integration mistakes, and are excluded from timing claims while retained as failures.

Reproduce with a separate dependency prefix and an explicit disposable Chrome for Testing binary.

```sh
npm ci --prefix experiments/comparison --ignore-scripts --no-audit --no-fund
STAGEHAND_PREFIX=experiments/comparison AGENTLANE_TEST_CHROME=/absolute/path/to/test/chrome node experiments/comparison/stagehand.mjs
```

Alternatively install the checked package and lock into an ignored prefix. The harness defaults to `artifacts/platform-research/stagehand/installed`. Unset `CI` because Stagehand's launcher otherwise disables the browser sandbox. The harness rejects `CI` and requests `chromiumSandbox: true`. No sandbox disabling flags are added. The runtime output is written to ignored `artifacts/platform-research/stagehand/comparison.json`, and contains fixture only results.

## Paired browser comparison

Four separate runs per framework alternated execution order on 2026-12-19. Both used the same full Chrome for Testing executable, Node 24.18.0, six-trial order, exact server receipts, moved layouts and extraction answer. No model or network service was involved in selecting an action. A scripted inference callback resolved the same visible button from each framework's own observations. The AgentLane route deliberately includes a scripted operator receipt, a fresh screenshot and pixel recheck for each action, and verification of the Saved marker before inspecting the server receipt. Stagehand uses its locator/act machinery and the same independent server ledger. The AgentLane fixture adapter allows local HTTP writes. Production isolated collection allows public HTTPS GET/HEAD only.

| Framework | Correct receipts | Heading checks | Median workflow | p95 workflow | Scripted calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stagehand 4.5.0 | 24/24 | 24/24 | 400.4 ms | 1,101.1 ms | 64 |
| AgentLane 0.2.0 source | 24/24 | 24/24 | 981.1 ms | 1,341.1 ms | 40 |

AgentLane was slower in this run. The difference includes extra visual checks, differing navigation waits and verification. No one factor was isolated in this experiment. Both recorded zero duplicate receipts. Callback counts differ because Stagehand also asks for extraction metadata. They do not measure billed tokens or provider latency. Medians use the mean of the two middle values. p95 uses the nearest rank. Startup and teardown are outside each workflow. The [complete measurements](results/paired.json) include the first slower launch, all trials, and driver process CPU and peak RSS, which exclude browser processes. This small single-machine comparison cannot establish performance on arbitrary websites. Earlier smoke attempts above remain separate.

```sh
STAGEHAND_PREFIX=experiments/comparison node experiments/comparison/paired.mjs
```

The paired runner checks the prefix lock and Stagehand version, passes a disposable home to each child and writes `artifacts/platform/comparison-paired.json`. Do not run under CI where the comparison browser would change its sandbox configuration.

 The dependency lock pins published package integrity separately from the source research pins in [Stagehand research](STAGEHAND.md).

## Dependency audit

`npm audit --prefix experiments/comparison --json` completed 2026-12-19 against the pinned isolated fixture dependency lock and reported zero vulnerabilities across all severities. The result is preserved in ignored `artifacts/platform-research/stagehand/dependency-audit.json`. No overrides or package changes were needed. This advisory database result does not prove absence of vulnerabilities, and does not replace code review or runtime containment. Installation lifecycle scripts remain disabled. Dependencies belong exclusively to the comparison fixture.

## Reducing capture overhead

The [capture experiment](results/capture-methods.json) alternated three methods across 15 rounds each on a form and a high-entropy canvas. Each method produced the same decoded RGBA pixels at 1100×760, consistent digests on unchanged content and a different digest after adding a 3×3 marker. Run `node experiments/comparison/capture.mjs` with the disposable test browser installed. [Chrome's protocol](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/Page.pdl) marks the speed option experimental.

| Page | Playwright PNG median | Standard CDP PNG median | Fast CDP PNG median | Standard / fast bytes |
| --- | ---: | ---: | ---: | ---: |
| Form | 95.3 ms | 80.6 ms | 75.6 ms | 12,639 / 25,450 |
| Canvas | 325.3 ms | 334.4 ms | 170.1 ms | 1,346,423 / 1,355,165 |

Only internal action checks use the faster encoding. Pixel responses preserve their existing format. Both checks for one input use identical encoding. A synchronous deterministic resolution can also use its current observation until the fresh frame capture. A model call still requires a second semantic read. Scoped grants continue to require a fresh single-use frame and full-frame digest comparison.

The [four repeated pairs after this change](results/paired-fast.json) completed 24/24 for each framework, with 24 correct extractions and 24 exact receipts each. AgentLane median was 607.8 ms and p95 1,061.7 ms. Stagehand median was 423.6 ms and p95 1,030.3 ms. AgentLane remained slower. The before and after runs share a machine with other workloads and combine two changes. They cannot assign the full difference to either change or establish a universal speedup. Both sets include every timed trial.
