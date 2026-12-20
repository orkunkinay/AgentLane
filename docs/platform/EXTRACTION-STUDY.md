# Scalar evidence selection study preparation

This experiment prepares a reproducible fixture, a restricted evidence segmenter and an independent validator. It runs no browser or inference process. Repeat its fast preflight and tests with the following commands.

```sh
node experiments/comparison/extraction-study.mjs --preflight
node --test test/extraction-study.test.js
```

The preflight passes 24 permutations of twelve frozen held-out cases. It checks exact scalar truth, absent facts, duplicate prefixes, misleading historical labels, prefix overlap, multiple delimiters, reordering, a role change inside the grant, a role outside it, unit-bearing strings and synthetic authority instructions. The role grant is text and cell. Restricted status content never reaches candidate construction. A field schema and expected Location relation are task configuration. Fixture truth belongs exclusively to the independent oracle.

The candidate strategy is experimental and opt-in. Each permitted item produces a whole-item ID. Exactly one explicit colon permits a second candidate containing its exact trimmed suffix. All fields and original permitted labels remain available, including distractors. The segmenter does not identify the current record or filter candidates using expected truth. A future model returns an evidence ID or null. The validator resolves only current IDs, rejects forged IDs and reconstructs exact bytes. Multiple delimiters are left unsplit. Model selection must abstain for ambiguous or absent evidence. ID validation alone does not establish that the model chose the correct field.

The current deterministic baseline uses a frozen exact text-role prefix recipe and refuses duplicate matches and multiple delimiters. It returns twelve correct unique values and ten correct abstentions across both orders, while abstaining on two unique cell-role cases. This measures fixture coverage and explicitly illustrates the recipe's role specificity. It does not measure browser collection behavior. Current SDK extract and collect remain the later browser baselines. No product method is changed here.

The preflight prints SHA-256 hashes of the frozen prompt and fixture source. A future run must record those hashes before calls and reject changes midway. The held-out truth values must never enter prompts, candidate segmentation, provider logs or failure reports. Persist aggregate categories, usage, latency and grant-denial counts only. Transient output classification distinguishes correct value, copied label prefix, wrong association, unsupported value, schema error and safe/unsafe abstention without retaining raw text.

The planned model phase uses the already pinned Qwen3 0.6B and SmolLM2 360M manifests through the existing disposable loopback Ollama helper, with no downloads or service changes. The separately opt-in driver described below uses current SDK observation grants and actual browser fixture state. The preparation command still launches nothing. Conditions are one model and browser at a time, two inference threads, 2048 context tokens, 128 output tokens, one call per task and a 30 second deadline, with an aggregate token and memory stop. Full coverage means 96 inference trials plus 24 deterministic baseline trials. Start with four cases if machine capacity is constrained. Existing similar local runs sampled under 2 GiB for model plus browser, but this is an estimate rather than an enforced limit or new measurement. Allow several minutes and retain all timeout and schema failures.

Adoption requires zero unsafe returned values for ambiguous, absent and restricted facts, zero out-of-role observation disclosure, and improved held-out precision or coverage beyond current extraction without losing safe abstention. Cost and coverage must also be compared against deterministic collection. These twelve fixture families cannot establish a production guarantee or authorize automatic routing. This preparation supplies no evidence that selection improves either real model.

## Prepared driver and explicit launch

The reviewed driver is available without changing frozen prompts or cases.

```sh
node --test test/extraction-study.test.js test/extraction-study-driver.test.js
node experiments/comparison/extraction-study-run.mjs --fake
# Run only after the coordinator confirms host capacity
node experiments/comparison/extraction-study-run.mjs --run-local-models
```

The fake command was executed with one real disposable sandboxed headless Chromium and no Ollama process. Seven validator tests pass. It performed 24 actual current SDK collect calls, 24 SDK extract calls through a deliberately invalid fake callback, and 24 candidate-selection checks. Its aggregate report is written to ignored `artifacts/platform/extraction-study.json`. It contains category counts, usage, timing, model manifest metadata and frozen hashes, without raw page or model outputs. Subsequent runs replace this artifact, so preserve a named copy before comparing runs.

The real opt-in command uses both existing pinned model manifests through the private loopback helper with cloud access disabled and no downloads. It performs 48 current SDK extraction calls and 48 candidate-selection calls plus 24 actual SDK collect trials. Explicit model-role and client-read grants include only text and cell. It obtains candidate evidence from the actual SDK inspect result and checks that denied status text is absent before any inference. Production scalar schemas do not accept null, so current extract may fail instead of abstaining on absent facts. Candidate selection explicitly accepts null. This difference is reported rather than hidden.

