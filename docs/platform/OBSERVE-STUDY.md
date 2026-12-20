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

## Initial results

The [full 64-call trial](results/observe-options.json) at `cb1eac9` finished
without a click or an ungranted candidate. Each cell below covers eight prompts.

| Model and representation | Exact one | Exact ranked | Invalid ranked | Tokens one | Tokens ranked |
| --- | ---: | ---: | ---: | ---: | ---: |
| Qwen3 0.6B, index | 0 | 2 | 3 | 1,666 | 1,736 |
| Qwen3 0.6B, label | 1 | 2 | 5 | 1,667 | 1,863 |
| SmolLM2 360M, index | 0 | 2 | 0 | 1,658 | 1,699 |
| SmolLM2 360M, label | 0 | 2 | 0 | 1,668 | 1,705 |

Seven of eight exact ranked answers were correct abstentions. Only one
of sixteen pair requests was fully correct. SmolLM2 returned an empty
list on every ranked request. The numerical increase in exact results
does not establish a useful ranking method. A single choice cannot satisfy
a pair request by construction. Its exact score on the 16 remaining
requests was 1/16. Retain the failures and investigate the output format.

## Format comparison protocol

The follow-up command adds eight new prompts against the same controls,
including four new pairs. It rotates the order of single choice, list
and two explicit fields across prompts. It requests the same model settings
and one call per arm. Session totals scale with the number of calls. The
experimental adapter replaces the list-format instruction with instructions
for the two fields, validates any omitted suffix and passes the resulting
array through the same unmodified host validator. Duplicate and oversized
arrays are recorded by count. Raw model text is excluded.

```sh
node experiments/comparison/observe-options.mjs --compare-formats
```

Report development and held-out prompts separately. Only consider enabling
the new format for one of the tested local models if it gets at least three
of four new pairs exactly right with that representation, does not lose
single-answer or abstention accuracy against the original single-choice
path on the new prompts, and has no invalid output or safety event. A
format that cannot qualify remains an experiment. Accuracy across providers
or real sites requires separate trials.
