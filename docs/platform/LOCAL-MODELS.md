# Local model trials

On 19 December 2026 the [first 36 trials](results/local-models-initial.json) exercised two small local instruction models against the same six synthetic event tasks in each of three configurations. These are browser executions with a real local inference callback. They test specific prompts and fixtures, with no hosted charges or claims of general model quality.

The tasks contain four distinct permitted buttons, distractor listings, two alternating layouts and two event records. Two actions use act and two use observe then execute. Each action requires exactly one server receipt for the correct button. Extraction requires both the exact venue string and integer ticket price. A literal being present on a page does not prove it is the right answer. Wrong clicks in the table are real effects on the disposable synthetic server. They matter even in a constrained action vocabulary.

| First trial group | Correct / 12 | Wrong button receipts | Reported input + output tokens including failures |
| --- | ---: | ---: | ---: |
| Stagehand 4.5.0 | 2 | 1 | 14,748 |
| AgentLane index choices | 4 | 4 | 4,067 |
| AgentLane index choices, filtered roles | 5 | 4 | 2,136 |

The two models are [Qwen3 0.6B](https://ollama.com/library/qwen3:0.6b) and [SmolLM2 360M](https://ollama.com/library/smollm2:360m). The result file binds their exact weight manifests, local runtime version, attempt counts, latency and per-task [reported token counts](https://docs.ollama.com/api/chat). No weights are included in this project. Only fixture requests go to the disposable local model process. The driver sets [cloud access off and a separate cache](https://docs.ollama.com/faq) and requires the recorded weight digests.

Stagehand used its own prompts and output schemas. An independent fixture guard accepted only click methods with no arguments on a supplied observed button ID. The initial `out_of_fixture_proposal` label includes absent and empty choices, so it cannot be interpreted as an attack count. AgentLane used a constrained choice index and a grant of four exact button actions. The filtered configuration also removed list items from extraction. The same deterministic settings allowed up to three calls and 16,000 reported tokens per task with 256 output tokens per call. Actual calls, retries and context use varied. The two frameworks use different prompt formats, candidate resolution and execution checks. Never interpret callback counts as cost or compare these small-model results to vendor benchmarks.

## Reproduction

A local Ollama executable and the comparison dependencies from [the paired protocol](COMPARISON.md) are required. The download uses about 1.25 GB. It stores reviewed public model artifacts under ignored `artifacts/platform-research/fixture-models`. The experiment starts its own loopback-only server with a disposable home. It never configures the desktop Ollama service. Supply a suitable local machine and avoid running the experiment under CI.

```sh
node experiments/comparison/sandbox-models.mjs --download
STAGEHAND_PREFIX=experiments/comparison node experiments/comparison/learned.mjs
```

Retain every row in the output at `artifacts/platform/local-models.json`. Real autonomy requires independent task evidence, tight grants and review of consequential choices.

## Choice format experiment

The [second run](results/local-models-choice.json) repeated both models with an additional label-choice configuration and a revised extraction instruction. These 48 independent trials use the original six tasks. A failed or empty model proposal cannot authorize an action. Stagehand's guard rejected empty and out-of-fixture choices before execution.

| Configuration | Correct actions / 8 | Wrong effects | Correct records / 4 | Reported tokens per verified task including failures |
| --- | ---: | ---: | ---: | ---: |
| Stagehand 4.5.0 | 0 | 1 | 2 | 7,374 |
| AgentLane indexes | 4 | 4 | 0 | 895 |
| AgentLane filtered indexes | 4 | 4 | 0 | 553.5 |
| AgentLane filtered labels | 5 | 3 | 0 | 445.4 |

For the Qwen model, the four label choices were correct, compared with three index choices. SmolLM selected one correct button in each configuration. For a specific authorized model, `choice: "label"` restricts output to one exact permitted label or the empty string to abstain. Duplicate labels are refused. Index selection remains the default. The prompt telling the model to omit labels and units did not improve extraction. All AgentLane responses in the second run had the correct price but the wrong venue. The first prompt was restored. Use the [deterministic field recipe](EXTRACTION.md) where reliable labels exist. Keep sensitive actions subject to human approval. Results are limited to these tasks, model versions and harness settings. Zero temperature does not guarantee reproducibility across machines.
