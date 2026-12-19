# Browser execution research

Evidence snapshot collected 2026-12-19. This is an architectural comparison, with
proposed experiments explicitly separated from measured AgentLane results. The research source inspections incorporated no third-party code. A separate
controlled Stagehand runtime baseline is recorded in [COMPARISON](COMPARISON.md). Existing local
measurements remain in [EVIDENCE](../EVIDENCE.md) and [benchmark results](../BENCHMARK-RESULTS.md).

## Source inventory

The following upstream HEAD revisions were resolved through GitHub's commit API.
These are source snapshots, not assertions about published package versions.
README files were inspected from these revisions. Browser Use's historical session
module returned 404 at this revision, an additional reason to avoid assuming its
older architecture still applies. Downloaded evidence is ignored under
`artifacts/platform-research/` and is reproducible from the links below.

| System              | Pinned revision and primary source                                                                                       | Relevant distinction                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Browser Use         | [68dd14f](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/README.md)            | Current README describes 1.0 with a persistent Python REPL, browser-harness and raw CDP. Older watchdog architecture descriptions describe a different generation. |
| Playwright          | [e9e9edc](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/README.md)               | Deterministic automation, test runner and traces provide useful reference behavior.                                                                                |
| Puppeteer           | [8b83d9f](https://github.com/puppeteer/puppeteer/blob/8b83d9f841d21cbc4ac8ade56b6d83022d63b650/README.md)                | Browser automation library, distinct from an autonomous harness.                                                                                                   |
| Chrome DevTools MCP | [a14ac44](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/a14ac44b81cbfbdd98be13913bcfa86859a15a2c/README.md) | Debugging-oriented agent tool surface, with a broader trust boundary than an owned-tab protocol.                                                                   |
| BrowserGym          | [2706238](https://github.com/ServiceNow/BrowserGym/blob/2706238abbbb9793cd55193b3417aae207979128/README.md)              | Common evaluation environments and benchmark integrations.                                                                                                         |
| WebArena            | [dce0468](https://github.com/web-arena-x/webarena/blob/dce04686a56253aefba7b18a4fa0937cf1dc987b/README.md)               | Controlled realistic applications and objective evaluation.                                                                                                        |
| WebVoyager          | [5a78967](https://github.com/MinorJerry/WebVoyager/blob/5a7896738c10bfb8b9edccce6bb0e0411f8ae569/README.md)              | Visual web-agent evaluation reference.                                                                                                                             |

Browser Use's inspected README explicitly documents that arbitrary model-written
Python can access secrets and networking beyond its helpers. Its domain policy is
therefore insufficient as the security boundary AgentLane needs. This is a design
comparison, not a demonstrated exploit or a benchmark result. Its hosted browser
service and proxy features also belong to the managed infrastructure comparison.

## Browser constraints and deterministic execution

Chrome's [debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)
addresses tabs and child sessions. This supports keeping protocol authority inside
the extension. It does not itself establish ownership, account isolation or physical
input isolation. [CDP Input](https://chromedevtools.github.io/devtools-protocol/tot/Input/)
and [Page](https://chromedevtools.github.io/devtools-protocol/tot/Page/) define the
underlying command vocabulary. Pin protocol behavior to the tested Chrome version.

[Hidden-page timer throttling](https://developer.chrome.com/blog/timer-throttling-in-chrome-88/)
means application readiness can differ in background execution. Time passing and
network silence are weak readiness proxies. A supported foreground handoff is
needed when the application requires visibility. Benchmark minimized, occluded,
inactive-tab and cross-Space cases separately without disabling protections.

[Playwright actionability](https://playwright.dev/docs/actionability) checks uniqueness,
visibility, stability, event reception and enabled state before a click.
[Puppeteer locators](https://pptr.dev/guides/locators/) are another deterministic
reference. AgentLane can implement narrow semantic operations with equivalent
preconditions inside its trusted executor, while preserving screenshot tokens for
its existing visual interface. A successful input acknowledgement still requires
an independently specified postcondition to establish task success.

[Browser contexts](https://playwright.dev/docs/api/class-browsercontext) provide
separate non-persistent sessions. Use them for disposable fixtures and dedicated
workers. They do not retain a personal browser's authenticated session. Separate
processes and network/filesystem policy remain necessary for stronger tenant
isolation. Do not expose the libraries' unrestricted evaluation capabilities to
untrusted AgentLane clients merely to achieve API similarity.

## Models and harnesses

[OpenAI computer use](https://developers.openai.com/api/docs/guides/tools-computer-use)
and [Anthropic computer use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)
place execution and screenshot return in a developer-controlled loop. Their tool
formats are adapters, not authorization systems. AgentLane should validate model
outputs against a bounded action schema and reauthorize at dispatch. Capture the
provider, model identifier, output usage and billed cache categories for every call.
Never infer the retention policy of one provider from another provider's behavior.

[Anthropic's long-running harness research](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents)
supports explicit progress artifacts and incremental verified work across context
windows. For browser jobs, persist objective state, grants and operation outcomes
separately from model conversation. Reconstruct current browser facts after recovery.
Treat saved page content and learned navigation plans as untrusted task data.

Observation routing already exists in `src/observation-router.js`. Extend this
mechanism only after measuring whether structure, pixels or hybrid input improves
verified task success for the chosen model. Structure can expose hidden text or
sensitive values, while screenshots expose everything visibly rendered. Neither
representation is automatically private. Enforce authorization before collection
and before external model transmission.

Cost reporting should record actual provider usage, retries, failed objectives and
verified completions. A pricing table needs effective dates and units. The
[OpenAI Cost Calculator](https://github.com/orkunkinay/openai_cost_calculator/tree/d346503a3e0aeaf1fbf6e442a404ceb857b993f3)
integration now validates the published 1.3.1 wheel against synthetic SDK
receipts. [Accounting and reproduction](MODELS.md#optional-openai-cost-calculator)
cover its offline estimates and invoice limitations.

## Scheduling and durability

Linux [CFS documentation](https://docs.kernel.org/scheduler/sched-design-CFS.html)
explains weighted virtual runtime and notes migration toward EEVDF. Borrow the
principle of accounting for actual consumed service, rather than implementing a
kernel scheduler in JavaScript. Browser operations are mostly non-preemptible.
Use bounded dispatch units, cancellation between units, and aging for waiting jobs.
The existing `src/capture-queue.js` admits against shared sampled capacity. Its FIFO
head can delay smaller requests. Compare this with bounded bypass plus aging before
changing fairness policy.

[cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html) supplies hierarchical
process resource enforcement for Linux workers. Admission estimates alone cannot
enforce memory limits. Browser process trees, model inference slots and network
budgets are different resources and require separate accounting. Never kill or
throttle the human's personal Chrome process as fleet resource enforcement.

[Temporal retry policies](https://docs.temporal.io/encyclopedia/retry-policies)
provide bounded retry controls. A durable orchestrator cannot make arbitrary website
mutations idempotent. AgentLane should preserve unknown outcomes after disconnect,
require reconciliation, and retry observations independently from mutations. Use
monotonic lease generations to fence old workers. Transaction terminology must not
imply atomic rollback of a submitted form or remote message.

## Experiments required before adopting hypotheses

| ID   | Hypothesis and controlled test                                                                                                                             | Acceptance evidence                                                                                        |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| R-01 | Narrow semantic actions reduce model work. Compare fixed fixtures with visual, semantic and hybrid grounding under identical models and budgets.           | Correct target and verified outcome rate, model calls, latency and all failures.                           |
| R-02 | Incremental observations improve cost. Mutate dynamic fixture subtrees and compare full versus bounded change representations.                             | Extraction accuracy and recovery from missed/reordered changes, bytes/tokens, privacy exclusions.          |
| R-03 | Validated plan reuse reduces recurring-task expense. Change labels, layout, origin and authorization independently.                                        | Warm/cold latency, rejection of stale plans, zero unauthorized mutations.                                  |
| R-04 | Resource-aware scheduling improves throughput. Sweep concurrency with mixed screenshots, structure reads and downloads.                                    | Completion latency distribution, queue age, service fairness, process RSS/CPU and failure count.           |
| R-05 | Separate control and execution improve durability. Terminate clients, workers and browser processes at each dispatch boundary.                             | No automatic replay of unknown mutations, successful reconciliation and lease fencing.                     |
| R-06 | Owned targets preserve human work. Run the existing headed observer with a synthetic human workload and actual-human acceptance separately.                | Focus, pointer, keyboard and clipboard interference counts per completed task, contaminated runs retained. |
| R-07 | Isolated workers support production collection. Run disposable local applications with a restrictive outbound network policy and bounded worker lifecycle. | Sustained objectives, restart/recycling success, blocked internal destinations and no profile sharing.     |

Use BrowserGym to standardize adapters and WebArena-style server state as an
objective oracle. Use WebVoyager-style visual tasks to expose grounding weaknesses.
These benchmarks do not measure human non-interruption. Keep AgentLane's physical
acceptance and shared-account conflict fixtures as additional dimensions. Publish
complete trial manifests with model/version, browser/version, source pins, task
seed, budgets, policy, success oracle and every failed trial. No comparative
performance result has been established by this research document.

## Implementation evidence beyond README files

The following files were retrieved at the pinned revisions above and inspected as source, without executing these projects. Their behavior supplies concrete regression ideas. None establishes comparative task success or security certification.

| Implementation                                                                                                                                                                 | Specific mechanism                                                                                                                                                   | AgentLane implication                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Playwright pointer execution](https://github.com/microsoft/playwright/blob/e9e9edc4517c0c26113861c59b1a0708f7998671/packages/playwright-core/src/server/dom.ts#L425)          | Pointer action checks visible, enabled, stable and non-inert states, with retry and timeout machinery.                                                               | Add covered/disabled/moving target fixtures. Avoid equating a visible rectangle with safe actionability.                                                   |
| [Puppeteer locator conditions](https://github.com/puppeteer/puppeteer/blob/8b83d9f841d21cbc4ac8ade56b6d83022d63b650/packages/puppeteer-core/src/api/locators/locators.ts#L345) | Stable bounding box sampling explicitly avoids waitForFunction because that relies on animation frames. Locator action conditions compose enabled and stable checks. | Test inactive and background rendering behavior directly. Readiness should not depend solely on throttled animation callbacks.                             |
| [Browser Use loop](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/agent/loop.py#L1312)                                   | Removes older screenshots from retained conversation. Python tool calls execute sequentially, and tool retry budgets are bounded.                                    | Measure screenshot history policy per model. Serialize a target's mutations while allowing independent targets to proceed.                                 |
| [Browser Use REPL worker](https://github.com/browser-use/browser-use/blob/68dd14f0b5203a086dac0f50acee6b3322e4bd7f/browser_use/repl/worker.py#L1214)                           | Compiled model code executes in a persistent Python namespace. The worker installs browser helpers and integrates screenshot delivery.                               | A persistent code harness can amortize reasoning but requires a different process/filesystem/network trust boundary from personal Chrome capability tools. |
| [BrowserGym environment](https://github.com/ServiceNow/BrowserGym/blob/2706238abbbb9793cd55193b3417aae207979128/browsergym/core/src/browsergym/core/env.py)                    | Gym style reset/step lifecycle combines browser observations, actions and task validation.                                                                           | Implement adapters against a common lifecycle and preserve task validation independently of browser acknowledgements.                                      |
| [WebArena evaluators](https://github.com/web-arena-x/webarena/blob/dce04686a56253aefba7b18a4fa0937cf1dc987b/evaluation_harness/evaluators.py#L71)                              | Separate string, URL and HTML evaluators. String evaluation can include an LLM fuzzy judge.                                                                          | Label success oracles by type. Deterministic receipt verification and model judged similarity have different failure modes and costs.                      |
| [WebVoyager execution](https://github.com/MinorJerry/WebVoyager/blob/5a7896738c10bfb8b9edccce6bb0e0411f8ae569/run.py#L237)                                                     | Bounded iteration loop, screenshot/text observations, and observation history clipping.                                                                              | Report iteration budget and retained images with every visual benchmark. Never transfer upstream headline scores to a different harness.                   |
| [WebVoyager evaluation](https://github.com/MinorJerry/WebVoyager/blob/5a7896738c10bfb8b9edccce6bb0e0411f8ae569/evaluation/auto_eval.py)                                        | Separate automated evaluation script consumes run artifacts.                                                                                                         | Preserve evaluator inputs and failures, while using synthetic data and retention limits for AgentLane artifacts.                                           |

The downloaded source evidence resides under ignored `artifacts/platform-research/implementations`. These benchmark implementations were inspected, without executing their full task suites. WebArena and BrowserGym bring setup, application and model requirements beyond the six controlled Stagehand workflows. Full matched evaluations remain an open inventory item.
