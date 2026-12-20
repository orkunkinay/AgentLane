# Compatibility

The supported personal-browser installation uses macOS, Google Chrome 134+ and
Node.js 22.13.0 or newer. Chrome 134 is a declared feature minimum, not evidence
that every intervening release passed the current test suite. Source 0.2.0 also
provides scoped protocol v2 SDK sessions and isolated worker infrastructure.
These have different authentication and isolation properties.

The table retains historical observations. Dates, browser versions and narrower
acceptance limits remain in [EVIDENCE.md](EVIDENCE.md). It does not establish the
currently installed extension, current MCP registrations or store dashboard state.

| Surface | Status | Evidence/limitation |
|---|---|---|
| macOS + Chrome for Testing 159.0.8154.6 | Tested bounded workflow | Actual extension debugger, headless and headed fixtures |
| Existing normal Chrome 157.0.8103.51 | Tested bounded workflow | Approved production extension installation; model-guided local visual workflow |
| Existing authenticated real account | One safe Google page verified | Signed-in avatar in agent screenshot, no login/cookie export; other sites unverified |
| Physical human activity | User reported no interference during a short real run | User confirmed active Chrome use without interference during corrected 120.7 s / 138-round run; individual Spaces/dialog cases not certified |
| Codex MCP | Historical full protocol path tested | Official SDK client discovery and calls recorded in evidence; current registrations must be checked locally |
| Claude Code MCP (2.1.326) | Tested bounded workflow | `claude mcp add` stdio registration, `claude mcp get` Connected, eight tools discovered, `lane_open`/`lane_screenshot`/`lane_close` against the real lane; skill copied with `--target claude` and listed by a headless Claude Code session |
| Codex native Computer Use/extension | Not replaced | Browser host unavailable in this session |
| Other stdio MCP agents | Expected, untested | Standard tool/image content; coordinate interpretation depends on model |
| Linux personal-browser attachment | Experimental setup | Installer needs an explicit native-host directory. Bounded Linux fixtures do not establish personal authenticated-profile or physical-input compatibility |
| Linux isolated Chromium worker | Controlled fixtures and deployment envelope | Separate ephemeral contexts, sandbox and origin-scoped proxy. Qualify the exact container host and network policy using [deployment guidance](platform/DEPLOYMENT.md) |
| macOS offscreen staged editor | CoreText helper tested on synthetic workspace text | Literal UTF-16 insertion, bounded PNG and hit/scroll fixtures. AppKit-named API remains compatible. Typography differs from historical TextKit. [Evidence](platform/APPKIT.md) |
| Windows | Unsupported in this build | Unix socket permissions/installer require a Windows transport |
| Other Chromium browsers | Unverified | Manifest/host paths, debugger permission and rendering behavior vary |
| Firefox/Safari | Unsupported | Would need a different target-input backend |
| Shadow DOM/canvas/page menus | Pixels/input supported | Canvas fixture rendered; arbitrary complex applications not certified |
| Standard HTML select dropdowns | Tested in-page presentation | Mouse/keyboard, dynamic controls, open shadow roots, strict CSP; original controls/events preserved; Chrome 134+ required |
| Cross-origin iframe select input | Tested bounded fixture | Recursive owned-child debugger setup; screenshot/coordinate selection; arbitrary embedded apps unverified |
| Native menus, file pickers, permission sheets, passkeys | Unsupported | Not part of page compositor surface |
| ChatGPT navigation in tested profile | Blocked | target_closed followed by Chrome rejecting access to another extension URL; not bypassed |
| Popups/new windows | Not isolated | Can activate UI; do not use as a zero-interruption claim |
| Minimized lane | Refused | No activation/restoration fallback |
| Occluded window/other Spaces | Unverified | No launch flags or virtual display required by implementation; rendering must be measured |
| Multiple 0.2.0 MCP sessions | Synthetic multi-client matrix tested | 1/2/5/10/20 independent SDK stdio clients in idle/renderer-active fixtures; actual simultaneous Codex/Claude/Cursor model sessions remain unverified |

