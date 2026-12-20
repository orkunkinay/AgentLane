# Offline system resolver qualification

`deploy/worker/resolver-fixture.mjs` is an opt-in Linux ARM64 gateway experiment.
It complements mocked DNS unit tests by exercising the gateway image's actual
`dns.lookup` and system resolver. No production source, Compose file, browser
sandbox or application-worker privileges change.

The orchestrator creates uniquely named disposable containers and one volume in a
Docker context whose endpoint must be a local Unix socket. An anchor has `network=none`. A one-shot helper receives NET_ADMIN
only in that anchor's namespace to put `11.0.0.1/32` on its loopback interface. The
address is public-classified by the unchanged egress policy but has no off-host
route. It is never contacted on the host or Internet.

The synthetic server shares that namespace, with NET_BIND_SERVICE only. It serves
UDP DNS on loopback port 53, control on loopback 9090 and synthetic TLS on the
loopback-owned test address port 443. It has no forwarding resolver. The gateway
runs its unchanged image command as UID 1000, read-only, cap-drop ALL, with
no-new-privileges and bounded resources. A mounted test `resolv.conf` names only
127.0.0.1. DNS is not monkeypatched, replaced with hosts entries or injected into
Node APIs. The gateway's real owner-only Unix socket carries CONNECT requests.

The image seeds a 0700 socket directory in a dedicated Docker volume. The
server mounts the directory read-only. No fixture receives CHOWN.
The server and probe verify Linux container context, explicit fixture opt-in,
loopback-only interfaces and absence of non-loopback/default IPv4 routes before
opening sockets. No host display, Docker socket mount, published port, real site,
account, application worker or browser is involved.

## Controlled scenarios

1. Public answer. The real system lookup returns the synthetic loopback-owned
   public-classified address. A CONNECT tunnel completes normal CA and hostname
   verification against the generated one-day fixture certificate, then echoes a
   synthetic marker.
2. Mixed answer. The DNS responder returns that address plus 127.0.0.1. CONNECT
   must be refused before TLS reaches the fixture server.
3. Private-only answer. CONNECT must be refused.
4. Changing answer. The first A query returns the synthetic public address; every
   later A query returns 127.0.0.1. The first tunnel must establish without a
   second hostname lookup. A subsequent CONNECT must be refused, while the already
   established TLS tunnel still echoes its marker. The DNS ledger must contain
   exactly those two A answers for this stage. TLS connection count stays at two
   across the entire trial, proving denied cases did not reach that listener.

The response TTL is zero. AAAA requests receive authoritative empty answers.
Unknown names receive NXDOMAIN and are never forwarded. The synthetic DNS parser
accepts one bounded ordinary IN question; compressed/EDNS/truncated or unusual
queries are intentionally unsupported. If the actual resolver needs unsupported
behavior or retries A queries, preserve the failed result and qualify the fixture
before expanding it. Do not change production validation to obtain a pass.

## Reproduce

Use a dedicated local test engine. Prepare the reviewed egress and tools images
locally first. The fixture requires immutable ARM64 image IDs, builds nothing
and disables pulls. The tools image must contain `sleep` and `ip`. Host
OpenSSL is required solely to generate an ephemeral synthetic certificate.

```sh
node --test test/resolver-fixture.test.js
node --check deploy/worker/resolver-fixture.mjs
# Resolve approved local image tags to immutable IDs separately.
AGENTLANE_DOCKER_CONTEXT=desktop-linux node deploy/worker/resolver-fixture.mjs \
  orchestrate sha256:EGRESS_IMAGE_DIGEST sha256:TOOLS_IMAGE_DIGEST
```

Replace both placeholders with actual 64-digit local IDs. First inspect the chosen
context and images as usual. The orchestrator checks ARM64 architecture and uses
`--pull never`. It creates no persistent volumes or Docker networks. Container
names and temporary data belong only to that run. Cleanup removes its containers
and volume, then deletes the private temporary directory.
A cleanup failure is recorded and makes the result unsuccessful.

The shared report-output helper preserves a private per-run JSON report beneath
ignored `artifacts/platform/resolver-*`. It records source revision, immutable image
IDs, current stage, synthetic DNS/TLS counters, failure classification, bounded
fixture-container logs on failure and cleanup results. It never replaces an older
trial. A failed trial is evidence, not a passing deployment qualification.

## Local results

[All five runs](results/resolver.json) used the same ARM64 image IDs on
20 December 2026. The first failed at gateway startup. The fixture switched
from a host socket directory to the deployment's volume layout and set explicit
permissions on synthetic inputs in a private directory. The next run stopped
when the Linux guard encountered a missing file API import. Neither reached
the resolver probe. Both cleaned up.

Three subsequent runs completed all four scenarios. Each recorded ten questions
(five A, five AAAA), two successful TLS connections and 27 echoed bytes. The
second tunnel stayed usable after the address changed. A new tunnel to that
name was refused. All three runs removed the volume, containers and temporary
files. Four pure fixture tests also passed.

This does not establish Internet DNS behavior, DNSSEC, public routing, IPv6 resolver
interoperability, every libc configuration or protection from a compromised
trusted gateway. Existing address-policy tests cover other reserved/mapped ranges.
The experiment validates only the recorded immutable gateway image and resolver
configuration in the isolated synthetic namespace. It does not assess cryptographic
algorithms or weaken TLS verification.
