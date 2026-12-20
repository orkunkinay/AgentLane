# Reading fields when a change is verified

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