Only one Chrome native host may own a given socket. Use separate short
`AGENTLANE_STATE_DIR` paths in both launcher and MCP environment for independent profiles.
No native messaging protocol API guarantees every supported CDP method behaves
identically across Chrome versions. Run the harness after browser upgrades.

Historical normal-profile observations were recorded under the former Still name.
The rename was verified in disposable Chrome; the loaded personal-profile extension
requires the [manual migration steps](MIGRATION.md) before it can be called updated.


## 0.2.0 source changes

Source features require matching installed components. Repository changes do not update an existing personal extension or running bridge. The local
broker requires Node.js 22.13.0 or newer; the SQLite/transport/Node suite was also exercised
using Node 22.13.0. Current browser tests use Chrome for Testing 159.0.8154.6.
The declared Chrome 134 minimum is a feature gate, not a fresh test of every version.

Opt-in logical sessions preserve the exact tab across SDK MCP/native-host restarts
while the worker retains ownership. Actual worker termination can reconcile exact
targets with a browser-session witness and human handback. Chrome/extension reload
witness loss is an explicit failure, not automatic restoration. Handoff/policy UI is tested in a disposable
profile. A headed observer test records only its bounded interval; physical active
human participation, fresh real-account validation and cross-product multi-model
sessions were not run for this source revision. CI configuration does not establish a successful hosted run. Consult the actual workflow results before making a release claim.


## SDK and deployment boundaries

The [SDK](platform/SDK.md) is optional. Personal Chrome use requires the separate
**Optional SDK access** disclosure (version 4) and a fresh scoped v2 connection with `grantBinding`.
Article grouping also requires the negotiated `scopedRecords: 1` feature. The existing
eight visual MCP tools remain available independently. A 0.1.1 historical store
archive cannot provide scoped v2. Determine the installed version from Chrome,
rather than inferring it from the repository or submission record.

Isolated workers do not import the human's authenticated profile. The Linux
[deployment envelope](platform/DEPLOYMENT.md) requires non-root Chromium sandboxing,
private tenant configuration and verified proxy-only egress on the actual host.
Local synthetic results do not establish hostile-tenant isolation, arbitrary-site
reliability or a production service-level guarantee. Windows remains unsupported.
See [migration](MIGRATION.md#source-upgrade-and-rollback) before upgrading or reverting
components, and [operations](platform/OPERATIONS.md) for worker recovery.

## Runtime and version qualification

The minimum is Node.js 22.13.0. [Minimum-runtime evidence](platform/MINIMUM-NODE.md)
records the exact macOS arm64 snapshot, vendor binary and retained startup failures.
It does not certify every newer revision, Intel macOS, another OS or a different
container host. Keep both checkout and Node runtime outside protected macOS user
folders. Isolated Linux execution and personal authenticated Chrome have separate
qualification and security boundaries.

Source installation uses `npm ci --ignore-scripts`. The complete macOS validation
builds helpers with `npm run build:native` before `npm test`, requiring Xcode Command
Line Tools. This builds local helper artifacts without installing the extension or
changing native registrations. Visual MCP and trusted SDK applications are separate
entry points. Source visual consent is version 4, optional SDK consent version 4.
Neither consent nor a successful dispatch establishes task completion.

## Optional SDK receipt consent renewal

Optional SDK disclosure version 4 requires a fresh separate decision for earlier SDK users and covers local operation fingerprints for duplicate detection. Visual disclosure stays at version 4.

Receipt-enabled Chrome grants require matching extension and broker support for
`scopedReceipts:2`. The broker retains a local operation fingerprint for duplicate
detection under its existing bounded journal retention. Raw fields are not stored
in that fingerprint record. Review the [privacy policy](https://orkunkinay.github.io/AgentLane/privacy/)
and [architecture](ARCHITECTURE.md#optional-sdk-receipt-consent-renewal) before
renewing consent. A trusted receipt check returns IDs and phase, not page content.
An unknown operation still requires application reconciliation before continuation.
