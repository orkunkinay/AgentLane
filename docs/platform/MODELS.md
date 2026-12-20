# Model adapters

Each grant entry must include a nonempty `roles` subset of the session's
explicit `readRoles`. Use the adapter's actual `id` as the grant ID.
An unconfigured or incompatible adapter cannot request a broader observation.
Optional context for a fallback is read only on routes allowing fallback.
The SDK filters the result separately for each call. The caller must enable
`pixels`, grant this model `vision` and pass `visual: true` to include an
image. This is full viewport disclosure, independent of semantic role filters.
An adapter receives task instructions and schema as well as page content.
Never include a credential in an instruction. The [offline example](../../examples/try-objective.mjs)
uses separate planners and readers. The [paired measurements](MODEL-COMPARISON.md)
retain incorrect answers from actual local inference.

`src/platform/models.js` exports `openAI({apiKey, model, reasoningEffort?})` and `anthropic({apiKey, model})`. Each returns a frozen `{id, infer}` adapter. Keys are explicit and remain in closures. Configuration reads no environment variables and supports no endpoint override. No provider calls were made during development. Mock tests exercise request and response contracts.

The adapter accepts `{task, instruction, items, image?, schema, signal, maxOutputTokens}`. Task is observe, act, extract or agent. Items contain only index, role, name and enabled. Optional images must use PNG base64. The SDK must enforce observation and provider transmission grants before calling this trusted adapter. Page data is serialized under `untrusted_page_data`, with a fixed system instruction. This prompt does not enforce authorization. The browser execution boundary must enforce capabilities independently of model output.

The returned shape is `{output, usage: {inputTokens, outputTokens, cachedInputTokens}, model}`. Output is parsed JSON. The caller must validate it against the requested schema and browser action rules before execution. OpenAI uses Responses API strict JSON Schema with `store:false`. Anthropic uses Messages API `output_config.format`. Both omit tools and conversation history. Model support and accepted schema subsets vary by provider. Unsupported configurations fail without fallback.

[OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs) and [Anthropic structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) were checked 2026-12-19. Anthropic documents migration from the deprecated `output_format` field to `output_config.format`. No SDK dependency or obsolete beta header is required here.

Requests use fixed official HTTPS endpoints, reject redirects and propagate the caller cancellation signal. Callers must provide a bounded deadline through that signal. Responses are limited to 2 MiB. Errors expose fixed codes without response bodies, provider error text, prompts or credentials. Malformed output and incomplete generations preserve validated usage on `error.usage`. Missing or invalid usage fails closed. Transport failures have unknown provider billing and must be accounted as uncertain. The adapter does not retry automatically.

Anthropic input totals include base input, cache reads and cache creation. The cached input subset counts reads only. `estimateCost(usage, rates)` accepts externally supplied USD per million input, output and cached input rates with an effective date. It labels its output `estimate_from_reported_usage`. It does not claim actual billed cost. Cache creation multipliers, service tiers, long context surcharges, discounts and provider invoices may differ. Operators requiring those features should use provider billing records or a dedicated calculator. No current prices are embedded.

`store:false` controls OpenAI response storage behavior. It does not promise zero provider retention. Both providers receive the authorized items, instruction, schema and optional image. Provider contracts and account settings determine their additional handling. AgentLane stores no raw prompts or responses in these adapters.

Run `node --test test/models.test.js` for the six isolated mock tests. They cover both wire formats, scoped field removal, explicit credentials, malformed output usage, HTTP/transport errors, response size limits, invalid usage and cost classification. Live API interoperability, model output accuracy and billed costs remain unverified.

## Per-call accounting

Pass `onUsage(receipt)` to either session factory to receive a frozen
`ModelUsageEvent` for each attempted inference, including invalid output,
fallback and failed transport. Deterministic and cache-only decisions have no
model receipt. An aborted or unmeasured call reports `usage: null`. Only the
built-in adapters supply provider and model pricing dimensions. A custom
adapter can report counters but cannot gain that attribution through its name.
The ordinary `onEvent` stream omits provider and model identity.

A receipt contains a random session ID, call sequence, attempt, task kind, visual
flag, time, configured model name and allowlisted numbers. It has no input
values, observation, instructions, credentials, raw responses, tenant or URLs.
Select non-sensitive model identifiers. Collect receipts synchronously in a
trusted sink, separate from public logs. Callback failures do not affect
execution. Process loss may lose accounting data. Reconcile the record count
with `session.stats().inference.calls`, durable reservations and provider
records if applicable. No receipt is an invoice or an approval signal.

## Optional OpenAI Cost Calculator

[Version 1.3.1](https://pypi.org/project/openai-cost-calculator/1.3.1/) is an
optional Python tool with an offline pricing catalog. The
[source inspected](https://github.com/orkunkinay/openai_cost_calculator/tree/d346503a3e0aeaf1fbf6e442a404ceb857b993f3)
and the published wheel both expose `Usage` and `calculate_cost`. The integration
prices disjoint dimensions. [OpenAI reasoning tokens](https://developers.openai.com/api/docs/guides/reasoning)
are part of the output count. [Anthropic cache writes](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
have distinct five-minute and one-hour buckets. An ambiguous split, unknown
tier, unknown model or missing receipt suppresses the cohort total. The
calculator uses the configured model and call timestamp. Catalog defaults,
current contracts and actual billing can differ.

Use Python 3.11+ in an isolated environment. Run from the repository root.

```sh
python3 -m venv artifacts/cost-env
artifacts/cost-env/bin/python -Im pip install --only-binary=:all: --require-hashes -r integrations/cost/requirements.txt
artifacts/cost-env/bin/python -IB integrations/cost/test_meter.py
node integrations/cost/fixture.mjs | artifacts/cost-env/bin/python -IB integrations/cost/estimate.py --calls 2 --verified 1
```

For your own cohort, stream complete ordered JSON lines from `onUsage`.
Supply an independent total attempt count, including failed calls, with
`--calls`. Pass the number of independently verified objectives with
`--verified` or omit it to skip division. Count only outcomes verified by
your application. The reader accepts up to 100,000 records in call order
within each session, each up to 4,096 bytes. Exit 2 reports partial data
with a priced subtotal. Exit 1 reports malformed or duplicate input.
Do not treat either as a complete estimate.

The synthetic test gives one verified proposal after a malformed first
response. With both timestamps fixed at 19 December 2026, the calculator
priced both attempts at USD 0.000166975 combined. Tests blocked socket
creation, checked unknown and incomplete streams and made no hosted
inference requests. This checks accounting arithmetic only.
