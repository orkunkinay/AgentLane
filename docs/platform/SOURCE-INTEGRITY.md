# Source integrity before installation

Run a trusted verifier from outside a newly extracted bundle before invoking npm
or any bundled script. Use the verifier from `acb9dfc` or later.

```sh
node /trusted/AgentLane/scripts/verify-source.mjs /private/extraction --revision EXPECTED_40_CHARACTER_COMMIT
```

Require both a successful exit and a JSON receipt with `revisionMatched: true`
and the independently expected `sourceCommit`. Reject empty output. Older CLI
versions could skip verification when a checkout path contained a symlink.
The corrected command uses [Node's main module flag](https://nodejs.org/api/esm.html#importmetamain)
or resolves the command path on older supported Node versions.

CI supplies `GITHUB_SHA` as the expected revision and checks the receipt before
offline dependency installation. Omitting `--revision` checks internal consistency
only. Use a trusted delivery channel and independently supplied archive digest or
signature to authenticate a publisher. A matching commit string inside a mutable
proof is not publisher authentication. Executing a verifier from an untrusted
bundle cannot establish trust in that bundle.

Proof format 2 retains the original `files` inventory and adds `generated` entries
for `sbom.cdx.json` and `THIRD-PARTY-NOTICES.txt`. Every entry has an exact path,
byte count and SHA-256 digest. Generation validates this schema before producing
its archive; archive verification also checks all members, including the proof.
Older proofs must be rebuilt to pass this stricter pre-installation gate.

The verifier derives the only permitted directories from the inventory. It rejects
additional files, `.npmrc`, scripts, empty directories, symlinks, hardlinks and
special files. It does not descend into unexpected directories. Generated notices
and SBOM bytes are mandatory and hash-bound. The proof itself is the sole metadata
file without an internal self-hash; external archive integrity binds its bytes.

Names are portable ASCII, with exact spelling and case. Traversal, malformed
components, reserved device names, file/directory collisions and case aliases in
files or parent directories fail. Schema fields are strictly typed and unknown
fields fail. Limits are 4,096 files including proof, 4,096 directories, 16 path
components, 1,024 characters per path, 255 per component, 1 MiB of inventory names,
16 MiB per content file, 2 MiB for proof and 128 MiB total content including proof.

Directory enumeration and descriptor reads are bounded. Content reads reject
nonregular or multiply linked files, avoid following the final symlink, and check
file identity/size/timestamps before and after reading. A second tree pass and
proof reread detect observed changes. Keep the extraction immutable throughout
verification and installation: this is not an OS sandbox against a hostile process
with the same account, nor protection against later filesystem mutation.

The synthetic tests cover generation/extraction round trips, generated-content
changes, extra configuration/scripts/directories, links, FIFO rejection, missing
files, malformed metadata, bounds, traversal, aliases and expected-revision mismatch.
Run `node --test test/release-source.test.js test/release-packaging.test.js`.
The full repository release build and hosted workflow remain separate rehearsals.
