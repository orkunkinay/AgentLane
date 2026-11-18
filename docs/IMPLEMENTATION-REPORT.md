# AgentLane 0.2.0 reliability implementation — 2026-11-18

**Status: implemented browser-side hardening with bounded evidence; not a universal
isolation or production-readiness claim.** This pass starts at published `3e679f3`.
All new commits are local; no personal extension, native host, MCP settings or installed
skill copies were changed. No push or store submission was performed in this pass.
The published store 0.1.1 archive is unchanged.

## Original gaps and architecture decision

The previous pass supplied native-host broker election, per-owner FIFOs, capability
ownership/fencing, a transactional metadata journal, exact MCP/native-host recovery,
explicit human handback and observation-only policy. It left browser UI interception,
worker/Chrome continuity, indirect document navigation and actual browser faults
largely unverified. The initial 80-test suite and browser/navigation, recovery and
1/2/5/10/20-client matrix were reproduced before changing behavior.

Retain the Chrome-launched broker and extension authority. The key change is to put
some restrictions into **Chrome-held per-tab rules**, independent of the worker's
JavaScript lifetime. Those same retained rules form part of a worker-continuity
witness. No second profile, persistent supervisor, proxy, OS focus repair or new npm
dependency was needed. Authentication remains in the existing Chrome profile.

## Research, failed candidates and adopted mechanisms

The [research log](RESEARCH.md) links current official CSP, HTML, Chrome declarative
rules, Fetch, storage, MV3 and worker-testing sources. Chromium navigation source
was inspected for browser-side sandbox flag calculation.

1. **Fetch-only sandbox header injection failed.** Both continueResponse and
   fulfillRequest prototypes still allowed three JS dialogs, one popup and one
   download in Chrome 159. Permissions Policy did apply. Server-delivered sandbox
   headers suppressed those surfaces. Header presence alone was not evidence.
2. **Tab-scoped declarative response headers passed the same probe.** Original CSP
   is preserved; an additional sandbox permits scripts/forms/same-origin state but
   denies common modals, print, beforeunload, popups, downloads and pointer lock.
   Permissions Policy denies a finite list of device/credential/UI features.
3. **Document navigation gets browser-held origin rules plus Fetch checks.** Redirects,
   frames and form/link/script navigation cannot use a different tool as a bypass.
   Fetch rejects attachments/unsupported MIME responses and cancels HTTP auth.
   Service workers are bypassed in owned targets. This changes site compatibility.
4. **Browser-session witnesses improve worker survival.** Trusted storage.session,
   exact live DevTools target ID, original window, environment/settings and retained
   policy are checked together. Reconciled sessions always start in HUMAN_CONTROL.
5. **Actual global loss, not a worker-object event, proves termination.** Preliminary
   Target.closeTarget/ServiceWorker.stopWorker probes did not produce a new Playwright
   worker object. The disposable profile's WebUI Stop plus loss of an old global
   marker supplied the lifecycle oracle. Debugger attachments can survive that loss;
   reattachment first probes this extension's existing attachment, never evicts another.

Rejected alternatives: page-world shims are bypassable; profile-global permission or
download overrides affect human tabs; profile copying loses the authentication
requirement; proxies introduce TLS/authentication risk; raw disk IDs/page markers
cannot prove ownership; focus-stealing followed by restoration still interrupts.

## Source changes and contracts

| Area | Implemented source | Contract |
| --- | --- | --- |
| Browser safety | `extension/browser-safety.js`, `extension/manifest.json` | Tab-scoped browser-session rules, exact document origins, CSP/Permissions Policy, Fetch auth/attachment guards; serialized rule allocation/removal |
| Ownership continuity | `extension/continuity.js`, `extension/lane.js` | Browser-session witness snapshots; strict shape/duplicate validation; exact live target/window/rule/settings checks; fresh generation/token; human handback |
| Handoff | `extension/worker.js`, `extension/setup.html` | File chooser/auth/unexpected JS dialog fences work and requests human control; bounded interception; takeover never grants new browser capabilities |
| Acceptance | `experiments/observe-acceptance.swift`, `acceptance-observer.mjs`, `reliability.mjs` | Finite count-only observer; stationary headed and separately labelled physical/unattested modes |
| Adversarial browser | `experiments/browser-boundaries.mjs` | Real extension/native/MCP path, blocked destination server oracle, modal/popup/download and device-feature checks |
| Actual lifecycle faults | `experiments/lifecycle.mjs` | Worker Stop/global loss, explicit UI handback, stale tokens, renderer crash, graceful restoration and own-browser SIGKILL/relaunch |
| Packaging/CI | `scripts/package-extension.mjs`, `.github/workflows/test.yml` | Explicit 18-file allowlist and new permission checks; boundary/lifecycle jobs added |

