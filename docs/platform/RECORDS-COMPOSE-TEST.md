# Article records through the private Compose worker

The optional records mode extends the finite private network fixture. It uses the
three explicitly supplied prebuilt local images. The ordinary `orchestrate` mode
retains its earlier recipe and separate result path.

```sh
node deploy/worker/private-network-test.mjs orchestrate-records \
  "$(cat artifacts/platform/projected-v1-runtime.txt)" \
  "$(cat artifacts/platform/projected-v1-egress.txt)" \
  "$(cat artifacts/platform/projected-v1-tools.txt)"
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

The result is written to `docs/platform/results/private-network-records.json`,
including image digests, test hash, metadata and the independent TLS ledger. Cleanup
removes only the uniquely named test project and its synthetic state volumes.
At this implementation checkpoint, syntax, pure recipe validation, CLI preview and
field association tests passed. Fresh-image Compose execution remains pending with
the coordinator. This document makes no new browser or deployment acceptance claim.
