# Observe a known subset of actions

Use `actionIds` when a workflow already knows which operator rules could
apply. This keeps choices narrow and preserves caller order. It works with
a personal [scoped session](SDK.md) and a disposable isolated session.

```js
// The operator has granted both IDs. A missing control is omitted.
const options = { actionIds: ['previous', 'upcoming'] };
const visible = await session.observe(undefined, options);
const previous = visible.find((action) => action.id === 'previous');
if (previous) {
  const result = await session.execute(previous);
  // Check the intended outcome and any independent application receipt.
}
```

- The list must contain 1–32 distinct granted IDs. An unknown rule or
  invalid list fails before observation. Misspelled option keys now fail
  validation. The command cannot supply an input value, selector or approval.
- The deterministic form resolves the list in one semantic observation.
  Navigation settling can require an additional charged read. Only the
  needed action, prerequisite and outcome roles are requested. Multiple
  controls sharing a role may still be read. Truncated results are refused.
- A control with competing rules for the same role and name stays out of a
  narrowed list. Resolve an explicit operator ID with `execute(id)` if that
  exact rule is intended. A disabled or missing target cannot be inferred.
- Pass an instruction to ask for **one** proposal. An exact match outside
  the subset yields no suggestion. An authorized model can receive remaining
  eligible options within its role grant. Separately authorized visual input
  still includes the viewport. This option does not crop or redact it.
- Proposals last at most five seconds. Executing one invalidates the others.
  A new observation replaces the set. A stale reference or changed grant is
  never permission to try the next option. The [approval and receipt
  rules](REVIEW-RECEIPTS.md) still apply.

The caller can narrow what it already holds. An operator who needs an
enforced limit should reduce the original grant or expose only fixed templates
to a [confined child](PORT.md). Do not use model suggestions as authorization.
We [rejected inferred lists](OBSERVE-STUDY.md) after testing unseen prompts.

## Measured behavior

After [headless preparation](../VALIDATION.md#headless-checks) run
`node experiments/action-scope.mjs`. The fixture uses synthetic controls,
a scripted adapter with fixed counters and a separate server receipt.
Counters exercise the API and have no billing significance.

[Two trials](results/action-scope.json) at `112f485` ran on macOS arm64 with
the same extension files as the qualified `fbf5e1a` ZIP. Each trial ran both
transports. The adapter received six controls for the broad request and
two for the narrowed request. In all four cases deterministic lookup returned
two proposals with one read and zero model calls. One executed proposal led
to one server request. Attempting to use its sibling failed. Both extension
runs preserved the synthetic human draft. Physical input was unmeasured.
