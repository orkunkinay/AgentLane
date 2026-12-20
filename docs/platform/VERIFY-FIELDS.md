# Reading fields when a change is verified

Use `execute(idOrProposal, { returning: fields })` when a visible marker and
its fields should refer to the same view. See the [event example](../../examples/event-details.mjs).
Use the same flat field definitions as `collect`, with up to 16 entries.
`act` and `agent` reject this option. For language selection, call
`observe(instruction)` first and use the selected proposal once.

Declare `expect` on the rule or call. The SDK checks the field definitions
and role permissions before any input. It requests the additional roles only
while checking the marker. The returned fields are sensitive, untrusted
page content. Keep them out of logs, caches and model requests unless you
have separate authority. No model is involved in returning them.

| Receipt | How to proceed |
| --- | --- |
| `verified` with `returned` | Consume the frozen record. A missing optional field is `null`. A matching application receipt is still required for protected rules. |
| `verified` with `returnError: FIELD_NOT_READY` | A required value is missing, ambiguous or malformed. Do not repeat the action. Re-read only if a later view would answer the question. |
| `verified` with `returnError: OBSERVATION_INCOMPLETE` | The projection was truncated or polling narrowed to the marker. No fields from different polls are combined. |
| `verified` with `returnError: ACCESS_ENDED` | Access ended before returning the record. Keep only the action evidence. |
| `already_satisfied` | No new action ran. Use `collect` if a fresh read is appropriate. |
| Any other status or exception | No returned fields. Follow the [action recovery rules](SDK.md) before considering more work. |

The marker and fields are projection evidence. They do not establish that
multiple labels belong to the same item on a page with many listings. Use
[article collection](RECORDS.md) for that case. An earlier SDK may ignore
unknown options. Check the operator's capabilities before relying on this
behavior across versions.

## Question and acceptance criteria

A caller can execute a rule, wait for its confirmation and then call
`collect(fields)`. Both calls may succeed even if the page changes records
in between. Test whether one authorized observation can supply the marker
and the requested values together. This is a bounded view of one document.
It cannot make a website transaction atomic or establish what the server
committed. A protected action still requires a separate application receipt.

Compare two opt-in fixtures using the same synthetic page and ledger.
The control executes an exact rule and then collects the fields separately.
The candidate requests the same deterministic fields with `execute`.
Use both disposable scoped Chrome and the isolated browser. Run at least
three stable and two changing cases per transport and method. In changing
cases, trigger the change only after verification and await the update
before a separate read. Measure calls and server effects independently.

Retain the feature only if all the following checks pass.

- Every successful new action produces one and only one expected effect.
  Missing fields or loss of observation authority cannot cause a second input.
- All stable answers are correct, with at least one fewer semantic read
  per transport in the median trial. Retain elapsed time and failures.
- A post-verification change can give the control another record's fields.
  The candidate always returns the record from the verifying observation.
  Count the controlled change as an association test, never as an estimate
  of how frequently sites change.
- Invalid fields and roles beyond the grant fail before input. A missing
  marker, application receipt, required field or complete view cannot yield
  data. A failed collection leaves the original action outcome intact.
- Default calls expose no new labels. Late revocation preserves acknowledged
  metadata and withholds all requested values. No broad snapshot, model,
  new browser protocol command or additional MCP operation is required.

Stagehand's [open MCP proposal](https://github.com/browserbase/stagehand/pull/3701)
also studies the cost of a separate observation after input. It was open
when reviewed on 20 December 2026. Its reported results are independent of
this protocol. The experiment here only uses caller-selected scalar fields
and the SDK's existing postcondition checks.

## Results on 20 December 2026

[All rows and medians](results/verify-fields.json) cover the same fixture
at `4bbd5e4`, copied unchanged to control revision `5d4e499`. Each arm
ran once, in sequence, on shared macOS arm64 with Node 24.18.0, disposable
Chrome 159.0.8154.6 with the extracted extension and a separate pinned
159.0.8154.112 isolated browser. The rig adds test accessors to its extension
copy. Both used synthetic loopback data. Timings run from just before the
action through result checking. Each median below uses three stable trials.
Setup, opening the session and cleanup are excluded.

| Transport | Method | Semantic reads | SDK operations | Elapsed ms |
| --- | --- | ---: | ---: | ---: |
| Scoped Chrome | Separate read | 3 | 5 | 626.373 |
| Scoped Chrome | Fields at verification | 2 | 4 | 448.760 |
| Isolated | Separate read | 4 | 6 | 275.419 |
| Isolated | Fields at verification | 3 | 5 | 388.404 |

Both arms passed 24/24 scenario assertions. The server observed exactly
24 control effects and 22 candidate effects. In the two denied-role cases
the control authorized the click, then refused a later read. The candidate
refused the combined request before either operation. No duplicate or
unrecognized effect was observed. No model was used.

All four deliberately switched records confused the separate read. All four
returned the original record with the new option. Cases with missing values,
invalid numbers or revoked access returned no fields. Plain calls exported
no new data. The synthetic draft survived both runs. No physical inputs
were measured.

**One stricter check failed.** The report also compares every measured
trial to an independent plain action. The third isolated pair used two
semantic reads for the plain action and three with fields. The
`targetContractPassed` flag is therefore false even for the candidate.
The required median saving against separate reads held on both transports.
Polling counts can differ between actions. Isolated median elapsed time rose
by 113 ms. Retain the opt-in API for record association and the lower median
read count. There is no latency guarantee.

With [both browsers provisioned](ENGINE.md), run each command in a
disposable test environment. The current source supports both methods.

```sh
node experiments/verify-fields.mjs --separate
node experiments/verify-fields.mjs --together
```

The runner exits on fixture failures. Inspect both target flags and all
individual rows when comparing methods. A successful control fixture
includes deliberate wrong associations.
