# Managed tasks

AgentLane's managed runtime executes trusted commands submitted to a private durable queue. It runs independently of an MCP client. Existing interactive browser, terminal, workspace and human handoff tools keep their own grants and controls.

The default policy uses fixed concurrency with pressure-aware launch admission. The default ceiling is two active attempts, and the worker admits from that budget automatically. On Linux, managed attempts also require an enforced systemd slice. On macOS, launch admission is advisory. Adaptive admission and historical warm-start are opt-in experiments.

## Run a batch on macOS

Use supported Node.js and an existing checkout with `npm ci`. The example creates a new private fixture queue and submits eight independent commands. It omits concurrency settings.

```sh
demo_dir=$(mktemp -d -t agentlane-managed)
node --input-type=module - "$demo_dir" <<'JS'
import { randomUUID, createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const directory = process.argv[2];
const write = (name, value) =>
  writeFileSync(join(directory, name), JSON.stringify(value), { mode: 0o600 });

write('profiles.json', {
  profiles: { node: { command: process.execPath, cwd: directory } },
});
write('tasks.json', Array.from({ length: 8 }, (_, i) => {
  const text = 'Task ' + (i + 1);
  return {
    id: randomUUID(),
    profile: 'node',
    input: ['-e', 'process.stdout.write(process.argv[1])', text],
    stdoutSha256: createHash('sha256').update(text).digest('hex'),
  };
}));
JS
node scripts/managed.mjs init "$demo_dir/queue" "$demo_dir/profiles.json"
node scripts/managed.mjs submit "$demo_dir/queue" "$demo_dir/tasks.json"
node scripts/managed.mjs run "$demo_dir/queue"
```

Keep the worker running. In a separate shell, use the printed queue directory in these commands.

```sh
node scripts/managed.mjs summary /absolute/path/to/queue
node scripts/managed.mjs list /absolute/path/to/queue
node scripts/managed.mjs status /absolute/path/to/queue JOB_UUID
```

Call `list` with its last `cursor` to fetch the next page. A queue retains at most 10,000 task IDs. Each batch submission is transactional, within the 32 MiB input-file and 16 KiB per-item limits. Reuse the same manifest, including IDs and priorities, when retrying submission. Changing content under a reused ID fails the batch. Archive reviewed queues according to your local retention policy and start a new queue when full. Deduplication is scoped to that queue's lifetime. Keep a single managed queue per host budget.

The worker reports capacity, sampled resource pressure, counts, and uncertainty. The macOS pressure gate reuses AgentLane's existing free/reclaimable-memory and power/load policy. Low available memory or a constrained host can leave work queued. Fix the capacity issue or use the Linux bounded backend for a hard budget. Stopping the worker leaves active attempts running for reconciliation. To use a user-session LaunchAgent, generate its plist with `node scripts/queue-service.mjs /absolute/path/to/queue` and follow the existing [LaunchAgent setup](BACKGROUND-RUNTIME.md#running-a-queue-worker-at-login-on-macos).

## Execution profiles

