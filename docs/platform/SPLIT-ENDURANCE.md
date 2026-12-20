# Split worker endurance results

Two completed synthetic HTTPS trials passed with the real pooled CLI worker and
separate gateway on arm64 Docker Desktop. Each used one browser slot, a two-CPU,
2 GiB worker ceiling, 256 PIDs and `network_mode: none`. Their isolated fixture
used only namespace-local synthetic TLS, with no off-host route. Exact images,
revisions, source report/log hashes and resource counters are in the receipts.

| Trial | Revision | UTC interval on 2026-12-20 | Measured workload interval | Verified objectives / duplicate submissions prevented | Worker cgroup peak |
| --- | --- | --- | --- | --- | --- |
| [Split](results/private-endurance-split.json) | `7ef94ec` | 00:14:59–15:15:23 | 15 hours + 82 ms | 300 / 300 | 371,937,280 bytes |
| [Protected](results/private-endurance-protected.json) | `2d9b29a` | 03:38:20–15:38:41 | 12 hours + 94 ms | 240 / 240 | 447,041,536 bytes |

The measured workload interval excludes initial fixture setup; the UTC interval
includes it. Both used a 180-second cadence. Review checked every cycle number,
unique objective identity, cumulative success count, duplicate suppression and
Prometheus check against the independent TLS ledger. Each ledger contains exactly
one deliberately interrupted delayed GET plus one root GET per successful
objective. Neither report contains a failure or recorded host gap. Sampled cgroup
memory events report zero OOM kills.

Both fixtures killed a worker only after its delayed request reached the server.
The queue preserved the uncertain outcome across restart without repeating that
request. Reconciliation bound the exact attempt, epoch and evidence digest before
marking it failed; subsequent independent objectives succeeded. This is controlled
recovery evidence rather than permission to retry an uncertain operation.

The logs record worker/gateway shutdown and removal of both project volumes, and
end with successful cleanup receipts. The coordinator separately collected exit
zero and verified project cleanup through the CLI. This review used only the saved
reports and logs and issued no Docker commands. Other ongoing trials were untouched.

Worker cgroup measurements include its browser descendants; the separate host
controller's sampled RSS peaked at 46,317,568 and 51,183,616 bytes respectively.
The cgroup peaks are cumulative, while current usage, PID and pressure readings
were sampled after cycles. Gateway, fixture and whole-host resource costs are
excluded. Cycle p95 elapsed times were 5,659 and 5,491 ms; maxima were 37,019 and
88,848 ms. These shared-machine timings are descriptive rather than comparative
performance benchmarks.

These results qualify only the recorded older images under a synthetic low-duty
collection workload. They do not qualify current source, article-record collection,
native amd64, arbitrary Internet availability, model inference, hostile tenants or
physical human noninterruption. No recorded host gaps establishes only the
fixture's gap checks, not continuous service availability. For the harness and
bounded invocation, see [private endurance](PRIVATE-ENDURANCE.md); retain the raw
ignored reports and logs referenced by the receipts.
