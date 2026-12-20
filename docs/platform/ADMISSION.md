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
and charges two. The extra unit leaves room for a likely click or keystroke
without holding it for that client. Another request can still spend it.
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
