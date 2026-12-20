# Split worker endurance results

Three completed synthetic HTTPS trials passed with the real pooled CLI worker and
separate gateway on Linux arm64 under Docker Desktop. Each used one browser slot, a two-CPU,
2 GiB worker ceiling, 256 PIDs and `network_mode: none`. Their isolated fixture
used only namespace-local synthetic TLS, with no off-host route. Exact images,
revisions, source report/log hashes and resource counters are in the receipts.

| Trial | Revision | UTC interval on 2026-12-20 | Measured workload interval | Verified objectives / duplicate submissions prevented | Worker cgroup peak |
| --- | --- | --- | --- | --- | --- |
| [Split](results/private-endurance-split.json) | `7ef94ec` | 00:14:59–15:15:23 | 15 hours + 82 ms | 300 / 300 | 371,937,280 bytes |
| [Protected](results/private-endurance-protected.json) | `2d9b29a` | 03:38:20–15:38:41 | 12 hours + 94 ms | 240 / 240 | 447,041,536 bytes |
| [Locked](results/private-endurance-locks.json) | `c2e4289` | 07:45:35–17:45:55 | 10 hours + 1,469 ms | 240 / 240 | 355,217,408 bytes |

The measured workload interval excludes initial fixture setup; the UTC interval
includes it. The first two used a 180-second cadence; the locked-image trial
used 150 seconds. Review checked every cycle number,
unique objective identity, cumulative success count, duplicate suppression and
Prometheus check against the independent TLS ledger. Each ledger contains exactly
one deliberately interrupted delayed GET plus one root GET per successful
objective. No report contains a failure or recorded host gap. Sampled cgroup
memory events report zero OOM kills.

All fixtures killed a worker only after its delayed request reached the server.
The queue preserved the uncertain outcome across restart without repeating that
request. Reconciliation bound the exact attempt, epoch and evidence digest before
marking it failed; subsequent independent objectives succeeded. This is controlled
recovery evidence rather than permission to retry an uncertain operation.

The logs record worker/gateway shutdown and removal of both project volumes, and
end with successful cleanup receipts. The coordinator separately collected exit
zero and verified project cleanup through the CLI. This review used only the saved
reports and logs and issued no Docker commands. Other ongoing trials were untouched.

Worker cgroup measurements include its browser descendants; the separate host
controller's sampled RSS peaked at 46,317,568, 51,183,616 and 46,710,784 bytes
respectively.
The cgroup peaks are cumulative, while current usage, PID and pressure readings
were sampled after cycles. Gateway, fixture and whole-host resource costs are
excluded. Cycle p95 elapsed times were 5,659, 5,491 and 3,490 ms; maxima were
37,019, 88,848 and 7,225 ms. These shared-machine timings are descriptive rather than comparative
performance benchmarks.

The locked-image trial used the arm64 runtime/gateway pair built from `720cead`;
its harness revision was `c2e4289`. The coordinator independently verified that
all application Dockerfile COPY inputs were unchanged between `720cead` and
`f876f9c`; the receipt remains bound to the exact locked image IDs. Review confirmed all 240 cycle/metrics checks
and 241 ledger requests. The coordinator additionally verified that no project
containers (including stopped ones), volumes or networks remained.

These results qualify only the recorded images under a synthetic low-duty
collection workload. They do not qualify current source, article-record collection,
native amd64, arbitrary Internet availability, model inference, hostile tenants or
physical human noninterruption. No recorded host gaps establishes only the
fixture's gap checks, not continuous service availability. For the harness and
bounded invocation, see [private endurance](PRIVATE-ENDURANCE.md); retain the raw
ignored reports and logs referenced by the receipts.
