# Self-hosted isolated worker deployment

The Compose envelope runs one tenant in one non-root browser worker and a dedicated
origin-scoped egress proxy. The worker has an internal bridge only. The proxy also
has an outbound bridge. No service publishes ports, mounts the Docker socket or
loads a personal Chrome profile. Each tenant needs a separate Compose project,
configuration, state volume and network. This envelope is a starting point for
single-tenant deployment and requires host-specific security acceptance.

Create an operator-owned config file outside the repository with these fields.
Choose a public HTTPS origin that you are authorized to automate.

```json
{
  "tenant": "event-collection",
  "origin": "https://www.wikipedia.org",
  "proxy": "http://egress:8080",
  "directory": "/state/fleet",
  "capacity": 1,
  "paths": ["/"]
}
```

Do not put credentials, browser cookies or private profile paths in the build
context. `deploy/worker/Dockerfile.dockerignore` allowlists package manifests,
source JavaScript and the required entry points. Configuration is mounted read-only
and excluded from the image. Persistent queue records may contain private task data.
Protect the host volume and use the queue's retention controls.

```sh
export AGENTLANE_FLEET_CONFIG=/absolute/private/path/fleet.json
docker compose -p agentlane-events -f deploy/worker/compose.yaml build
docker compose -p agentlane-events -f deploy/worker/compose.yaml run --rm worker node deploy/worker/sandbox-smoke.mjs
docker compose -p agentlane-events -f deploy/worker/compose.yaml run --rm worker node scripts/fleet.mjs init /config/fleet.json
docker compose -p agentlane-events -f deploy/worker/compose.yaml up -d
```

The sandbox smoke uses only a synthetic in-memory document. It must pass on the
actual host before workloads begin. The worker runtime must also launch Chromium
with `chromiumSandbox: true`. Keep the non-root identity, namespace seccomp profile,
capability drop and no-new-privileges settings. If the host rejects namespace or
sandbox initialization, stop and use a host that supports the configuration.
Do not add `--no-sandbox`, privileged mode, `SYS_ADMIN` or host IPC to recover.

Docker's internal bridge and the proxy setting require verification on each host.
The worker requests no external DNS resolver, while Docker resolves the local
`egress` service name. Confirm that external DNS, UDP, direct IP traffic, host
services and metadata endpoints are unreachable from the worker. The proxy binds
all interfaces inside its own container and has no authentication. Its network must
contain only the paired worker. Do not add unrelated services to these bridges.
See [egress controls](EGRESS.md) for HTTPS tunnel limits and residual risks.

The image pins official Node 24 Bookworm by multi-platform digest and checks exact
Playwright 1.65.1 before installing its matching Chromium. `npm ci --ignore-scripts
--omit=dev` uses the committed lockfile. Browser system packages come from Debian's
package repositories during the build, so the current Dockerfile does not provide
byte-for-byte reproducible OS package installation. Record image digest, dependency
inventory and scan results for each candidate release. Preserve third-party license
files in `deploy/worker` when distributing this configuration.

Memory, CPU, process count, shared memory and temporary storage are bounded. The
root filesystem is read-only, `/tmp` is ephemeral and `/state` is the only persistent
writable mount. `init: true` reaps child processes. Queue health checks are local and
make no browser or external network request. A failed process stays stopped for
operator review. External supervisors may restart the service only while respecting
the queue's uncertain-outcome reconciliation contract.

Use `docker compose ... stop` for a controlled stop. Inspect queue health and unknown
outcomes before restarting. Back up state with the worker stopped. Retain the prior
image digest and compatible configuration for rollback. Never restore a queue backup
and assume interrupted mutations can safely replay. Do not delete the named state
volume as routine shutdown.

