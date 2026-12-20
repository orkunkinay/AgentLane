# Third-party material

`seccomp.json` is derived from Microsoft Playwright v1.65.1,
https://github.com/microsoft/playwright/blob/v1.65.1/utils/docker/seccomp_profile.json.
It is distributed under the Apache License 2.0 included in `LICENSE.playwright`.
Local modification adds a `chroot` syscall allowance for Chromium user-namespace
sandbox setup with all container capabilities dropped.

The profile derives from Docker's default seccomp policy with namespace syscall
permissions used by Chromium's sandbox. Preserve this attribution and license.

The runtime builds locally. Node.js comes from the official digest-pinned Node
image and retains `/usr/local/LICENSE`. The locked npm packages retain their
licenses in `/app/node_modules`. The gateway needs only ipaddr.js. The worker
also includes Playwright and playwright-core with their notices. Browser
provisioning retains the vendor's ABOUT and LICENSE.headless_shell files with
the rest of Chrome Headless Shell under `/app/artifacts/isolated`.

Wolfi system packages retain the base filesystem's package metadata, package
licenses and available SPDX records in `/var/lib/db/sbom`. See the [Wolfi
package definitions](https://github.com/wolfi-dev/os) and the individual
package licenses. The local source and extension archives omit these binary
distributions. Before redistributing a built container, review all component
terms, include required notices and satisfy any corresponding source
obligations for the exact artifacts supplied. The repository MIT license
applies to this project's own code.