The eight public tool names and schemas remain. After a possibly dispatched action,
errors preserve OPERATION_OUTCOME_UNKNOWN with a reasonCode rather than suggesting
rollback or safe replay. Modal suppression changes site semantics: confirm is false,
prompt null, popup OAuth/download/print/beforeunload flows are unavailable. Success
of an input dispatch never proves a website transaction completed.

New source requests declarativeNetRequest and broad HTTP(S) host permissions. These
are a material installation/security change and need store review. Rules themselves
are limited to explicitly owned tabs. Existing source users must reload/update their
manual extension and review the new grants to test this code; store installation
alone does not provide these features. No automatic personal migration was run.

## Evidence and support matrices

See the [modal/navigation enforcement matrix](BROWSER-BOUNDARIES.md),
[recovery-by-event matrix](SESSION-CONTINUITY.md),
[physical acceptance protocol](PHYSICAL-ACCEPTANCE.md) and
[measurements with raw synthetic reports](BENCHMARK-RESULTS.md).

Fully implemented and tested in disposable fixtures:

- Exact approved document origins prevent redirect, cross-origin frame and form
  destination requests; the unapproved server observed zero requests in the probe.
- Browser-held sandbox suppresses alert/confirm/prompt/print, popup and blob download.
  Fullscreen, geolocation, microphone and pointer lock attempts were refused.
- File chooser interception fences the owner into human control; explicit handback is
  needed. HTTP-auth credentials are never supplied or exported.
- Actual worker global loss reconciles the same live target, requires human handback,
  refuses the old screenshot token and does not navigate the recovery URL.
- Actual renderer crash produces explicit failure without ownership redirection.
- Graceful same-profile Chrome restart retains the synthetic HTTP cookie but clears
  the ownership witness. Restored tabs are not adopted; the logical session reports
  SESSION_RECOVERY_FAILED. Actual own-browser SIGKILL/relaunch also fails closed.
- Existing five server-mutation acknowledgement-loss cases still commit once without
  automatic replay. This is finite no-replay evidence, not exactly-once websites.

Implemented with partial evidence:

- Permissions Policy lists more features than the probe invokes. Notifications,
  browser security interstitials, color/date/closed-shadow pickers and OS sheets are
  not universally intercepted. HTTPS permission behavior across Chrome versions,
  child-frame worker recovery, navigation/takeover at every fault boundary and long
  memory-leak trials need additional work.
- Actual extension reload/update and OS restart are not in the current fault harness;
  documented storage-session semantics imply safe failure, but are not measured here.
- Chrome-restart automatic resource restoration and human reassignment UI are not
  implemented. Level 4 safe failure is the strongest verified alternative; a new tab
  is never described as recovered. Orphans need manual review.

Physical acceptance:

- The headed modal probe measured zero changes. An earlier exploratory multi-client
  run had seven zero-change intervals and one with 52 pointer changes.
  A later repeat had six zero-change intervals and two contaminated intervals: 49
  pointer changes, one foreground-app change and two foreground-window changes in
  aggregate. Space notifications remained zero. That repeat is NEEDS_REVIEW; aggregate
  counts cannot attribute the activity and are not a clean isolation result.
- The observer samples at 10 ms and cannot prove absence of all sub-sample transitions.
  It records counts only, no keys/titles/coordinates or raw desktop identifiers.
- **New physical-human participation remains pending.** The manual mode/protocol
  permits deliberate tab/application/Space changes and requires operator causal
  review; counts alone never label those human actions as agent interference.
  Multi-display physical testing and real model-client product combinations remain
  unverified. Historical normal-profile reports do not certify this source.

## Validation and failures retained

The suite now has 83 tests (80 original plus document/witness security regressions).
Local Node and real browser results, minimum-runtime checks, package hash and matrix
measurements are recorded in BENCHMARK-RESULTS.md/EVIDENCE.md. Source syntax, formatting,
site links and actual desktop/mobile layouts are checked. No whole-project static
typechecker or fresh hosted CI success is claimed; CI is configured, not substituted
for a hosted result. Native and browser test artifacts remain ignored except reviewed
synthetic summaries copied into docs.

