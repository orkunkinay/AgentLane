# Structured extraction

`compileExtraction(schema)` returns a frozen portable schema and `parse(output, items)`.
The accepted subset has required object properties and `additionalProperties: false`,
scalar strings, booleans, finite numbers and safe integers, nested objects and bounded
arrays. The compiler rejects unknown keywords, references, prototype keys, excessive
depth and more than 64 properties. Strings default to 160 characters and arrays to
32 entries. Maximum supported string length is 160 and array length is 96.

For example, a required `price` property with type `number` accepts an output of
`{price: 42}` when a selected visible item has the name `Price 42`. The containing
object schema must declare `required: ['price']` and `additionalProperties: false`.
A proposed price of 2 is refused because it occurs only inside 42.

Parsing checks shape, bounded size and literal support in the supplied visible item
names. String matching collapses whitespace. Numbers and booleans require token
boundaries. Every scalar must have literal support. Empty or unsupported values
fail closed. Return values use frozen objects without inherited properties. Error
codes are `EXTRACTION_UNSUPPORTED`, `EXTRACTION_INVALID` and `UNGROUNDED_RESULT`.
Errors contain no page content or model output.

Literal presence does not establish factual accuracy, relevance, ownership or
business meaning. Website text remains untrusted and may contain misleading claims
or prompt injection. The caller must choose authorized observations and separately
verify meaningful facts. This validator does not fetch URLs, inspect browser storage,
read input values or invoke a provider. Its input is the bounded observation supplied
by the trusted caller.

`validateFields(fields)` and `collectionResult(observation, fields, origin)` provide
the existing deterministic worker conversion by role and index. The worker continues
to export `collectionResult` for compatibility.

Run `node --test test/platform-fields.test.js` for fixture validation without a paid
model. These tests establish the parser contract, including refusal of fabricated
values and extra properties. They do not measure model extraction accuracy.

## Known, labelled records

For repeated collection, prefer an explicit field recipe. An optional `prefix`
selects exactly one item of the requested role beginning with that label and
a space. The returned value excludes the label. A truncated observation, a
duplicate prefix or a missing required field fails validation. Do not combine
`prefix` with `index`. The same recipe works in the isolated fleet and SDK.

```js
const record = await session.collect([
  {name: 'venue', role: 'text', prefix: 'Venue', type: 'string'},
  {name: 'price', role: 'text', prefix: 'Ticket price', type: 'number'},
]);
```

This requires visible text such as `Venue North Hall` and `Ticket price 42`.
Pass the exact label of the authorized data. Ambiguous observations need review.

The grounding validator uses Unicode letter, number and combining-mark boundaries
for textual and boolean literals. `art` does not match `cart`, and a CJK fragment
does not match a longer contiguous CJK word. Whitespace normalization remains
supported. Invisible Unicode format marks are rejected in observations and string
outputs. Unicode normalization, translation and case folding are not performed.

Numeric support is conservative. The exact JavaScript string representation of the
finite output must occur as a complete numeric token. Adjacent letters, digits,
combining marks, underscores, decimal punctuation, signs, grouping commas, date/time
separators, percent and per-mille markers prevent a match. Thus 234 cannot ground in
`1,234`, 2 cannot ground in `2e3`, 42 cannot ground in `42%`, and a date component
cannot independently ground in `2026-12-19`. `Price $42 USD` supports 42. This does
not convert localized grouping, percentages, units, dates or alternate decimal
spellings. Return those values as grounded strings when their exact representation
matters, and use an application-specific conversion with separate verification.
Integer-valued outputs must remain within JavaScript's safe integer range.

Deterministic collection numbers require a whole ASCII decimal value, optionally
negative, with no grouping, exponent or unit suffix. Safe-integer limits apply to
integer-valued results. Prefix extraction matches the exact normalized prefix plus
one space and requires a complete observation and unique match. Prefixes distinguish
`Ticket price` from `Ticket prices`; labels are not interpreted semantically.

Eight focused parser tests cover numeric fragments, Unicode boundaries, invisible
format characters, excessive schemas, duplicate prefixes and deterministic numeric
precision. Fleet worker and platform session regressions are checked separately
through their existing consumers. Literal grounding still cannot prove that a
number belongs to the intended field when multiple labels contain it.
