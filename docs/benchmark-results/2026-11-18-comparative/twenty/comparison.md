# Browser infrastructure comparison

Independent trials use fresh browser/profile and framework processes. Requests within a trial are correlated: screenshot statistics aggregate one median per trial. Percentile bootstrap 1,000 seeded resamples; CI suppressed below 10 successful independent trials; P99 suppressed below 100. Failed attempts remain in state denominators; successful latency is conditional on success. No overall winner score. MCP and native SDK boundaries must not be ranked as equivalent. Internal queue/capture/encoding/transport timings are null when unobservable. Resource RSS is a sampled process sum, not precise physical memory. Focus changes require causal review; no physical-human claim. Fault-probe PASS records an observed response, not recovery; inspect the retained fault outcomes. In-process SDK costs are not represented by separate-process RSS.

Seed: 20. Node v24.18.0. OS darwin 24.5.0. CPU Apple M4 Pro.

| Implementation | Scenario | Clients | Boundary | PASS / FAIL / ERROR | Other states | Independent latency n | Screenshot median ms | 95% median CI |
| --- | --- | ---: | --- | --- | --- | ---: | ---: | --- |
| chrome-devtools-mcp | screenshots | 20 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 66.07 | underpowered / unavailable |
| stagehand | screenshots | 20 | native-sdk | 1 / 0 / 0 |  | 1 | 663.76 | underpowered / unavailable |
| browser-use | screenshots | 20 | native-sdk | 1 / 0 / 0 |  | 1 | 79.08 | underpowered / unavailable |
| agentlane | screenshots | 20 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 1922.85 | underpowered / unavailable |
| playwright-mcp | screenshots | 20 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 177.79 | underpowered / unavailable |

## Failures, exclusions and incomplete coverage


Model reasoning, real accounts, default personal profiles, physical-human participation, displays/Spaces, full network/DLP isolation, every fault timing and long-duration leak certification are not established by this run. See metadata capabilities, per-trial checks and benchmark README. Native/extension specialist reports, when selected, remain separate from common-adapter timings.
