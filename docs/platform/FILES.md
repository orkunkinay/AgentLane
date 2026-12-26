# File transfer authority and defensive checks

SEC-012 covers the existing legacy transfer primitives. They operate on supplied
bytes and one owned browser document. They do not select arbitrary local files,
copy a Chrome profile, read credential stores or write downloads to a local path.
The scoped v2 SDK and isolated collection worker do not expose these primitives.
They can extract permitted rendered page information under their own grants.
Legacy transfers do not implement scoped per-action popup approval. The client and
operator must authorize the payload and receiving site before using that broader
interface. A scoped connection cannot switch to these internal transfer operations.

## Interface and execution boundary

| Operation | Data authority and limits |
| --- | --- |
| `lane_type` with `file` | A fresh screenshot token, exact document origin, top-level file-input coordinates and a simple filename. Text is supplied explicitly, with a 10,000-character limit. Canonical base64 supplies up to 65,536 decoded bytes and requires empty `text`. |
| `lane_click` with `downloadText` | A fresh token and exact document origin identify a hit-tested visible download link. Fetch remains same-origin, rejects redirects, includes same-origin browser credentials and accepts `text/plain` with valid UTF-8. The returned body is limited to 65,536 bytes. |
| `lane_click` with `downloadBytes` | The same link/origin/token constraints, with bounded arbitrary response bytes returned as base64. MIME type does not establish content safety. |

The MCP layer maps these requests to internal `attachText`, `attachBytes`,
`downloadText` and `downloadBytes` operations. The native host admits and journals
the operation, then routes it to the host-assigned owner. The extension checks
ownership, current window/control state, access and navigation revision and consumes
the screenshot token. Its fixed packaged helper runs in the owned main document's
isolated world. The helpers accept data arguments and expose no evaluation interface.

A file attachment constructs a browser `File` and `DataTransfer` from the supplied
text or bytes. It assigns the file input and emits input/change events. The website
can immediately consume or forward those bytes. The origin check authorizes the
receiving document. It does not constrain all network destinations chosen by that
website's handlers. Document origin controls do not provide data-loss prevention.
Native file choosers are separately intercepted by browser safety controls.

Downloads use the visible link's URL rather than an arbitrary caller URL. A changed
link, filename, document or visibility state during the asynchronous read prevents
returning its contents. The fetch has a four-second abort timer, subject to browser
scheduling and the surrounding command deadline. A request can reach the server
before a later refusal. Even GET requests can have application side effects.
Refusal does not establish that no server effect occurred.

No filesystem destination is accepted. The MCP schema rejects unknown fields
including `file.path` before dispatch. Older builds could silently drop a path
and upload the accompanying text. Supply only the intended text or bytes.
The controlled test checks that a path causes no upload and a separate
literal-only request delivers the supplied text exactly.
A filename containing path separators or a leading dot is refused. Unsafe download
names fall back to `download.txt` or `download.bin`. Returned data is intentionally
available to the MCP client, which can retain or forward it under its own authority.
AgentLane does not scan downloaded content for malware or make it safe to execute.

## Visibility correction

The earlier helper trusted `elementFromPoint` alone. Chromium can hit-test a fully
transparent control. A controlled fixture confirmed that an opacity-zero file input
received supplied bytes and an opacity-zero download link returned a response.
The expanded regression against the extracted pre-fix bundle failed as expected.

The corrected helpers check connectedness, document-root membership, point/bounds,
hit target and up to 128 ancestors. Hidden, inert and accessibility-hidden ancestors,
non-visible styles, zero opacity, filters, masks and clipping reject the operation.
Disabled fieldsets also prevent attachment. Each helper contains its own checks
because the functions are serialized independently into the isolated world.
Attachments recheck immediately before assignment. Downloads recheck after response
arrival and before returning data, including exact href and filename preservation.
No browser permission or native-host authority was expanded.

These checks conservatively exclude some custom upload controls and decorated links.
They do not establish human perception of every CSS composition, low-contrast text,
animated layout or deceptive same-origin application. Once an authorized file reaches
a website, its script can consume it. Unsupported controls need an explicit supported
human handoff rather than an automated native-menu or arbitrary-path fallback.

## Reproducing controlled checks

```sh
node --test test/platform-files.test.js
node experiments/platform-files.mjs
```

The browser fixture uses sandboxed headless Chromium, a disposable profile, the real
MCP/native/extension path and a loopback server. It does not access a personal Chrome
installation or open a native file picker. The shared test helper preserves the
macOS per-profile native-host convention. On Linux it gives each disposable browser
its own HOME and XDG directories and registers the exact test extension under the
Chromium, Google Chrome and Chrome for Testing product directories inside that
private home. One canonical profile manifest backs the product registrations, so
recovery tests can disable and restore them together. No registration is written to
the operator's real home or a system Chrome directory.

Ordinary Linux tests use the generated profile launcher on an executable filesystem.
For a disposable container with noexec temporary storage, install the reviewed
`experiments/native-host-fixture-launcher.sh` into that test image with executable
permissions and set `AGENTLANE_TEST_NATIVE_LAUNCHER` to its absolute path. The helper
supplies the Node/module paths and a private configuration that confines state,
PID and log files to the disposable profile. This optional test entry point adds
no production installation dependency. Do not disable sandboxing, add privileged
capabilities or change a noexec mount to make a fixture pass.

Run `node experiments/native-host-fixture-check.mjs` to check private registration,
configuration permissions and recovery-manifest removal. The setup, browser,
benchmark and file fixtures share this registration helper. Lifecycle relaunches
reuse the same private environment.

