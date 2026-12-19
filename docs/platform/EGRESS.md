# Isolated worker egress

`src/platform/egress.js` provides a bounded HTTPS CONNECT proxy for a dedicated
isolated browser worker. It is an additional execution boundary. The worker must
also enforce application origin authorization and container network isolation.

```js
import { parseOrigins, startEgress } from '../../src/platform/egress.js';
const origins = parseOrigins(['https://www.wikipedia.org']);
const proxy = await startEgress({ origins });
// Configure the dedicated Chromium worker to use proxy.url.
console.log(proxy.stats());
await proxy.close();
```

`parseOrigins` accepts 1–128 exact canonical HTTPS origin strings, with implicit
port 443. Paths, trailing slashes, credentials, explicit ports, wildcards, numeric
hosts, single-label names and reserved/local domain suffixes are rejected. Names
must already be canonical lowercase ASCII, including any punycode encoding.

`startEgress({ origins, host = '127.0.0.1', port = 0 })` returns `url`, async `close`
and a `stats()` snapshot containing aggregate accepted, denied, active and peak
counts. Binding `0.0.0.0` additionally requires `internalNetwork: true`. This flag
records an explicit deployment choice. It does not inspect Docker's network or
firewall configuration. Never publish this port on a host or shared tenant network.
This TCP example is for a separately isolated deployment. The old CLI behavior
now requires an explicit `--internal-network` flag. Never publish a TCP proxy.

The [default stack](DEPLOYMENT.md) runs `scripts/egress.mjs /config/fleet.json`
without a TCP listener. A private directory and owner-only Unix socket gate
access. The path is derived from the entire normalized grant. An exclusive
SQLite lock prevents concurrent listeners on the volume. After a crash,
recovery requires a same-owner single-link socket, a refused connection and
an unchanged device and inode. A live listener, ambiguous failure or changed
path fails closed. The worker mount is read-only. Its small local forwarder
listens only at 127.0.0.1 in the worker's own network namespace. No IP client
has access through a Docker bridge. A compromise of either trusted process
or access to this mount still compromises this boundary.

Only CONNECT to an allowed hostname on port 443 is accepted. DNS resolves once
per tunnel. Every returned address must be public according to `ipaddr.js` range
classification, with additional conservative IPv6 exclusions. Mixed public/private
answers, mapped IPv6, transition ranges, invalid answers and empty answers fail
closed. The upstream connection uses the validated numeric address, avoiding a
second hostname lookup. DNS takes at most five seconds, each tunnel lasts at most
two minutes, and idle connections expire. The proxy bounds connection count to 32
and HTTP headers to 8 KiB. Long-lived applications must reconnect within those limits.

The proxy does not terminate TLS or inspect page content. It cannot authorize HTTP
paths, encrypted Host headers, HTTP/2 coalescing or business actions. A malicious
website on an allowed public server remains malicious. Browser certificate checks
must remain enabled. Prohibit direct browser internet access, QUIC/UDP and alternate
routes at the worker network boundary. DNS access for this proxy must use the
operator's trusted resolver. An HTTP proxy setting alone does not establish these
network properties. Keep browser sandboxing enabled.

No URLs, hostnames, page contents or credentials are logged. Statistics are
aggregate process memory only and reset on restart. `close()` destroys tunnels and
awaits listener shutdown. Each worker needs its own instance and grants.

`node --test test/egress.test.js` covers canonical grants, special addresses, mixed
DNS denial, non-loopback binding and numeric address pinning. Tests substitute DNS
and connect the successful synthetic tunnel to a local fixture. They never dial a
real private address or public service. Container network enforcement and browser
routing require deployment integration tests before production claims.
