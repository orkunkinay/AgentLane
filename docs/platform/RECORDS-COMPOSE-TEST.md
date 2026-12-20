# Article records through the private Compose worker

The optional records mode extends the finite private network fixture. It uses the
three explicitly supplied prebuilt local images. The ordinary `orchestrate` mode
retains its earlier recipe and separate result path. Use the image variables
and explicit local Docker context from the [deployment fixture build](DEPLOYMENT.md).

```sh
node deploy/worker/private-network-test.mjs orchestrate-records "$worker" "$gateway" "$fixture"
```

The supplied runtime must contain article collection support. Building or updating
those image tags is a separate operator step. To preview the exact job without
Docker or a browser, use

```sh
node deploy/worker/private-network-test.mjs record-job records-valid /events
node --test test/private-records-fixture.test.js
```

The controlled HTTPS `/events` page has two visible articles with the same heading,
different venues, dates and prices, and a different field order in the second
article. The real CLI job must return the exact two associated records and
`extent: 'viewport'`. Repeated submission before and after completion must retain
that job's outcome. The independent server ledger must show one request.

A second page omits the second article's venue. That job must finish `failed`,
retain only `{ failure: 'FIELDS_NOT_READY' }` and expose no partial record array.
The worker may repeat bounded observations while awaiting required fields. It must
not repeat navigation or website effects. Its independent document ledger must
still show exactly one request after duplicate submissions.

The fixture reads ordinary CLI status and monitor metadata and asserts that record
values are absent from monitor output. It then performs the existing finite browser
network and missing-gateway checks. Both runtime services stay network-none during
the test. The synthetic certificate, namespace-only server and one short-lived
namespace setup helper follow the existing private fixture protocol. No public
endpoint, host route, personal browser or active endurance resource is used.

The host announces a private `reportPath` on stderr under
`artifacts/platform/private-network-records-*/`. It writes image digests,
test hash, metadata and the independent TLS ledger there after cleanup and
prints the same JSON to stdout. The revision is null outside Git. Cleanup
removes only the uniquely named test project and its synthetic state volumes.

## Measured on 20 December 2026

The [Linux arm64 run](results/private-network-records.json) on source
`b4945b0` returned both complete records with the same title and the correct
associated fields. Each article document received one GET including duplicates.
The incomplete job failed with `FIELDS_NOT_READY` and no partial output.
Monitor metadata excluded record values. The synthetic TLS ledger counted
seven requests in all, including the network probes. Missing gateway startup
was refused. The test reported cleanup of its project.

This measures the bundled fixture and private namespace. Live DNS, public
egress, authenticated sites and unrelated hosts were outside the test.
