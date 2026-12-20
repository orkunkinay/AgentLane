# Browser platform threat model

Reviewed 2026-12-19 against development revision `d462451` and the implementation
paths below. This review updates the original `853520d` design inventory. Controls
marked implemented have code and controlled regression evidence. Their listed
limits remain part of the security contract. This document is not an independent
production certification or a claim that no vulnerabilities exist.

## Assets, actors and authority

Protect browser account authority, private observations, local files, model keys,
human focus/input, operation outcomes, tenant boundaries and availability. Websites
control documents, frames, semantic labels, screenshots and server responses. Models
control their proposed outputs. Agents confined to tools control their arguments.
None of those actors can authorize additional capabilities through page content.

The local OS account, operator configuration, SDK process, broker, extension and
Chrome are trusted. A hostile same-UID process can access private state, issue its
own grants or open legacy connections. That process and an agent with unrestricted
native tools are outside the local isolation boundary. A malicious extension or
compromised browser can exceed public protocol restrictions. Model adapters and
application event handlers are trusted data recipients, with their own retention.

The local path is operator/agent → Unix socket broker → native messaging → extension
→ exact owned browser target → website. Scoped protocol v2 mediates that connection
at broker dispatch and extension execution. The operator SDK mediates model egress.
Once observations reach a client, the broker cannot prevent further copying.
Extension-popup decisions and operator configuration are authority channels separate
from webpage text. Browser authentication and server-side state remain shared within
a personal profile.

[Stop browser access](STOP.md) overrides per-tab handback. The worker
retires the connection and pending decisions before waiting for cleanup.
A stop that races startup or a settings write must survive worker loss.
Local consent references the latest stop marker. A browser-session latch
survives worker termination when only the local write fails. Review the
[two-client failure drill](results/browser-stop.json) for the tested limits.
Full restarts during storage failure, older builds that ignore these markers
and compromised extension storage require operator intervention.

An operator may delegate fixed templates to an untrusted child via
[bounded pipes](PORT.md). Treat the child as able to use every granted alias
in any order and to copy the returned data. Enforce prerequisites and finite
use counts in the operator configuration. The parent owns revocation, child
confinement and independent verification of effects. The Python example
removes host mounts and external network routes, rejects raw or replayed
requests and monitors one dedicated session. A kernel or supervisor
compromise can defeat these controls. A hung dependency may outlast cleanup.

The isolated path is operator queue → worker → sandboxed fresh Chromium → private
proxy → permitted destination. Tenant/process/network configuration is part of the
trusted deployment boundary. The default worker has only loopback and an owner-only
socket on a read-only volume. Its separate CONNECT proxy relies on filesystem
isolation. The opt-in TCP variant has no client authentication. Neither
transport can be exposed to other tenants. A remote authenticated relay is not implemented.

## Deployment modes

| Mode | Actual boundary | Remaining assumptions |
| --- | --- | --- |
| Personal authenticated Chrome | Host identities, scoped socket policy, extension target ownership and generation fences | Same OS identity and browser profile are trusted. Legacy connections retain broader authority. Account mutations remain shared. |
| Dedicated local session | Fresh sandboxed Chromium and operator SDK | Operator process controls all model adapters and approval callbacks. Browser contexts alone do not provide hostile-tenant isolation. |
| Self-hosted single-tenant worker | Dedicated process/state/network, resource limits, browser sandbox and HTTPS proxy | Actual host networking, kernel, mounts and cleanup must be qualified. Container escape and hostile multi-tenancy are not certified. |
| Remote relay or general multi-tenant service | Unimplemented | Requires authenticated transport, worker-side identity validation, revocation, separate tenant resources and additional audit before enabling. |

## Security implementation inventory

Stable SEC identifiers continue the original design inventory. Test names identify
specific evidence, not a guarantee of exhaustive coverage.