Validation status and actual build/sandbox results must be recorded with the release
candidate. A successful synthetic launch establishes browser startup on that kernel,
not hostile-tenant isolation or universal production suitability. Playwright's
[Docker guidance](https://playwright.dev/docs/docker) recommends a separate user and
namespace seccomp profile for crawling. This deployment keeps those controls and
adds restricted worker networking and resource limits.

## Validation checkpoint

At the initial 2026-12-19 checkpoint, Compose configuration and assertions for
non-root identity, read-only roots, internal worker networking and absence of
published ports passed. The pinned seccomp profile parsed with a default-deny
policy and namespace syscall allowances. Entry-point syntax and formatting passed.
The Linux/arm64 image built successfully with Node 24.24.0, Playwright 1.65.1 and
Chromium 159.0.8154.6 (build 1255). The first sandbox launch failed because upstream
seccomp gated `chroot` on a dropped container capability. The local profile now
permits that syscall while Linux still checks namespace capabilities. Container
capabilities remain dropped, and no-new-privileges remains enabled. See the
[Linux user namespace capability model](https://man7.org/linux/man-pages/man7/user_namespaces.7.html).
The second synthetic sandbox launch passed with network disabled, a read-only root,
UID 1000, the shipped seccomp profile and the documented resource ceilings. The
original failed trial is retained in ignored local artifacts. Fleet init and local
health also passed using a disposable named volume with networking disabled.

The tested image digest was
`sha256:ee651fdc44330130217a86739a55692dd470f1944641c2042cf3b81c5c6e16a5`.
This is development validation, not a published release image. Synthetic collection also passed through the real Fleet queue, `workOnce` and
`launchFixture`, with one fixture HTTP request, expected extracted heading, no
request on a second empty-queue run and rejection of a disallowed task path.
The test injects an adapter mapping the loopback fixture origin to its logical
public-origin grant. It does not test production origin enforcement, public HTTPS,
DNS egress, host gateway denial or a live proxy connection.

The exact collection test used the following invocation from the repository root.
The image tag is a disposable local development image, not a registry release.

```sh
docker --context desktop-linux run --rm \
  --name agentlane-collection-fixture-20261219 --network none \
  --user 1000:1000 --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --security-opt seccomp=deploy/worker/seccomp.json --init \
  --pids-limit 256 --memory 2g --cpus 2 --shm-size 256m \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=1770 \
  --mount type=bind,source="$PWD/deploy/worker/collection-smoke.mjs",target=/app/deploy/worker/collection-smoke.mjs,readonly \
  agentlane-platform-worker-20261219:fixture \
  node /app/deploy/worker/collection-smoke.mjs
```

The test returned `synthetic_collection_passed` and
`productionEgressTested: false`. External egress enforcement needs separate
integration evidence.

A separate controlled Docker network trial passed using the real sidecar and
sandboxed `launchIsolated` worker. The fixture TCP server lived on a second internal
network. The sidecar first connected once to establish that the fixture was live.
The worker could not connect directly across networks. Its explicit CONNECT request
for a synthetic hostname mapped to that fixture's private address returned 403.
Actual Chromium navigation through the proxy also failed. The fixture ledger stayed
at exactly one baseline connection. The test created and removed only its own
containers and networks and published no ports.

```sh
node deploy/worker/network-smoke.mjs orchestrate agentlane-platform-worker-20261219:fixture
```

The orchestrator defaults to Docker context `desktop-linux`. Set
`AGENTLANE_DOCKER_CONTEXT` explicitly for an authorized Linux test daemon. The test
uses two internal networks so it cannot make an external production request. It
checks private-address denial and cross-network isolation. It does not establish
successful public HTTPS tunneling, external DNS denial, host gateway isolation,
Internet-facing firewall configuration or malicious-tenant containment. A positive
public HTTPS test requires an authorized controlled public endpoint whose DNS and
TLS configuration satisfy the unchanged production egress policy.

## Positive HTTPS collection fixture

The namespace-only HTTPS smoke executes the real production `launchIsolated`,
`startEgress`, Fleet queue and `workOnce` against a synthetic heading. It creates
one internal Docker network. A short-lived setup helper assigns `11.0.0.1/32` to
loopback inside a dedicated container network namespace. No public subnet is routed
through the Docker VM or host. The runtime proxy and browser retain all capability
drops. Only the setup helper has NET_ADMIN. A synthetic self-signed certificate is
trusted in the disposable browser container's NSS database. Host trust and personal
browser profiles remain untouched. Production IP validation and TLS checking stay
active. The certificate and key are removed with the fixture directory.

```sh
docker --context desktop-linux build -t agentlane-platform-https-fixture:20261219 -f deploy/worker/https-fixture.Dockerfile .
node deploy/worker/https-smoke.mjs orchestrate agentlane-platform-https-fixture:20261219
```

The test-only Dockerfile derives from the existing local development image
`agentlane-platform-worker-20261219:fixture` and adds `iproute2` and NSS tools.
Build the normal worker image under that local tag first when reproducing it.
These tools and setup capabilities are absent from the shipped runtime image.

On 2026-12-19 the positive collection passed on Docker Desktop Linux/arm64 with
sandboxed Chromium 159. The expected heading was returned, the HTTPS fixture saw
exactly one request, and a second worker visit found an empty queue. Both fixture
networks stayed internal. The negative network smoke also passed again with one
baseline TCP connection and zero extra connections after direct, CONNECT and
browser denials. A first positive-fixture orchestration attempt failed because
Docker forbids `--add-host` with container network sharing. A dedicated read-only
fixture hosts file resolved that harness configuration issue.

This establishes a successful production code path in a controlled namespace.
External DNS, production public TLS infrastructure, general host-gateway isolation,
long-running workloads and hostile tenant containment still require their own
qualification. The runtime Dockerfile now copies the project license and seccomp
third-party notices into the image, and its context allowlist includes those files.

## Configuration parser consistency

The worker and browser now share document-path and proxy parsing. Encoded paths,
queries, fragments, backslashes, duplicate paths, control characters and paths that
URL parsing would normalize are rejected before queue startup. This prevents a
configuration from accepting a job that the browser will later refuse. Proxy URLs
must be canonical HTTP origins with an explicit nondefault port and a valid DNS
hostname or IP literal. Credentials, trailing-dot hostnames, paths and normalization
are refused. The documented `http://egress:8080` configuration remains valid. Existing
configurations that relied on normalized URLs require an explicit corrected grant;
no running configuration is rewritten automatically.

The proxy destination is operator configuration and must still point to the paired
internal sidecar. URL syntax does not attest network placement. The CONNECT proxy
validates public addresses after DNS resolution and pins the numeric destination,
while browser document and method policy adds a separate execution boundary. Neither
control inspects encrypted application semantics. On 2026-12-19, eighteen focused
configuration/worker/egress tests and the real disposable isolated browser fixture
passed after this consistency change. The ongoing endurance trial uses its recorded
immutable image; it does not certify later source edits absent a rebuilt-image run.
