# Verified action reuse experiment

Current invocations write new private reports under the ignored
`artifacts/platform/reuse-<unique>/report.json`, with the absolute path printed
once on stderr. Report directories are mode 0700 and files mode 0600. Existing
linked results below are reviewed historical snapshots. Running the command does
not modify them. Publishing a reviewed report is a separate operator action.


The current key includes the instruction, model, fallback, retry and visual
options, expected marker, visible role/name/enabled sequence and eligible
action identities. For a grant with multiple URLs it also includes the
current document revision. Truncated observations cannot read or seed a
decision. A cache hit still requires a fresh target, single-use screenshot,
remaining action budget, current grant and a newly observed postcondition.
Only the selected routine action ID survives inside the session. See
[`test/platform-session.test.js`](../../test/platform-session.test.js).

Run `node experiments/reuse.mjs` with the installed Playwright Chromium. The harness launches one disposable headless browser at a time through `launchFixture`, calls the same session methods used by the SDK, and serves loopback synthetic pages. It creates no personal profiles or paid model calls. The fixture constructor uses the internal execution session factory because the public production isolated factory intentionally requires a public HTTPS origin and egress proxy.

The fixture grants Alpha and Beta routine actions plus a Submit action. A bounded scripted adapter selects Alpha from current scoped choices for the unfamiliar instruction. Every actual click must produce exactly one independently checked server receipt with the exact action name and a visible Ready postcondition. Page navigation resets the postcondition before each action. Layout movement changes coordinates while retaining semantics. A new paragraph changes the semantic fingerprint. Submit receives an exact proposal ID approval from the fixture operator surrogate on each call.

[Recorded results](results/reuse.json) contain every final trial and the independent receipt sequence. The following outcomes were measured with actual Chromium on 2026-12-19.

| Configuration                                                    | Verified actions | Failed objectives | Scripted calls | Reuse hits |
| ---------------------------------------------------------------- | ---------------- | ----------------- | -------------- | ---------- |
| Reuse disabled                                                   | 3                | 0                 | 3              | 0          |
| Reuse enabled, including changed structure and sensitive actions | 6                | 0                 | 2              | 2          |
| Fresh session                                                    | 3                | 0                 | 1              | 2          |
| Other tenant                                                     | 3                | 0                 | 1              | 2          |
| Explicitly authorized image plus semantics, reuse disabled       | 3                | 0                 | 3              | 0          |
| Invalid scripted output                                          | 0                | 1                 | 1              | 0          |

The enabled sequence is cold, warm, moved layout, changed semantic structure, Submit, Submit. Its first four reuse flags are false, true, true, false. Both Submit calls use the deterministic exact instruction path, receive new approvals and return reused false. This establishes the SDK's cache exclusion for reviewed actions. It does not establish safe replay of arbitrary website side effects. Fresh sessions and the other tenant each start cold. Later hits are local to their respective sessions.

Each semantic call transports 175 bytes of scoped candidate JSON on this fixture. The recorded visual observations also transport actual PNG bytes, with individual sizes retained in the result. Both representations achieve all three exact receipts in the final sequence. The scripted adapter ignores pixels and uses semantic names. Therefore this experiment measures additional image bytes and permission plumbing, without measuring visual reasoning accuracy or demonstrating that screenshots improve model success.

For illustrative accounting each scripted call reports 100 input and 10 output tokens. These synthetic counts do not estimate actual prompt tokenization or image token charges. The rates are explicitly illustrative USD per million tokens, effective 2026-12-19, with input 1, output 2 and cached input 0.25. `estimateCost` labels resulting amounts estimates. No invoice or actual inference cost exists. The final report includes total estimate divided by every verified action, including usage from the invalid output failure. This denominator includes deterministic sensitive actions, which do not call the model. Configuration level estimates and call counts allow a separate analysis without conflating those effects.

Two initial harness runs failed. The first omitted session.open and produced no receipt. The second returned a boolean from the operator approval callback instead of the required exact proposal ID object. It failed closed at Submit after seven exact Alpha receipts across completed and partial sessions. Their raw reports remain under ignored artifacts and summaries appear in the checked result. They are harness setup failures and are excluded from final configuration timings. The final run deliberately includes an invalid model output failure with no receipt.

Headless tests cannot establish physical human non interruption. These short runs cannot establish production throughput, long term cache safety, statistically significant latency differences, live model savings, cross process cache sharing or real extraction accuracy. Semantic cache keys and permission checks remain session scoped. A different layout, application behavior or grant requires its own evidence.
