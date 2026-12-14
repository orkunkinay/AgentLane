# Managed runtime implementation and results

14 December 2026. This report accompanies the [operating and deployment guide](MANAGED-RUNTIME.md) and the [original architecture investigation](RESOURCE-AWARE-RUNTIME.md).

## Decision

**Keep pressure-aware fixed admission as the default.** It completed the verified batches faster than cold AIMD or additive decrease in the qualified moderate-load synthetic trials. Warm-starting reduced the adaptive ramp cost in held-out trials. It did not improve on the best tested guarded fixed cap. A three-slot shared-browser reservation performed well across both fixture runs. For unfamiliar workloads the shipped fixed ceiling stays at two, pending measured capacity under the actual app topology.

A hard memory limit protects its configured failure domain and can still kill or stall an admitted workload. Under the tighter Linux budget, guarded fixed admission at two completed all 24 tasks in 7.86 s. Larger tested caps left work unfinished at the 20-second horizon.

## Architecture and scope

```mermaid
flowchart LR
  U[Operator submits stable task IDs] --> Q[(Existing SQLite ExecutionQueue)]
  Q <--> S[Existing worker lease and job supervisor]
  H[Pressure and headroom] --> P[Fixed or adaptive admission target]
  P --> S
  A[Named application and account reservations] --> S
  S --> SVC[Linux transient service or macOS launcher]
  SVC --> G[Trusted command and existing granted adapters]
  SVC --> R[Durable dispatch and exit receipts]
  R --> S
  G --> B[Shared browser or another application service]
```

The admission ceiling determines future starts. A separate pressure gate refuses launches on low headroom, high pressure or missing observations. Named reservations are acquired together through the single queue supervisor and retained until the attempt settles. They coexist with the Chrome broker's operation pacing, tab leases and human handoff. On Linux the verified kernel limits are applied before the command can start, with the coordinator outside the workgroup. On macOS the same receipt and queue semantics surround a best-effort process group and resource gate.

The launcher and recovery contend for one durable dispatch receipt per attempt. A restarted coordinator can accept the same live execution or prove it was fenced before it ran. It never repeats a launched command based on a lost acknowledgement. Linux combines boot identity, deterministic unit name, invocation and process birth evidence. Linux cancellation can request cooperative shutdown and, with an explicitly configured grace, ask systemd to stop the verified invocation from outside a stalled cgroup. An absent exit receipt yields `outcome_unknown`. Terminal records are fenced by job ID and attempt UUID. Exact stdout checks verify deterministic results. Exit status alone is a process-level result.

The controller first tested launch-based dwell. Short jobs repeatedly reset that timer, leaving all initial Mac adaptive cohorts at a target of one. The refined controller measures dwell from target changes, samples pressure independently and permits slower probes for long tasks without completions. It compares multiplicative and additive decrease and can start conservatively from a recent history sample of the same queue/profile configuration. The production dependency set is unchanged.

## Measurements

Synthetic tasks were real OS processes with seeded startup delays, CPU bursts, bounded file I/O, a long tail and delayed memory allocation. The scheduler received only trusted argv and an output digest. The primary measure here is median verified makespan for completed cohorts. Last disposition or timeout is reported separately for incomplete trials. Timings include the managed launch path and exclude VM provisioning. The short batches are probes, with two trials per displayed cell unless indicated. Values describe the tested setups rather than a statistical superiority claim across production traffic.

| Cohort | Sequential | Guarded fixed 4 | Guarded fixed 8 | AIMD | Additive decrease | AIMD with history | Best tested completed mode |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Linux 12, mixed | 7.31 s | 2.19 s | **1.47 s** | 4.20 s | 3.69 s | 2.78 s | Guarded 8 |
| Linux 12, delayed memory wave | 7.90 s | 2.40 s | **1.53 s** | 4.71 s | 4.49 s | 2.96 s | Guarded 8 |
| macOS 36, held-out memory wave | — | 6.32 s | **3.83 s** | 7.44 s | 7.30 s | 5.25 s | Guarded 8 |
| macOS shared Chrome, 8 | 3.61 s | **1.64 s** | — | 15/16 verified | — | — | Guarded 4 with 3 browser reservations |
| Linux headed shared Chrome, 8 | 3.41 s | **1.69 s** | — | 2.21 s | — | — | Guarded 4 with 3 browser reservations |

