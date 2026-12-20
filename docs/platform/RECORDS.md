# Deterministic article records

Article collection is an explicit viewport-only grant. It collects repeated visible
records without a model call. Each article must have exactly one visible heading
and unambiguous labelled fields. The existing flat `collect(fields)` and ordinary
worker jobs retain their original result contract.

An isolated SDK session uses `policy.records` and `session.collectRecords(fields)`.
The grant is `{ container: 'article', limit: 8 }`, with an integer limit from 1 to
16. Use a separate grant for each authorized origin and document set. A recipe has
2 to 16 required fields. Exactly one is a string heading; its trusted field name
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

Article membership comes from the browser executor, not webpage instructions or a
model. Returned values remain untrusted site content. Group-count metadata cannot
prove membership if a compromised trusted reader forges otherwise valid evidence.
Existing sensitive-field, visibility, origin, role projection and execution-budget
controls must apply before returning that evidence.

`extent: 'viewport'` is deliberate. This result does not claim to enumerate an entire
site or every off-screen record. Pagination, scrolling, recurring crawl identity and
downstream event deduplication require separate authorized orchestration. A fresh
crawl needs a fresh job ID; resubmitting an existing ID returns its retained outcome.
The worker keeps its bounded observation wait and cancellation/lease checks. It
cannot publish a successful result after its attempt has been cancelled or revoked.

Focused field and worker tests cover repeated titles, reordered labels, exact
association within contiguous groups, malformed evidence, reused references,
immutable grants, legacy payload compatibility, idempotent submission and
cancellation before publication. Real browser grouping and SDK boundary validation
require their separate integration fixtures.
