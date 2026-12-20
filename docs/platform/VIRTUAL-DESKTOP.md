# Private virtual desktop non-interruption experiment

This harness measures a synthetic human and two independent browser clients inside
one disposable Linux desktop. The default pairs two MCP clients. The optional
mixed workload pairs MCP with the scoped SDK. It uses a private Xvfb display, Openbox, sandboxed
non-root Chromium, the extension, native host and broker. It makes no observation
or input call on the macOS host. The container has networking disabled and mounts
no host display, browser profile, clipboard, X socket or home directory.

Build the image and run from the repository root.

```sh
docker --context desktop-linux build -f deploy/attention-test/Dockerfile -t agentlane-attention-20261219:fixture .
docker --context desktop-linux run --rm --name agentlane-attention-fixture-20261219 \
  --network none --user 1000:1000 --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --security-opt seccomp=deploy/worker/seccomp.json --init \
  --pids-limit 512 --memory 3g --cpus 2 --shm-size 256m \
  --tmpfs /tmp:rw,nosuid,nodev,size=512m,uid=1000,gid=1000,mode=1770 \
  --tmpfs /tmp/.X11-unix:rw,nosuid,nodev,size=1m,uid=0,gid=0,mode=1777 \
  agentlane-attention-20261219:fixture
```

The fixture Dockerfile pins a Node 24 Bookworm base and Playwright 1.65.1.
This historical test environment is separate from the production worker.
Use it only for offline synthetic qualification. Never deploy it as a worker. Xvfb, Openbox, Xlib and XTest development packages are installed
only in this experimental image. OS packages are repository-time dependent. Record
the resulting image digest when comparing runs. The harness uses a copy of the
benchmark rig with mandatory Chromium sandboxing and container guards. It leaves
the shared benchmark rig and production extension untouched. The copied extension
receives an exact synthetic origin grant and test disclosure acceptance before
measurement, following existing disposable-profile fixture setup.

The Xlib/XTest helper refuses execution without a dedicated root-owned image marker,
`/.dockerenv`, a non-root user and the exact private display environment. The Node
entry points also require Linux. A host-side guard check verifies refusal before
any desktop process launches. These checks protect against accidental invocation.
They assume the documented container is launched without forged markers or host
display mounts.

The experiment gives the synthetic human page foreground focus before measurement.
Two separate MCP connections then each submit twenty unique fixture values through
fresh screenshot tokens, `chrome.debugger` clicking and typing. Their acknowledgments
are compared with the fixture server's exact effect ledger. While they run, XTest
sends the `x` key every 100 milliseconds to the virtual desktop. The human input must
receive exactly those keys and no agent text. The helper samples input focus, active
window and pointer position with a ten-millisecond target interval and reports the
largest observed sample gap. Chrome events separately count
human-window tab activation and unexpected window focus. The helper owns a fixed
synthetic clipboard sentinel and repeatedly requests and checks its contents.

A passing trial requires zero unexpected focus, active-window, pointer and clipboard
changes, zero human-tab activations, all synthetic human keys delivered and exactly
forty distinct server effects. Failures must remain in the results alongside passing
trials. Setup focus changes occur before measurement. Cleanup occurs afterward.

This experiment measures a virtual Linux display and simulated human inputs.
It does not establish physical macOS keyboard, pointer, Spaces or clipboard isolation.
Sampling can miss transitions shorter than ten milliseconds. Chrome events provide
additional finite coverage. Xvfb differs from desktop compositors, GPU hardware,
real OS prompts and user applications. The tested pages are controlled fixtures.
No general native-control, hostile-site or real-account compatibility claim follows.
Concurrent unrelated workloads may affect latency, and this is not a latency benchmark.

Recorded trial outcomes and source hashes are stored in
[virtual-desktop.json](results/virtual-desktop.json). Raw fixture diagnostics remain
in ignored local artifacts. No raw screenshots or personal browser data are retained.

## Initial MCP measurements

Three full trials passed with two agents and twenty rounds per agent. They produced
120 exact server effects, delivered all 446 simulated human keys and completed 231
clipboard sentinel checks. Across 4,363 observer samples there were zero measured
unexpected focus, active-window, pointer or clipboard changes. Chrome recorded zero
human-tab activations and unexpected foreground-window changes. The largest sample
gap was 56 milliseconds. These finite results apply to the private virtual desktop.

