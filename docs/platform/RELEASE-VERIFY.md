# Offline archive verification

Source release preparation (`npm run package:source`) and explicit ZIP scanning
(`node scripts/release-check.mjs --archive FILE.zip`) use one isolated Python 3
standard-library `zipfile` reader. Python is an operator-tool requirement for these
two commands only. Installation, SDK operation, extension packaging and module
imports do not start Python. No dependency was added to the production Node
runtime. The default executable is `/usr/bin/python3`; an operator may select an
absolute trusted executable with `AGENTLANE_ARCHIVE_PYTHON`.

The child runs with `-I -S -B`, without site customization, user Python imports or
bytecode writes. It never extracts files or invokes a shell. The Node parent
receives bounded binary frames and independently checks names, counts and sizes.
Source preparation additionally verifies exact sorted inventory order, byte counts
and SHA-256 digests before publishing its temporary ZIP. ZIP creation is unchanged.
Python's standard library checks CRCs and rejects overlapping ZIP members. This
avoids maintaining a ZIP parser in AgentLane. See the primary
[Python zipfile documentation](https://docs.python.org/3/library/zipfile.html).

The reader rejects duplicate or unsafe paths, symlinks, directories and special
members, encrypted members, unsupported compression, truncated/corrupt content and
changed source-file metadata. It opens a regular archive without following its
final symlink. Names cannot contain traversal, control characters, backslashes,
Windows drive prefixes or wildcard characters. Limits are 4,096 members, 4 KiB
per UTF-8 name, 1 MiB of names, 16 MiB per uncompressed member, and 128 MiB total
uncompressed content. Existing gzip expansion and secret checks remain in place.

A new **16 MiB compressed archive limit** bounds standard-library metadata parsing
before the member-count checks. Larger operator archives now fail closed and need
an explicit reviewed limit change. The measured source ZIP is 3,976,260 bytes.
The reader has a 15-second child CPU budget and 60-second parent wall budget.
Linux additionally limits child address space to 384 MiB. macOS system Python
rejects setting finite data/address-space limits in this environment; it retains
the input/content/metadata bounds and CPU/wall limits. An initial candidate using a
macOS data limit failed the valid-ZIP fixture and was corrected, without changing
host security settings. Errors omit ZIP contents and parser diagnostics.

## Repeated local measurement

Measured on macOS ARM on 2026-12-20 using Node 24.18.0 and system Python 3.9.6.
A private detached checkout at `1e48902d4b7bd7fb16079b7caf55987811723890`
received separate `npm ci --ignore-scripts` dependencies. Candidate verifier modules
ran outside that checkout, so both implementations packaged exactly the same clean
reviewed source. No active QA reports, personal settings or installed artifacts
were modified. All six preparation runs and six scan runs below succeeded.

| Trial | Baseline preparation ms | Candidate preparation ms | Baseline scan ms | Candidate scan ms |
| ----- | ----------------------: | -----------------------: | ---------------: | ----------------: |
| 1     |               26716.644 |                32605.705 |         7595.358 |          1282.760 |
| 2     |               26937.255 |                32354.176 |        14052.995 |          1873.041 |
| 3     |               21266.348 |                38285.372 |        10319.965 |          1356.104 |

Every scan visited 848 members and 15,149,964 expanded bytes. All six generated
ZIPs were byte-identical, SHA-256
`816da322c77c50438dec283ad5bf408878558751f23009c04ecdaf5de8353795`.
Preparation process counts changed from 11 git + 1 zip + 849 unzip to
11 git + 1 zip + 1 Python. Each standalone scan changed from 849 unzip to 1 Python.
No failed or slower timed trial was omitted.

The scan and process-count improvement is demonstrated. End-to-end preparation
was slower in these trials and no preparation speedup is claimed. Host load
averages were 20.47–26.85 during baseline and 23.40–26.48 during candidate runs;
other local work and concurrent negative-fixture execution prevent attributing the
preparation difference to the reader alone. Raw logs, counts and summaries are
retained locally under the ignored `artifacts/archive-verify-amYdcn` directory.
These are local results, not hosted CI results.

## Regression checks

Run `node --test test/release-reader.test.js test/release-secrets.test.js
test/release-packaging.test.js`. Fixtures cover exact bytes/order/digests,
traversal and control names, duplicate members, symlink/special metadata, member,
count and aggregate bounds, damaged CRCs, truncation, encryption and oversized
compressed input. Existing source provenance, dirty-source, notice reproducibility
and immutable extension ZIP checks remain exercised.

With `AGENTLANE_ARCHIVE_PYTHON=/nonexistent-agentlane-python`, reader-dependent
fixtures explicitly skip. Source scanning, module-import isolation and real
extension packaging still run; explicit archive verification fails closed.
This permits ordinary Node tests on machines without Python while release
operators must provision it to execute the complete archive gate. Release CI must
run the non-skipped gate. Extension fixture subprocesses always use a nonexistent
Python path to guard against accidental coupling.

The focused reader/secret/packaging run passed 10/10 tests with no skips; existing
release tests passed another 6/6. The absent-interpreter run passed four applicable
tests with six explicit skips. Formatting, JavaScript syntax and diff whitespace
checks passed. These checks did not start a browser.

## Git provenance isolation

Extension and source packaging read Git through `scripts/release-git.mjs`.
The helper requires the selected directory's own regular Git marker, checks its
actual top-level path, strips inherited `GIT_*` routing/configuration, disables
system and HOME/XDG Git configuration, and disables global excludes, attributes
and filesystem-monitor hooks. Queries use optional-lock suppression and do not
write operator configuration. Repository-local configuration and the trusted Git
executable remain operator inputs. Regular detached worktrees remain supported.

Git-free source extraction still uses its existing digest-bound provenance; an
ancestor repository or inherited Git directory cannot supply its revision.
Hermetic tests use synthetic repositories and private HOME/XDG configuration to
verify selected revision identity, dirty/untracked-file rejection and suppressed
monitor execution. Existing extraction, notices, ZIP reproducibility and no-Python
extension checks passed with the new helper: nine focused release tests passed.

## Extracted source CI gate

After scanning the generated archives, CI extracts the source ZIP into a fresh
private runner directory without Git metadata. `node scripts/verify-source.mjs
/path/to/extraction` verifies every inventoried file's regular-file boundary, size
and digest plus the lockfile digest before any extracted command runs. The original
archive scan remains responsible for ZIP names, member limits and extra generated
notices/SBOM. These local integrity records do not authenticate a publisher.

CI then uses an empty private HOME, an allowlisted environment and the npm cache
populated by the initial locked installation. `npm ci --ignore-scripts --offline`
installs into the extraction. Native helpers are built on macOS, then types, syntax,
platform, site, Node tests, formatting and extension packaging execute from that
extraction. The rebuilt extension is scanned offline. Action pins, permissions and
the existing browser checks are unchanged. No registry access is needed by this
additional extraction gate once the initial cache is populated.

Synthetic verification tests cover modified bytes, duplicate inventory entries,
lock mismatch, traversal and symlinks. Both focused tests passed. The workflow YAML
parsed locally and all 41 run blocks passed `bash -n`. The extracted full suite and
hosted workflow were not executed during this change; release rehearsal remains
necessary, including its runtime budget on hosted runners.

## Native-host repair advice

Installer refusal, missing-Node and moved-source launcher errors, and doctor
registration errors now point to the reviewed repair procedure in
`docs/MANUAL-SETUP.md#repair-a-moved-or-outdated-bridge`. The procedure finishes
sessions, preserves custom state and the matching launcher/manifest, reviews the
current extension ID, and backs up the selected registration before reinstalling.
Existing registrations are still refused; no overwrite or migration behavior changed.

Three targeted tests passed using private synthetic HOME/state directories and
filesystem registrations. They verify refusal without replacement, both launcher
failure messages, doctor guidance for malformed/missing/incorrect registrations,
and unchanged diagnostic inputs. These checks did not start a native host or browser.
