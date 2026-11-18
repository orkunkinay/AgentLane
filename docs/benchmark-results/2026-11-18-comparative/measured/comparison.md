# Browser infrastructure comparison

Independent trials use fresh browser/profile and framework processes. Requests within a trial are correlated: screenshot statistics aggregate one median per trial. Percentile bootstrap 1,000 seeded resamples; CI suppressed below 10 successful independent trials; P99 suppressed below 100. Failed attempts remain in state denominators; successful latency is conditional on success. No overall winner score. MCP and native SDK boundaries must not be ranked as equivalent. Internal queue/capture/encoding/transport timings are null when unobservable. Resource RSS is a sampled process sum, not precise physical memory. Focus changes require causal review; no physical-human claim. Fault-probe PASS records an observed response, not recovery; inspect the retained fault outcomes. In-process SDK costs are not represented by separate-process RSS.

Seed: 20261118. Node v24.18.0. OS darwin 24.5.0. CPU Apple M4 Pro.

| Implementation | Scenario | Clients | Boundary | PASS / FAIL / ERROR | Other states | Independent latency n | Screenshot median ms | 95% median CI |
| --- | --- | ---: | --- | --- | --- | ---: | ---: | --- |
| browser-use | screenshots | 2 | native-sdk | 10 / 0 / 0 |  | 10 | 27.22 | 24.86–28.02 |
| agentlane | screenshots | 1 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 180.12 | 179.65–182.13 |
| agentlane | screenshots | 2 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 271.72 | 270.67–272.43 |
| browser-use | screenshots | 1 | native-sdk | 10 / 0 / 0 |  | 10 | 30.92 | 15.42–31.86 |
| stagehand | screenshots | 1 | native-sdk | 10 / 0 / 0 |  | 10 | 64.02 | 48.58–64.94 |
| chrome-devtools-mcp | screenshots | 2 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 20.89 | 17.91–28.68 |
| playwright-mcp | screenshots | 2 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 30.00 | 25.38–32.03 |
| chrome-devtools-mcp | performance | 1 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 18.67 | 16.84–28.09 |
| browser-use | performance | 1 | native-sdk | 10 / 0 / 0 |  | 10 | 30.42 | 29.69–31.34 |
| stagehand | screenshots | 2 | native-sdk | 10 / 0 / 0 |  | 10 | 108.87 | 100.01–109.80 |
| agentlane | performance | 1 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 182.00 | 180.71–183.10 |
| playwright-mcp | performance | 1 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 29.22 | 24.81–31.46 |
| stagehand | performance | 1 | native-sdk | 10 / 0 / 0 |  | 10 | 54.08 | 50.06–56.28 |
| chrome-devtools-mcp | screenshots | 1 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 15.76 | 15.35–24.43 |
| playwright-mcp | screenshots | 1 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 27.81 | 25.75–31.25 |

## Failures, exclusions and incomplete coverage


Model reasoning, real accounts, default personal profiles, physical-human participation, displays/Spaces, full network/DLP isolation, every fault timing and long-duration leak certification are not established by this run. See metadata capabilities, per-trial checks and benchmark README. Native/extension specialist reports, when selected, remain separate from common-adapter timings.