Failures retained: Fetch-only sandbox did not work; awaiting a new worker object did
not prove termination; first screenshot in a lifecycle probe hit transient compositor
capture failure (read-only retry is bounded); select regression originally failed
because its localhost child origin was unapproved. The select fixture now approves
both deliberate test origins, while the forbidden-origin probe still blocks requests.
A malformed unit fixture missing the required failure bit was corrected after strict
witness validation rejected it. None of these failures was counted as a passing run.

## Limits, next work and release readiness

1. Complete physical-human acceptance across apps/Spaces/displays and actual client
   products. Until then, no broad physical non-interference certification.
2. Add browser/OS supported handling or conservative refusal for remaining native UI
   and notification/security surfaces. Browser ownership validation and dispatch
   remain separate calls; Chrome supplies no atomic application-level transaction.
3. Design human-authorized cross-boot reassignment without adopting disk IDs; test
   extension reload/update, worker child sessions, tab move/replacement and all
   mid-commit/policy/handback fault timings with repeated trials.
4. Evaluate network/DLP and MIME/service-worker compatibility separately. Document
   allowlists do not control fetch/XHR/beacons/images/WebSockets or shared account
   changes. Screenshots can contain authentication-sensitive visible data.
5. Review new Chrome permission grants, independent security review, multiple Chrome
   versions, hosted CI, randomized benchmarks and longer resource-leak tests before
   a public 0.2.0 release. No speed advantage over other tools is established.

This pass delivers working hardening and actual failure experiments. It does not
mark every mission acceptance criterion complete. Installation/usage is in README,
COORDINATION and the linked matrices. For development use npm ci, install Playwright
Chromium, then run the documented disposable suites. No cookies are copied.

## Git delivery

Repository-local identity for this pass is Murat-Barkin-Kinay <kinaybarkin@gmail.com>.
Small implementation/test/documentation commits follow `3e679f3`; review with
`git log --reverse --oneline 3e679f3..HEAD`. No attribution trailers or agent names
were added. No new changes were pushed or published in this pass.

### Commits in this pass

```text
390425e feat: enforce browser-side modal and document navigation boundaries
6953809 feat: reconcile browser-witnessed ownership after worker termination
4c123a3 test: add finite headed observer and separate physical acceptance mode
e3fe539 fix: fence modal handoff and bound browser policy continuations
37f5190 fix: validate continuity records and persist release before detaching
35bd3df test: classify contaminated headed observations and run lifecycle checks in CI
3038ac4 docs: publish guarded browser contracts and verified recovery limits
```

The final evidence commit follows this list; the Git range above includes it.

## Comparative benchmark implementation — subsequent 18 November 2026 work

The benchmark is now runnable through `npm run benchmark:all`, with smoke, performance,
concurrency, recovery, security and report subsets. This section supplements the
previous runtime implementation report; it does not alter its guarantees or results.

### Implemented and executed

- `benchmarks/competitors.lock.json` and locked npm/Python graphs pin five external
  projects. Real MCP adapters run Playwright MCP 0.0.85 and DevTools MCP 1.13.0; real
  native adapters run Browser Use 1.0.6 and Stagehand 4.4.0. AgentLane uses its actual
  MCP/native-host/extension path, including an optional persistent-session configuration.
- `benchmarks/run.mjs` prepares private environments, randomizes fresh independent
  trials, retains append-only outcomes, bounds deadlines, resumes only unstarted jobs,
  and generates reports even after failures. No arbitrary personal-browser endpoint
  is accepted. Child HOME, working directories and provider-key-free environments are
  isolated. Only owned process descendants are terminated during injected failures.
- `benchmarks/fixtures/site.mjs`, PNG identity checks and server-side mutation records
  independently verify authentication, target/phase, and unique effects. Normal product
  calls perform tasks; oracle CDP never silently repairs a competitor's task or recovery.
- `benchmarks/runner/` implements stratified statistics, resource samples, machine-readable
  data and standalone HTML. One median per fresh trial avoids request pseudoreplication;
  ten-success minimum for bootstrap intervals, 100-sample minimum for P99, failure Wilson
  intervals and explicit unavailable states prevent invented precision.
- Common scenarios cover performance, screenshots, authenticated concurrent updates,
  e2e edits, optional exact-target client reconnection, disconnect/commit barriers,
  claimed document policy, finite headed observation and actual renderer/browser/tab
  failures. Existing AgentLane lifecycle suites are reused and reported separately.