An operator profile defines an absolute executable, absolute working directory, and optional trusted flags, inherited environment names, resource reservation and cancellation grace. Submit argv as an array to an `argv` profile. Submit a prompt string to a `codex` or `claude` profile. The wrapper constructs `codex exec <profile flags> -- <prompt>` or `claude <profile flags> --print -- <prompt>` via argv. Commands, local data, network/API settings and working-directory contents inherit the authority of the configured OS account and provider. Scope profiles to trusted submitters and controlled paths. [Codex noninteractive mode](https://developers.openai.com/codex/noninteractive), [Claude CLI reference](https://code.claude.com/docs/en/cli-reference)

```json
{
  "profiles": {
    "codex": {
      "mode": "codex",
      "command": "/absolute/path/to/codex",
      "cwd": "/absolute/trusted/workspace",
      "args": ["--ephemeral"],
      "resources": ["provider-account"]
    },
    "claude": {
      "mode": "claude",
      "command": "/absolute/path/to/claude",
      "cwd": "/absolute/trusted/workspace",
      "args": ["--no-session-persistence"],
      "resources": ["provider-account"]
    }
  },
  "resources": { "provider-account": 2 },
  "admission": { "mode": "fixed", "max": 4 }
}
```

The configuration is copied into the private queue and bound by digest to its submission and worker contract. For a different configuration, create a new queue. Account/seat/desktop capacity uses optional named process reservations such as `provider-account`. They are independent of the global ceiling and stay charged while a task waits. They do not implement API request or token rate limits. Enforce strict quotas at the provider, gateway or capable adapter. Give browser clients the existing MCP configuration and exact grants. Inherit `AGENTLANE_STATE_DIR` explicitly when a profile must connect to a nondefault bridge. On Linux the transient service uses the user manager's environment, so arrange scoped variables or a trusted executable wrapper where necessary.

A zero exit reports process-level completion. With `stdoutSha256`, the full stdout byte stream must also match or the task becomes `needs_review`. This is useful for deterministic work. Real agent quality and external effects need their own verification. The result retains a digest, sizes, exit evidence and up to 4 KiB of each stream. Verified Linux cgroups also provide peak memory and CPU accounting at acknowledged exit where the counters are readable. Keep data and outputs private. Prompts passed as argv can be visible to local process inspection. Avoid putting credentials directly into prompts, stored argv, or collected output.

## Pause, cancel and recovery

- `pause-admission` and `resume-admission` act on the entire queue. `pause` and `resume` with a job ID act on queued jobs. `priority JOB_UUID -5..5` adjusts queued or suspended jobs. AgentLane's existing emergency attention pause also fences new managed launches across the configured state directory.
- `cancel JOB_UUID` stops pending work or requests a cooperative stop of a live process. A profile can explicitly opt into escalation via `cancelGraceMs`. On Linux the coordinator verifies the invocation before asking the service manager to stop it, even if the launcher is stalled. The service manager cleans the attempt cgroup. On macOS the launcher can signal its own detached process group. Detached or delegated work outside the managed group requires separate supervision.
- The supervisor records a claim and attempt UUID before launch. The launcher and restart recovery compete for an atomic durable dispatch receipt. A recovered job can return to the queue only if recovery fences the absent launch receipt first. A launched attempt survives coordinator shutdown and keeps its reservation until verified cleanup. A valid exit receipt can settle it after a restart. A missing or explicitly interrupted exit becomes `outcome_unknown` once the group is gone.
- A possibly live attempt remains charged and blocks new admissions if evidence cannot be read or validated. Inspect the exact attempt directory, expected service, cgroup and boot/invocation identity. Resolve lost external effects with the owning system. Never resubmit uncertain work automatically. `running` in queue status means an outstanding claim, including startup and reconciliation.
- Items waiting for human input or an API remain counted while the process lives. A browser handoff continues to use the existing adapter. The managed runtime does not attempt to infer or resume provider reasoning from the process state.

## Deploy and qualify on Linux

Use a private umask, a local filesystem, systemd 255 or later, cgroups v2, PSI, and a dedicated trusted workload account with a working user manager. Ensure the account's resource controllers are delegated. Keep an ongoing login session or arrange an operator-approved persistent user-manager setup. Keep the coordinator, unrelated services and administrative tooling outside the workload slice. Check effective settings at startup and qualify them on the exact kernel and image. [systemd transient units](https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html), [systemd resource controls](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html), [cgroups v2](https://docs.kernel.org/admin-guide/cgroup-v2.html), [PSI](https://docs.kernel.org/accounting/psi.html)

For a disposable VM with 4 vCPUs and 5 GiB RAM, the following is the profile used for local qualification. Choose production values from measured ceilings and reserve host and application headroom.

```ini
# ~/.config/systemd/user/agentlanequal.slice
[Slice]
MemoryHigh=720M
MemoryMax=1200M
MemorySwapMax=0
CPUQuota=250%
TasksMax=128
```

```sh
systemctl --user daemon-reload
systemctl --user start agentlanequal.slice
systemctl --user show agentlanequal.slice --property=ControlGroup
```

Add a `linux` object alongside `profiles` in the queue configuration. This object can also be saved separately as `limits.json` for the experiments.

```json
{
  "slice": "agentlanequal.slice",
  "memoryHigh": 754974720,
  "memoryMax": 1258291200,
  "attemptMemoryMax": 268435456,
  "tasksMax": 128,
  "attemptTasksMax": 25,
  "cpuPercent": 250,
  "attemptCpuPercent": 50
}
```

`run` starts a named transient service per attempt under the slice. The executable starts only after the launcher checks its exact cgroup, boot and invocation evidence, configured CPU/memory/PID ceilings and zero swap at both levels. The parent enforces an aggregate ceiling. Limit events can kill individual workloads, and an aggregate limit can affect siblings. CPU, memory and I/O PSI are admission signals. Device-specific I/O limits, filesystem capacity, egress and accelerator isolation require additional host configuration. This is an operating-system resource boundary for assigned processes. A task with permission to use an external daemon, the service manager, or another application's process can perform work outside that boundary. Use least privilege, a controlled user manager and the appropriate sandbox for lower-trust code.

Supervise the coordinator under its own site-managed service with its queue path and a pinned Node executable. Use the service manager's restart policy for the coordinator, with backoff. Attempt services have automatic restart disabled. Monitor status freshness, state directory capacity, `outcome_unknown`, configured limit events and pending work. An enforcing worker refuses to launch without working cgroups and observations.

For browser profiles, put Chrome in a separate bounded application service or account for its host capacity explicitly. Keep one writer per persistent profile and use the corresponding Linux channel's native messaging manifest with the exact extension origin. Provide a dedicated graphical login or private display for headed use and a trusted access path for human handback. Chrome authentication and target ownership must each qualify. Closing or restarting Chrome can lose target continuity even when the profile's login survives. Existing browser focus, consent, document-origin, permissions and handback rules still apply. [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), [continuity](SESSION-CONTINUITY.md)

### Qualification and benchmark commands

Run the Linux qualification only in a disposable guest using the small example limits. It deliberately triggers a bounded cgroup OOM and process-count refusals. It restarts a coordinator during an active attempt and verifies its side-effect ledger.

```sh
npm test
npm run format:check
AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser
node experiments/managed-linux-qualify.mjs limits.json linux-qualification.json
node experiments/managed-benchmark.mjs --out mac.json --parallel /absolute/path/to/parallel
node experiments/managed-benchmark.mjs --linux limits.json --out linux.json
node experiments/managed-benchmark.mjs --browser --out browser.json
```

Add `--headed` in a dedicated graphical test session and `--linux limits.json` for managed Linux tests. Run the disclosed fixture/CLI version combination in a disposable Linux guest for the provider test.

```sh
AGENTLANE_DISPOSABLE_GUEST=1 node experiments/managed-providers.mjs \
  limits.json /absolute/path/to/codex /absolute/path/to/claude provider-fixture.json
```

The provider programs use loopback fixture responses. Configure this guest without production credentials, and pin the executable versions. Benchmark switches and evidence are in the [implementation results](MANAGED-RUNTIME-RESULTS.md). The original [architecture report](RESOURCE-AWARE-RUNTIME.md) explains the larger design tradeoffs and future qualification gates.
