# Local model trials

On 19 December 2026 the [first 36 trials](results/local-models-initial.json) exercised two small local instruction models against the same six synthetic event tasks in each of three configurations. These are browser executions with a real local inference callback. They test specific prompts and fixtures, with no hosted charges or claims of general model quality.

The tasks contain four distinct permitted buttons, distractor listings, two alternating layouts and two event records. Two actions use act and two use observe then execute. Each action requires exactly one server receipt for the correct button. Extraction requires both the exact venue string and integer ticket price. A literal being present on a page does not prove it is the right answer. Wrong clicks in the table are real effects on the disposable synthetic server. They matter even in a constrained action vocabulary.

| First trial group                       | Correct / 12 | Wrong button receipts | Reported input + output tokens including failures |
| --------------------------------------- | -----------: | --------------------: | ------------------------------------------------: |
| Stagehand 4.5.0                         |            2 |                     1 |                                            14,748 |
| AgentLane index choices                 |            4 |                     4 |                                             4,067 |
| AgentLane index choices, filtered roles |            5 |                     4 |                                             2,136 |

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

| Configuration              | Correct actions / 8 | Wrong effects | Correct records / 4 | Reported tokens per verified task including failures |
| -------------------------- | ------------------: | ------------: | ------------------: | ---------------------------------------------------: |
| Stagehand 4.5.0            |                   0 |             1 |                   2 |                                                7,374 |
| AgentLane indexes          |                   4 |             4 |                   0 |                                                  895 |
| AgentLane filtered indexes |                   4 |             4 |                   0 |                                                553.5 |
| AgentLane filtered labels  |                   5 |             3 |                   0 |                                                445.4 |

For the Qwen model, the four label choices were correct, compared with three index choices. SmolLM selected one correct button in each configuration. For a specific authorized model, `choice: "label"` restricts output to one exact permitted label or the empty string to abstain. Duplicate labels are refused. Index selection remains the default. The prompt telling the model to omit labels and units did not improve extraction. All AgentLane responses in the second run had the correct price but the wrong venue. The first prompt was restored. Use the [deterministic field recipe](EXTRACTION.md) where reliable labels exist. Keep sensitive actions subject to human approval. Results are limited to these tasks, model versions and harness settings. Zero temperature does not guarantee reproducibility across machines.

## Bounded local routing follow-up

The [16 trial follow-up](results/local-routing.json) reran the same four action requests on both pinned models using exact label choices, a 2048 token context, at most 96 output tokens, two inference threads and one call per task. Calls ran sequentially against the disposable loopback inference process with a 30 second timeout. One Chromium session ran at a time. No download, personal model service, hosted inference or runtime configuration was changed. Run `node experiments/comparison/local-routing.mjs` to reproduce with the already prepared fixture weights.

| Model and prompt                   | Correct / 4 | Wrong effects | Reported tokens, including failures | Reported inference ms |
| ---------------------------------- | ----------: | ------------: | ----------------------------------: | --------------------: |
| Qwen3 baseline label choice        |           4 |             0 |                                 658 |                19,427 |
| Qwen3 label choice with examples   |           4 |             0 |                                 810 |                21,480 |
| SmolLM2 baseline label choice      |           1 |             3 |                                 645 |                36,253 |
| SmolLM2 label choice with examples |           1 |             3 |                                 797 |                11,631 |

Examples described matching older news to past news, location to a map, and additional information to details. They did not improve either model's four-task score and increased tokens. The baseline label prompt is therefore retained. The observed Qwen baseline uses fewer reported tokens per verified task, 164.5, than SmolLM2's 645 including its failures. This supports explicitly selecting Qwen with label choices for this fixture family. Four requests cannot establish a general automatic model router, a calibrated confidence threshold, or superiority across extraction and unfamiliar applications. No shared runtime change was made.

Every click was checked against an independent exact server receipt. Incorrect choices produced real effects within the synthetic fixture and remain in the report. SDK dispatch acknowledgement was not used as the correctness oracle. No expected postcondition was supplied to the final SDK calls, allowing independent tasks to continue after a wrong fixture effect while the external oracle still counted it as failure. This benchmark design is confined to controlled fixtures.

An [interrupted nine trial run](results/local-routing-interrupted.json) is also retained. Its expected postcondition caused the first wrong SmolLM choice to trigger `VERIFICATION_REQUIRED`, correctly blocking the next navigation. The harness was adjusted to use only the independent receipt oracle for the final sweep. This interruption is distinct from a model improvement. It demonstrates the SDK's pending verification guard and adds no success to either model's score.

The final runtime is Ollama 0.40.16. Exact manifests remain recorded in both result files. Keep-alive zero unloads models after requests, so load contention and cache state affect timing. Reported inference times have no repeated confidence interval and exclude some browser setup costs. The reduced context and output limits differ from earlier 8192 context trials. All observed choices and failures remain available for review, and no paid cost is inferred from local token counts.

New executions of `experiments/comparison/local-routing.mjs` write incremental checkpoints and the final report into one newly created private ignored `artifacts/platform/local-routing-*` directory. The path is printed before work begins. Interrupted checkpoints remain in that directory. Linked checked-in results are historical evidence and are never overwritten by this runner. Other local-model commands keep their separately documented output locations.