- The [evidence index](benchmark-results/2026-11-18-comparative/README.md) contains the
  actual 150-pass independent campaign, six-label mutation runs, 20-task probes, failed
  development pilots and fault outcomes. AgentLane is slower for the measured screenshots.
  No weighted overall winner is claimed.

### Validation, discoveries and remaining work

Baseline: 83 tests passed. Updated runner/fixture/statistics/protocol regression coverage:
94 tests passed; formatting and site checks are part of delivery. Fifteen final real-adapter
smoke jobs passed after private working-directory isolation. New pinned-action CI performs
unit/report/AgentLane smoke checks, with optional external npm adapters; GitHub-hosted CI
has not been run or verified in this session.

Experimentally corrected adapter defects included Stagehand registration requirements,
Browser Use REPL-output truncation, exact URL matching at double-digit client counts,
private browser-cache discovery and cleanup races. Headed screenshots exposed native
DPR/color differences: image identity and fidelity are now separate. Failed runs remain
exported rather than being relabelled competitor failures. One actual Stagehand renderer
read exceeded its infrastructure deadline; a separate checkpoint test preserves the
pending read as OUTCOME_UNKNOWN. No uncertain mutation is retried by the harness.

Agent-Lanes is source-reviewed but NOT_TESTED: no safe disposable equivalent of its
required desktop-wide installer is implemented. Stagehand counts independent Page tasks
inside one supported SDK connection, not independent SDK clients. Its in-process memory
cannot be inferred from separate-process RSS. Personal-profile extension/autoConnect
modes, physical human activity, exhaustive modal/navigation/exfiltration policies,
all fault timings and competitor recovery paths, 40 clients, and long-duration resource
leaks remain unverified or unimplemented. The full default ten-trial matrix was not run.
This is useful reproducible evidence, not completion of every proposed acceptance test.

### Research, delivery and files

[Primary-source research and configuration choices](../benchmarks/RESEARCH.md) explain
source versus packaged revision provenance, official routes, installation blockers and
rejected unfair wrappers. See [benchmark architecture](ARCHITECTURE.md) and the
[contributor guide](../benchmarks/README.md) for extending coverage. All new code is
under `benchmarks/`, with regression tests in `test/comparative-benchmark.test.js`,
CI in `.github/workflows/benchmark.yml`, and root package/check/rig integration.
README, static website, architecture diagram and this evidence index expose reproduction.
Historical measurements remain intact. No installed personal browser state was changed.

The comparative commits start at `5e1c474` after `9a22698`; inspect
`git log --reverse --oneline 9a22698..HEAD`. Identity is repository-local
`orkunkinay <orkunkinay@sabanciuniv.edu>`. No attribution trailers, pushes or publication
were performed. Benchmark infrastructure is reviewable; universal isolation, complete
cross-product security and release readiness are not established by these experiments.

### Comparative implementation commits

```text
5e1c474 bench: pin comparative implementations and isolated dependency graphs
5c3c6d3 bench: add independent trial planning, authenticated oracles and honest reports
f3feb61 bench: run real MCP and native SDK adapters in disposable trial processes
834deed bench: audit runtime pins, measure scoped resources and add smoke CI
52e26fd bench: fence interrupted resumes and expose observation fidelity and client models
7501d2d bench: verify exact target routing against prefix collisions
e95a99c bench: parse titled page lists without weakening target identity
c2759d8 bench: exercise owned browser faults and six synthetic mutation kinds
c392435 bench: distinguish device fidelity and retain evidence through cleanup timeouts
b43b515 bench: preserve prerequisite failures and separate declared from tested capabilities
0cde70d bench: retain pending fault observations and redact machine paths
5f454f0 bench: isolate child working directories and disclose in-process resource costs
1550ae8 bench: separate protocol charts and expose uncertainty and unavailable trials
```

Documentation and reviewed-evidence commits follow this implementation list; the Git
range above includes those delivery commits as well.

A subsequent five-task campaign at `1550ae8` passed 50/50 independent trials, ten per
runnable implementation. Its report, raw data and source hashes remain separate
from the earlier 150-trial campaign. A completed-run resume check retained exactly
one terminal row and executed no additional browser job. Final reports were visually
checked at 390px and 1440px; no horizontal page overflow was observed.
