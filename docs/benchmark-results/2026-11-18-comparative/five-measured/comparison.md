# Browser infrastructure comparison

Independent trials use fresh browser/profile and framework processes. Requests within a trial are correlated: screenshot statistics aggregate one median per trial. Percentile bootstrap 1,000 seeded resamples; CI suppressed below 10 successful independent trials; P99 suppressed below 100. Failed attempts remain in state denominators; successful latency is conditional on success. No overall winner score. MCP and native SDK boundaries must not be ranked as equivalent. Internal queue/capture/encoding/transport timings are null when unobservable. Resource RSS is a sampled process sum, not precise physical memory. Focus changes require causal review; no physical-human claim. Fault-probe PASS records an observed response, not recovery; inspect the retained fault outcomes. In-process SDK costs are not represented by separate-process RSS.

Seed: 20261119. Node v24.18.0. OS darwin 24.5.0. CPU Apple M4 Pro.

| Implementation | Scenario | Clients | Boundary | PASS / FAIL / ERROR | Other states | Independent latency n | Screenshot median ms | 95% median CI |
| --- | --- | ---: | --- | --- | --- | ---: | ---: | --- |
| browser-use | screenshots | 5 | native-sdk | 10 / 0 / 0 |  | 10 | 30.86 | 29.97–32.11 |
| stagehand | screenshots | 5 | native-sdk | 10 / 0 / 0 |  | 10 | 190.67 | 190.04–205.13 |
| agentlane | screenshots | 5 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 554.42 | 551.86–560.42 |
| chrome-devtools-mcp | screenshots | 5 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 26.40 | 22.55–28.27 |
| playwright-mcp | screenshots | 5 | mcp-tool-result | 10 / 0 / 0 |  | 10 | 43.30 | 42.26–45.54 |

## Failures, exclusions and incomplete coverage


Model reasoning, real accounts, default personal profiles, physical-human participation, displays/Spaces, full network/DLP isolation, every fault timing and long-duration leak certification are not established by this run. See metadata capabilities, per-trial checks and benchmark README. Native/extension specialist reports, when selected, remain separate from common-adapter timings.