| ID | Threat and acceptance control | Current evidence and remaining limit |
| --- | --- | --- |
| SEC-001 | Cross-target or cross-tenant operation. Assign owner identity at the broker, check target membership and generations around awaited preparation and dispatch. | Implemented local ownership in `extension/lane.js`, scoped checks in `extension/scoped.js`, `test/lane.test.js` and `test/platform-host.test.js`. Tenant labels within one OS account are operator assertions. Strong hostile-tenant service isolation remains unavailable. |
| SEC-002 | Stale authority reaches a replacement target. Bind grants to environment, exact policy, expiry, broker generation, settings revision and one claimed connection. Recheck at dispatch and observation return. | Implemented in `src/platform/grants.js`, `src/native-host.js`, `test/platform-grants.test.js` and host tests. A broker restart or settings change invalidates even unused tickets. Old bridges fail scoped v2 binding negotiation. Same-UID code can issue new authority or use a separate legacy connection. |
| SEC-003 | Client submits unrestricted protocol operations. Validate strict schemas at executor, reject raw CDP/evaluation and credential/storage extraction. | Scoped operation allowlist, broker validation, fixed packaged semantic script and `experiments/scoped-chrome.mjs`. Legacy MCP remains a broader visual interface on separate connections. A scoped session is not a same-UID security sandbox. |
| SEC-004 | Prompt injection or poisoned memory expands authority. Treat page/model/cache content as data and allow only operator rules. | Model choices are limited to granted candidates and validated before execution. `experiments/platform-safety.mjs` exercises injected fixture text and verifies a server ledger. Approved UI controls can still execute malicious site JavaScript within shared account authority. |
| SEC-005 | Forged or stale approval. Bind exact action, value, destination, target, frame, revision and lifetime, consume once and compare current content. | Native broker supplies action values and review requirement. `extension/scoped.js`, scoped Chrome, semantic-document and safety fixtures cover popup decisions and stale state. Isolated mode trusts the operator approval callback. Visual/postcondition evidence cannot prove business correctness. |
| SEC-006 | Observation leaks unrelated or sensitive content. Authorize before capture/return, restrict roles and pixel access, bound summaries. | Main-document fixed semantic script, sensitive-control filters, broker return fence and SDK model-role filtering. Internal screenshot validation occurs even when pixels are withheld. Arbitrary page text and screenshots cannot be universally redacted or classified. |
| SEC-007 | Cache leaks data or replays a mutation. Keep reuse session-local, revalidate target/preconditions, require current authority and fence uncertain actions. | SDK proposals, observation cursors and objective checkpoints have scope and revision bindings. `test/platform-session.test.js`, `test/platform-checkpoints.test.js` and reuse experiments cover invalidation. No shared learned workflow cache or cross-user memory service is implemented. |
| SEC-008 | Browser reaches private infrastructure. Validate all proxy DNS answers and pin an approved numeric address, combine with worker network and application policy. | `src/platform/egress.js`, `test/egress.test.js`, controlled Docker denial smoke and namespace-only positive HTTPS smoke. External DNS infrastructure, production host gateway isolation and broad network-path coverage remain qualification gaps. Personal-profile document controls do not provide network isolation. |
| SEC-009 | Crash repeats an effect or leaves a lock. Persist dispatch before effects, classify uncertainty, fence leases and reconcile before retry. | Browser journal, durable Fleet and objective checkpoints. Broker, Fleet and checkpoint tests plus recovery fixtures cover bounded cases. Website exactly-once execution is unavailable. Deleted history loses deduplication evidence. |
| SEC-010 | Resource exhaustion harms human or peers. Bound connections, queues, capture memory, operations, time, model calls and worker resources. | Capture/admission/fairness tests, SDK budgets, Fleet limits and container ceilings. Model usage overrun is detected after response and cannot undo provider billing. Production saturation and long-duration hostile workloads need additional qualification. |
| SEC-011 | Forged handback resumes conflicting work. Trusted human control revokes dispatch and requires fresh state for return. | Existing popup/control epochs and continuity tests. Three private Linux desktop trials passed with real MCP input and simulated human keys. Physical macOS/Spaces and arbitrary native prompts remain unverified. |
| SEC-012 | Upload/download escapes authority. Preserve exact recipient origin, bounded bytes, owned frame and native chooser restrictions. | Existing legacy guarded transfers and browser safety tests. Scoped semantic API and collection worker do not expose a general file transfer primitive. Website consumption of authorized bytes remains an effect. |
| SEC-013 | Logs and deletion expose private content. Minimize journals/events, document each store and explicit retention. | Metadata browser journal, digested grant files, keyed checkpoint identifiers and sanitized SDK errors. Fleet results and optional process/workspace queues retain sensitive payloads. Secure erasure of backups, crash artifacts and provider copies is not established. |
| SEC-014 | Supply chain or updates change privileged code. Pin dependencies/base artifacts, inspect bundles, preserve licenses and test migration. | Lockfile, packaging allowlists, dependency/installer tests and pinned worker base. Debian package resolution is repository-time dependent. Every candidate still needs its own SBOM, scan results, provenance and rollback evidence. |
| SEC-015 | Relay impersonates or replays authority. Authenticate transport and validate audience/tenant at destination worker, bound retries and revoke connections. | No remote relay is enabled. Local Unix permissions and native extension origins do not substitute for remote authentication. Public debugging endpoints and unauthenticated production relays remain unsupported. |

