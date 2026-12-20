# Self-hosted isolated worker deployment

The default [Compose stack](../../deploy/worker/compose.yaml) runs an
unprivileged Chromium worker without an external network interface. A loopback
proxy forwards traffic through a configuration-bound Unix socket to one
origin-scoped egress process. Only that process has an outbound network. No
service publishes ports, mounts Docker's control socket or loads a personal
profile. Use a separate Compose project, OS trust boundary, configuration,
state volume, socket volume and network for every tenant. This stack assumes
trusted operators and a qualified Linux host.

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

Build on a trusted Linux host. Keep browser profiles and all secrets out of the build context. `deploy/worker/Dockerfile.dockerignore` allowlists package manifests,
source JavaScript and the required entry points. Configuration is mounted read-only
and excluded from the image. Persistent queue records may contain private task data.
The worker runs as UID 1000. Make the file readable by that UID without
broadening access to its parent directory. Protect both host volumes and use
the [queue retention controls](OPERATIONS.md).

```sh
export AGENTLANE_FLEET_CONFIG=/absolute/private/path/fleet.json
docker compose -p agentlane-events -f deploy/worker/compose.yaml build
docker compose -p agentlane-events -f deploy/worker/compose.yaml run --rm --no-deps worker node deploy/worker/sandbox-smoke.mjs
docker compose -p agentlane-events -f deploy/worker/compose.yaml run --rm --no-deps worker node scripts/fleet.mjs init /config/fleet.json
docker compose -p agentlane-events -f deploy/worker/compose.yaml up -d
```

The sandbox smoke uses only a synthetic in-memory document. It must pass on the
actual host before workloads begin. The worker runtime must also launch Chromium
with `chromiumSandbox: true`. Keep the non-root identity, namespace seccomp profile,
capability drop and no-new-privileges settings. If the host rejects namespace or
sandbox initialization, stop and use a host that supports the configuration.
Do not add `--no-sandbox`, privileged mode, `SYS_ADMIN` or host IPC to recover.

### Verify the network boundary

