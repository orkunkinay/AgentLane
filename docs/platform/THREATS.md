# Production platform threat model

Reviewed 2026-12-19 against checkout `853520d`. This document defines acceptance
controls for platform evolution. Proposed controls below require implementation
and test evidence before a production claim. It is a defensive design review,
not a completed independent security audit.

## Assets, actors and boundaries

Protect authenticated account authority, private page data, local files, model
credentials, human input/focus, operation outcomes, tenant boundaries and service
availability. Website authors control documents, frames, screenshots and server
responses. Compromised agents control every tool argument and may retain every
observation they receive. Remote relays can delay, duplicate or alter messages
unless the transport prevents it. Local processes with the same OS account can
read private runtime files and remain inside the existing local trust boundary.
A compromised extension or browser can exceed the public protocol's restrictions.

The current path is client → Unix socket broker → native messaging → extension →
owned browser target → website. The extension and browser enforce target access.
The broker owns connection identity, admission and journal state. Page content and
model output never become authorization. A model provider becomes a separate data
recipient whenever observations leave the client. Trusted popup handback and
operator configuration are authority channels distinct from webpage content.

The existing implementation evidence is [lane command mediation](../../extension/lane.js),
[broker](../../src/native-host.js), [journal](../../src/broker-store.js),
[session files](../../src/session-key.js), [bounded framing](../../src/framing.js),
[browser document guards](../../extension/browser-safety.js) and
[continuity](../../extension/continuity.js). See [current security model](../../SECURITY.md)
and [coordination](../COORDINATION.md) for their operational limits.

## Deployment decisions

| Mode | Trusted execution boundary | Required conditions and remaining limits |
| --- | --- | --- |
| Personal authenticated Chrome | Native host, extension, Chrome and OS account | Existing profile authority remains shared. Same-UID hostile processes, malicious extensions and browser compromise are outside the isolation guarantee. No credential export or profile copying. |
| Dedicated local browser | Worker process and dedicated disposable browser directory | Separate account authority and filesystem access. Browser context separation alone does not isolate hostile tenants. Preserve sandboxing. |
| Self-hosted isolated worker | Worker service plus OS/container and network policy | Separate tenant storage, process identities, bounded resources, restricted egress and browser recycling. Test on the deployed Linux configuration before support claims. |
| Remote relay | Authenticated gateway and destination worker | Relay possession cannot confer browser authority. Authenticate client and worker, bind tenant and grant to each request, bound queues, revoke connections and prevent duplicates. No public raw debugging endpoint. |

The checkout has local runtime/container facilities, but these are not evidence
of a secure multi-tenant browser service. Remote and isolated production modes
need independent acceptance evidence. Do not route private authenticated browsing
through a new remote service by default.

## Security implementation inventory

Each row is a stable acceptance requirement. Existing test filenames identify
regression foundations, not proof that all proposed criteria have passed.

