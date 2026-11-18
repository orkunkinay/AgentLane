# Browser infrastructure comparison

Independent trials use fresh browser/profile and framework processes. Requests within a trial are correlated: screenshot statistics aggregate one median per trial. Percentile bootstrap 1,000 seeded resamples; CI suppressed below 10 successful independent trials; P99 suppressed below 100. Failed attempts remain in state denominators; successful latency is conditional on success. No overall winner score. MCP and native SDK boundaries must not be ranked as equivalent. Internal queue/capture/encoding/transport timings are null when unobservable. Resource RSS is a sampled process sum, not precise physical memory. Focus changes require causal review; no physical-human claim. Fault-probe PASS records an observed response, not recovery; inspect the retained fault outcomes. In-process SDK costs are not represented by separate-process RSS.

Seed: 42. Node v24.18.0. OS darwin 24.5.0. CPU Apple M4 Pro.

| Implementation | Scenario | Clients | Boundary | PASS / FAIL / ERROR | Other states | Independent latency n | Screenshot median ms | 95% median CI |
| --- | --- | ---: | --- | --- | --- | ---: | ---: | --- |
| chrome-devtools-mcp | concurrency | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 31.49 | underpowered / unavailable |
| playwright-mcp | concurrency | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 25.10 | underpowered / unavailable |
| browser-use | concurrency | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 26.55 | underpowered / unavailable |
| stagehand | concurrency | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 64.25 | underpowered / unavailable |
| stagehand | authentication | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane | authentication | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| playwright-mcp | authentication | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| browser-use | authentication | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane | concurrency | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 180.42 | underpowered / unavailable |
| agentlane | performance | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 181.17 | underpowered / unavailable |
| browser-use | performance | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 31.43 | underpowered / unavailable |
| chrome-devtools-mcp | performance | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 27.93 | underpowered / unavailable |
| chrome-devtools-mcp | authentication | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| playwright-mcp | performance | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 25.30 | underpowered / unavailable |
| stagehand | performance | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 55.57 | underpowered / unavailable |

## Failures, exclusions and incomplete coverage


Model reasoning, real accounts, default personal profiles, physical-human participation, displays/Spaces, full network/DLP isolation, every fault timing and long-duration leak certification are not established by this run. See metadata capabilities, per-trial checks and benchmark README. Native/extension specialist reports, when selected, remain separate from common-adapter timings.
