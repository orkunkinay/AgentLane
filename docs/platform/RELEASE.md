# Release verification

Run `node scripts/release-check.mjs` to verify exact direct dependency versions,
registry artifact integrity, synchronized package and extension versions, and common
credential markers in runtime source. The generated `artifacts/release/dependencies.json`
records dependency versions, licenses, integrity values and lockfile digest. This is
an inventory with its own declared format. It is not a CycloneDX or SPDX SBOM.
Credential pattern scanning cannot detect every secret. Review release contents too.

`npm run check` recursively checks JavaScript syntax in runtime, extension, scripts,
experiments and tests. `npm run package:extension` validates permission grants and
synchronized lock versions, then verifies exact ZIP members. ZIP timestamps use UTC
and fixed file dates. Set `AGENTLANE_PACKAGE_OUTPUT` to a disposable output directory
when comparing builds. Do not replace the historical submitted archive.

CI pins checkout and setup-node v4 to revisions resolved from their upstream Git
repositories on 2026-12-19. It uses read-only repository permissions, installs from
the lock without lifecycle scripts, audits dependencies and runs release, type,
platform, existing policy and disposable browser checks. Workflow configuration is
not evidence of a successful GitHub-hosted run. Publication remains a separate
operator decision after evidence review.

## Source distribution and CycloneDX

Run `AGENTLANE_RELEASE_OUTPUT=/absolute/output node scripts/release-artifacts.mjs`
after committing reviewed source, including `extension/scoped.js`. The script
requires installed dependencies matching the lock. It creates a CycloneDX 1.6
SBOM, complete installed dependency license/notice texts, a source ZIP, and a
manifest of each archived file's size and SHA256. The generated SBOM was validated
against the official CycloneDX 1.6 JSON schema during implementation. Its dependency
inventory includes development and transitive packages with npm package URLs and
SHA512 registry artifact hashes.

Source selection uses tracked files under explicit runtime, extension, deployment,
examples, scripts, native, integration, skill and platform documentation roots, plus
named project metadata. Profiles, local settings, caches, installed dependencies,
Git internals and experiment artifacts are excluded. Every archive member is
verified against its source digest after creation. The archive includes the SBOM
and complete third-party notices. Missing installed license files fail the build.
Review the generated manifest and dirty flag before approving a release. Files
remain the current working tree's bytes so a dirty build is identified explicitly.
ZIP timestamps and permissions are fixed. Chromium binaries are separate runtime
prerequisites and are not redistributed by this source artifact.

The source archive includes tracked tests, type fixtures, experiments, static pages,
assets, project documentation and formatting configuration so that the documented
checks can run after extraction. Selection still excludes ignored files and private
roots. `source-provenance.json` carries per-file digests and the source commit.
Extension packaging outside Git verifies its package metadata and every extension
member against that provenance before recording the original source commit. These
digests detect accidental changes and do not authenticate the publisher.

Optional dependencies unavailable for the build operating system or CPU remain in
the SBOM. Their notices record that their binaries and code were not redistributed.
Required or compatible installed packages must still supply license notices.

After extraction, run `npm ci --ignore-scripts`, `npm run typecheck`, `npm run check`,
`npm run check:platform`, `npm run check:site` and `npm run package:extension`.
`npm test` runs the included fixtures and needs the dependencies and operating system
features described in the validation guide. Browser checks additionally need the
Playwright Chromium download. Packaging does not install anything into personal
Chrome or native messaging settings.

## Reviewed candidate and minimum runtime

Source packaging requires all allowlisted files to match the committed revision.
Untracked files under those roots, staged additions, modifications and deletions
stop packaging. The check runs before copying and again before generating
provenance. A changed source commit also stops the build. Commit the reviewed
candidate before running `package:source`. Root `llms.txt` is included when tracked.
Ignored build artifacts remain outside the distribution.

The syntax checker includes nested JS, MJS and CJS files and overlaps at most four
Node syntax checker processes. It skips installed dependency and artifact
subdirectories. Every collected file still receives Node's own syntax check.

On 2026-12-19, official Node 22.13.0 archives were downloaded into ignored artifacts
and verified against nodejs.org's published SHA256 list. No system installation
changed. Darwin arm64 passed twelve targeted release/Fleet tests, SDK typechecking,
platform inventory validation and release checks. Linux arm64 ran the same twelve
tests in a network-disabled, read-only container with 512 MiB memory and one CPU.
These focused results do not establish the full browser matrix or hosted CI status.
The full GitHub workflow still requires its own successful hosted run.