Five earlier setup trials failed before workload measurement. The copied benchmark
rig initially lacked Linux product-specific native-host registrations and used a
launcher on the container's non-executable `/tmp` mount. Diagnostics were improved
while retaining those failures. A fixed launcher installed in the image resolved
execution while `/tmp` remained non-executable. One short two-round workload then
passed before the three prespecified twenty-round repetitions. Xvfb's socket
requires its own root-owned temporary directory, supplied by the private tmpfs mount
in the command above. No host capabilities, sandbox checks or browser permissions
were relaxed.

The full trials used image
`sha256:85ef1710e2120dee7e71f30e99a503fb8888f7de574f5d593ac8a63154181f35`,
Node 24.24.0, Playwright 1.65.1 and Chromium 159.0.8154.6 on Linux/arm64. The copied
rig derives from `experiments/benchmark/rig.mjs` with source SHA-256
`1b58e82827b3fba6e6296ed23ff728aa1bd057b1a9e6ce45537b2754f5fe1cef`.
Per-trial core-source hashes are included in the result file. The Mac host guard
refused execution before any display process launched. All test containers used
`--rm` and their private displays and browser profiles ended with the container.

## Mixed workloads and capture admission

In the mixed workload, the second owner approves a fixed synthetic SDK
grant before the observer starts. Its twenty rounds each fill a field,
check a prepared marker, click a button and check a recorded marker. Every
check repeats the condition after the action verifier returns. This grant
allows neither model access nor a public screenshot. Browser-side checks
can still use a frame. Both owners must produce exactly their own twenty
distinct server values. The observer and acceptance checks stay the same.

For one series, use three pairs of the command above. Remove the fixed
`--name`, replace `--memory 3g` with `--memory 1280m --memory-swap 1280m`
and pass `-e AGENTLANE_ATTENTION_SCOPED=1` before the image for the first
run of each pair only. For conservative admission add
`-e AGENTLANE_RESOURCE_MODE=conserve` to **both** runs. Otherwise leave the
resource variable unset. Record the Docker image ID before starting and
use that immutable ID for every run. Do not attach a host display or mount
a home directory. Preserve failures, including incomplete ledgers. Each run
emits one JSON report with its source hashes. The ordinary build installs
OS packages at build time, so it need not reproduce a historical image ID.

The [20 December trial ledger](results/virtual-desktop-mixed.json) covers
all 23 workloads, including four failures. One earlier build could not
read the source as the unprivileged user and stopped before measurement.
The private builds reused the initial image above without network access.
Each overlaid `git archive REV package.json package-lock.json src extension
deploy/attention-test` under `/app`. The lockfile, compiled observer source,
trusted launcher and guard matched the base revision `d6b4264`. No tracked
files from those trees were removed. A path and SHA-256 comparison as UID
1000 verified all 124 files against each Git archive. The ledger retains
the SHA-256 of each sorted checksum list. Memory, CPU and PID maxima are
sampled container values. The largest instantaneous values can be higher.
Every measured container was removed. No workload used personal data.

| Source | Requested policy | Passed | Exact effects | Keys delivered / sent | Clipboard checks | Observer samples | Longest gap |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `0232a9f` | Automatic | 6/6 | 240 | 951/951 | 489 | 9,173 | 45 ms |
| `a69d6d1` | Conserve | 6/6 | 240 | 2,722/2,722 | 1,402 | 25,679 | 68 ms |
| `a69d6d1` | Automatic | 6/6 | 240 | 2,247/2,247 | 1,156 | 21,334 | 71 ms |

These three paired series recorded zero focus, active-window, pointer,
clipboard, human-tab or foreground changes. The five other trials were
diagnostic. At `46ed826` the two-MCP trial passed and the mixed trial
stopped on an unverified SDK result before collecting its ledger. Its
effect count and human key delivery are unknown. Improved reporting at
`8690206` recorded two SDK effects and twenty MCP effects before the SDK
refused a fill for lack of capacity.

[Waiting before capture](ADMISSION.md) fixed that case. In conserve mode,
`81b1635` still stopped after twelve MCP effects and `07455d3` after eight.
The latter recorded an owner rate refusal before typing. Both SDK owners
completed their twenty effects. At `a69d6d1` the broker paces the preceding
visual frame. The three conservative SDK sessions spent 52.1 to 53.3 seconds
each in aggregate admission waits. Their paired workloads took a median
63.0 seconds, versus 33.1 seconds for two MCP clients. The SDK workload
does extra verification. Automatic mode also adapts to host pressure.
These timings do not establish relative interface speed or a general
throughput gain. No client retried a dispatched input.
