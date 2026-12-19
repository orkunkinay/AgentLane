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

A matched AgentLane trial remains to be added by the platform implementation stream using the same fixture, sequence and receipt acceptance. Claims of superiority remain unsupported until comparable repeated runs exist. The dependency lock pins published package integrity separately from the source research pins in [Stagehand research](STAGEHAND.md).

## Dependency audit

`npm audit --prefix experiments/comparison --json` completed 2026-12-19 against the pinned isolated fixture dependency lock and reported zero vulnerabilities across all severities. The result is preserved in ignored `artifacts/platform-research/stagehand/dependency-audit.json`. No overrides or package changes were needed. This advisory database result does not prove absence of vulnerabilities, and does not replace code review or runtime containment. Installation lifecycle scripts remain disabled. Dependencies belong exclusively to the comparison fixture.