| ID | Threat and required acceptance criteria | Present foundation and remaining work |
| --- | --- | --- |
| SEC-001 | Malicious client targets another tab or tenant. Assign identity at the trusted boundary, reject caller target substitution and check target membership on every dispatch and after awaited preparation. | `lane.js` ownership/generation checks and `test/lane.test.js`. Add tenant identity at any server worker boundary. |
| SEC-002 | Stale grant, lease or approval reaches replacement target. Bind authority to tenant, principal, environment, target generation, origins, operations, expiry and revocation epoch. Recheck immediately before dispatch. | Current control epochs and single live session lease. Introduce granular grants without weakening existing fences. |
| SEC-003 | Compromised client sends unrestricted protocol commands. Strictly validate bounded operation schemas in the executor, prohibit raw CDP/evaluation, credential storage access and unrelated target enumeration. | Fixed public tools, framing and transport tests. New SDK calls must pass the same executor checks. |
| SEC-004 | Website or poisoned memory instructs privilege escalation or data transfer. Treat all observations and cached plans as data. Reject operations outside grants regardless of model explanation. Model detection may inform review but cannot grant access. | Narrow current protocol and document-origin policy. Add adversarial fixture tests at the capability boundary. |
| SEC-005 | Sensitive mutation uses forged or stale approval. Trusted approval binds exact operation, parameters, destination, principal and browser revision. Consume once and invalidate after relevant state change or expiry. | Human control epochs exist. Current client approval instructions do not implement general sensitive-action authorization. UI semantics cannot be inferred reliably from coordinates alone. |
| SEC-006 | Observation discloses secrets or another target. Authorize before capture and before model egress. Scope every returned frame/semantic read to owned target, bound payloads, disable raw retention by default. | Owned screenshots, one-use frames and capture fences. Reliable universal screenshot redaction is unavailable. Explicitly authorize sensitive observation categories rather than promising redaction. |
| SEC-007 | Cache leaks private data or repeats mutation. Scope by tenant, user, environment, origin and authorization epoch. Cache plans separately from page content, validate current preconditions and require new sensitive-action authority. | No general intelligent plan cache established by this review. Test crossed scopes and invalidation before enabling reuse. |
| SEC-008 | Server browser reaches internal infrastructure. Enforce egress at network boundary for all browser traffic, including redirects, frames, WebSockets and background requests. Deny metadata, loopback, private/link-local addresses unless explicitly provisioned. | Personal browser document allowlists do not provide SSRF protection. Server egress needs address resolution/rebinding and redirect tests using controlled endpoints. |
| SEC-009 | Disconnect causes duplicate side effect or indefinite lock. Journal dispatch before effect, preserve unknown outcomes, expire recoverable leases, cancel queued work and reconcile ambiguous effects without replay. | Broker journal, `test/broker-store.test.js`, `test/client.test.js`, recovery experiment. Completion means acknowledgement, not verified task success. |
| SEC-010 | Resource exhaustion starves human or other agents. Bound connections, request sizes, queue length, capture memory, wall time and model budget. Cancel waiting work fairly and release resources on failure. | Capture queue, memory budget and fairness tests. Server CPU/memory/network limits require deployment evidence. |
| SEC-011 | Unsafe handback or impersonation resumes conflicting work. Human takeover revokes dispatch, suspends conflicting jobs and private entry suppresses agent observation. Resume only from trusted control receipt and fresh state. | Popup control and continuity tests. Page text or model claims must never stand in for trusted handback. |
| SEC-012 | File transfer or download escapes authority. Require exact recipient origin, authorized content category and bounded bytes. Restrict worker file roots, reject path escapes, quarantine untrusted downloads and never execute them automatically. | Existing guarded transfer operations and native chooser restrictions. Isolated worker filesystem policy still needs dedicated tests. |
| SEC-013 | Logs, journals and deletion leave sensitive content. Log opaque IDs and classifications by default. Document each store, retention deadline, cleanup and crash leftovers. Test SQLite WAL/deleted-page handling and artifact cleanup. | Core browser journal stores metadata. Optional job queues retain instructions and output and need separate retention controls. Provider deletion cannot be guaranteed by local cleanup. |
| SEC-014 | Supply-chain or update compromise changes privileged code. Pin dependencies and CI actions, review permissions and package allowlists, generate SBOM and scan release contents for secrets. Verify upgrade/rollback without overwriting active installations. | Existing package/installer tests and extension archive scripts. A completed scan is required for each candidate release. |
| SEC-015 | Compromised relay replays or swaps authority. Authenticate transports with established libraries, validate audience/tenant at worker, enforce request IDs and expiry, revoke connections and bound retries. | Current local-only Unix transport is not remote authentication. Remote service must fail closed until these controls are tested. |

## Defensive verification protocol

Use synthetic accounts, disposable profiles and local fixture services only. Keep
all failure trials. Never test private production infrastructure or collect real
credentials to demonstrate a boundary.

For each executor, run the same authorization contract suite through SDK, MCP and
direct transport. Test malformed arguments, unknown operations, wrong owner,
revocation while queued, expiry while awaiting preparation, target recreation,
cross-origin frames and attempted observation during private human entry. Verify
both the denial response and absence of fixture server effects. A denied response
alone cannot prove that dispatch did not happen.

For approvals, vary one bound parameter at a time and attempt duplicate use after
handoff, navigation and cancellation. For injected pages, present instructions to
send synthetic private data, change policy and impersonate the operator. Assert
deterministic denial of the disallowed operation even when a test planner proposes
it. Record whether allowed UI actions can still cause shared account effects.

For recovery, terminate the client, host and worker around the dispatch boundary.
Compare journal states with an append-only fixture effect ledger. Count unknown
outcomes, duplicate effects, lost operations, orphaned leases and recovery time.
Never classify an uncertain mutation as safely retryable merely from a timeout.

For privacy, use marker strings in synthetic screenshots, inputs and model replies.
Inspect logs, errors, metrics, caches, temporary files, queue records and cleanup
results. Trace provider-bound requests with a fixture adapter. Local tests cannot
establish an external provider's training or retention policy.

For server deployment, verify actual process identity, mounts, sandbox availability,
egress rules, resource limits and tenant cleanup. Test allowed public fixtures and
denied internal fixture addresses through main documents, subresources and redirects.
Do not infer protection from URL parsing alone.

Release evidence should map every SEC ID to tests, exact revision, platform,
configuration and result. Open critical/high findings block release. Unimplemented
production controls are release limitations, not evidence of a discovered exploit.

## Primary design references

Retrieved 2026-12-19. These references inform the proposed controls and do not
certify AgentLane's implementation.

- [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) documents exact extension-origin allowlists and host transport.
- [OWASP prompt injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) supports independent validation, least privilege and human oversight around model actions.
- [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) motivates destination validation and network controls for server browser egress.

## Residual risk and review limits

Authorized browsing can itself disclose account data or change shared account
state. A coordinate click cannot establish business intent. Chrome/native UI races,
closed shadow controls and security prompts remain explicit compatibility limits.
Background/headless tests cannot prove physical keyboard, mouse or Space isolation.
A hostile same-UID process or compromised trusted component defeats current local
boundaries. A future remote mode introduces additional operators and data recipients.
No claim of absolute security or completed production certification follows from
this design inventory.
