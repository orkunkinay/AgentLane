# Controlled HTTPS endurance qualification

This optional fixture measures repeated public-origin collection through the real
Fleet queue, production browser factory and unchanged egress proxy. Synthetic TLS
and a public-address loopback exist solely inside the dedicated Docker namespace.
Only its short-lived setup helper gets NET_ADMIN. The browser uses the shipped
sandbox/seccomp settings with one CPU, 2 GiB, 256 PIDs and a read-only root. No
ports are published. Private host/browser data and external destinations are absent.

These measurements are historical. The fixture used the earlier bridge
topology. For the current worker and gateway, use the
[private endurance procedure](PRIVATE-ENDURANCE.md). Do not deploy the
superseded image. The earlier experiment ran 60 cycles at a nominal
46-second interval.

The expected duration is approximately 45 minutes plus setup. There is one active
browser at a time. Each cycle reopens the persistent queue, submits the same job
twice, rejects an unauthorized path, launches a fresh Chromium process, extracts
cycle-specific independent fixture truth, closes that process and verifies an empty
queue. This covers browser process replacement and queue reopen. Abrupt controller
or worker death is covered by other recovery fixtures and is not injected here.

A custom private `/28` Docker subnet is needed on this machine because the daemon's
automatic address pool is exhausted. The default is `10.253.241.0/28`; override
`AGENTLANE_ENDURANCE_SUBNET` for an available Docker-only private subnet. Docker
refuses overlaps. No unrelated network is deleted to free capacity.

Cycle receipts appear in the worker container logs. The host prints a private
`reportPath` on stderr under `artifacts/platform/https-endurance-*/`.
Outside Git, the revision is null. Check the exit status as well as the final
aggregate. A request count mismatch fails the fixture even if the report exists.
Process RSS measures the Node controller.
Cgroup memory, memory events, CPU accounting and pressure cover the whole worker
container. These are distinct measurements. Post-cycle samples can miss transient
browser peaks; cgroup memory.peak retains its lifetime peak. The test records the
immutable image digest and the checkout revision of the harness. The tested runtime
source is the image's source, which may differ from that current checkout.

A two-cycle pilot passed with two exact HTTPS requests, two correct extracted
headings, two unauthorized paths denied and no duplicate queue work. One initial
attempt failed before execution because Docker's automatic address pool was full.
A second harness attempt completed both jobs but tried to copy a report out of
stopped tmpfs. Reports now travel through the retained container stdout. These
failed attempts remain in ignored development artifacts. Long-run evidence follows
when the explicitly requested trial completes.

The 60-cycle trial completed from 22:49:17 to 23:34:32 UTC on 2026-12-19,
lasting 2,714.84 seconds (45 minutes 14.84 seconds). All 60 cycle-specific headings
matched their expected truth. The HTTPS server ledger recorded exactly 60 requests.
Each duplicate submission reused its job without another browser request. All 60
unauthorized-path submissions were rejected. No cycle failed. The orchestrator
verified the ledger, exited successfully and removed its own containers and internal
network. These resources were checked absent after completion.

The worker container lifetime memory peak was 341,110,784 bytes (325.31 MiB).
Controller RSS was 123,801,600 bytes after the first cycle and 88,326,144 after the
last. All sampled memory event counters, including OOM and OOM kills, stayed zero.
Cgroup CPU usage totaled 48.52 seconds, with 42.18 seconds of cumulative throttling
under the one-CPU ceiling. Per-cycle wall-time median was 790.5 ms and nearest-rank p95 was 1,518 ms.
These durations include browser launch, navigation, extraction and cleanup, and
exclude the deliberate 46-second interval. Pressure and per-cycle samples are retained
in `results/endurance.json`. The run shows bounded behavior for this low-duty fixture
and does not establish an arbitrary-site lifetime memory bound.

The harness revision was `39a6f9e0eccc95b5b7402beeb8072e0d9c7a04a4`.
The immutable runtime image was
`sha256:0412c1c120647ab01f30af787727cff2557f2cbccf5b1dcb2f293850af9b2efb`.
Later repository edits are outside this image qualification. The pilot and all failed
harness attempts remain recorded above and in ignored raw logs. This trial covers
controlled queue reopen and browser replacement, while abrupt worker death, public
Internet reliability, hostile tenant isolation, model quality/cost and physical human
noninterruption require separate evidence.