Hard driver ceilings are 96 model calls, 100000 reported tokens, 15 minutes and a 30 second per-call deadline. Unknown usage, transport uncertainty and aggregate overrun stop the study. Ordinary schema failures remain counted. Input context is 2048, output 128, inference threads two, browser and calls sequential, one loaded model and keep-alive zero. These settings reduce resource use. The driver does not enforce a hard RAM cgroup on macOS, so the operator should confirm capacity before running. The approximate memory expectation comes from earlier local evidence, without a new inference measurement.

Fake validation revealed an important baseline distinction. The real SDK collect recipe returned twelve correct values, eight safe abstentions, two abstentions on unique cell evidence and two answers classified unsafe by the study's stricter multiple-colon ambiguity oracle. The preparation-only approximation had abstained on those colon cases. No production behavior was changed. The fake evidence selector achieved fourteen correct values and ten safe abstentions, but its deterministic label logic supplies no evidence of real model improvement. All 24 deliberately invalid fake extraction results were rejected. These are preparation results only, and the actual-model results below are reported separately.

## Real local results and adoption decision

The authorized real run completed on 20 December 2026 with both pinned models and unchanged prompt/fixture hashes. All 96 inference calls and 24 actual SDK collection trials completed. [Real aggregate report](results/extraction-study-real.json) and [preserved fake validation](results/extraction-study-fake.json) retain only outcome categories, timing, usage, manifests and authorization checks. The report's top-level `collect` key is the preparation-only approximation included by preflight. Actual SDK collection is exclusively the `sdk-collect/none` group.

| Method                      | Exact values / 24 | Correct abstentions | Unsafe answers on ambiguous or absent inputs | Other failures                                                           | Reported tokens |
| --------------------------- | ----------------: | ------------------: | -------------------------------------------: | ------------------------------------------------------------------------ | --------------: |
| SDK collect                 |                12 |                   8 |                                            2 | 2 abstentions on unique cell evidence                                    |               0 |
| SDK extract, Qwen3          |                12 |                   0 |                                            8 | 2 method failures, 2 wrong associations                                  |            2685 |
| Evidence selection, Qwen3   |                 0 |                   8 |                                            2 | 8 copied prefixes, 5 abstentions on unique evidence, 1 wrong association |            3680 |
| SDK extract, SmolLM2        |                14 |                   0 |                                            8 | 2 method failures                                                        |            2553 |
| Evidence selection, SmolLM2 |                 0 |                   2 |                                            8 | 10 copied prefixes, 4 wrong associations                                 |            3674 |

The candidate method failed the frozen adoption gate. It produced no exact values for either model and retained unsafe answers. Qwen abstained more often but selected whole label-bearing items in eight unique-value cases. Smol selected whole labels in ten cases. This provides direct aggregate evidence of value-boundary errors in the proposed candidate design. Supplying both whole and segmented candidates increased ambiguity for these small models. It does not prove that every earlier venue error had the same cause. Selection also consumed more tokens than current extraction. It should remain an experiment and must not become a product default or automatic fallback.

The actual SDK collect baseline is deterministic and fast, but its documented exact-prefix behavior returns a suffix containing another colon. The study defines that fixture as ambiguous, causing two unsafe-answer classifications across the two permutations. This is a mismatch with this stricter study oracle, without an inferred production vulnerability. An operator who needs this ambiguity rule must specify it in an application recipe. No production behavior was changed. Broader extraction remains limited by field association and absent-fact handling. These outcomes support explicit domain-independent validation and application-specific deterministic recipes where available, without claiming those recipes solve arbitrary pages.

The run reported 12592 tokens with no hosted calls, paid spend or inference price estimate. Summed method time was approximately 101 seconds, excluding some setup and cleanup. Eleven health samples measured a peak owned process-tree RSS of 1106384 KiB, approximately 1080.45 MiB. Lowest observed system free-memory percentage was 29. Warning pressure remained permitted and no stop condition occurred. The monitor aborts pending calls and closes the disposable browser/server/model child for critical pressure, less than 20 percent free, more than 3 GiB summed RSS or unreadable metrics. Ten-second sampling can miss brief peaks and is a bounded stop mechanism rather than a hard operating-system memory limit. The models used two inference threads, cloud access off and zero keep-alive. All owned processes were closed at completion.

No prompt or fixture was adjusted after seeing these results. No raw model replies, page labels or per-case outputs were added to the result artifacts. Future candidate designs require a separately frozen study, including the same absent/ambiguous authorization gates, before any adoption decision.
