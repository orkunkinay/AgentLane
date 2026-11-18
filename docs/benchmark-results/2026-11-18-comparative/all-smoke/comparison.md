# Browser infrastructure comparison

Independent trials use fresh browser/profile and framework processes. Requests within a trial are correlated: screenshot statistics aggregate one median per trial. Percentile bootstrap 1,000 seeded resamples; CI suppressed below 10 successful independent trials; P99 suppressed below 100. Failed attempts remain in state denominators; successful latency is conditional on success. No overall winner score. MCP and native SDK boundaries must not be ranked as equivalent. Internal queue/capture/encoding/transport timings are null when unobservable. Resource RSS is a sampled process sum, not precise physical memory. Focus changes require causal review; no physical-human claim. Fault-probe PASS records an observed response, not recovery; inspect the retained fault outcomes. In-process SDK costs are not represented by separate-process RSS.

Seed: 42. Node v24.18.0. OS darwin 24.5.0. CPU Apple M4 Pro.

| Implementation | Scenario | Clients | Boundary | PASS / FAIL / ERROR | Other states | Independent latency n | Screenshot median ms | 95% median CI |
| --- | --- | ---: | --- | --- | --- | ---: | ---: | --- |
| browser-use | concurrency | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 32.22 | underpowered / unavailable |
| chrome-devtools-mcp | concurrency | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 14.84 | underpowered / unavailable |
| playwright-mcp | authentication | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| playwright-mcp | security | 1 | not run | 0 / 0 / 0 | UNSUPPORTED: 1 | 0 | — | underpowered / unavailable |
| stagehand | screenshots | 2 | native-sdk | 1 / 0 / 0 |  | 1 | 108.75 | underpowered / unavailable |
| agentlane-persistent | concurrency | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 182.57 | underpowered / unavailable |
| stagehand | security | 1 | not run | 0 / 0 / 0 | UNSUPPORTED: 1 | 0 | — | underpowered / unavailable |
| browser-use | mutations | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane-persistent | e2e | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 337.79 | underpowered / unavailable |
| playwright-mcp | screenshots | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 25.72 | underpowered / unavailable |
| agentlane | recovery | 1 | not run | 0 / 0 / 0 | UNSUPPORTED: 1 | 0 | — | underpowered / unavailable |
| agentlane | mutations | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| browser-use | e2e | 2 | native-sdk | 1 / 0 / 0 |  | 1 | 31.65 | underpowered / unavailable |
| stagehand | mutations | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | authentication | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agent-lanes | security | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| browser-use | focus | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agentlane-persistent | concurrency | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 327.27 | underpowered / unavailable |
| stagehand | authentication | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| playwright-mcp | focus | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agent-lanes | screenshots | 2 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agentlane-persistent | longrun | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 199.35 | underpowered / unavailable |
| agent-lanes | concurrency | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| playwright-mcp | longrun | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 28.90 | underpowered / unavailable |
| chrome-devtools-mcp | screenshots | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 22.93 | underpowered / unavailable |
| agentlane | concurrency | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 330.15 | underpowered / unavailable |
| browser-use | performance | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 31.18 | underpowered / unavailable |
| agent-lanes | mutations | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| playwright-mcp | concurrency | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 31.06 | underpowered / unavailable |
| agentlane-persistent | screenshots | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 271.71 | underpowered / unavailable |
| playwright-mcp | recovery | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agentlane | performance | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 181.81 | underpowered / unavailable |
| agentlane | screenshots | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 272.60 | underpowered / unavailable |
| browser-use | authentication | 1 | native-sdk | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | screenshots | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 14.77 | underpowered / unavailable |
| chrome-devtools-mcp | security | 1 | not run | 0 / 0 / 0 | UNSUPPORTED: 1 | 0 | — | underpowered / unavailable |
| agent-lanes | longrun | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| stagehand | concurrency | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 62.87 | underpowered / unavailable |
| agent-lanes | e2e | 2 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| browser-use | screenshots | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 15.95 | underpowered / unavailable |
| browser-use | longrun | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 47.27 | underpowered / unavailable |
| stagehand | performance | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 49.60 | underpowered / unavailable |
| agent-lanes | screenshots | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agentlane-persistent | mutations | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | recovery | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agentlane-persistent | focus | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| browser-use | concurrency | 2 | native-sdk | 1 / 0 / 0 |  | 1 | 28.79 | underpowered / unavailable |
| chrome-devtools-mcp | mutations | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | longrun | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 14.22 | underpowered / unavailable |
| playwright-mcp | e2e | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 28.38 | underpowered / unavailable |
| playwright-mcp | mutations | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane-persistent | recovery | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | concurrency | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 23.43 | underpowered / unavailable |
| agentlane-persistent | performance | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 189.77 | underpowered / unavailable |
| chrome-devtools-mcp | performance | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 31.54 | underpowered / unavailable |
| playwright-mcp | concurrency | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 31.30 | underpowered / unavailable |
| stagehand | longrun | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 62.30 | underpowered / unavailable |
| stagehand | e2e | 2 | native-sdk | 1 / 0 / 0 |  | 1 | 106.71 | underpowered / unavailable |
| agent-lanes | recovery | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agentlane | security | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| stagehand | screenshots | 1 | native-sdk | 1 / 0 / 0 |  | 1 | 52.49 | underpowered / unavailable |
| agentlane | longrun | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 201.32 | underpowered / unavailable |
| playwright-mcp | screenshots | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 28.22 | underpowered / unavailable |
| agentlane | authentication | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane-persistent | security | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane | focus | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | focus | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agent-lanes | focus | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agent-lanes | performance | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agent-lanes | authentication | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| browser-use | security | 1 | not run | 0 / 0 / 0 | UNSUPPORTED: 1 | 0 | — | underpowered / unavailable |
| stagehand | recovery | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agentlane-persistent | authentication | 1 | mcp-tool-result | 1 / 0 / 0 |  | 0 | — | underpowered / unavailable |
| agentlane | e2e | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 338.13 | underpowered / unavailable |
| stagehand | focus | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| chrome-devtools-mcp | e2e | 2 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 30.38 | underpowered / unavailable |
| agentlane-persistent | screenshots | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 178.76 | underpowered / unavailable |
| agent-lanes | concurrency | 2 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| playwright-mcp | performance | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 31.74 | underpowered / unavailable |
| stagehand | concurrency | 2 | native-sdk | 1 / 0 / 0 |  | 1 | 106.08 | underpowered / unavailable |
| browser-use | screenshots | 2 | native-sdk | 1 / 0 / 0 |  | 1 | 25.36 | underpowered / unavailable |
| browser-use | recovery | 1 | not run | 0 / 0 / 0 | NOT_TESTED: 1 | 0 | — | underpowered / unavailable |
| agentlane | screenshots | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 172.08 | underpowered / unavailable |
| agentlane | concurrency | 1 | mcp-tool-result | 1 / 0 / 0 |  | 1 | 182.14 | underpowered / unavailable |

