# Stagehand architecture evidence

Research captured 2026-12-19. Latest published SDK release observed through GitHub releases API was `@browserbasehq/stagehand@4.5.0`, published 2026-12-16, release tag commit `40b51fed1d8f410c092a782e1609aa5e884eecb7`. Source inspection used main commit `ac32c0fec8a0cd1484cb4a1e66cc012c47da709d`. Main findings below are explicitly source observations, without an executed upstream benchmark. The downloaded checkout and release metadata are under ignored `artifacts/platform-research/stagehand/`. No upstream code was executed or incorporated.

[Release and linked changes](https://github.com/browserbase/stagehand/releases/tag/%40browserbasehq/stagehand%404.5.0) · [Current documentation](https://docs.stagehand.dev/v4/first-steps/introduction).

## Architectural findings

### Runtime placement and language parity

The v4 monorepo contains a browser extension runtime, a shared protocol/schema registry, and TypeScript, Python and Go SDK packages. Browser work runs near the page, reducing remote round trips. Runtime dispatch includes deterministic page, locator and context methods alongside intelligent services. Protocol negotiation checks runtime identity and protocol compatibility. This offers a useful model for a transport independent AgentLane SDK, provided execution authority remains in its trusted browser boundary. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/runtime.ts#L1).

### Autonomous orchestration changed

The v4 migration guide explicitly removes agent(). It recommends generated scripts or a caller supplied tool loop. AgentLane autonomous execution should therefore be evaluated as its own durable harness capability. Stagehand v3 agent documentation cannot establish current v4 functionality. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/docs/v4/migrations/v3.mdx#L7).

### Intent resolution and page state

act waits for DOM/network quiet, captures a combined accessibility tree with an XPath map, asks the model for a supported action, then resolves and executes it deterministically. Some instructions use a second snapshot and tree difference for a second action. The accessibility representation reduces the model input relative to arbitrary DOM transport. It remains untrusted website data. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/services/actService.ts#L116).

### Observation without mutation

observe captures a scoped accessibility snapshot and maps returned element IDs to XPaths. Unresolvable entries are omitted. This cleanly separates candidate discovery from execution. Durable stable authorization cannot be inferred from an XPath or model description. AgentLane should bind candidate handles to ownership, document lifetime and permission epoch. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/services/observeService.ts#L60).

### Structured extraction

extract builds a schema from JSON Schema, captures the accessibility tree, optionally includes a viewport screenshot, and resolves compact URL identifiers back to URLs. Screenshot extraction bypasses the cache path. A schema validates shape and types. Fixture truth must separately measure factual accuracy. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/services/extractService.ts#L73).

### Self healing limits

Deterministic action execution reports success when the underlying method returns. With selfHeal enabled, an execution error can trigger a new snapshot and one inferred replacement selector while retaining method and arguments. Timeout errors propagate. This establishes dispatch success rather than application postcondition success. AgentLane must independently verify effects and preserve unknown outcomes before retries. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/services/actService.ts#L350).

### Caching ownership

Cache context is created only for a Browserbase client session. Cache keys omit model configuration. Locator scoped calls bypass caching. Cached actions are normalized and replayed with self healing disabled. This SDK contains cache client and replay logic, while the cache storage and matching service are managed Browserbase facilities. Local browser caching is explicitly unavailable in the documentation. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/services/cacheService.ts#L23).

### Model abstraction

The service validates inference inputs and selects client supplied inference callbacks, provider keys through AI SDK clients, or Browserbase Model Gateway. Missing credentials and missing gateway fail. Gateway stop sequence support is explicitly rejected. AgentLane can provide an injected inference adapter without embedding a model provider dependency in the browser controller. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/services/llmService.ts#L13).

### Network policy

Domain policy normalizes exact and leading wildcard hostname rules and blocks according to allow and deny rules. Empty lists yield no policy. Policy scopes and default behavior require explicit comparison with AgentLane exact origin document rules. Hostname filtering alone cannot establish server SSRF protection or tenant isolation. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/understudy/domainPolicy.ts#L120).

### Privileged API surface

Runtime imports include cookie access, clipboard operations, evaluation, headers, init scripts and file upload. These are useful automation APIs under a trusted controller. Their existence does not justify exposing them to AgentLane personal browser clients. AgentLane should offer bounded alternatives according to explicit capability grants. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/runtime.ts#L29).

### Licensing

The repository root is MIT licensed with Browserbase copyright. Annotated page content also has a nested license file. Any future incorporation requires reviewing both the applicable file license and notices. This report uses independent prose and linked observations. [Source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/LICENSE#L1).

## Reliability evidence and failure cases

The 4.5.0 release fixes attachment to pages open before extension loading, missed early cross origin iframe requests, already idle network waits, retained service workers from another build, and selector resolution round trips. These are useful regression families for AgentLane. They are reported fixes, with no independent reproduction in this research pass. Linked pull requests include [#3501](https://github.com/browserbase/stagehand/pull/3501), [#3454](https://github.com/browserbase/stagehand/pull/3454), [#3503](https://github.com/browserbase/stagehand/pull/3503), [#3502](https://github.com/browserbase/stagehand/pull/3502) and [#3533](https://github.com/browserbase/stagehand/pull/3533).

- [Upstream browserDisconnect.test.ts](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/sdk-ts/tests/browser-runtime/browserDisconnect.test.ts#L1) provides a concrete regression source to inspect before claiming equivalent reliability.
- [Upstream staleServiceWorker.test.ts](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/sdk-ts/tests/browser-runtime/staleServiceWorker.test.ts#L1) provides a concrete regression source to inspect before claiming equivalent reliability.
- [Upstream frameChainResolution.test.ts](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/sdk-ts/tests/browser-runtime/frameChainResolution.test.ts#L1) provides a concrete regression source to inspect before claiming equivalent reliability.
- [Upstream cache-e2e.test.ts](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/tests/cache-e2e.test.ts#L1) provides a concrete regression source to inspect before claiming equivalent reliability.
- [Upstream domainPolicy.test.ts](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/extension/understudy/domainPolicy.test.ts#L1) provides a concrete regression source to inspect before claiming equivalent reliability.

## Persistent capability comparison

AgentLane baseline is checkout `853520d`. Proposed entries are acceptance targets and remain unimplemented until linked to execution evidence in the platform inventory. Comparison describes architecture and available interfaces, with no comparative performance claim.

| Capability                | Stagehand v4 source                               | AgentLane baseline                                                      | Proposed AgentLane acceptance                                                 | Other approach                                             |
| ------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Deterministic interaction | Locator/page/context API                          | Eight visual MCP tools plus bounded source structure and transfer tools | Typed bounded operations through the same ownership checks                    | Playwright/Puppeteer provide broad trusted automation APIs |
| Natural language action   | act with accessibility grounding                  | External agent reasoning                                                | Injected planner resolves revocable handles with explicit outcome checks      | Browser Use supplies an agent loop                         |
| Observe                   | Candidate action generation                       | Screenshot and bounded role structure                                   | Scoped semantic candidate discovery without mutation                          | Accessibility based MCP interfaces expose snapshots        |
| Extract                   | Schema driven extraction, optional screenshot     | External model over observations                                        | Validate schema and measure factual fixture accuracy                          | Computer use models operate over screenshots               |
| Autonomous agent          | Caller orchestrates in v4                         | Durable staged browser workflows                                        | Budgeted durable supervisor with checkpoint reconciliation                    | Durable workflow engines retain operation state            |
| Cache/replay              | Browserbase server cache and deterministic replay | Journal suppresses duplicate operation IDs                              | Scoped plan cache validates preconditions and never replays uncertain effects | Scripted workflows amortize planning                       |
| Existing authentication   | Browser connection/context APIs                   | Same Chrome profile with owned lanes                                    | Preserve authentication without credential export                             | Dedicated workers use separately authorized sessions       |
| Human concurrency         | No physical isolation evidence established here   | Ownership, focus guards, handback and capture admission                 | Measure physical interference and simultaneous throughput                     | Remote dedicated browsers avoid sharing a desktop          |
| Recovery                  | Disconnect/version/worker regressions in tests    | SQLite journal and unknown outcome fencing                              | Recoverable leases and explicit reconciliation across workers                 | Workflow systems supply durable scheduling                 |
| Network restrictions      | Domain policy                                     | Exact origin document restrictions, unfiltered resources                | Deployment specific egress boundary for isolated workers                      | Network namespaces/proxies provide network enforcement     |
| Hosting                   | Local runtime and optional Browserbase            | Local native host and background source runtime                         | Reproducible isolated Linux workers and health checks                         | Playwright supports self hosted browser launch             |

## Decisions and remaining research

Retain AgentLane tab ownership, single use screenshot tokens, epoch fencing, non activation guards and uncertain effect reconciliation. Add intelligent planning above that boundary. Treat page text, descriptions, cached plans and model output as untrusted requests throughout execution.

Evaluate browser resident batched deterministic work against round trip costs using synthetic fixtures. Benchmark semantic extraction and screenshot extraction with identical models, schemas, budgets and fixture truth. Report cold and warm results separately. Compare cache misses and failed replays alongside hits.

Upstream code inspection does not establish Stagehand human non interruption, production fleet recovery, application authorization, or performance superiority. Browserbase infrastructure security, retention, remote browser isolation, pricing and service cache internals require separate provider documentation and service evaluation. Source inspection cannot verify those managed internals. The capability comparison remains an implementation inventory input, and its AgentLane proposed column must not become public capability copy before tests pass.

## Current development and benchmark interpretation

Open pull requests observed 2026-12-19 add useful regression cases beyond release notes. [#3750](https://github.com/browserbase/stagehand/pull/3750) concerns extra HTTP headers before resuming a cross site iframe. [#3736](https://github.com/browserbase/stagehand/pull/3736) concerns parsing frame hop separators inside quoted selectors. [#3737](https://github.com/browserbase/stagehand/pull/3737) concerns billing Gemini computer use thinking tokens as output. Their open status and proposed behavior were read from the issues API. They are development evidence and do not establish a fixed released capability. In particular, model costs must include billed reasoning categories.

The v3 API references retained in the repository document an integrated agent loop. The [v4 migration source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/docs/v4/migrations/v3.mdx#L7) explicitly explains removing that loop. Benchmark comparisons must pin both API generation and orchestration strategy. An old agent success score cannot be applied to a v4 caller harness.

The [controlled local comparison](COMPARISON.md) executes actual npm 4.5.0 against synthetic server receipts. It exercises the deterministic and intelligent service pipelines using a scripted schema compatible callback, with no live inference. It is evidence of integration plumbing only. Published upstream benchmark scores have not been independently reproduced. Provider model changes, application drift, action budgets, cache configuration and oracle choice prevent a valid cross version comparison without matched manifests.