The Linux synthetic calibration selected guarded 8 on the mixed workload and it also won on the paired memory-wave workload. The macOS held-out runs used a different seed and 36 tasks, with all 72 outputs per arm verified. The hindsight best observed caps serve as a limited offline oracle over the enumerated settings. They had no privileged access to per-task parameters during execution. Linux guarded 8 delivered roughly 8 verified tasks/s in the short synthetic cohorts. On Linux the guarded 4 medians were within 0.06 s of launch-guard-disabled fixed 4. On macOS at four slots GNU Parallel took 5.14 s vs 6.32 s for guarded managed execution on the 36-task wave. GNU Parallel used the same synthetic command and output oracle without AgentLane's durable queue, wrapper receipts or app reservations. This difference is total measured batch-path overhead across those configurations. The early GNU Parallel preflight used an ambiguous substring classifier for multi-digit IDs. Use the corrected held-out comparison.

The macOS test used an Apple Silicon host with 14 logical CPUs and 24 GiB. The Linux system was a disposable 4-vCPU, 5-GiB Lima VZ guest with Ubuntu 24.04, kernel `6.8.0-147-generic`, systemd 255 and Node 24.18.0. The synthetic Linux complete cohorts used a 1,200 MiB parent maximum and 720 MiB high-water threshold. The 12-task memory wave at guarded 8 sampled roughly 481 MiB of managed memory in the first run. Pressure was mostly healthy. Concurrent host activity and VM activity can influence observed distributions. Raw samples include CPU, memory and I/O PSI on Linux. Diagnostic process-tree RSS on macOS may count shared pages multiple times and samples can miss spikes.

### Tight Linux memory budget

A separate disposable slice used a 320 MiB high threshold, 465 MiB hard maximum and 230 MiB per-attempt maximum. Startup delays and memory bursts were seeded. The 24-task trials required four healthy half-second observations before launch. The same task mix and seed ran across caps.

| Tight-budget policy | Verified tasks | Time to full verification or horizon | Sampled slice memory peak |
| --- | ---: | ---: | ---: |
| Guarded 2 | **24/24** | **7.86 s** | 220 MiB |
| Guarded 4 | 17/24 | 20 s horizon | 329 MiB |
| Guarded 8 | 14/24 | 20 s horizon | 326 MiB |
| Fixed 8, launch guard disabled | 9/24 | 20 s horizon | 341 MiB |

Fixed 8 still had eight running at the horizon. Guarded 4 and guarded 8 had queued work and no running attempts. Every active fixture attempt was reconciled or stopped before another trial. The largest recorded per-attempt peak among acknowledged results was about 111 MiB. These are single probes under a tight memory budget, not general throughput estimates.

The separate 36-task ordered stress run is retained with its confounding carryover stated explicitly. Fixed 4 completed in 9.72 s, but guard modes started from differing prior pressure and cannot be ranked from that run. The earlier preflight exposed a fixture cleanup gap after a deadline. It was stopped, its own units were cleaned up, and the final fixture gained bounded cancellation and the pre-trial settling option. Healthy initial pressure and a hard cgroup cap by themselves do not guarantee a high slot count will meet the deadline. A conservative fixed ceiling fits the best measured operating point under known budgets, and persistent pressure can leave unfinished work safely queued.

### Browser, process and recovery evidence

- The browser experiments used a disposable profile, the source extension and native bridge, actual screenshot tokens and a loopback authenticated effect oracle. Linux ran headed Chromium on a private Xvfb display. All 48 verified Linux tasks produced exactly one cookie-authenticated effect each. One Mac adaptive task was refused by the browser's existing memory admission, so that arm completed 15 of 16. This is an adapter refusal under observed pressure, not evidence of a lost command. No physical desktop tests or real-account session migration were performed.
- Real Codex CLI 0.175.0 and Claude Code 2.1.345 processes completed all four digest-checked fixture tasks at each of one and two slots with a 512 MiB per-attempt cap. The measured batches took 4.48 s and 3.02 s, respectively. Both providers used loopback fixture responses and zero paid inference. A 256 MiB run had one Codex attempt with no exit receipt at two slots. Its state remained unknown and was never replayed. An earlier Node launcher PATH failure is retained separately. The experiment tests provider launch and output transport, with no estimate of live model quality, quota behavior or token cost.
- Linux qualification observed aggregate OOM events, per-cgroup PID refusals verified by `EAGAIN`, child CPU throttling and readable PSI. The coordinator was killed during an effectful synthetic run, restarted and reconciled the single verified effect exactly once. The deliberately OOM-terminated attempt became `outcome_unknown`. macOS tests cover successful receipts, pre-launch fencing, absent exit ambiguity and opt-in escalation.
- The default CLI demonstration submitted eight tasks with no concurrency setting, selected the fixed ceiling of two and verified all eight outputs.

## Reproducibility and artifacts

