# amd64 runtime qualification

The locked `720cead` runtime passed both smokes on 2026-12-20 at 17:08–17:10 UTC
in one full-system x86_64 TCG guest. The exact runtime was
`sha256:9e1cb4c3a2ebfb57ecfbd4642cc5d42e676ff7eea6ce391da4f42e03ba709f27`.
The retained input hash checks all matched. With a 1280 MiB guest, 32 MiB TCG cache
and one guest vCPU, the outer container had a **1792 MiB memory and memory-plus-swap
ceiling**, two CPUs and 128 PIDs. Recorded VM available memory was 2,572,916 KiB,
above the required outer limit plus 512 MiB margin. Network-none, capability drops,
no-new-privileges, read-only mounts and QEMU's seccomp sandbox remained enabled.

Chromium `159.0.8154.112` passed sandbox startup under UID/GID 1000 with all five
capability masks zero. Collection verified one synthetic result, zero duplicate
requests and unauthorized-path denial. Both smoke exit markers and the outer exit
were zero. The guest powered off normally after about 126 guest seconds; container
wall time was 128,209 ms. Docker recorded no OOM kill, and the coordinator verified
absence of the exact successfully created container after cleanup.

Parsed outer cgroup peak memory was 1,116,659,712 bytes and sampled QEMU RSS peaked
at 821,436 KiB. Sampled guest available memory ranged from 924,588 to 1,145,000 KiB;
outer swap samples were zero. These are different accounting scopes: guest browser
memory is already inside QEMU's guest RAM. Console output can interleave metric
samples. The [sanitized receipt](results/amd64-locks.json) records hashes, bounds,
commands and measurement limits. This read-only review used retained data and
issued no Docker or guest commands.

This establishes an emulated smoke result for the recorded filesystem, not native
amd64 or actual amd64 Compose qualification. Production HTTPS egress was not tested:
the collection fixture uses loopback with an injected logical-origin adapter. No
production isolation, performance, endurance or physical noninterruption claim
follows. Earlier failures below remain valid evidence.

The protected runtime image was retested on 2026-12-20 at 03:46 UTC using only
the retained offline guest resources. Image
`sha256:d78f6ff757dbc2ab3c872eb6c582b7b02bbfa9c7e67ecd08903c82e2df0b1804`
passed the sandbox smoke as UID/GID 1000 with all five capability masks zero.
The outer container then exhausted its unchanged 3 GiB memory limit during the
collection smoke: Docker reported `OOMKilled: true`, exit 137. No collection
success marker or normal guest poweroff was observed. This image therefore has
only a successful sandbox startup result from this run, not a passing collection
qualification. The stopped test container and export container were removed;
retained artifacts and earlier failures were preserved. No retry with greater
resources or weaker protections was attempted. See the sanitized
[protected image receipt](results/amd64-protected.json).

Both earlier passing runs and this failure used the same QEMU command and outer
limits; all three exported runtime archives were approximately 724 MiB. The failed
guest log contains no guest-kernel OOM report. Docker's outer OOM flag does not
identify the allocation responsible. These runs did not retain cgroup
`memory.current`, `memory.peak`, `memory.stat` or process RSS samples, so the cause
cannot be assigned to a particular Chromium or QEMU allocation. Docker recorded a
6 GiB memory-plus-swap limit, but this does not establish available or used swap.

The outer accounting includes QEMU's resident guest RAM (up to 1536 MiB), QEMU and
TCG overhead, backing-file cache and any resident snapshot/tmpfs pages. Guest
Chromium allocations and the guest page cache are inside that guest RAM; counting
their RSS again as separate outer allocations would be misleading. The ext4 disk
has a 1536 MiB logical size, and bounded outer tmpfs mounts permit another 192 MiB;
neither figure proves that all of it was resident at failure. A measured follow-up
should sample outer cgroup memory categories and QEMU RSS, and guest memory between
smokes. Within the original 3 GiB ceiling, a 1280 MiB guest and 32 MiB TCG cache
would reserve 288 MiB more headroom, but must independently pass both smokes. A
larger outer ceiling would require separate authorization and a distinct result.
No follow-up guest was launched as part of this receipt.

The smaller-guest follow-up was initially deferred because the shared Docker VM
had insufficient headroom. No native macOS QEMU executable was available, and no
software was installed. Those deferred private scripts are historical inputs,
not current launch instructions. Any later qualification needs a fresh exact image
export, explicit headroom authorization, bounded execution and a new receipt.

