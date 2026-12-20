# Release verification

Stop producers and drain workers before changing the Fleet version. Preserve the
queue and evidence together with the matching code. Queues with absolute job
deadlines use the existing column and undated jobs retain their submission digests.
Older workers can miss a tighter relative timeout. Do not roll back a live queue
containing dated work to an earlier worker. See [Fleet](FLEET.md) for recovery.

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

The optional offline cost reader runs separately. Its
[Python requirements](../../integrations/cost/requirements.txt) pin all six
universal wheels with SHA256 digests. The source archive includes only the
reader, synthetic test and requirements. Its npm SBOM excludes those optional
Python packages and the separately installed browser.

Source selection uses tracked files under explicit runtime, extension, deployment,
examples, scripts, native, integration, skill and platform documentation roots, plus
named project metadata. Profiles, local settings, caches, installed dependencies,
Git internals and experiment artifacts are excluded. Every archive member is
verified against its source digest after creation. The archive includes the SBOM
and complete third-party notices. Missing installed license files fail the build.
Review the generated manifest before approving a release. Packaging refuses
uncommitted changes or untracked files within the release selection. Use a
private detached checkout for rehearsal if another working tree has edits.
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

Before installation, authenticate the ZIP digest via your trusted release channel.
Extract it into a fresh private directory. Run the [external verifier](SOURCE-INTEGRITY.md)
from a trusted checkout with the independently expected commit. Reject extra files,
a mismatch or any verifier failure before invoking code from the archive.

```sh
node /trusted/AgentLane/scripts/verify-source.mjs /private/extraction --revision EXPECTED_40_CHARACTER_COMMIT
```

Use the verifier at `acb9dfc` or later. Require exit zero and a JSON receipt
with `revisionMatched: true` and exactly the expected `sourceCommit`. Stop
if output is missing or invalid, including when the command exits zero.

After successful verification, run `npm ci --ignore-scripts`, `npm run typecheck`, `npm run check`,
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

## Archive provenance and filesystem checks

An extracted tree inside an unrelated Git checkout uses its packaged provenance.
It cannot inherit that checkout's commit. A source distribution build requires its
own repository root. Extension trials may use a dirty working tree and record the
dirty flag and input file digests in `build-info.json`; unrelated work stays intact.
Source distributions require committed allowlisted files as described above.

Both archive builders reject symlinked source files and directories. Extension
packaging verifies that each copied file still matches its initial digest. Source
notices require at least one actual regular notice file per installed dependency,
and reject symlinked notices. ZIP members must appear in sorted order, with fixed
UTC timestamps and regular file modes. Pending ZIPs live in private temporary
folders on the output filesystem so final rename also works across container
mounts. The builders verify the pending archive before replacing a previous ZIP,
and remove temporary folders on success and failure.

Synthetic tests cover clean and dirty extension trials, extraction inside another
repository, missing or changed provenance, symlinks, timezone reproducibility,
source notice repeatability, sorted members and preservation of an earlier archive
when a later source build fails. Provenance digests establish consistency with the
reviewed artifact. They do not authenticate a publisher without a trusted delivery
or signing channel.

The source ZIP's provenance describes the distributed inputs, which must be clean.
The separate manifest records `checkoutDirty` for unrelated work outside the source
allowlist. Such work does not alter archive bytes. This also prevents generated
output placed outside the ignored artifact directory from changing the next ZIP's
provenance. Source reproducibility applies to the same dependency installation and
platform, because notices for unavailable optional dependencies describe that build
platform explicitly.

## Offline credential scans and supply chain checks

`check:release` scans all distributed source roots, documentation, workflows,
examples, test fixtures and root metadata. It recognizes common provider token
formats, private key blocks, JWTs and high-entropy credential assignments. It also
checks escaped text, bounded literal base64 payloads and gzip evidence. Errors
return rule names without matched text. The scanner runs locally and needs no
service, credential or model. It cannot recognize every secret, concealment or
encoding, and does not replace review or credential rotation after an exposure.

Run `node scripts/release-check.mjs --archive /path/to/release.zip` to scan the
actual member bytes of a generated extension or source ZIP. The scan does not
extract files. It rejects ambiguous member names and duplicate entries, bounds
members to 16 MiB, total expanded content to 128 MiB, and gzip expansion to 16 MiB.
Unreadable, encrypted, oversized or malformed inputs fail the gate. CI checks both
generated ZIPs and runs the independent file-transfer fixture against the extracted
extension through `AGENTLANE_TEST_EXTENSION`.

CI retains immutable action revisions and read-only permissions, disables persisted
checkout credentials, installs locked npm dependencies without lifecycle scripts,
verifies npm registry signatures and available attestations, and invokes the local
pinned Playwright CLI. On 2026-12-19, `npm audit signatures` verified all 102 installed
packages and 17 attestations using both the current npm and the minimum-runtime npm.
Registry verification does not establish that signed package behavior is safe.
Registry audit and signature steps depend on service availability; the credential
scans are offline. The workflow YAML and shell blocks were checked locally. A
successful hosted run remains separate evidence.

The design follows [GitHub's secure use guidance](https://docs.github.com/en/actions/reference/security/secure-use).
Public token formats were compared with [Gitleaks' detector inventory](https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml).
The bundled scanner is independently implemented and does not incorporate upstream
scanner code or require a Gitleaks executable.
