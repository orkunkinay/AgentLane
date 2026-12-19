# Controlled HTTPS endurance qualification

This optional fixture measures repeated public-origin collection through the real
Fleet queue, production browser factory and unchanged egress proxy. Synthetic TLS
and a public-address loopback exist solely inside the dedicated Docker namespace.
Only its short-lived setup helper gets NET_ADMIN. The browser uses the shipped
sandbox/seccomp settings with one CPU, 2 GiB, 256 PIDs and a read-only root. No
ports are published. Private host/browser data and external destinations are absent.

Run the existing short smoke for normal development. To run the optional endurance
fixture after building the test image described in DEPLOYMENT.md, use

```sh
AGENTLANE_ENDURANCE_CYCLES=60 AGENTLANE_ENDURANCE_INTERVAL_MS=46000 \
  node deploy/worker/https-endurance.mjs orchestrate
```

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

Cycle receipts appear in the worker container logs. The final aggregate is saved to
`docs/platform/results/endurance.json`. Process RSS measures the Node controller.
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

The 60-cycle trial began at 22:49 UTC on 2026-12-19. Its first verified cycle is
recorded in `results/endurance.json` with status `running`. The expected finish is
about 23:34 UTC. The active worker is
`al-endurance-83424-1797720552703-worker`; use Docker logs for later cycle receipts.
The orchestrator writes the final report only after every cycle and independent
server ledger verification, then removes its own containers and network. A running
checkpoint does not establish completed endurance acceptance.
