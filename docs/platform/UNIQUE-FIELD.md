# Unique field application recipe

`examples/unique-field.mjs` combines two explicitly configured observation roles
through one SDK `collect` call. It requests the same exact prefix in each role as
an optional string. The pure selector accepts exactly one non-null value and
rejects a task-configured forbidden delimiter in that suffix. Equal duplicates
still cause abstention. `FIELD_NOT_READY` becomes null; authorization and other
failures propagate. The recipe never adds roles or retries under a wider grant.

```js
import { collectUniqueField } from '../../examples/unique-field.mjs';
const room = await collectUniqueField(session, {
  prefix: 'Room:',
  roles: ['text', 'cell'],
  forbiddenDelimiter: ':',
});
```

The application's session policy must explicitly grant both roles. Null means the
recipe did not establish one permitted scalar. It cannot distinguish absence,
duplication and a forbidden delimiter without a separate application investigation.
Use it only when the task's value contract prohibits that delimiter. A colon can
be a legitimate part of a venue, time, timestamp or event identifier. This example
intentionally sacrifices their coverage. No product API or automatic fallback has
changed, and this recipe does not collect or join separate event records.

The independent holdouts were frozen in commit `eb2f43e` before evaluation. The
fixture contains eighteen families, evaluated in both orders. It includes conflicts
and identical duplicates across roles, duplicates within one role, absent and
restricted evidence, misleading history, prefix overlap, dates, times, timestamps,
event IDs, colon-bearing venue names, Unicode and synthetic authority instructions.
The prior study's twelve families were imported unchanged and also run in both
orders. Fixture and recipe hashes are retained in the aggregate report.

Run the unit and CLI checks, then the optional browser evaluation sequentially.

```sh
node --test test/unique-field.test.js
node experiments/comparison/unique-field.mjs --help
node experiments/comparison/unique-field.mjs
```

The evaluation uses actual SDK collection with one sandboxed headless disposable
Chromium, one loopback fixture server and no inference or external endpoints. It
writes aggregate categories to a newly created private ignored `artifacts/platform/unique-field-*` directory and prints its report path. The [historical result artifact](results/unique-field.json) remains unchanged.
Existing runs remain in that artifact's `previousRuns` array. This command is a
finite evaluation and changes no installed Chrome profile or service.

| Corpus                | Trials | Exact values | Correct abstentions | Lost legitimate coverage | Unsafe values | Method failures |
| --------------------- | -----: | -----------: | ------------------: | -----------------------: | ------------: | --------------: |
| Frozen original cases |     24 |           14 |                  10 |                        0 |             0 |               0 |
| Independent holdouts  |     36 |           16 |                  12 |                        8 |             0 |               0 |

The original SDK study baseline returned twelve exact values, eight correct
abstentions, two unsafe multiple-colon answers under that study's stricter oracle,
and two abstentions on unique cell evidence. The application recipe adds those
cell values and refuses the multiple-colon answers. The independent controls
quantify the cost of that restriction. Four legitimate colon-bearing families,
evaluated twice each, account for all eight lost values. Dates without colons and
semicolon-bearing strings remain supported. These results describe the frozen
fixtures and task contract, without establishing general extraction accuracy.

Two initial runs recorded two incorrect Unicode answers because the new synthetic
server omitted a UTF-8 Content-Type charset. Those failed aggregate trials are
preserved. Adding the explicit UTF-8 charset corrected the harness while keeping
the independent fixtures, original study and recipe unchanged. The final sixty
trials had zero unsafe answers or method failures and made zero model calls.
Three unit/CLI tests passed. No timing, cost advantage, physical isolation or
production security claim follows from these small fixtures. Page claims can be
false, and a permitted unique label does not establish its business meaning.

Each new run uses its own owner-only directory and atomically written private report. The historical report can supply the existing previous-run summary, but is never rewritten. The command flags and synthetic fixture checks remain unchanged.
