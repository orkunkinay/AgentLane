# Release integration evidence

[Recorded runs](results/integration.json) include every completed scenario of
these rehearsals, including failures. Each uses a fresh checkout of the named
commit with no remote, a private home, synthetic data and the dependency lock.
The test host is a shared macOS arm64 machine. Exit status determines success.
Compare counts within the same set of cases. Elapsed times include startup,
host pressure and concurrent workloads.

| Commit | Node tests | Browser and example cases | Failures |
| --- | ---: | ---: | --- |
| `1e48902` | 445/446 | 19/20 | A synthetic syntax fixture lacked a website asset. The jobs workflow read during a document transition. |
| `7f60e0d` | 511/514 | 22/24 | Three workspace tests failed during resource admission. The second projection browser timed out. Scroll planning saw a late navigation invalidation. |
| `d2a74c5` | 567/568 | 24/24 | A fixture released its writer before staging human takeover. The next write hit a SQLite lock. |
| `fbf5e1a` | 601/601 | [26/26](results/qualification.json) | None in this round. Zero skipped Node tests. |
| `faba3a4` | 632/632 | [27/28](results/qualification-28.json) | The raw semantic projection read received `OBSERVATION_REQUIRED` while Chrome still had a pending document. |
| `e4e87b4` | 647/647 | [28/28](results/qualification-28-storage.json) | None. Zero skipped or cancelled tests. |
| `3d18fa5` | 675/675 | [29/30](results/qualification-30.json) | The setup test read an empty field before the initial policy response. |
| `a69d6d1` | 698/700 | [31/31](results/qualification-31.json) | A process cleanup test still saw a PID. The editor history fixture exceeded 15 seconds. |
| `525363b` | 754/754 | [30/31](results/qualification-31-files-disclosure.json) | The transfer fixture raced disclosure restoration. See [the fix](#file-fixture-disclosure). |
| `9cd0f7b` | 757/757 on Node 24, 756/757 on Node 22 | [31/31 extracted](results/qualification-31-release-source.json) | The snapshot CLI test parsed the Node 22 SQLite warning as part of the JSON response. |
| `f876f9c` | 758/758 on each runtime | [31/31 extracted](results/qualification-31-final.json) | None. Matched external verification receipts on Node 22 and 24. |

## Packaged browser checks

For `9cd0f7b`, Node 22.13.0 and 24.18.0 produced identical archives on
macOS arm64. The 23-member extension measured 187,071 bytes with SHA-256
`15301b94c647fb1714607435bae63f24a1ee2685dfdf0644cbc9bb2b6be2dbbc`.
The 1,031-member source ZIP had SHA-256
`3d585158912251f3acc49e74125859f9fee12550d08bbffe734e89c687179666`.
These values identify the tested snapshot. Later evidence and test updates
change the source archive.

The ZIP was scanned, then independently compared to its manifest and
selected revision outside Git. The separate verifier command returned
zero with no receipt. See [the subsequent correction](#verifier-invocation).
Offline installation, declarations,
inventory, website, release, formatting, both site and extension packaging
and all ten installation and migration checks passed. Rebuilding under
`TZ=Pacific/Honolulu` produced identical extension bytes. The extracted
source passed all 31 browser and example cases on Node 24 in 367.842
combined seconds, including the unchanged consent UI, late navigation and the
competing application receipt check. The [personal matrix](PERSONAL-MATRIX.md)
is a separate 40-case suite. Neither measures physical desktop input.

The Node 22 failure reproduced with the CLI's expected refusal followed by
the runtime's SQLite warning. The test at `3373146` permits just that diagnostic
for the child PID, retains the full error check and checks successful stderr
for unexpected text too. All nine snapshot tests passed on both runtimes.

The static site passed 12 offline previews at widths 320, 390, 768 and
1,440 pixels in Chromium 159.0.8154.6. The home page and the documentation's
handback section were also inspected at 390 and 1,440 pixels. The fixture
intercepts copy controls locally and denies off-origin requests.

## Verifier invocation

Both early ZIP checks at `9cd0f7b` and `3373146` independently matched
all files before installation. Neither initial invocation of the additional
trusted verifier produced evidence. The absolute command path passed through
the macOS `/var` alias while Node had resolved its module under `/private/var`.
The entry script skipped its command body. The same invocation with a
nonexistent directory also exited zero. Earlier descriptions of this CLI
step as successful are withdrawn.

At `acb9dfc` the [pre-installation check](SOURCE-INTEGRITY.md) recognizes
aliased invocations and CI requires a matching JSON receipt. With the fixed
external verifier, two fresh extractions independently matched their expected
commits, lock digests and 1,031 members each. The verified byte totals were
11,590,919 and 11,620,902 respectively. No code from either re-extraction
ran. The new test checks successful verification, the wrong revision and a
modified member through a symlinked directory. The separate stopped-queue
utility now also has a symlinked standalone command regression.

## Reproducible release checks

The [machine-readable results](results/release-checks.json) retain the last
six full Node runs and their log digests. The corrected snapshot at `3373146`
passed 757/757 on both runtimes. With the additional verifier regression,
`f876f9c` passed 758/758 on Node 22.13.0 from a clean checkout and 758/758 on
Node 24.18.0 from the unpacked ZIP. No tests were skipped or cancelled. The ten
installation and migration tests also passed separately in the extracted tree.

The two private builds of `f876f9c` produced identical source and extension
ZIPs. Each external verifier reported 1,033 files, 11,635,760 bytes and the
expected revision and lock digest through the previously failing path alias.
The Node 24 extraction required that receipt before offline installation.
The source ZIP had SHA-256
`d512e35384d7c27c2781f96967047d58e3dc88f746a997404beb166e5cfc9721`.
The extracted tree reproduced both the extension and 34-file website ZIPs.
The [final extracted run](results/qualification-31-final.json) passed all
31 cases in 402.948 combined seconds. It used the same case order, flags,
instrumentation, extension digest and isolated engine tree as the earlier
extracted run. The local CI receipt check rejected empty, malformed,
wrong-revision and unchecked output, then accepted the matching receipt.
All three archives passed the offline scan. CycloneDX schema validation and
comparison with the lock and notices covered all 102 packages. The unchanged
lock had zero reported npm advisories, 102 verified registry signatures and
17 verified attestations. Image checks have [separate coverage](IMAGES.md).

The delivery adds evidence and documentation. Its manifest and external
checksums identify that source ZIP. Do not use an older ZIP hash to approve
a new one.

## Earlier rehearsals

The eighth round added the [concurrent receipt test](results/receipt-race.json).
All 31 cases passed in a combined 732.565 seconds. The 983-file source archive
had SHA-256 `6ce3258a15372dfd252b42cd7dd08572a8bac28402ff1ae41a4062027657427d`.
Extraction outside Git verified each file and lock digest. Offline installation,
types, platform, site, release and formatting checks, site packaging and all
ten migration and installation tests passed. The extension archive was identical
under `TZ=Pacific/Honolulu`.

Two Node tests failed in this round. An immediate PID check after
group termination could race reaping. The runner could also stop escalation
if a parent exited before a descendant with closed streams. The
[private supervisor](QUALIFICATION.md#reports-cancellation-and-evidence)
at `164ccf3` passed 13 focused tests. At `8b2883a` the editor fixture retained
two full 512-job histories and used batch submission and a single completion
transaction for the 474 completed queue jobs. Three targeted runs passed in
4.44, 5.46 and 5.32 seconds within the original 15-second bound.

The seventh round added application receipts on both transports. Both passed.
The 30 cases took a combined 838.726 seconds. The 968-file source ZIP had
SHA-256 `c64f96c2cc31958d271042260596a574b0ba368ee57070c3993de5a27ccf1466`.
An independent extraction outside Git verified every member and the lock digest.
Offline `npm ci --ignore-scripts`, type checking, platform, website, release
and formatting checks, website packaging and all ten migration and installation
tests passed. The rebuilt extension matched the original archive byte for byte
under `TZ=Pacific/Honolulu`. This round predates the popup fix.

The sixth round exercised the bounded projection read and the cross-process storage
guards. Browser and example cases took a combined 718.522 seconds. The extension
was unchanged. The 954-file source ZIP had SHA-256
`44ac48d1e9901beacf8a04d4be8bd720c73ca09fb18bb1ea09fd57353d74cd09`.

The fifth round added scoped actions and independent receipts. Both passed.
The 28 cases took a combined 633.303 seconds. The extension was identical to
the fourth round. The 947-file source ZIP had SHA-256
`57eeca92a3b57612b07381eb402ecf7a762693ac5e254fd4d8704a38274b0730`.
Chrome reported that the refused read had no possible dispatch effect.
The runner left that case failed and continued the other independent cases.

The fourth round used the integrated runner with recurring events and late
scroll invalidation. Case durations summed to 972.264 seconds. The extension
ZIP contained 22 files and 183,863 bytes. Its SHA-256 was
`04feb8c33cd774c63fbedf41f1e658d8d2c0cb9b0a4afd0153de3fc8d4a00c31`.
The source ZIP contained 924 files and had SHA-256
`a013af616f2b20053677c608654616bb13086ae24295988996fec068b3211e52`.

The second suite added settings authority, emergency stop, article semantics
and grouped data collection. All sequences included setup, MCP navigation,
dropdowns, boundaries, recovery, lifecycle, durable browser jobs, human
handoff, 1/2/5-owner reliability, file transfer, simple and objective examples,
semantic observation, projection, scoped Chrome, policy enforcement, scrolling,
the isolated engine, Fleet and responsive website checks.

## Reproduce

For the expanded sequence, use [the qualification runner](QUALIFICATION.md).
The earlier rehearsals used the following procedure.

Use [headless validation](../VALIDATION.md#headless-checks) in a clean checkout
outside protected folders. Build native helpers, the extension ZIP and source
release before `npm test`. Verify the isolated engine and extract the matching
extension into a new directory. Supply `AGENTLANE_TEST_EXTENSION` for the serial
browser runs. Some fixtures install test probes into a disposable copy or use
a separate execution surface. The presence of the environment variable does
not establish that a given test used the packaged Chrome extension.
[The personal matrix](PERSONAL-MATRIX.md) exercises further instrumented cases.

## Follow-up

- At `3d18fa5` the popup's static button label matched the loaded state before the
  settings reply. The legacy origin assertion saw an empty field. `4c1969c` keeps
  policy and consent controls disabled until a current response is rendered
  and exposes a read-only retry on failure. Three [packaged runs](results/popup-loading.json)
  passed all setup, stale settings, initial failure and emergency stop assertions.
  The fixture waited for a ready button before reading the saved legacy origins.
  Empty lists still failed closed. The full rehearsal failure remains recorded.
- `c7c8857` tests raw role projection inside the SDK's bounded read loop. A
  normal run observed one heading read and a forced late invalidation took
  two. Both opened once. The ungranted and empty raw requests each required
  a pre-dispatch permission denial. The matching late-scroll trial recorded
  one visit and one effect per browser. These focused reruns leave the fifth
  rehearsal's failed result intact.

- `8a94640` supplied the missing asset. `45b65ed` retries only a proved
  pre-dispatch navigation refusal. The targeted browser workflow passed twice.
- `cccff19` made workspace admission deterministic in child fixtures and added
  an explicit high-pressure refusal before launch. Two runs passed 18/18.
  Production resource policy stayed in force.
- `d3ab44d` separated concurrent projection launches under the original timeout.
  Both targeted reruns passed. `b120de4` bounds and charges transitional reads
  after an acknowledged navigation. An injected late invalidation required one
  reread. The normal case needed none. Both reported one verified effect.
- A later rejection of an inconsistent extension member left a ZIP reader
  waiting for unread output to close. A synthetic unread tail reproduced the
  unresolved await. `eb9e0b3` closes the pipe on failure or cancellation.
  Three targeted rounds passed 21/21 tests, including a 4 MiB unread tail.
- `c6fd43e` keeps the peer edit and takeover in the same retried
  transaction. The targeted regression observed a busy writer, one peer
  commit and two authority transitions. A separate stalled pipe test
  sometimes sent a second request during a blocked write. `f90c058`
  uses one request and explicitly blocks the fixture's write. The port
  tests passed 12/12 plus ten targeted repeats.

These were local runs. Hosted CI, public destinations, paid inference, physical
desktop input and real credentials are outside these results.

## File fixture disclosure

At `525363b` the clean checkout passed all 754 Node tests. The [first
31-case run](results/qualification-31-files-disclosure.json) passed 30.
The transfer fixture stopped before its first file check because the
extension refused an operation without accepted disclosure. The fixture
had assigned a test variable during asynchronous settings restoration.
At `191233e` the fixture instead loads an untouched copy of the ZIP and
uses the same popup consent and permission changes as a person. The first
targeted repeat on the same extension passed, including five synthetic
uploads and seven download requests. Test code no longer overrides the
worker's consent or access state in that fixture.
