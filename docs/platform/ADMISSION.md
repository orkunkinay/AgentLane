# Browser admission and telemetry

The broker admits weighted requests in arrival order among eligible owners.
Screenshots and scoped input with a screenshot recheck consume one reservation.
Bounded structure, semantic and document reads consume half. One pending
request per connection prevents replacement of an existing waiter.
Cancellation removes the waiter. Memory pressure expires the request after
twelve seconds without dispatch. An invalid capacity sample counts as zero.

When the shared allowance is exhausted, newer requests cannot pass an older
queued request. An owner waiting only for its own allowance keeps its place
while ready peers proceed. The first refill wait starts a 1,750 ms deadline
inside the original twelve seconds. A new refusal cannot extend either limit.
Every wake rechecks memory, the original pause generation, connection,
applicable grant and current rate. No reservation is held while waiting.
An operation can still expire, lose approval or be refused after a wait.
Ordinary MCP clicks and typing are never held in the capture queue.

For an ordinary visual screenshot, admission waits for three rate units
and charges two. At three or more established clients, require four shared
units and the same original three owner units when the owner limit applies.
Two overlapping reads can each precede a click. The [paired trials](VIRTUAL-EDITING.md#results)
and deterministic interleaving test cover this case. The extra allowance
is available to any request and can still be spent by a peer.
The next input has to pass its own rate, ownership and single-use frame
checks. A read-only burst may wait longer before a frame is taken.
Scoped SDK captures and document or structure reads use their original costs.

Only a trusted pre-dispatch rate refusal can trigger this wait. The broker
does not retry a journal write or a forwarded command. Frame lifetime and
application verification rules still apply. The rate allowance is unchanged.
The [mixed desktop fixture](VIRTUAL-DESKTOP.md) exercises this path.

`CaptureQueue.stats()` exposes aggregate admissions, cancellations, expiration,
refill waits, sampler failures, admitted wait total and maximum, oldest wait,
queue length and active weight. It contains no identities, URLs, images, text
or arguments. These process counters measure admission only. The broker's
pending map remains the reservation authority. A scoped SDK session receives
only its own [admission timing and refill counts](SDK.md).

Power and memory telemetry no longer execute synchronous child processes on the shared Node event loop. Battery samples use a bounded asynchronous `pmset`, at most one in flight, demand refreshed every sixty seconds and expired after ninety seconds. Under low free memory, purgeable memory samples use bounded asynchronous `vm_stat`, refresh after one second and expire after 1.5 seconds. Missing memory credit contributes zero. Native thermal and network samples retain their existing bounded asynchronous collection and forty-five second expiry.

The native pressure helper remains optional. Missing or cold Darwin telemetry selects conservative pacing when no operator mode is set. Expensive operations remain available subject to the memory gate. A known critical thermal or battery reading still denies expensive operations. Unknown battery readings do not impersonate a measured battery reserve. A short interval before the first asynchronous battery result is an explicit limitation. Existing synchronous collection could also fail and used an unknown battery state. Resource admission remains advisory and cannot guarantee physical human responsiveness or hard OS resource limits.

## Controlled measurement

Run `node experiments/telemetry-latency.mjs`. Five paired trials use a one hundred millisecond injected sampler and a zero delay control callback. This isolates the delay caused by synchronous work on the event loop. On 19 December 2026 the baseline callback delays were 173.32, 173.97, 172.44, 153.49 and 113.65 ms. The asynchronous cached implementation yielded 4.24, 6.08, 4.24, 2.55 and 1.89 ms. Host scheduling adds noise. The baseline emulates the previous blocking mechanism using an injected delay, and does not time real `pmset` or `vm_stat`. These results establish no browser throughput or physical input isolation claim.

The focused tests cover FIFO under mixed weights, cancellation, deadline expiry, invalid and rejected capacity samples, recovery, single-flight telemetry, stale sample expiry, failed sampling and cold admission. Physical noninterruption still requires the headed acceptance protocol in `docs/PHYSICAL-ACCEPTANCE.md`.

## Read-only cost of visual pacing

Run `node experiments/visual-read-burst.mjs` with the test browser installed.
For the historical pair, copy just that fixture from `6657132` into clean
`07455d3` and `a69d6d1` checkouts. Use a fresh disposable home per trial.
The [six trial reports](results/visual-read-burst.json) used the extracted
extension ZIP with the benchmark rig's private instrumentation. Node 24.18.0
and headless Chrome 159.0.8154.6 ran on shared Darwin arm64. The lockfile,
test rig and extension ZIP were identical for both variants.

Two independent MCP clients each opened one synthetic tab. While one stayed
connected and idle, the other made 32 serial screenshot calls on a static
page under conserve mode. There was no warmup, extra delay, input or retry.
Each call checked PNG data, a frame token and the fixed viewport size.
The reports retain durations and nearest-rank percentiles without screenshots,
tokens or browser identifiers.

| Pair | Order | Before, ms | Paced, ms | Difference, ms |
| --- | --- | ---: | ---: | ---: |
| 1 | Before, paced | 12,491.941 | 13,181.019 | +689.078 |
| 2 | Paced, before | 13,536.044 | 11,365.716 | −2,170.328 |
| 3 | Before, paced | 10,778.398 | 12,776.112 | +1,997.714 |

All 192 calls succeeded. Both owners and the synthetic draft survived.
The fixture observed no tab activation, tab structure change or window
focus change. Headless Chrome makes no physical input measurement.
The median burst increased from 12,491.941 to 12,776.112 ms. The median of
the trial p95s increased from 533.487 to 539.277 ms. With three pairs and
variable host load, the measurements cannot isolate a causal latency penalty.
Keep the pacing for the [verified mixed workloads](VIRTUAL-DESKTOP.md#mixed-workloads-and-capture-admission).
A read-only operator can still encounter a pre-capture wait.
