# Third-party material

`seccomp.json` is copied from Microsoft Playwright v1.65.1,
https://github.com/microsoft/playwright/blob/v1.65.1/utils/docker/seccomp_profile.json.
It is distributed under the Apache License 2.0 included in `LICENSE.playwright`.
The profile derives from Docker's default seccomp policy with namespace syscall
permissions used by Chromium's sandbox. Preserve this attribution and license.
