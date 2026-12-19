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
The image build and sandbox launch remain pending until their results are recorded.
