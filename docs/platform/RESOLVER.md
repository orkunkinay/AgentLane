# Offline system resolver qualification

`deploy/worker/resolver-fixture.mjs` is an opt-in Linux ARM64 gateway experiment.
It complements mocked DNS unit tests by exercising the gateway image's actual
`dns.lookup` and system resolver. No production source, Compose file, browser
sandbox or application-worker privileges change.

The orchestrator creates only uniquely named disposable containers in the selected
Docker context. An anchor has `network=none`. A one-shot helper receives NET_ADMIN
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

Only setup/cleanup helpers receive CHOWN for the disposable test socket directory.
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

## Coordinator procedure

Do not run against a personal browser or deployment. Prepare the existing reviewed
egress and tools images locally first; this fixture never builds or pulls images.
Use immutable ARM64 local image IDs, not mutable tags. The tools image must contain
`sleep`, `ip` and `chown`, as used by the existing private-network fixture. Host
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
and restores ownership only on its temporary directory before deleting it.
A cleanup failure is recorded and makes the result unsuccessful.

The shared report-output helper preserves a private per-run JSON report beneath
ignored `artifacts/platform/resolver-*`. It records source revision, immutable image
IDs, current stage, synthetic DNS/TLS counters, failure classification, bounded
fixture-container logs on failure and cleanup results. It never replaces an older
trial. A failed trial is evidence, not a passing deployment qualification.

At introduction, four pure fixture tests pass. No Docker or browser trial has been
run by the implementing agent. The coordinator must execute and inspect the
end-to-end report before claiming actual Linux ARM system-resolver qualification.

This does not establish Internet DNS behavior, DNSSEC, public routing, IPv6 resolver
interoperability, every libc configuration or protection from a compromised
trusted gateway. Existing address-policy tests cover other reserved/mapped ranges.
The experiment validates only the recorded immutable gateway image and resolver
configuration in the isolated synthetic namespace. It does not assess cryptographic
algorithms or weaken TLS verification.
