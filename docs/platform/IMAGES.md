# Worker image qualification

Build from the repository root using the checked-in Dockerfile and its
positive context allowlist. The `runtime` and `egress` targets share a digest-pinned
[Wolfi base](https://images.chainguard.dev/directory/image/wolfi-base/overview).
The pinned Node Bookworm stage is used only to prepare dependencies. Each
runtime target copies the Node binary and license. It has no npm CLI, compiler
or host profile. The gateway has no browser or Playwright. The worker contains
only the [verified headless shell](ENGINE.md) and three runtime packages,
including playwright-core. The worker runs with no external network interface.
A personal browser, a production API key and a paid service are unnecessary.

Use the [deployment commands](DEPLOYMENT.md#loopback-only-qualification) to
build and exercise the exact local tags. Keep the tested image IDs through
release review. Rebuilding a tag may change those IDs. Deployment requires
a verified pair and host-specific smoke tests.

## Check both images

Use the [Trivy 0.77.0 release](https://github.com/aquasecurity/trivy/releases/tag/v0.77.0)
after verifying its archive. The Linux CI step pins its SHA256. The macOS
arm64 archive used here had SHA256
`83a0ed9b360e31c07b9bdfed3dadea01136f83fbe3b7f6f57112b2aa033783c5`.
Use a local, trusted Docker context. Review all code before executing it.

```sh
mkdir -p artifacts
database="$(mktemp -d "$PWD/artifacts/advisories.XXXXXX")"
trivy image --disable-telemetry --skip-version-check --cache-dir "$database" --download-db-only --no-progress --timeout 10m
node scripts/qualify-images.mjs "$worker" "$gateway" "$database"
```

The script checks the database timestamps, official Node 24 releases and
Chrome stable channel. These public metadata checks send no image, profile
or job data. An unexpected version requires a new review. Each local image
ID is scanned sequentially by the same [Wolfi-aware scanner](https://trivy.dev/docs/v0.77/guide/coverage/os/wolfi/).
The report must include the complete matching APK and npm inventories.
Unfixed high and critical advisory matches fail the check. No ignore list
is inherited. A failed, missing or stale scan cannot produce `qualified.json`.

The scan writes raw reports, CycloneDX inventories and a digest summary
under a new private `artifacts/image-checks` subdirectory. The script also
executes the local Node binary without network access or capabilities, checks
the worker browser tree and confirms its absence in the gateway. Treat
vendor binary checks as a separate gate. The package scanner does not audit
the embedded Node engine, Chrome binary, all bundled libraries, every build
tool or every transitive source file. Chromium and Node versions must also
be compared with [Chrome releases](https://chromereleases.googleblog.com/)
and [Node security advisories](https://nodejs.org/en/blog/vulnerability/).

## Measured results

A [refreshed scan](results/current-images.json) on 20 December 2026
checked the identical four images again. Trivy 0.77.0 used the advisory
database updated at 13:09 UTC that day. The scanner found zero high
or critical package matches. Both architectures used [Node 24.24.0](https://nodejs.org/en/blog/release/v24.24.0)
and the [17 December Chrome stable build for Linux](https://chromereleases.googleblog.com/2026/12/stable-channel-update-for-desktop_01147941507.html).
The [locked-image AMD64 smoke](AMD64.md) ran under full-system emulation.
The [split and protected trials](SPLIT-ENDURANCE.md) were Linux arm64.
Recheck the deployed bytes and current advisories before production use.

The [storage and gateway correction](results/storage-images.json) at `720cead`
passed fresh arm64 and amd64 image scans against the same advisory snapshot.
Both platforms had zero high and critical package matches on both images.
Use this correction or a reviewed successor. [Earlier gateways lost their
interprocess lock](NETWORK-TESTS.md#concurrent-gateway-startup) after an
attempted second start from the same process. The arm64 gateway passed the
new lock check three times. The worker passed sandbox and collection checks.
Both [network and privacy cases](results/container-privacy-storage.json)
passed after the correction. The worker and gateway inputs were unchanged
between their two fixture revisions. No native amd64 browser run is implied.

### Deadline build before the lock correction

On 20 December 2026 the [deadline-aware builds](results/deadline-images.json)
from `a41c794` passed sequential local scans with Trivy 0.77.0 and the same
19 December 19:08 UTC database. High and critical counts were zero for both
roles on both architectures. ARM worker and gateway sizes were 750,185,271
and 144,193,813 bytes. The amd64 pair measured 757,099,771 and 149,175,770
bytes. The ARM worker passed non-root sandbox startup, isolated browser
collection and [two private network and retention runs](OBSERVATION-PRIVACY.md#worker-and-gateway).
The amd64 runs here covered package and version checks only. See the
[full-system emulation record](AMD64.md) for the separate earlier images.

### Earlier image comparison

The [full summary](results/image-qualification.json) uses the 19 December 2026
19:08 UTC advisory snapshot and Trivy 0.77.0. These are local Linux image
configuration IDs. No image was uploaded. Byte counts are Docker's local
image sizes. Shared layers can occur in both totals.

| Image | Bytes | OS packages | npm manifests including project | High matches | Critical matches |
| --- | ---: | ---: | ---: | ---: | ---: |
| Superseded combined Debian arm64 | 2,170,615,714 | 480 | 246 | 601 | 20 |
| Worker arm64 | 750,151,517 | 81 | 4 | 0 | 0 |
| Gateway arm64 | 144,176,644 | 25 | 2 | 0 | 0 |
| Worker amd64 | 757,066,017 | 83 | 4 | 0 | 0 |
| Gateway amd64 | 149,158,601 | 25 | 2 | 0 | 0 |

The superseded image matched 234 distinct advisory IDs across 621 package
matches. Thirty-two matches included a fixed version. Twenty-two high matches
were in npm's own bundled tar dependency. Do not deploy this older image.
The first independent 0.72.0 scan gave the same totals. A parallel attempt hit
a scanner database lock. Sequential reruns succeeded. When the default
database fetch stalled here, the published OCI layer was fetched by digest
and verified before offline use. Its SHA256 was
`a919f8defcc482df3cb4c642ddc1c9dab950ef40b6a1f5a33320142b5aeba1d6`.

The new runtime omits build-only libraries, developer headers, npm and the
unused full browser. It locks transitive APK versions, explicitly including
current split providers of libxml2, libpng and libXtst. The signed package
repository must still retain the exact requested versions. Rebuilds stop on
package-set drift. Reproducible package selection does not imply identical
container layer bytes or identical advisory coverage across distributions.

The arm64 worker passed non-root sandbox startup, synthetic loopback collection
and the [private HTTPS checks](results/private-gateway.json). The first
amd64 build stopped on an extra libpciaccess dependency. The next browser
launch required libatk-bridge. Both are now pinned for x86_64. All 28 linked
libraries resolved in the rebuilt shell. Docker's user-mode QEMU still
reported no usable Chromium sandbox and terminated the browser during startup.
The amd64 scan and version checks passed. Native amd64 runtime qualification
remains open. Do not disable the sandbox or grant more container privileges
to turn a failed smoke test into a pass.

These results describe the tested bytes and one database snapshot. Recheck
before deployment, after image changes and when vendor updates arrive.
Untrusted tenants still require independent trust boundaries, firewall policy
and secret storage. See [third-party terms](../../deploy/worker/THIRD_PARTY.md)
before any distribution.