On 2026-12-20, the exact locally built Linux amd64 runtime passed sandbox startup
and synthetic collection inside a full-system x86_64 guest on the arm64 development
host. This supplements the retained Docker user-mode emulation failure. Native
amd64 deployment and actual amd64 Compose execution remain unverified.

The runtime image was
`sha256:fdc1b12882873d4b941e13299100330eedea2d6998cf37ed1b713e4a59c4a027`.
Its exported filesystem archive SHA-256 was
`46be14a629d484d323199d1c175ebd3577111ff6f59262ef4ef55d1bd561a1ce`.
The image's browser and AgentLane source files were used unchanged. A separate
Debian kernel/initramfs and test-only boot/identity helpers were added to a temporary
ext4 filesystem. This reconstruction does not reproduce the OCI mount layout or
all Compose security controls.

The successful guest used Debian kernel `6.1.0-59-cloud-amd64`, package version
`6.1.195-1`, initramfs-tools `0.142+deb12u3` and BusyBox
`1:1.35.0-4+deb12u1+b1`. Packages came through Debian's default APT archive
authentication with no insecure repository flags. This is archive authentication,
not a claim of guest Secure Boot. The kernel SHA-256 was
`6e571b30ca2dee3ec868c8515ddd6a66bc60d2f2ed16f7b83c4aca02950f2597`.
The generated initramfs SHA-256 was
`9de6b34515e3b4ee80d7ba665bdbd24c2d38c4aa06cb35284ee83a769a25b1aa`.
[APT's archive authentication](https://manpages.debian.org/bookworm/apt/apt-secure.8.en.html)
describes the package trust chain.

QEMU `7.2.22`, Debian package `1:7.2+dfsg-7+deb12u18+b3`, ran software TCG in
single-thread mode with a Nehalem CPU model, one guest vCPU, 1.5 GiB guest RAM and a
64 MiB translation cache. The outer arm64 container was non-root, network-none,
read-only, capability-free and no-new-privileges, limited to three GiB, two CPUs
and 128 PIDs. QEMU's own seccomp sandbox remained enabled. No host device, KVM,
privileged container, host route, network interface, port or browser debugging
endpoint was provided. [QEMU system emulation](https://www.qemu.org/docs/master/system/introduction.html)
executes a guest kernel; this differs from translating individual user processes.

The guest launcher dropped all bounding capabilities, cleared supplementary groups,
set UID/GID 1000 and enabled no-new-privileges before invoking the exact shipped
smokes. All five reported capability masks were zero. With `chromiumSandbox: true`,
`sandbox-smoke.mjs` passed Chromium `159.0.8154.112`. The independent
`collection-smoke.mjs` then passed one verified synthetic extraction, zero duplicate
requests and rejection of an unauthorized path. Its fixture uses loopback and an
injected logical-origin adapter, so production HTTPS egress was not tested here.
Both explicit exit markers were zero. The guest powered off normally after about
103 guest seconds, and Docker recorded no OOM kill.

Earlier attempts remain in ignored `artifacts/platform/amd64-guest/`. Building the
kernel helper from the minimal runtime failed because apt is absent; the helper
moved to a pinned official Debian-based image. Two QEMU starts failed because its
snapshot directory was read-only, resolved using a bounded helper tmpfs. A boot
helper basename error was fixed. A max-CPU configuration terminated with exit 137;
a later max-CPU trial had a confirmed outer cgroup OOM kill. A 512 MiB Nehalem guest
booted without an outer OOM but Chromium reported insufficient guest allocation and
both smokes failed. The final single-thread Nehalem configuration passed within the
original outer resource ceiling. No sandbox, seccomp, namespace or host protection
was disabled to obtain that result.

The reproducible test-only helper is [deploy/amd64-test](../../deploy/amd64-test/README.md).
A second independent filesystem reconstruction using that helper also passed
both smokes, exited zero without an OOM kill and removed all its temporary
containers. Its guest clock reported about 106 seconds. The compact receipts are
retained in [result.json](../../deploy/amd64-test/result.json); raw logs remain in
the ignored local artifact directory. Build-time Debian dependencies remain subject to repository
availability, so the helper is a qualification procedure rather than a
byte-for-byte reproducible production image build. Synthetic guest success does not
establish native x64 performance, production networking, multi-tenant isolation or
physical human noninterruption.
