# Resource sample validity

`src/platform/pressure.js` returns bounded advisory resource samples. It opens no
network endpoint, changes no cgroup controls and exposes no paths, identifiers or
raw OS errors in its result. `worker.js` owns the admission decision. Container
memory/CPU enforcement remains necessary regardless of this estimate.

Existing fields remain `free`, `total`, `cpus` and `load`. `cpuQuota` records the
actual effective CPU quota, including fractions. `cpus` retains the previous
minimum of one so existing slot consumers remain compatible. A quota of half a
CPU permits at most one minimum slot and the OS still enforces its CPU time.
The sampler never turns a quota fraction into additional physical CPU capacity.

New fields make validity explicit.

| Field | Meaning |
| --- | --- |
| `conservative` | Required accounting or topology is incomplete, or host inputs are invalid. Admission must apply its conservative policy. |
| `telemetry.source` | Host sampling or Linux cgroup v2 sampling. |
| `telemetry.status` | Complete, partial or unavailable within the accessible hierarchy. |
| `telemetry.memory`, `telemetry.cpu` | Whether the cgroup limit/accounting inputs were valid, or host inputs were measured on a host-only platform. |
| `telemetry.memoryPressure`, `telemetry.cpuPressure` | Whether the relevant local PSI channel was actually measured. |

`memoryPressure` and `cpuPressure` are absent when their PSI samples are missing
or malformed. A valid zero is returned only from a parsed zero average. Required
cgroup accounting failures keep meaningful host load fallback and mark the sample
conservative. Complete cgroup samples use local PSI and set load to zero to avoid
charging unrelated host workload to the container. A non-Linux host sample does
not require Linux PSI to be complete. Invalid host values produce zero usable
memory and an unavailable conservative sample.

The parser accepts canonical unsigned integers within JavaScript's safe integer
range, exact `max` limits, and two-field CPU quota/period records. Both finite CPU
quota and period must be positive. Extra fields, negative/exponential/nonfinite
numbers, invalid periods and oversized values are rejected. Memory above its
known limit gives measured zero headroom. Available memory is the minimum of the
host free estimate and every exposed finite ancestor limit minus its current usage.
The CPU quota is the minimum of host availability and exposed ancestor quotas.
PSI requires a complete standard row with finite 0–100 averages and an unsigned
cumulative total. Parent PSI is not treated as local pressure because sibling
workloads can contribute to it.

Linux membership comes from `/proc/self/cgroup`. Mount mapping uses cgroup2
entries in `/proc/self/mountinfo`. The most specific matching mount root is used.
A single non-root mounted hierarchy also supports namespace-relative membership,
including `/` inside a container. The sampler walks only to that exposed mount
point. It never ascends into a different host filesystem. Ancestors hidden above
a namespace or bind mount remain inaccessible and are outside the measurement.
The OS continues to enforce those hidden limits. The actual hierarchy root may
legitimately omit `cpu.max` and `memory.max`; ENOENT at that root represents an
unlimited root ceiling. Other missing controls are incomplete telemetry.

If mount discovery fails, the conventional `/sys/fs/cgroup` location is tried
with an explicitly partial status. Missing membership, unsafe paths, ambiguous
mount mapping and unreadable accounting retain conservative host fallback.
Read errors are not reclassified as measured healthy pressure. Sampling is
synchronous over a bounded number of small kernel files, with at most 64 ancestor
levels. Each control/PSI file is limited to 4 KiB, membership to 64 KiB and mount
metadata to 1 MiB. The injected read function exists for controlled tests.

Before this change, a controlled malformed `memory.max` and `cpu.max` fixture
returned 32 host CPUs, host memory, load zero and both PSI values zero. Another
fixture with a valid half-CPU limit and absent PSI returned one CPU, load zero
and PSI zero. Neither had validity metadata. These were parser characterizations,
not real-host stress trials. New tests make both conservative, retain host load,
and distinguish absent PSI from measured zero.

Run `node --test test/platform-pressure.test.js test/platform-pool.test.js`.
The fixtures cover finite/unlimited/invalid limits, fractions, ancestor ceilings,
namespace and bind-root mapping, unavailable PSI, missing topology, invalid host
values, no raw error disclosure and cgroup-bounded traversal. They establish
parser/admission input correctness without measuring browser throughput, memory
peaks, physical human responsiveness or a hard capacity guarantee.

The parser follows the Linux kernel's [cgroup v2 controller interfaces](https://docs.kernel.org/admin-guide/cgroup-v2.html),
[PSI format](https://docs.kernel.org/accounting/psi.html) and the Linux manual's
[cgroup namespace description](https://man7.org/linux/man-pages/man7/cgroup_namespaces.7.html).
At an actual unconstrained hierarchy root, a missing `cpu.max` identifies the root
CPU ceiling. CPU full PSI is undefined at system scope and may be emitted as a
compatibility zero. That channel is unavailable here, so host load remains relevant
and the sample is conservative. A valid local cgroup full-PSI zero remains measured.
