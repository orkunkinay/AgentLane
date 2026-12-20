# Controlled private worker network qualification

On 2026-12-20, the projected-v1 ARM runtime, egress and fixture-tool images passed
controlled Chromium network tests in their own disposable Compose project. Both
runtime services had `network_mode: none` for this test. A synthetic TLS server and
public-address loopback existed only inside the sidecar namespace. The test used
the existing short-lived namespace setup helper. It exposed no ports, used no live
DNS and contacted no real host, internal application or external destination.

Use the three local image tags and explicit Docker context from the
[deployment fixture build](DEPLOYMENT.md), then run from the repository root.

```sh
node deploy/worker/private-network-test.mjs orchestrate "$worker" "$gateway" "$fixture"
node --test test/network-resolution.test.js
```

Each run announces a private `reportPath` on stderr under
`artifacts/platform/private-network-*/`. A completed run also prints the report
to stdout. Outside Git, the revision is null. Compare the new report with
the published evidence before considering a refresh.

The measured runtime images, source revision and test-script digest are retained in
[private-network.json](results/private-network.json). The fixture preserves the
production non-root identity, capability drop, read-only root, namespace seccomp,
private Unix gateway and Chromium sandbox. Its only test additions are the script,
temporary certificate, namespace-only TLS endpoint and isolated hostname mapping.
An ordinary CLI collection first verifies a positive browser path.

| Case | Observed receipt |
| --- | --- |
| Main document redirect to an ungranted path | Navigation refused and zero `/outside` requests |
| Child frame to an ungranted path or origin | Zero forbidden document requests |
| Subresource redirect to an ungranted origin | Only the original permitted asset request reached TLS fixture |
| Dedicated worker | Worker script loaded once and settled after its forbidden-origin fetch failed |
| Service worker | Normal registration produced no registration object, no active worker and zero script requests |
| WebSocket | Browser reported closure/error and the TLS fixture saw zero upgrade requests |
| Direct TCP and metadata-address TCP | Kernel returned `ENETUNREACH`; the worker had only loopback and no routes |
| UDP ports 53 and 443 | Kernel returned `ENETUNREACH` before any datagram could leave |
| Unlisted CONNECT target | Gateway returned 403 |
| Missing gateway | A new production worker refused startup; TLS ledger did not change |

The independent TLS ledger contained exactly the permitted collection document,
network fixture document, original redirecting asset, dedicated-worker script and
original redirecting main document. It contained no forbidden destination, service
worker script or WebSocket upgrade. The two runtime containers and synthetic helper,
along with the fixture's named volumes, were removed after the test. Active
endurance projects were untouched.

A [separate offline experiment](RESOLVER.md) exercises the gateway image's Linux
system resolver against a synthetic DNS responder with no off-host route.

The unit resolver test uses a controlled Node DNS mock and local TCP server. The first
lookup returns a public numeric address. Before dialing, the mock resolver changes
to a private address; the accepted tunnel still uses the already validated numeric
address. Later private, mixed public/private and unavailable resolver responses all
return 403 with no new fixture connection. No public address is actually dialed;
the test transport maps the one allowed dial to its own loopback server. This proves
the tested proxy's pinning/revalidation logic, and does not establish live DNS
behavior on an arbitrary deployment host.

Earlier fixture attempts are retained in ignored local logs. They included renamed
split-image arguments, the new semantic `readRoles` requirement, and a mistaken
assumption that blocked Playwright service-worker registration must reject its
promise. The actual Playwright block stub resolves without a registration. The
final test checks that distinction and the independent zero-request ledger. No
product guard was relaxed to obtain a passing result.

These tests provide additional SEC-008, SEC-010 and SEC-015 evidence. They cover the
normal service-worker registration path and finite browser fixtures, without a
claim of resistance to every hostile script or browser defect. UDP/443 no-route
validation is a transport restriction, not a full QUIC protocol benchmark. Host
service probing was deliberately avoided; absence of interfaces and routes is the
verified boundary. The sidecar's real external egress bridge, live DNS changes,
production public services, hostile tenants and arbitrary browser versions remain
separate qualification work. No universal SSRF or isolation claim follows.

## Concurrent gateway startup

A duplicate start in the same process used to fail while quietly releasing
the live gateway's interprocess lock. Checking the listener from that same
process missed the failure. The [regression](../../test/private-egress.test.js)
opens a disposable Unix gateway and asks a separate Node process to acquire
and immediately roll back an exclusive SQLite transaction. It checks before
and after a refused duplicate start and after explicit closure.

| Environment | Source | Initial | After duplicate | After close | Runs |
| --- | --- | --- | --- | --- | ---: |
| Darwin arm64, Node 24.18.0 | `d8c9638` | held | **available** | stopped at failed assertion | 1 |
| Linux arm64, Node 24.24.0 | [`a41c794` gateway](results/deadline-images.json) | held | **available** | stopped at failed assertion | 1 |
| Darwin arm64, Node 24.18.0 | `720cead` | held | held | available | 3 |
| Linux arm64, Node 24.24.0 | [`720cead` gateway](results/storage-images.json) | held | held | available | 3 |

Run `node --test test/private-egress.test.js`. For the Linux check the same
test file was mounted read-only under `/app/test` in each local gateway image,
using `--test-name-pattern='duplicate local'`, no network, an owner-only tmpfs,
no capabilities and a read-only root filesystem. No actual outside service
was contacted. All three corrected Darwin rounds also exercised kill and
stale-socket recovery alongside restore and file checks.

The fix uses filesystem metadata and lets SQLite manage its own descriptors.
Opening and closing a second descriptor to inspect a live database can drop
POSIX locks elsewhere in that process. See [SQLite's locking guidance](https://www.sqlite.org/howtocorrupt.html#_posix_advisory_locks_canceled_by_a_separate_thread_doing_close_).
This is a local lock for a single private directory. It does not arbitrate
independent hosts or defend against a malicious process under the same UID.