[Docker's none network mode](https://docs.docker.com/engine/network/drivers/none/)
provides only loopback to the worker. The fixed `egress` name maps to
127.0.0.1 there. New configurations can also use `http://127.0.0.1:8080`.
Choose once, as changing any grant field changes queue identity. The worker
refuses an external interface or a different proxy. Only the egress process
may write `/run/agentlane`. Its socket and lifetime lock are owned by the
service account. The worker sees a read-only mount. Keep both volumes local
to a single host with POSIX locking. Never share them across tenants.

Verify the absence of other routes and host sockets on the actual host.
The egress process needs a trusted resolver and a firewall denying private
networks and infrastructure services. Do not connect unrelated containers to
its network. The proxy checks TLS destinations at CONNECT time and cannot
inspect encrypted requests. See [egress controls](EGRESS.md).

### Submit a reviewed job

Replace the synthetic example with a job whose path and heading match the
reviewed origin. The image omits operator job files. Mount a single read-only
file in a short-lived client with the same queue grant.

```sh
export AGENTLANE_JOB=/absolute/private/path/collection.json
docker compose -p agentlane-events -f deploy/worker/compose.yaml run --rm --no-deps -v "$AGENTLANE_JOB:/config/job.json:ro" worker node scripts/fleet.mjs submit /config/fleet.json /config/job.json
docker compose -p agentlane-events -f deploy/worker/compose.yaml exec -T worker node scripts/fleet.mjs monitor /config/fleet.json
```

See [job format](../../examples/public-collection.json), [operations](OPERATIONS.md)
and [scheduling](POOL.md). Increasing capacity creates independent slots in
one process. For horizontal scale assign disjoint job IDs to independent queue
shards. Never mount one live SQLite queue across hosts.

The build uses separate, locked worker and gateway targets. Read
[image qualification](IMAGES.md) and [browser provisioning](ENGINE.md) before
promoting either image. Only the test helper includes certificate and namespace
utilities. Production uses only the worker and gateway. Retain the exact tested
digest pair. The initial qualification covers Linux arm64. Native x64 sandbox
and host-specific validation remain necessary.

### Operate and roll back

Memory, CPU, process count, shared memory and temporary storage are bounded. The
root filesystem is read-only, `/tmp` is ephemeral and `/state` is the only persistent
writable data mount on the worker. The gateway also has its own socket volume.
`init: true` reaps child processes. Queue health checks are local. The gateway
health check connects to the private socket. Neither contacts the destination.
A lost socket stops new claims. By default, a failed process stays stopped for
operator review. External supervisors must preserve the queue's uncertain-outcome
reconciliation contract.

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

### Optional worker restart

Run `node scripts/check-deployment.mjs` with Docker Compose installed. This
renders both plans with a synthetic configuration path and checks the user,
mounts, networking, sandbox settings, process and memory limits. It requires
the restart setting to be the only difference. It starts no services and
does not qualify an actual host.

For a dedicated host that reliably terminates the entire browser process tree
on container exit, you can enable a bounded [Compose restart policy](https://docs.docker.com/reference/compose-file/services/#restart).
First stop producers and drain work. Changing the policy can recreate the
container. Use the same project, reviewed images, volume and configuration.

```sh
docker compose -p agentlane-events -f deploy/worker/compose.yaml \
  -f deploy/worker/compose.recovery.yaml up --no-build --pull never -d
```

The override selects `on-failure:3` for the worker only. The gateway stays
operator-managed. Use both files for subsequent operations. After draining,
apply the base file alone to restore manual restart. [Docker Engine](https://docs.docker.com/engine/containers/start-containers-automatically/)
acts on failed exits. A failed health check on a live process, manual stop
or engine restart can require intervention. Monitor exit codes, restart
counts, service health and queue age independently. Do not layer another
restart manager over this policy.

The replacement opens the same queue. Expired undispatched leases can return
to the queue within their original deadline. A dispatched lease without a
completion record becomes `unknown` and retains its reservations. No automatic
restart supplies a receipt or authorizes a replay. Follow
[reconciliation](OPERATIONS.md) before freeing those reservations. Never use
automatic restart during a backup, restoration, incident review or upgrade.
The [restart qualification](RESTART.md) covers process exits on both sides
of dispatch and records the limits of the test.

## Configuration parser consistency

The worker and browser now share document-path and proxy parsing. Encoded paths,
queries, fragments, backslashes, duplicate paths, control characters and paths that
URL parsing would normalize are rejected before queue startup. This prevents a
configuration from accepting a job that the browser will later refuse. Proxy URLs
must be canonical HTTP origins with an explicit nondefault port and a valid DNS
hostname or IP literal. Credentials, trailing-dot hostnames, paths and normalization
are refused. The documented `http://egress:8080` configuration remains valid. Existing
configurations that relied on normalized URLs require an explicit corrected grant. Existing queue identity remains bound to the original
configuration.

The proxy destination is operator configuration and must still point to the paired
internal sidecar. URL syntax does not attest network placement. The CONNECT proxy
validates public addresses after DNS resolution and pins the numeric destination,
while browser document and method policy adds a separate execution boundary. Neither
control inspects encrypted application semantics. On 2026-12-19, eighteen focused
configuration/worker/egress tests and the real disposable isolated browser fixture
passed after this consistency change. The [45-minute endurance trial](ENDURANCE.md) used its recorded image and
precedes the current loopback-only Compose topology.

## Loopback-only qualification

[Controlled Compose runs](results/private-gateway.json) on Linux arm64 used
the worker and gateway images and the default service commands, identities, sandbox
and security settings. The fixture isolated the egress process from the internet
as well, mapped a synthetic hostname in its own namespace and added a temporary
fixture certificate to worker tmpfs. The TLS private key stayed on the synthetic
server. A short-lived test helper had network administration capability only
inside the disposable egress namespace. Both services retained zero added
capabilities. No ports, external sites or personal profiles were used.

An initial internal-bridge fixture could not allocate a Docker subnet. The
revised fixture uses the none driver for its synthetic server too. The first
successful test used batch scheduling. A second image used the current
continuous pool. In both tests the worker had no off-host routes. Direct TCP
to the test address and metadata address and a UDP datagram to port 53 each
returned `ENETUNREACH`. An unlisted CONNECT returned 403. The approved page
produced one verified extraction and one main-document request per run.
The temporary projects and volumes were removed. A separate forced-exit
[listener test](../../test/private-egress.test.js) verified recovery of a stale
socket and refusal to replace live or unrelated paths.

Reproduce on an authorized local Docker engine with Compose support for
`!reset`, OpenSSL and sufficient scratch space. Choose the local context,
using `default` on a standard Linux engine. The synthetic check creates its
own project, installs the test certificate only in worker tmpfs and removes
its own volumes. The TLS key stays in a private temporary directory.

```sh
export AGENTLANE_DOCKER_CONTEXT=desktop-linux
run=$(node -p 'require("node:crypto").randomUUID()')
worker="agentlane-qualification:worker-$run"
gateway="agentlane-qualification:gateway-$run"
fixture="agentlane-qualification:test-$run"
docker --context "$AGENTLANE_DOCKER_CONTEXT" build -t "$worker" --target runtime -f deploy/worker/Dockerfile .
docker --context "$AGENTLANE_DOCKER_CONTEXT" build -t "$gateway" --target egress -f deploy/worker/Dockerfile .
docker --context "$AGENTLANE_DOCKER_CONTEXT" build -t "$fixture" --build-arg "WORKER_IMAGE=$worker" -f deploy/worker/https-fixture.Dockerfile deploy/worker
node deploy/worker/private-smoke.mjs orchestrate "$worker" "$fixture" "$gateway"
```

Run [both package scans](IMAGES.md#check-both-images) against these local
image IDs. Confirm the [endurance test](PRIVATE-ENDURANCE.md) independently
before sustained operation. Never deploy the synthetic helper.

The worker checks a configured local proxy and loopback interfaces. A public
resolver, production firewall, host kernel, hostile tenant and encrypted HTTP
semantics remain separate deployment responsibilities. Do not infer general
network isolation on another host from these results.

## Historical tests

The earlier bridge fixtures at `95d616e` used a combined Debian development
image. They recorded one independent HTTPS request for one approved collection,
zero additional requests to a forbidden network, a [45-minute recovery run](ENDURANCE.md)
and two initial failures. Chrome needed the reviewed namespace `chroot`
seccomp rule while keeping container capabilities dropped. The fixture also
had to replace an unsupported extra-host setting on a shared network namespace.
See the [Linux user namespace model](https://man7.org/linux/man-pages/man7/user_namespaces.7.html).
A later attempt to allocate an additional internal bridge network exhausted
the local address pool. The current worker uses loopback and a Unix socket.
No unrelated Docker network was removed. Historical image scans failed the
current release threshold. Retain the measurements and use a reviewed new image.
