# Security model and reporting

This document describes the current development source. Installed store packages,
older native hosts and running MCP processes can have different capabilities. Check
versions and the [release inventory](docs/platform/inventory.json) before relying on
a control. AgentLane operates with authenticated account authority and remains
subject to the limitations below. No absolute security or completed independent
production certification is claimed.

## Trust and supported boundaries

The local native host, extension, Chrome, operator SDK and OS account are trusted.
Websites, screenshots, extracted text, model output and stored navigation information
are untrusted. Native messaging uses exact extension-origin allowlists, bounded
framing and an owner-only Unix socket. The local browser broker has no TCP listener.
The default isolated worker has a loopback-only forwarder and a dedicated
Unix socket to the egress process. See [Chrome's native messaging contract](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging).

A hostile process with the same OS identity can read private files, issue its own
local grants or use legacy browser connections. AgentLane does not isolate that
process, an agent with unrestricted shell tools, a malicious extension or a
compromised browser. Confine an untrusted agent to the interface its operator
provides. Personal Chrome profiles share authentication and server-side authority.
Separate tabs do not provide strong tenant isolation.

## Local scoped browser protocol v2

The operator SDK issues a one-use private-file witness binding the exact policy and
browser environment. The native host claims it exclusively and binds the socket to
a host-assigned owner. The caller cannot select another tab or session. The broker
validates operation schemas, exact navigation URLs, action rules, expiry, operation
and action budgets, and revocation. It rechecks grants at dispatch and before
returning observations. The extension checks ownership, control generation,
document URL and fresh observation state at the browser boundary. Older bridges
without scoped protocol v2 fail the scoped connection handshake.

The policy identifies tenant, user, agent, objective, origin, exact URLs, readable
roles, pixel access and permitted actions. Those identity labels are operator
configuration within one trusted OS account. They do not authenticate independent
remote tenants. The actual enforcement is in
[grants](src/platform/grants.js), [native dispatch](src/native-host.js),
[scoped extension controls](extension/scoped.js) and [lane ownership](extension/lane.js).

An omitted `readRoles` grants no labels. Every control and condition needs
its role named explicitly. Each model needs a nonempty subset. The SDK,
broker and browser enforce observation scopes. Model selection, external
transmission and client retention still require a trusted operator application.

Semantic observation uses a fixed packaged script in the owned main document.
It returns a bounded visible viewport summary, with allowed roles and opaque target
references. Password and recognized credential controls are excluded. These finite
filters cannot recognize every sensitive value displayed by an application.
Arbitrary JavaScript, raw CDP, cookies, authentication headers, password databases,
profile copying and unrestricted storage reads are absent from the public interface.
When pixel access is disabled, trusted browser processes can still capture internal
images to validate an action. Those images are withheld from the scoped client.

Article grouping needs a separate `records` policy bound, SDK consent
version 4 and matching protocol support. The executor computes article
membership in one read and validates field roles before use. Missing or
ambiguous required labels prevent a result. Misleading site markup or text can
still make a grouping incorrect. See [record limits](docs/platform/RECORDS.md).

Actions bind exact role, label, mode, operator-supplied value, destination where
applicable, target reference, coordinates, frame and revision. Sensitive actions
require trusted extension-popup approval by default. An operator may preauthorize
an exact routine rule. Conservative label checks can require additional review,
but labels cannot establish business risk. The extension consumes the exact review
and compares a fresh image before execution. Navigation, control changes, expiry
or changed content invalidate the action. A final browser race remains possible.
A page can assign unexpected JavaScript behavior to an otherwise approved control.

Visible postconditions alone cannot prove that a server transaction succeeded.
For consequential actions use [application receipts](docs/platform/REVIEW-RECEIPTS.md#application-verification)
and enforce idempotency at the service. A receipt rule requires one reviewed attempt,
an independent absence check before input and a committed receipt with its visible
marker afterward. The trusted application supplies the read-only verifier.
Treat the SDK's tenant and user as caller-provided labels. Another tab
can switch the website account between approval and dispatch. Enforce
the [account precondition](docs/platform/REVIEW-RECEIPTS.md#account-changes-in-another-tab)
at the service in the same transaction as the effect. A receipt check may
detect an incorrect effect only after it happens.
The broker requires a fresh exact permit on every open, navigation, review and
input for this grant. It consumes the permit before admission. A serialized
ticket cannot manufacture it. The trusted same-user operator still controls
grant issuance, approval integration, receipt accuracy and data retention.
After checking separate SDK consent, the broker reserves the receipt key in
the same local transaction as the operation. A second request in that browser
environment, tenant, user and origin gets `RECEIPT_CONFLICT` while the first
record remains. Changing agents, rules or objectives does not create a new
reservation. Different keys, other profiles, nonparticipating clients and
effects initiated by page scripts are outside this check.
Unknown effects require reconciliation. Never infer retry safety from a timeout.

## Legacy MCP and human ownership

The eight legacy `lane_*` tools retain their existing visual interaction contract.
They enforce owned targets, origin policy, screenshot tokens, focus/minimization
guards and human handback. They do not inherit scoped SDK action rules, model grants
or general sensitive-action approval. A scoped socket rejects legacy input methods,
but the broker continues to accept separate legacy connections for compatibility.
Do not give an untrusted client direct same-UID broker access and claim that a scoped
session limits all of its authority.

A tab may still be selected inside an unfocused window. In the current source,
the extension checks both states before each input phase. An activation revokes
that owner's observation and pending review. A person handing a selected tab
back can authorize switching to the live workspace start page. A competing
window or tab change can race Chrome's asynchronous checks. Reconcile a
[partly delivered input](docs/platform/TAKEOVER-SCOPE.md) before proceeding.
Never inject a compensating release into a tab the person may now control.

A trusted supervisor can [delegate fixed operations](docs/platform/PORT.md)
over two inherited pipes. Each alias has a use cap. Calls carry a sequence
number and no user parameters. Pipe loss closes the dedicated scoped session.
Limit output fields before delegation because a recipient can retain its reply.
Confine the child separately, deny it access to broker and grant state, and
arrange process cleanup. Never forward untrusted errors, child stderr or
page contents into operator logs. A hung or disconnected client may still
have triggered a website action. Check independent receipts before resuming.

The existing screenshot/input disclosure and separate semantic consent must be
accepted for their respective features. Selected websites restrict direct navigation
and, in updated source, guarded main/subframe document destinations. Scoped sessions
add exact document URLs. Subresource traffic and shared account effects remain
outside that document policy. Explicit Any website mode permits HTTP(S), with
credentials and non-HTTP(S) schemes rejected. This is not a network or data-loss
prevention boundary. See [browser boundaries](docs/BROWSER-BOUNDARIES.md).

Moved tabs lose ownership. Queued work, revoked generations and interrupted
continuations cannot adopt a replacement. Human takeover suspends conflicting
operations. Private credential entry belongs in trusted browser sign-in, followed
by verified handback. Cooperating sign-in completion documents have the narrower
[completion contract](docs/AUTONOMY.md#automatic-return-after-sign-in).
Native prompts, closed-shadow controls, security interstitials, notifications and
OS authentication sheets remain finite compatibility boundaries.

In source setup, [Stop browser access](docs/platform/STOP.md) disconnects
all AgentLane clients for this profile and invalidates both disclosures,
offers, automatic return and in-memory decisions. Old targets remain for
human release only. A sent request may still finish. If saving fails,
retry the stop or disable the extension before restarting Chrome.
Earlier builds may ignore the stop marker. Keep them disconnected during
[rollback](docs/MIGRATION.md#source-upgrade-and-rollback).

## Operator models and information disclosure

Model adapters run in the trusted operator process. The SDK filters authorized
roles and candidates, validates outputs and budgets, and transmits pixels only
when both policy and model grants allow them. Models cannot authorize a new rule.
These controls apply to the provided SDK path. A client that receives authorized
observations can copy or transmit them elsewhere. Custom adapters and event handlers
are trusted code and can retain their inputs. Native browser grants do not provide
end-to-end model-provider data-loss prevention.

The built-in adapters use fixed official OpenAI and Anthropic HTTPS endpoints,
reject redirects, omit model tools and return sanitized error codes. API keys are
explicit operator configuration held in adapter closures. AgentLane's adapters do
not persist raw prompts or responses. OpenAI requests set `store:false`, which does
not guarantee zero provider retention. Provider agreements, model-specific handling
and account settings determine retention. Review
[OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) and
[Anthropic commercial retention](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data)
before sending private observations. An MCP client can have its own provider and
retention policy independently of these adapters.

## Local storage, logs and deletion

| Store | Actual contents and retention limits |
| --- | --- |
| Extension | Website policy, consent versions, interaction restrictions, random environment and stop/acceptance markers stay in local settings. Trusted session memory retains an exact-target witness, control and handoff metadata. A stopped tab can retain opaque release and uncertainty state even for a temporary client. No saved screenshot or grant. |
| Browser broker journal | Up to 4,096 recent operation records with opaque IDs, operation names, times and outcomes. Protected input adds an SHA-256 fingerprint of the environment, tenant, user, origin and receipt key. Use opaque nonsecret keys. No raw browser arguments, URLs, screenshots or typed text. Interrupted mutation dispatch becomes unknown. The fingerprint expires with its journal record. |
| Runtime control registry | Connection ID, adapters, control state/version, RSS, recent heartbeat, intent, outcome, timing and assistance request ID, reason and state. Use opaque request IDs without private data. Starting a connection retires connections and requests older than a minute without a heartbeat. New admissions trim settled action rows to 1,023 before inserting. No timer deletes an idle registry. |
| Scoped grant files | Digests and spent-ticket markers. The token and policy remain in the operator process. Disconnect cleanup removes tickets. Abandoned old records are swept on later issuance, subject to capacity limits. This is not scheduled deletion. |
| SDK memory | Observations, screenshots and proposals while needed. Observation cursors retain bounded fingerprints. Close drops observation history, cached plans and pending proposals. The caller, adapter closures, policy and unresolved verification data can retain references. JavaScript offers no secure memory erase. |
| Objective checkpoints | Keyed identifiers, scope/action fingerprints, outcomes, attempts and reconciliation evidence digests. They omit raw objectives and page contents. [Operator retirement](docs/platform/CHECKPOINTS.md#operator-retention-and-retirement) removes details while keeping a permanent record that blocks ID reuse. No automatic expiry or physical erasure. |
| Isolated browser | Per-launch scratch and temporary profiles. The single-tenant Compose worker also uses a private temporary home. A crash can leave all three behind. See [measured recovery and cleanup](docs/platform/TEARDOWN.md). |
| Fleet queue | Private job payloads, paths, extraction schemas, results and metadata. Explicit cleanup removes eligible terminal jobs after the chosen cutoff and preserves unresolved/dependent records. Secure-delete SQLite settings do not erase backups, filesystem snapshots or external copies. |
| Optional workspace/process queues | Can retain private text, commands, arguments, document changes and output. Use [explicit terminal payload retirement](docs/platform/EXECUTION-RETENTION.md) for ExecutionQueue results. Other stores, files, snapshots and backups require separate handling. |
| Diagnostics and experiments | Application callbacks, client logs, Docker logs and fixture artifacts have separate retention. Do not enable verbose page logging or attach personal profiles/screenshots to reports. |

Local SQLite files, journals, temporary files, crash dumps, backups and filesystem
snapshots need operator retention controls. A crash can leave temporary browser
profiles or files. Stop workers and inspect uncertain operations before deleting
state. Deleting history also removes deduplication evidence. Local cleanup cannot
revoke copies already delivered to a client or model provider. There is no universal
auditable secure-erasure guarantee.

Follow the [stopped queue recovery procedure](docs/platform/BACKUPS.md) before
restoring Fleet. An older snapshot can omit the pause flag or restore private
values and runnable jobs. Compare external receipts and deletion decisions
before allowing claims. [Synthetic marker tests](docs/platform/OBSERVATION-PRIVACY.md)
describe exactly which outputs and stores were checked.

## Self-hosted isolated workers

The [deployment envelope](docs/platform/DEPLOYMENT.md) uses fresh sandboxed non-root
Chromium, read-only roots, dropped capabilities, no-new-privileges, a loopback-only worker
network and bounded resources. A dedicated HTTPS CONNECT proxy checks canonical
public-origin grants, validates all DNS answers and pins a numeric destination.
The application also restricts document paths and methods. Read-oriented GET/HEAD
requests can still cause application side effects. The proxy cannot inspect TLS
contents, encrypted Host headers or business intent.

Use a separate project, process, state volume and network for each tenant. The default
proxy relies on a per-project owner-only socket volume. Give only its worker a
read-only mount. Legacy TCP proxy mode has no client authentication and requires
dedicated private network controls. Never publish its port. No remote authenticated relay or general hostile multi-tenant
browser service is implemented. Do not expose a raw browser debugging endpoint.
Containers share a host kernel, and deployment requires verification on that host.
Never disable Chromium sandboxing to make a test or workload run.

Controlled tests cover synthetic extraction, namespace-only positive HTTPS,
private-address CONNECT denial, a [loopback-only Compose worker](docs/platform/DEPLOYMENT.md)
and private Linux desktop concurrency. They do not
establish public DNS infrastructure security, general host-gateway isolation,
physical macOS isolation, hostile-tenant containment or long-term service reliability.
See [threat inventory](docs/platform/THREATS.md),
[safety fixtures](docs/platform/SAFETY-TESTS.md) and
[virtual desktop results](docs/platform/VIRTUAL-DESKTOP.md).

## Reporting a vulnerability

Use the repository's GitHub Security tab and its
[private vulnerability-reporting option](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)
if available. Availability has not been asserted here. If no private option
is offered, open a minimal public issue requesting a private reporting route without
posting sensitive details. No dedicated security mailbox, response deadline or
bounty program is currently specified.

Provide the source revision, installed extension/native-host versions, OS/browser
versions, affected boundary, impact and a minimal synthetic reproduction. Include
expected and observed effects and redacted logs. Never include live credentials,
private account data, real browser profiles or another person's screenshots. Test
only your own authorized fixtures. Preserve uncertain outcomes and avoid repeating
real side effects while investigating. Maintainers should record assessment,
mitigation, regression evidence and any affected release versions before publication.

To remove the local integration, follow [migration and cleanup](docs/MIGRATION.md).
Disable the extension and stop its own sessions before removing that installation's
native registration or state. Preserve unrelated profiles and live hosts. Do not
remove Chrome profile files as ordinary AgentLane cleanup.
