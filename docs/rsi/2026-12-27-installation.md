# Installing and repairing from source, 27 December 2026

These trials used macOS arm64, temporary home directories, Node 24.18.0
and disposable Chrome for Testing 159.0.8154.6. Only the public clone,
npm registry and browser downloads needed network access. Browser tasks
ran against local fixtures. No personal registrations or accounts were used.

## First run from a public clone

An anonymous shallow clone of main at `b183ded7ca64034d0d7f58948685ce0c8ec8ba65`
started with empty npm and Playwright caches. Times below are single
wall-clock samples measured around each process, including launch. They
depend on network and machine load.

| Step | Seconds | Observable result |
| --- | ---: | --- |
| Clone one branch without tags | 3.309 | Exact public revision |
| SDK setup offline with no cache | 2.020 | Blocked with a generic network diagnostic |
| `npm ci --ignore-scripts` | 4.870 | 102 dependency packages |
| Offline SDK setup without a browser | 0.556 | Blocked, no implicit download |
| `node node_modules/playwright/cli.js install chromium` | 106.946 | Browser cache occupied about 602 MiB |
| Offline SDK setup with dependencies and browser | 4.527 | Sandboxed local page verified |
| `npm run example:platform` | 4.078 | Three expected fields, one verified action, zero model calls |
| `npm run example:objective` | 4.481 | Two verified steps, three scripted calls, zero duplicate effects or calls on resume |

The [README path](../../README.md#try-the-sdk-without-a-personal-profile)
through the first example took **119.203 s** summed across clone, npm,
browser provisioning and first example. This excludes the deliberate
failure probes. The browser download dominated this run. A pre-provisioned
cache is worth testing on developer and CI machines with restricted
networks. Keep explicit download approval and sandbox checks.

The CLI also returned parseable JSON from `node scripts/platform.mjs capabilities`
and `node scripts/platform.mjs schema`. To repeat, use a disposable checkout,
set `HOME`, `TMPDIR`, `npm_config_cache` and `PLAYWRIGHT_BROWSERS_PATH` to
distinct, private, initially empty directories and follow the table in
order. For each SDK probe run the following command.

```sh
node scripts/setup.mjs setup --mode sdk --offline --json
```

## Offline source archive

Two separate checkouts of `b183ded` produced byte-identical archives with
`npm run package:source`. Each contained 1,156 files with 13,046,544 bytes
of extracted content. The ZIP SHA-256 was
`8ab7c2579a754a47e0f2a6eeb2c1a911a6494d11ec184d6206714f4e2ec24f3a`.

The trusted checkout supplied the digest, revision and acquisition program.
The archive came from the public clone. [Acquisition](../ONBOARDING.md#download-a-verified-source-zip)
took 1.120 s, and an independent `verify-source.mjs` pass took 1.109 s.
The destination had a space in its path and no Git metadata or installed
dependencies. Using the populated caches, offline setup returned ready
in 3.330 s and the platform example repeated all checks in 4.070 s.
This is a local reproducibility check. A published artifact would still
need [publisher authentication](../platform/SOURCE-INTEGRITY.md).

## A failed offline upgrade

The clone's npm audit reported one low-severity
[Hono adapter advisory](https://github.com/advisories/GHSA-fchq-xxfc-3c5m).
Hono is a transitive MCP dependency. The affected AWS adapters have no
direct use in the project sources. `be44e0e` changed only its lockfile
entry, from 4.13.19 to 4.13.28. A fresh install then reported zero npm
advisories. That count is a registry snapshot.

The upgrade gave us a real repair case. Start with the earlier packages,
use the new lockfile, and change to an empty npm cache. Run
`node scripts/setup.mjs repair --mode sdk --offline --json` in a
**disposable copy**. Keep the browser cache empty to distinguish package
repair from browser provisioning.

| Evidence after the command | Original installer | Revised installer |
| --- | --- | --- |
| Empty cache | `DEPENDENCY_NETWORK` | `DEPENDENCY_CACHE_MISS` |
| Earlier Hono package | Missing | 4.13.19 still present |
| Playwright package | Missing | Still present |
| Fixture marker under node_modules | Missing | Unchanged |

npm cleared the live tree before discovering that it could not fetch
the required package. `988c810` stages the install on the same filesystem
and checks runtime dependency versions before replacing anything. With
a populated npm cache it installed 4.13.28 and reported the missing
browser separately. `8b22493` gives the provisioning command and an
offline alternative. Running npm directly retains its original behavior.

The installer rechecks the manifests and the directory it actually moved.
A test replacing the directory between lookup and rename initially defeated
the pre-swap check. The extra identity check preserved the concurrent
installation. Fault injection also verified rollback when the second rename
fails and preservation of both directories when another installation blocks
rollback. [Recovery after interruption](../ONBOARDING.md#disposable-sdk-and-restricted-networks)
still requires operator review. A two-rename replacement has a brief gap.
Keep running tasks off a checkout being upgraded.

## Updating the public clone

An additional trial fetched public main after publication and fast-forwarded
the same disposable checkout from `b183ded` to `5c57bf6`. Its original npm
cache lacked the new Hono archive. Offline repair returned
`DEPENDENCY_CACHE_MISS`. Before retrying, we verified the **old installation
still worked** by running the platform example against the synthetic site.
It checked the three expected fields, took one verified action and made
zero model calls. This exercises code loading and a real browser request
beyond checking the files on disk.

In the same isolated home, `node scripts/setup.mjs repair --mode sdk --json`
installed Hono 4.13.28 and returned ready. A second, offline setup was
ready. npm audit reported zero advisories and the objective example
completed two verified steps with no duplicated effects. The working
tree was clean. This used an idle checkout with no active client.

## End-to-end acceptance

At `284062f` both client CLIs ran in temporary homes. Each run confirmed
one effect from each client, verified repeated removal, and left the
migrated installation intact where applicable.

| Reproduction | Seconds | Confirmed effects |
| --- | ---: | ---: |
| `node experiments/onboarding-journey.mjs` | 48.596 | 2 |
| `node experiments/onboarding-journey.mjs --migrate` | 50.166 | 2 |

All 1,118 tests passed without skips in two worktrees. The Node 24.18.0
run took 119.894 s. After a clean offline install with npm 10.9.2,
the Node 22.13.0 run took 153.773 s. Native builds, types and release
checks passed on both. Formatting, platform inventory and site checks
also passed on Node 24. The ZIP's 23 members and digest matched the previously verified
[73-case run](2026-12-27-recovery.md#integrated-preparation-and-release-checks).
The full browser run used that earlier revision. The installer probes
above used the new dependencies. The 13 focused dependency and provisioning
checks in `test/onboarding.test.js` passed on Node 22.13.0 and 24.18.0.

The [hosted run at b183ded](https://github.com/orkunkinay/AgentLane/actions/runs/52147921032)
passed the three Linux and container jobs. GitHub cancelled the macOS
job before acquiring an arm64 runner. No hosted macOS result was obtained
for that commit.
