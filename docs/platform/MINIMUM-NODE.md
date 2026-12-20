# Minimum Node runtime qualification

## Current source checks

On 20 December 2026, `f876f9c` passed all 758 tests using the same verified
Node 22.13.0 executable in a private directory outside Desktop. A fresh
checkout passed native builds, declaration checks, platform, website and
release checks. The external source verifier issued a matching receipt for
1,033 files through the macOS path alias. Source and extension ZIPs matched
the Node 24 builds byte for byte. The scoped example verified one effect
without inference. The objective example verified two effects in three
scripted calls and resumed with zero calls and zero duplicate effects.

The [last six suite results](results/release-checks.json) include the
earlier 756/757 run and [SQLite diagnostic correction](INTEGRATION.md).
Minimum compatibility does not select the version to deploy. Use an updated,
supported runtime and verify its security advisories before deployment.

## Earlier minimum-version qualification

On 2026-12-20 a private detached macOS arm64 checkout qualified Node 22.13.0 against
`d6c4b0d38a5e698ce8e7059d1659ca53940f6712`, including the objective example from
`4c9dab9`. The corrected snapshot was
`4502e1d2c0537544324da59748cbee47c0ce933f`. It differs only by the release-test
correction in `05c867f`. Product code was unchanged by that correction.

The official Darwin arm64 archive was checked against a freshly fetched
[Node 22.13.0 SHA256 list](https://nodejs.org/dist/v22.13.0/SHASUMS256.txt).
Its SHA256 was `bc1e374e7393e2f4b20e5bbc157d02e9b1fb2c634b2f992136b38fb8ca2023b7`.
The extracted executable matched the archived executable byte for byte. Its SHA256
was `5c79f8e198fd2456ea6660aaa6be218f9f44747f2306c7d0f5f97b087b2f2dfc`.
No runtime was installed system-wide and no trust attributes were changed.

The checkout had its own `npm ci --ignore-scripts`, dependency directory, npm
configuration/cache, private HOME, short TMPDIR and fixture state. The main
checkout's dependencies and live endurance result were untouched. Browser runs
were sequential, sandboxed Chrome 159.0.8154.6 with synthetic pages and profiles.
No existing account or external application was accessed. Package registry and
vendor checksum downloads were the only required external services.

### Results and retained failures

| Check | Result |
| --- | --- |
| SDK and Fleet declarations, `npm run typecheck` | Passed, including repeat with the private-location binary |
| Four Swift helpers, `npm run build:native` | Built successfully, later receipt verification passed |
| Complete test suite after correction | 428 passed, zero failed, zero skipped |
| Formatting, capability inventory and static site checks | Passed |
| Scoped platform example | Passed, verified extraction with zero model calls |
| Scoped objective example | Passed, two verified steps, three scripted calls, zero resumed calls and zero duplicate effects |
| Semantic projection | Passed, heading returned and unrequested body withheld |
| Extension and source packaging | Passed on original and corrected snapshots |
| Offline scans of corrected extension/source ZIPs | Passed |
| Corrected detached source state after qualification | Clean |

The first full suite had 427 passes and one failure. The release scanner rejected a
symlink earlier than the archive helper, using a different message than the test
expected. The correction explicitly exercises both refusal layers and checks that
the linked file and its synthetic private contents cannot enter an archive. The
initial failed run remains part of the evidence. Node's SQLite experimental warning
was retained and did not cause a failure.

Three original browser runs failed the unchanged five-second native readiness
trigger before task actions. These were the platform example, objective example
and semantic projection. The verified runtime was then located under Desktop.
All three succeeded with the byte-identical vendor runtime at a private temporary
location and the same detached source/dependencies. A separate Node 24.18.0 source
workspace extracted with `git archive` and its own `npm ci --ignore-scripts` also
passed the platform example.

## Native startup location experiment

The independent `experiments/native-startup-probe.mjs` grants only nativeMessaging
permission in a disposable extension. The host emits one fixed framed event and
receives no task or browser authority. Its diagnostic wait is capped at thirty
seconds. It does not change the product's five-second readiness trigger.

| Chrome-launched native program or preload | Fixed event result |
| --- | --- |
| `/bin/sh`, private launcher/cwd | Ready in 420 ms |
| Node 24 outside Desktop, no preload | Ready in 452 ms |
| Verified Node 22 executable under Desktop | No JS entry or event before 30.2-second diagnostic deadline |
| Byte-identical Node 22 executable in private tmp | Ready in 1.01 seconds |
| Node 24 with a private-tmp synthetic preload | Preload entered and ready in 575 ms |
| Node 24 with the same synthetic preload bytes under Desktop | No preload/JS entry before 30.0-second diagnostic deadline |

Fixture tracing showed runtimeReady settled, the launcher was invoked, and the
native process existed, but no Node preload or native ready frame appeared in the
failed run. Its socket pathname was only 61 bytes. Known-child process samples
contained state, CPU/RSS and an executable classification, with no arguments or
full paths. This trial rules out socket length and disclosure waiting as its
primary failure. An initial probe harness attempt also failed because directory
creation did not allow an existing fixture directory; that setup error was corrected
and retained separately.

These finite trials establish a location-dependent startup constraint on this
machine. They do not identify the precise OS component responsible. Apple documents
app-specific access decisions for Desktop, Documents and Downloads in its
[Files & Folders guide](https://support.apple.com/guide/mac-help/control-access-to-files-and-folders-on-mac-mchld5a35146/mac).
For stable development, prefer a private user-owned directory such as
`~/Developer/AgentLane`, with the Node runtime and launcher targets outside protected
folders. The qualification itself used private temporary directories. It did not
move an installed bridge, grant Full Disk Access, alter folder permissions, change
Chrome flags or relax native/browser security controls.

## Reproducing and interpreting the evidence

Use the reviewed snapshot, a vendor-verified Node 22.13.0 installation outside
protected directories, an independent dependency installation and a short private
fixture directory. Build native helpers before the complete test run. Run the two
examples and `experiments/semantic-projection.mjs` sequentially. Finally build and
scan both release archives using the same runtime.

Set `AGENTLANE_FIXTURE_TRACE_DIR` only for optional readiness diagnosis. Its bounded
reports retain whitelisted handshake stages/timestamps, path byte lengths and
known-child process metadata. The native byte-preservation/privacy regression
covers the trace itself. Tracing is disabled in normal benchmarks.
`AGENTLANE_PROBE_CASE`, `AGENTLANE_PROBE_OTHER_NODE` and
`AGENTLANE_PROBE_PRELOAD` select fixed-message startup comparisons. Keep those inputs
synthetic and operator-controlled.

Ignored qualification logs retain the initial run, corrected run, archive manifests,
vendor verification and fixed-message trials. This evidence qualifies the declared
minimum against the stated snapshot. Later changes require integrated validation.
It does not certify hosted CI, other operating systems, physical non-interruption,
real provider quality/cost or production release readiness.

The installer and doctor now offer advisory checks for the selected Node runtime,
checkout, native launcher and recorded source target. They compare exact home-folder
components and, where available, resolve symlink metadata and missing-target parents.
Warnings identify affected component roles without disclosing their actual paths.
They neither block installation nor change permissions, trust attributes or startup
deadlines. An unresolved alias is not a declaration that a path is safe. Ten focused
synthetic installer, doctor and classifier tests passed on Node 22.13.0; no personal
installation was inspected or changed to validate these advisories.
