# Deterministic article records

Article collection is an explicit viewport-only grant. It collects repeated visible
records without a model call. Each article must have exactly one visible heading
and unambiguous labelled fields. The existing flat `collect(fields)` and ordinary
worker jobs retain their original result contract.

Both the scoped Chrome SDK and the isolated SDK use `policy.records` and `session.collectRecords(fields)`.
The grant is `{ container: 'article', limit: 8 }`, with an integer limit from 1 to
16. Use a separate grant for each authorized origin and document set. A recipe has
2 to 16 required fields. Exactly one is a string heading. Its trusted field name
can be `title` or another valid identifier. Other fields require exact unique
prefixes and cannot use indexes. Prefixes cannot overlap. Optional fields,
arbitrary selectors and model-supplied grouping are unavailable.

```js
const fields = [
  { name: 'title', role: 'heading', type: 'string' },
  { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
  { name: 'price', role: 'text', type: 'number', prefix: 'Price' },
];
const result = await session.collectRecords(fields);
// { extent: 'viewport', records: [{ title: 'Jazz', venue: 'North Hall', price: 12 }] }
```

A public-worker job opts in with the same records object. Existing fields, task
identity, priority, dependency and timeout behavior remain applicable.

```json
{
  "id": "venue-page-2026-12-20",
  "path": "/events",
  "records": { "container": "article", "limit": 8 },
  "fields": [
    { "name": "title", "role": "heading", "type": "string" },
    { "name": "venue", "role": "text", "type": "string", "prefix": "Venue" }
  ]
}
```

The trusted browser reader establishes article membership and returns contiguous
`groupSizes` plus the bounded semantic items. Group sizes must be positive, fit the
grant and sum exactly to the item count. Every source reference must be a unique
32-character lowercase hexadecimal semantic identity. Each article is converted
independently. Another article's matching label cannot fill a missing field.
Duplicate headings, duplicate labels, reused identities, partial/truncated input,
missing fields and invalid types return `FIELD_NOT_READY` without a partial result.
The result, array and record objects are frozen and bounded to 64 KiB.

The browser executor establishes membership from native HTML article elements.
The page controls its markup and can still make misleading associations.
Returned values remain untrusted site content. Group-count metadata cannot
prove membership if a compromised trusted reader forges otherwise valid evidence.
Use the minimum `readRoles`, including `heading` and the roles for the other fields.
An ungrouped role grant reveals no record boundaries. A grouped read sends only
those roles inside the selected articles. Grouping adds no model or pixel access.
The reader checks element geometry and samples occlusion. Those samples cannot
prove complete pixel visibility. Nested, clipped or partially visible articles
can prevent a result. Fully offscreen articles are excluded.

`extent: 'viewport'` is deliberate. This result does not claim to enumerate an entire
site or every off-screen record. Pagination, scrolling, recurring crawl identity and
downstream event deduplication require separate authorized orchestration. A fresh
crawl needs a fresh job ID. Resubmitting an existing ID returns its retained outcome.
The worker keeps its bounded observation wait and cancellation/lease checks. It
cannot publish a successful result after its attempt has been cancelled or revoked.

Focused field and worker tests cover repeated titles, reordered labels, exact
association within contiguous groups, malformed evidence, reused references,
immutable grants, legacy payload compatibility, idempotent submission and
cancellation before publication. See [the grouped fixtures](results/articles.json) for the two
initial setup failures and three subsequent runs with one allocated queue slot.

## Browser verification

Run `node experiments/semantic-articles.mjs` for bounded DOM and visibility
checks. Grouped reads take text in document order. A conflicting accessibility
label, masked text, non-opaque text, displaced text or a sampled obstruction
can stop the entire read. The 20 checks include a regression for an invisible
colored suffix that was initially included. Site
markup and styling can still be deceptive. Prefer source-issued event IDs and
independent receipts when associating results over time.

Run `node experiments/platform-records.mjs` on the supported Mac with the
matching extracted ZIP selected by `AGENTLANE_TEST_EXTENSION`. Two same-title
listings retained different locations and prices in personal-mode test Chrome,
a disposable browser and a synthetic queue. The last two shared a five-request
server ledger. Three malformed pages returned no batch and duplicate job
submission produced one request. The synthetic human tab retained its draft.
This test substitutes a loopback transport and does not validate public egress.
