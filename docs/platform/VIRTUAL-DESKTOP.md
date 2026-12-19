# Private virtual desktop non-interruption experiment

This harness measures a synthetic human and two real AgentLane MCP clients inside
one disposable Linux desktop. It uses a private Xvfb display, Openbox, sandboxed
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

The Dockerfile pins the same official Node 24 base digest and Playwright version
as the worker image. Xvfb, Openbox, Xlib and XTest development packages are installed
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

## Recorded outcomes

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