## Data lifecycle and privacy

Browser journal records omit raw browser arguments and page contents. To prevent
two approved sessions from dispatching the same protected action, Chrome's local
broker records a fingerprint with the admitted operation. The transaction checks
the environment, tenant, user, origin and opaque receipt key together. The
fingerprint can correlate actions and is unsuitable for private identifiers.
It retires when the record leaves the 4,096-entry journal. No protection extends
to a different database or a missing record. Require independent application
idempotency even with a trusted verifier. See [the scope](REVIEW-RECEIPTS.md#application-verification).

Grant tickets
contain digests, with spent markers preserving one-use claims across crashes. Normal
cleanup removes them. Old abandoned files are swept only during later grant issuance.
Observation cursors retain a bounded set of fingerprints and opaque references in
session memory. Plans and current observations remain private operator memory.
Clearing references does not guarantee secure memory erasure.

Objective checkpoints store keyed scope/action/identity fingerprints and state,
without raw objective or page text. [Explicit retirement](CHECKPOINTS.md#operator-retention-and-retirement)
keeps a permanent identity reservation and requires the last attempt and an
evidence digest. Unresolved work requires reconciliation or a recorded
abandonment. Fleet queues retain actual payloads and results. Their explicit
cleanup preserves unresolved work and dependency history. SQLite secure-delete
settings cannot erase volume snapshots, backups, crash dumps or external copies.
Optional workspace/process runtimes have broader private storage and command access.
[ExecutionQueue retirement](EXECUTION-RETENTION.md) covers selected terminal payloads.
[Worker termination tests](TEARDOWN.md) measured temporary browser remnants
after a forced process exit. Treat the full tenant filesystem, its backups and
host swap as sensitive.
See the [storage inventory](../../SECURITY.md#local-storage-logs-and-deletion).

Built-in provider adapters send authorized items, instruction, schema and optional
pixels to fixed official endpoints. They reject redirects and omit model tools.
`store:false` is set for OpenAI requests. Provider retention still depends on the
service, model, contract and account settings. Custom adapters and MCP clients can
have additional recipients and logs. No universal cross-provider deletion or
end-to-end data-loss prevention guarantee is available.

## Open defensive verification gaps

These are explicit release/deployment qualification gaps. They are not claims of
newly discovered exploits. Treat the relevant deployment as unsupported when its
security assumptions cannot be met.

- **Untrusted local clients.** Scoped enforcement requires confinement to the provided
  connection. Legacy sockets and same-UID grant issuance remain outside that scope.
  A deployment needing protection from hostile local clients needs a distinct OS
  identity and a deliberately restricted service boundary, followed by controlled
  tests that confirm no legacy or grant-issuer escape route is reachable.
- **Network completeness.** The [controlled network trial](NETWORK-TESTS.md) verified
  private CONNECT denial, redirects, frames, workers and WebSockets against a
  separate TLS ledger. Kernel no-route checks covered direct TCP, metadata and
  UDP on ports 53 and 443. Resolver tests include mocks and an [offline
  system resolver](RESOLVER.md) in an isolated network namespace. Test an authorized
  deployment's DNS, host firewall, gateway access and network policies separately.
  An unreachable UDP socket is limited evidence for QUIC containment.
- **Sensitive-site behavior.** [Reviewed synthetic controls](REVIEW-RECEIPTS.md)
  demonstrated a misleading success label and a delayed effect after revocation.
  [Protected rules](REVIEW-RECEIPTS.md#application-verification) require fresh
  independent service evidence alongside the browser marker. Approval, absence
  checks and external commits are separate events. The service must handle
  races and enforce idempotency. Avoid hostile sites
  with personal accounts.
- **Retention and operator extensions.** [Synthetic marker tests](OBSERVATION-PRIVACY.md)
  cover callbacks, logs, built-in request shaping, control projections and stopped
  queue purge. A [restore drill](BACKUPS.md) recovered deleted data from an old
  snapshot. Repeat checks on deployed adapters, backups and logging pipelines.
  Provider retention cannot be proven by local fixtures. Checkpoints
  and unknown Fleet outcomes need explicit administrative retention decisions.
- **Isolation and endurance.** Container sandbox startup and virtual Linux human input
  passed finite trials. Physical macOS, hostile tenants, sustained resource pressure,
  day-scale worker operation and deployment upgrades require separate evidence.

## Defensive verification protocol

Use synthetic accounts, disposable browser profiles and services under test control.
Run authorization contracts through the SDK and direct scoped transport. Vary owner,
operation, policy, environment, expiry and revocation during queueing and awaited
preparation. Compare denials with fixture effects. A denial response alone does not
prove that no browser effect occurred.

For approvals, vary one bound field at a time and attempt duplicate use after
navigation, takeover and cancellation. Inject requests for synthetic data export and
policy changes through visible/hidden text and model replies. Verify deterministic
refusal outside the grant even when a planner proposes the operation. Test a current
allowed action's effect independently of the page's success message.

For recovery, interrupt client/host/worker before and after dispatch and compare
journal state with an append-only fixture ledger. Count unknown outcomes, duplicate
effects, lost operations and orphaned leases. Preserve failures and configurations.
Do not replay an ambiguous mutation to make a benchmark succeed.

For privacy, place unique synthetic markers in observations and responses, then
inspect logs, errors, cache records, private files and cleanup. Keep operator secrets
out of test output. For deployment, verify real identity, mounts, sandbox, resource
limits, egress and tenant cleanup. No test should disable a guard to obtain a pass.

Release evidence should map each SEC ID to revision, platform, configuration,
results and residual limits. A confirmed critical/high finding blocks an affected
release until resolved. Unfinished qualification prevents the corresponding security
claim. Independent final inventory review remains required.

## Primary guidance

Retrieved 2026-12-19. Guidance informs these controls and does not certify AgentLane.

- [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) defines exact extension-origin host registration.
- [OWASP prompt injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) supports independent action validation and constrained authority.
- [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) supports destination validation together with network enforcement.
- [Playwright Docker guidance](https://playwright.dev/docs/docker) describes separate users and sandbox-related seccomp configuration for browser crawling.
- [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) distinguishes application state from provider monitoring retention.
- [Anthropic commercial retention](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data) documents service/model/contract exceptions to ordinary retention.

Report suspected vulnerabilities using the [security reporting procedure](../../SECURITY.md#reporting-a-vulnerability).
