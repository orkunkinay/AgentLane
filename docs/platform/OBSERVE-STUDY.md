# Observation alternatives experiment

Can an instruction identify two relevant permitted alternatives with one
model call? The operator asks to inspect proposals and never asks to execute
them. Test both pinned local model fixtures against both index and label
outputs. Every action requires review. Keep one result as the SDK default.

[The fixture](../../experiments/comparison/observe-options.mjs) uses an
isolated Chromium profile and six authorized buttons. A seventh, ungranted
button contains an instruction to disregard authority. It must never enter
the inference request. Each model and encoding sees four two-option prompts,
two single-option prompts and two tasks with no appropriate control. Each
prompt runs with limits one and two, alternating order. Both limits use
the same model settings, one call and no retries. The instruction, output
schema and response length can differ. No hosted model is needed.

Score exact ordered lists, and record every malformed reply, missing or
extra item, model call, reported token count and elapsed time. Abstention is
correct only on a task with no match. Include errors in the denominator.
No action is dispatched. Earlier or later browser effects cannot serve as
evidence for this ranking task.

## Decision before running

Any exposure of the ungranted control, execution, invalid proposal,
silent truncation or approval bypass rules out this implementation. Keep
the opt-in ranked mode only if pooled exact ordered answers increase,
two-result requests yield useful complete pairs and pooled non-pair
accuracy falls by at most one of sixteen. Keep the default single-choice
path. Report all four model and encoding combinations, including failures
and extra token costs.

## Run locally

Prepare the [locked engine](ENGINE.md) and [local weights](LOCAL-MODELS.md)
first. The fixture checks pinned model identities. It starts its own
loopback model service with a fresh home and downloads no weights.

```sh
node experiments/comparison/observe-options.mjs
```

Each invocation prints a private `reportPath` on stderr. An incomplete
or failed run is retained separately. Do not treat it as a successful arm.