## Failures, exclusions and incomplete coverage

- playwright-mcp / security: Selected default configuration does not claim AgentLane document-origin denial. Not a security failure; restricted-policy configurations need separate adapters.
- stagehand / security: Selected default configuration does not claim AgentLane document-origin denial. Not a security failure; restricted-policy configurations need separate adapters.
- agentlane / recovery: Native logical client/session restart restoration is not asserted by this adapter/configuration. Harness tab-ID reattachment would not be credited as native recovery.
- agent-lanes / security: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- browser-use / focus: Requires explicit --headed --observer path; physical-human and macOS Space participation remain separate/manual.
- playwright-mcp / focus: Requires explicit --headed --observer path; physical-human and macOS Space participation remain separate/manual.
- agent-lanes / screenshots: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- agent-lanes / concurrency: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- agent-lanes / mutations: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- playwright-mcp / recovery: Native logical client/session restart restoration is not asserted by this adapter/configuration. Harness tab-ID reattachment would not be credited as native recovery.
- chrome-devtools-mcp / security: Selected default configuration does not claim AgentLane document-origin denial. Not a security failure; restricted-policy configurations need separate adapters.
- agent-lanes / longrun: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- agent-lanes / e2e: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- agent-lanes / screenshots: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- chrome-devtools-mcp / recovery: Native logical client/session restart restoration is not asserted by this adapter/configuration. Harness tab-ID reattachment would not be credited as native recovery.
- agentlane-persistent / focus: Requires explicit --headed --observer path; physical-human and macOS Space participation remain separate/manual.
- agent-lanes / recovery: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- agentlane / focus: Requires explicit --headed --observer path; physical-human and macOS Space participation remain separate/manual.
- chrome-devtools-mcp / focus: Requires explicit --headed --observer path; physical-human and macOS Space participation remain separate/manual.
- agent-lanes / focus: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- agent-lanes / performance: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- agent-lanes / authentication: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- browser-use / security: Selected default configuration does not claim AgentLane document-origin denial. Not a security failure; restricted-policy configurations need separate adapters.
- stagehand / recovery: Native logical client/session restart restoration is not asserted by this adapter/configuration. Harness tab-ID reattachment would not be credited as native recovery.
- stagehand / focus: Requires explicit --headed --observer path; physical-human and macOS Space participation remain separate/manual.
- agent-lanes / concurrency: Official installer installs a launchd virtual-display helper and Chrome app launcher, validates real Chrome launch flags and requires a human-only unpacked extension setup. Not run automatically: it changes desktop/global installation state; no safe disposable-profile adapter implemented. Not a performance failure.
- browser-use / recovery: Native logical client/session restart restoration is not asserted by this adapter/configuration. Harness tab-ID reattachment would not be credited as native recovery.

Model reasoning, real accounts, default personal profiles, physical-human participation, displays/Spaces, full network/DLP isolation, every fault timing and long-duration leak certification are not established by this run. See metadata capabilities, per-trial checks and benchmark README. Native/extension specialist reports, when selected, remain separate from common-adapter timings.