For a packaged build, set `AGENTLANE_TEST_EXTENSION` to the extracted extension
directory. The fixture appends only test hooks to its private copy. It reports the
manifest version and hashes of the actual extension helper, lane and safety source.
It verifies declared synthetic target coordinates and observes fixture effects
independently of tool acknowledgments. It stores no raw screenshots.

The six Node regression tests cover exact in-memory arguments, lack of path reading,
one-use frames, validation/consent, target movement, read-only/nav changes, revocation
during preparation, late-response ownership loss and denial by scoped grants.
The real-browser runner additionally checks text/binary/64-KiB boundaries, canonical
base64, visible controls, hidden/inert/transparent ancestors, same-document authority, disabled fieldsets, child-document refusal,
UTF-8/MIME/redirect refusals, changed href during read, navigation, read-only changes
and withholding a pending response after authority changes. It searches broker state
and MCP stderr for random private markers. A successful authorized download is
expected to contain its private marker in the returned document.

## Recorded development evidence

On 2026-12-19 the initial extracted `trial-bundle-v2` version 0.2.0 passed the existing
transfer boundary checks. Its document-helper SHA-256 was
`4cd38776a0bb52ffb934bd314e16c72926bb89d02028dfb5d2d2748ec2adbc58`.
The new invisible-target regression failed on that same bundle, preserving the
visibility defect. Two intermediate runner attempts failed because fixture page
lookup ran ahead of navigation and a subsequent harness edit affected startup.
Those failures remain in ignored local artifacts.

The corrected checkout version 0.2.0 passed all seventeen browser check groups with
five exact uploads and seven ordinary download endpoint requests, plus the separate
controlled pending-response cases. The helper SHA-256 was
`06f40787f4b002bc5c0c7b7e61b78e65ea2df50192b4899a94f9e56fc0a45284`.
The six focused Node tests also passed. These are finite development results and
provide no physical input, hostile-site, general CSS-visibility, provider-retention
or cross-tenant isolation guarantee. Source changes require a newly built extension
package before they appear in an installed build.

The broader `npm test` run reported 372 tests with two failures in existing AppKit
workspace rendering/pause cases. All four affected AppKit cases passed in an
isolated repeat. The full failed run is retained, and this evidence does not claim
a clean integrated suite. `npm run format:check` passed.
The standard sandboxed browser regression also passed with
`AGENTLANE_MCP=1 AGENTLANE_NAVIGATION_PROBE=1 npm run test:browser`, including the
existing transfer cases and navigation probes. Its human-tab/field checks are
logical browser fixtures. Physical keyboard, mouse and Spaces were not tested.


## Linux arm64 fixture validation

On 2026-12-20, headless Chrome 159.0.8154.6 with Playwright 1.65.1 ran in fresh
Linux arm64 containers as UID 1000. Runtime networking was disabled, all Linux
capabilities were dropped, no-new-privileges and the reviewed worker seccomp policy
were applied, and each container had at most two CPUs and 2 GiB memory. Chromium
sandboxing remained explicitly enabled. Inputs, profiles and accounts were synthetic.
The test image's known package advisory confines this evidence to offline fixtures;
it is not a production image qualification.

The original file-transfer runner failed native connection before its first group.
With private product registrations and an executable image-installed test entry
point, all seventeen transfer groups passed, including five exact uploads and seven
ordinary download endpoint requests. The final helper repeat passed the same checks.
The document helper hash remained
`06f40787f4b002bc5c0c7b7e61b78e65ea2df50192b4899a94f9e56fc0a45284`.

| Fixture | Linux result |
| --- | --- |
| Browser through MCP/native messaging, including navigation probes | Passed |
| Setup disclosure, invalid journal and browser reconnect | Passed |
| Dropdown and child-frame checks | Passed |
| Native-host/client recovery and uncertain mutations | Passed |
| Worker termination, renderer failure and browser restart/crash | Passed on repeat |
| Scoped Chrome approval, revocation and target replacement | Passed with one receipt and zero unauthorized effects |
| Private registration helper and file-transfer repeat | Passed |

The lifecycle fixture first returned `spawn EAGAIN` under a 256-PID container bound.
A repeat with a bounded 512-PID allowance passed, keeping CPU, memory, networking,
capability and sandbox settings unchanged. That resource refusal remains a failed
trial. A separate direct check confirmed that the container's /tmp was noexec and a
generated temporary launcher returned permission-denied status 126. The successful
image-installed launcher did not relax that mount. These headless logical checks
measure fixture feasibility and browser authority. They do not establish physical
keyboard, pointer, focus, clipboard or desktop non-interruption, nor a hosted CI run.

A normal Linux-path trial used an ordinary disposable container overlay directory
for TMPDIR, with the same non-root identity, network denial, capabilities, sandbox,
CPU and memory bounds. It kept /tmp noexec and used no native-launcher override.
Private registration and all seventeen file-transfer groups passed. Thus an
executable image-installed launcher is an accommodation for noexec temporary
storage, and is not required by standard Linux userspace. A following setup phase
in that combined trial had a renderer target crash during window recreation; the
successful earlier isolated setup trial does not erase that failure.

The macOS setup regression passed after the shared-helper change, including stored
consent, damaged-journal preservation, recovery in the same MCP process, stale-frame
refusal and native-host restart. These fixture checks do not authorize modifying an
installed extension or promise the same behavior on arbitrary Linux distributions.
The isolated repeat of standard-path setup passed under the same 512-PID, two-CPU
and 2-GiB bounds. The target-crash trial remains recorded separately; this finite
repeat does not establish an absence of resource-sensitive renderer failures.
