# Admission refill scheduling

Current invocations write new private reports under the ignored
`artifacts/platform/admission-refill-<unique>/report.json`, with the absolute path printed
once on stderr. Report directories are mode 0700 and files mode 0600. Existing
linked results below are reviewed historical snapshots. Running the command does
not modify them. Publishing a reviewed report is a separate operator action.
Without the historical Git object, the command records `baselineAvailable: false` and measures only the candidate. It makes no comparative claim. `--prepare-only` verifies source preparation without running timed scenarios.


`AttentionFirewall.admitBeforeDispatch` now uses the token refill estimate already returned by the policy. A rate-limited operation can become eligible before the previous first retry at 250 milliseconds. Waking at the estimate repeats authorization, emergency pause generation, resource policy and budget checks. No adapter invocation is repeated. Independent zero-cost status and stop operations remain available.

Admission retains four concurrent waiters and the original 1,750 millisecond maximum scheduled wait. The implementation checks the deadline before another admission attempt. Sleeps are at least ten milliseconds, limited by the remaining deadline, and a defensive cap permits at most 256 attempts. For the measured forty-unit rate, sustained interference causes thirty-five checks within the original window. Memory refusals have no refill estimate and retain the 250, 500 and 1,000 millisecond backoff. A pause cycle invalidates the original authority even after resumption. Cancellation removes the waiter through the existing `finally` path.

A deliberate behavioral tightening refuses an operation whose deadline has passed before the final policy check. The former loop could try admission after a late timer delivered beyond its intended wait window. Host scheduling can still delay delivery of the refusal itself. More frequent rate checks consume some additional filesystem and policy work, bounded by four waiters, minimum sleeps and the total deadline. The change supplies no guarantee of starvation freedom when independent spenders repeatedly consume available tokens.

## Controlled comparison

Run `node experiments/admission-refill.mjs`. When the historical Git object is available, it loads the admission class from `473c8ac2e3b6df23bf2c408b5e3a1b320a1a47d8` and the working candidate, records the candidate source SHA256 and writes all trials to its private report. The linked [results](results/admission-refill.json) retain the original measured run. With that baseline available, five repetitions counterbalance revision order. Each uses one or four waiters, injected available memory and forty or twelve units per second. Other cases restore memory after 300 milliseconds, execute a completed pause cycle after 25 milliseconds, or cancel after 25 milliseconds. A five millisecond independent timer exercises zero-cost read control.

All one hundred cells met their expected outcome. Ordinary admission cells completed every waiter. Pause and cancellation cells refused every waiter. No browser, model or physical human activity was involved.

| Scenario | Waiters | Baseline median completion ms | Candidate median completion ms |
| --- | --- | --- | --- |
| Forty units per second | 1 | 252.4 | 51.5 |
| Forty units per second | 4 | 258.4 | 201.0 |
| Twelve units per second | 1 | 250.9 | 168.3 |
| Twelve units per second | 4 | 763.6 | 667.6 |
| Memory restored at 300 ms | 1 | 758.9 | 755.3 |
| Memory restored at 300 ms | 4 | 804.7 | 759.4 |
| Completed pause cycle | 1 | 256.9 | 52.6 |
| Completed pause cycle | 4 | 253.3 | 52.0 |
| Cancellation | 1 | 26.3 | 27.6 |
| Cancellation | 4 | 26.0 | 27.1 |

The comparison isolates a concrete reduction in avoidable rate admission delay and faster recognition of changed pause authority during those waits. Memory pressure and abort delivery retain their mechanisms. Cancellation medians increased by approximately one millisecond in this sample, within host timer noise. One candidate pause case had a 169 millisecond control timer gap, exceeding the historical maximum in that cell. Shared host scheduling was uncontrolled, so this fixture cannot attribute that outlier or claim better human response. It is reported alongside all other samples. Historical classes use current imported dependencies to isolate the admission loop. The separate shared-browser responsiveness benchmark remains mixed and does not establish improved physical or renderer responsiveness.

Four deterministic virtual-time regressions cover exact four-waiter service at 50, 100, 150 and 200 milliseconds, unchanged memory backoff and deadline, pause-cycle invalidation, and repeated competing consumption expiring after 1,750 milliseconds. Existing cancellation, capacity, battery, thermal, owner budget and staged-render admission tests remain passing. No rate, capacity, focus, ownership, consent or model permission was increased.
