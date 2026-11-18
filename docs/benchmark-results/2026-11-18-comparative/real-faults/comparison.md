# Browser infrastructure comparison

Independent trials use fresh browser/profile and framework processes. Requests within a trial are correlated: screenshot statistics aggregate one median per trial. Percentile bootstrap 1,000 seeded resamples; CI suppressed below 10 successful independent trials; P99 suppressed below 100. Failed attempts remain in state denominators; successful latency is conditional on success. No overall winner score. MCP and native SDK boundaries must not be ranked as equivalent. Internal queue/capture/encoding/transport timings are null when unobservable. Resource RSS is a sampled process sum, not precise physical memory. Focus changes require causal review; no physical-human claim. Fault-probe PASS records an observed response, not recovery; inspect the retained fault outcomes. In-process SDK costs are not represented by separate-process RSS.

Seed: 8. Node v24.18.0. OS darwin 24.5.0. CPU Apple M4 Pro.

| Implementation | Scenario | Clients | Boundary | PASS / FAIL / ERROR | Other states | Independent latency n | Screenshot median ms | 95% median CI |
| --- | --- | ---: | --- | --- | --- | ---: | ---: | --- |
| browser-use | browser-crash | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | tab-close | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| playwright-mcp | renderer-crash | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane | browser-crash | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | renderer-crash | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| stagehand | tab-close | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| browser-use | renderer-crash | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| stagehand | browser-crash | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane | tab-close | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| playwright-mcp | browser-crash | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | browser-crash | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| playwright-mcp | tab-close | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| browser-use | tab-close | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane | renderer-crash | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| stagehand | renderer-crash | 1 | not run | 0 / 0 / 1 |  | 0 | — | underpowered / unavailable |

## Failures, exclusions and incomplete coverage

- stagehand / renderer-crash: Infrastructure deadline terminated only benchmark-owned processes; outcome unknown; no replay

Model reasoning, real accounts, default personal profiles, physical-human participation, displays/Spaces, full network/DLP isolation, every fault timing and long-duration leak certification are not established by this run. See metadata capabilities, per-trial checks and benchmark README. Native/extension specialist reports, when selected, remain separate from common-adapter timings.
