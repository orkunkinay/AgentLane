# Full-system amd64 qualification helper

Run from the repository root on the authorized arm64 Docker Desktop host with an
already built exact local amd64 worker image. The second argument must be a new
absolute directory under ignored artifacts.

```sh
sh deploy/amd64-test/run.sh \
  "$(cat artifacts/platform/candidate-amd64-3-runtime.txt)" \
  "$PWD/artifacts/platform/amd64-guest/new-trial"
```

Public Debian packages are fetched only while building helpers. Execution uses
software TCG with no NIC, no host devices, no ports and no exposed debugging API.
The non-root outer helper has a read-only root, all capabilities dropped,
no-new-privileges, a three-GiB limit, two-CPU ceiling and a fifteen-minute timeout.
The guest uses 1.5 GiB and one emulated Nehalem vCPU. QEMU's own seccomp sandbox is
enabled. All browser tests run as UID/GID 1000 with empty capability sets and
no-new-privileges. Chromium's sandbox remains enabled.

The runtime filesystem is exported without running it. An initramfs boots an
archive-authenticated Debian kernel against a temporary ext4 snapshot of that
filesystem. Only the guest init, static identity/capability launcher and a packaged
BusyBox for guest setup are added. Test source and browser binaries remain those
of the selected image. Inode ownership may differ in the ext4 reconstruction;
this does not reproduce an OCI runtime's complete mount/security configuration.

Both explicit smoke receipts and zero test exit markers are required. QEMU's own
exit code alone is insufficient. Logs and inspect receipts survive failures.
Temporary containers are removed by the script. Helper images and artifact files
remain for inspection. No global Docker configuration or credential helper is used.

This is a full-system emulation smoke. Native amd64 and the actual Compose worker
still need their own qualification. See ../../docs/platform/AMD64.md for findings.