See [commands and matching limits](MANAGED-RUNTIME.md#qualification-and-benchmark-commands). Representative expanded commands are below. Each output path must be new.

```sh
node experiments/managed-benchmark.mjs --size 36 --trials 2 --mix wave --seed 92041 \
  --modes fixed-4,guarded-4,guarded-8,adaptive,adaptive-additive,warm,gnu-4 \
  --parallel /absolute/path/to/parallel --out mac-held-out.json
node experiments/managed-benchmark.mjs --linux limits.json --size 12 --trials 2 \
  --modes sequential,fixed-4,guarded-4,guarded-8,adaptive,adaptive-additive,warm --out linux-calibrated.json
xvfb-run -a node experiments/managed-benchmark.mjs --linux limits.json --browser --headed \
  --size 8 --trials 2 --out linux-headed-browser.json
node experiments/managed-benchmark.mjs --settle --linux stress-limits.json --size 24 --trials 1 \
  --mix wave --seed 2771 --timeout 20000 --modes guarded-4,guarded-8,fixed-8 --out stress.json
node experiments/managed-benchmark.mjs --settle --linux stress-limits.json --size 24 --trials 1 \
  --mix wave --seed 2771 --timeout 30000 --modes guarded-2 --out lower-cap.json
```

Configure `stress-limits.json` and its slice with the tight-budget values above, aggregate CPU 250%, per-attempt CPU 50%, aggregate PIDs 128, per-attempt PIDs 25, and zero swap.

Compressed raw observations and a SHA-256 manifest are in [the evidence directory](benchmark-results/2026-12-14-managed/). It contains pressure samples, fixture states, verified counts, browser effects, training trials, failures, the Linux qualification and the default batch. Hardware and budget are recorded per synthetic run. Raw sample counters are not model outputs or profile data.

## Reuse and code inventory

| Area | Existing pieces reused | Added or changed |
| --- | --- | --- |
| Durable scheduling | `ExecutionQueue`, SQLite, priority/aging, existing worker lock and per-run fencing | Transactional batch, managed metadata and reservation eligibility |
| Supervision and authority | `supervise`, pause generations, profile/environment binding, existing adapter grants | Managed worker loop, launch/recovery receipts, explicit operator CLI, launchd integration |
| Platform controls | Node subprocess management, native Mac telemetry, systemd/cgroup interfaces | Two platform paths behind the same launch/inspect/observe interface |
| Admission | Existing resource policy, memory headroom and pause logic | Fixed target, optional adaptive controller, pressure gate and small persisted history |
| Browser, workspace and terminal | Existing broker, control registry, resource leases, durable specialized jobs and MCP contracts | Correlated capacity through named reservations. No migration of specialized jobs into the coordinator queue |
| Providers | Configured standalone CLI executables | Two argv forms. No provider SDK, paid service or new npm dependency |
| Verification | Node tests and existing browser/benchmark fixtures | Managed persistence, resource reservations, crash/exit paths, Linux qualification and benchmark harness |

The production change adds 1,021 lines and removes 45 across the existing queue, supervisor and service entry points and the managed modules. The benchmark harness adds 847 lines and the managed tests add 279 lines. The original browser and adapter paths remain independent. The control registry can still be used by an agent's configured MCP connection, and it does not establish a managed process identity. The runtime has no provider-specific reasoning loop, generic checkpoint format, distributed queue, or background network service.

## Outstanding production requirements

Qualify the intended cloud image, controller delegation and I/O controls with real budgets, deployment supervision and controlled worker authority. The single-host implementation assumes one administrative tenant, one managed admission coordinator per budget and trusted executable profiles. Device, network and paid API budgets require enforcement where the resource is owned. Pin or separately bound shared browser capacity and qualify profile lifecycle, human handback and data retention under the intended access policy. A macOS process group is best effort and has no hard budget.

Local macOS validation passed all 240 Node tests, formatting and the disposable browser navigation suite. The Linux guest passed 233 tests with six platform-specific skips in a full run under a private umask. With the guest default group-writable umask, two existing runtime fixtures initially failed the unchanged private configuration check. The latest focused Linux run passed six managed tests with two macOS-only skips and repeated the OS qualification successfully. The tests cover crashes and ambiguity at the launch and exit boundaries. Production still needs host-loss and power-loss drills, bounded retention/backups, operating procedures for live attempts with corrupted evidence, and larger, repeated production-like mixes. The largest timed synthetic cohorts here have 36 tasks. The queue test submits 600 durable tasks atomically. The loopback provider work and synthetic sites cannot establish Amble Out source coverage, image rights, live API rate limits, live cost, model output quality, or sustained production throughput. These remain separate acceptance gates.
