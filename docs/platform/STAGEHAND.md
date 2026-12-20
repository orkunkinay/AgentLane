# Stagehand architecture evidence

Research captured 2026-12-19. Latest published SDK release observed through GitHub releases API was `@browserbasehq/stagehand@4.5.0`, published 2026-12-16, release tag commit `40b51fed1d8f410c092a782e1609aa5e884eecb7`. Source inspection used main commit `ac32c0fec8a0cd1484cb4a1e66cc012c47da709d`. The initial source review was followed by [matched local browser trials](COMPARISON.md) and [two local model evaluations](LOCAL-MODELS.md) using the pinned npm release. The checkout and release metadata are under ignored `artifacts/platform-research/stagehand/`. The comparison harness depends on the upstream package in an independent [locked prefix](../../experiments/comparison/package-lock.json). No Stagehand code is included in the AgentLane runtime.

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

The baseline is `853520d`. Each candidate entry names the implemented alternative,
its limit or its intended acceptance test. Follow the IDs in the [inventory](inventory.json)
for current evidence. The [comparison sources](RESEARCH.md) distinguish framework
APIs, managed services and independent browser or workflow facilities.

| Capability | Stagehand 4.5 / v4 source | AgentLane baseline | Proposed and tested AgentLane approach | Other approaches |
| --- | --- | --- | --- | --- |
| Deterministic input | Locator, page and context APIs | Eight visual MCP names and restricted transfers | Preserve MCP. Add exact typed rules and one-use frames. No general locator or evaluation interface. DET-01, DET-02 | Playwright and Puppeteer offer broad trusted control |
| Intent | `act` with accessibility grounding | External agent reasoning | [Explicit operator rules](SEMANTICS.md) plus deterministic matching and a constrained planner. PLAN-01 | Browser Use provides a tool loop |
| Observation | Accessibility candidates and selector mapping | Pixels and bounded role summaries | Session-bound proposals, semantic changes and separately authorized PNG input. OBS-01 | Chrome DevTools MCP has structured snapshots |
| Extraction | Schema, accessibility, optional screenshot, URL mapping | External model | [Bounded literal support](EXTRACTION.md), deterministic fields, optional image context. No arbitrary document or hidden URL export. DATA-01 | Visual computer-use models can read rendered content |
| Autonomy | Caller drives the v4 loop | Durable scripted workflows | [Goal evidence and durable budgets](CHECKPOINTS.md) with one-use steps. PLAN-02 | Durable orchestration systems persist progress outside a browser |
| Replay and repair | Browserbase cache, deterministic replay, replacement selector after eligible errors | Broker operation IDs | [Grant-local cache](REUSE.md) re-resolves every target. Sensitive approvals, ambiguous replacements and uncertain effects cannot replay. CACHE-01 | Versioned scripts amortize repeated work |
| Authenticated use | Browser connection and context APIs | Owned tab in the existing profile | [Authenticated fixture](SAFETY-TESTS.md) shares session authority without credential export. OWN-01 | Dedicated browser contexts use separate account state |
| Human concurrency | Physical non-interruption unverified in this comparison | Focus, handback and capture guards | Concurrent sessions and [virtual desktop evidence](VIRTUAL-DESKTOP.md). Physical macOS input remains unqualified. OWN-02 | Remote browsers run on another desktop |
| Recovery | Runtime disconnect, reload and stale-worker handling | SQLite journal, uncertainty fencing | [Recoverable attempts](FLEET.md), reconciliation and observed outcomes. DUR-01, DUR-02 | Workflow systems preserve activity history |
| Network policy | Hostname allow and deny lists | Exact origins for documents, unfiltered resources | Exact scoped Chrome documents and a [separate worker egress boundary](EGRESS.md). SEC-008 | OS namespaces and proxies enforce connectivity |
| Hosting | Local runtime or optional Browserbase infrastructure | Chrome native host and local runtime | [Single-tenant Linux worker shards](DEPLOYMENT.md) and ephemeral browsers. HOST-01, HOST-02 | Playwright supports self-hosted launch |
| Programming languages | TypeScript, Python and Go SDKs in v4 source | JavaScript and stdio MCP | JavaScript with TypeScript declarations, JSON schemas and language-neutral MCP. No native Python or Go package. DX-01 | Playwright ships multiple language bindings |
| Sensitive operations | Trusted controller includes evaluation, headers and cookies | Exact tab, constrained input and upload/download | [One-use operator decisions](THREATS.md) and narrow model outputs. Privileged APIs deliberately stay private. SEC-003, SEC-005, SEC-012 | OS computer-use tools have a broader desktop trust boundary |

## Decisions and remaining research

Keep authorization at the execution boundary. A model or saved choice may propose
an action, but neither can authorize it. The [paired comparison](COMPARISON.md)
retains slower results, and the [local model study](LOCAL-MODELS.md) retains
incorrect answers. [Reuse trials](REUSE.md) isolate cache decisions and image
bytes without pretending the scripted callback measures visual reasoning.
The harnesses do not reproduce upstream leaderboards. Browserbase infrastructure
security, retention, remote isolation, pricing and cache service internals need
separate provider evaluation.

## Current development and benchmark interpretation

Open pull requests observed 2026-12-19 add useful regression cases beyond release notes. [#3750](https://github.com/browserbase/stagehand/pull/3750) concerns extra HTTP headers before resuming a cross site iframe. [#3736](https://github.com/browserbase/stagehand/pull/3736) concerns parsing frame hop separators inside quoted selectors. [#3737](https://github.com/browserbase/stagehand/pull/3737) concerns billing Gemini computer use thinking tokens as output. Their open status and proposed behavior were read from the issues API. They are development evidence and do not establish a fixed released capability. In particular, model costs must include billed reasoning categories.

The v3 API references retained in the repository document an integrated agent loop. The [v4 migration source](https://github.com/browserbase/stagehand/blob/ac32c0fec8a0cd1484cb4a1e66cc012c47da709d/packages/docs/v4/migrations/v3.mdx#L7) explicitly explains removing that loop. Benchmark comparisons must pin both API generation and orchestration strategy. An old agent success score cannot be applied to a v4 caller harness.

The [controlled local comparison](COMPARISON.md) executes actual npm 4.5.0 against synthetic server receipts. It exercises the deterministic and intelligent service pipelines using a scripted schema compatible callback, with no live inference. It is evidence of integration plumbing only. Published upstream benchmark scores have not been independently reproduced. Provider model changes, application drift, action budgets, cache configuration and oracle choice prevent a valid cross version comparison without matched manifests.

The [real local inference comparison](MODEL-COMPARISON.md) then ran both systems
with Qwen3 0.6B, six identical objectives and matching call and token ceilings.
It retained wrong effects, abstentions and incorrect venue values. Prompt formats
and the scope of visible choices differed by runtime. Use this small fixture
to inspect concrete failure cases, without generalizing to other sites or models.
