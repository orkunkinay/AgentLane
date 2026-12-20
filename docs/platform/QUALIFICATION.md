# Integrated browser release qualification

```sh
node experiments/qualification.mjs --list
node experiments/qualification.mjs --run
```

The runner executes the 24 ordered cases used by the local release round at
`d2a74c5`, followed by `recurring-events`, `platform-scroll --late-invalidation`,
[`action-scope`](ACTION-SCOPE.md), the [review-only comparison](REVIEW-RECEIPTS.md),
both [application receipt checks](REVIEW-RECEIPTS.md#application-verification) and
the [shared receipt race](REVIEW-RECEIPTS.md#shared-chrome-reservations).
`--list` is safe without installed browsers
and emits the fixed machine-readable plan. No selection, injected flags, automatic
retry or foreground/physical-input mode is supported. The personal matrix and
`npm run test:personal` retain their existing selection and behavior.

Run from an unchanged clean Git checkout or an unpacked source release whose
`source-provenance.json` digests still match every staged inventory member. A release
unpacked inside another Git repository uses its own provenance. The receipt is a
local integrity record, not a signed publisher attestation. Preflight requires:

- A matching clean extension ZIP and build receipt in `artifacts/chrome-store/`,
  produced by `npm run package:extension` from that exact source revision.
- The existing locked npm dependencies installed with `npm ci --ignore-scripts`.
  Playwright, Playwright Core and MCP SDK versions must match `package-lock.json`.
- The installed Playwright Chromium test browser in the normal cache or the explicit
  `PLAYWRIGHT_BROWSERS_PATH`. Cache selection is the only inherited browser setting.
- The isolated engine previously provisioned using `scripts/prepare-isolated.mjs`.
  Qualification checks its complete locked tree, copies it into the private stage,
  then checks the copy again. It never downloads or installs an engine.
- Python 3 for the bounded archive reader used by `extractExtension`.

Installed dependencies and browser caches are trusted operator inputs; version
checks do not authenticate every installed npm file. Keep them immutable while
qualification runs. The runner starts no browser until source, ZIP, dependencies
and isolated-engine preflight finish. A preflight failure stops before case execution.
A dirty checkout, missing engine or mismatched package requires operator correction;
qualification never changes an installation to repair it.

## Cases and extension coverage

The fixed original order is setup, settings authority, emergency stop, MCP browser,
dropdown, browser boundaries, recovery, lifecycle, browser jobs, human friction,
reliability, files, platform example, objective example, semantic document, semantic
articles, semantic projection, platform records, scoped Chrome, platform safety,
scroll, isolated execution, fleet, and static site. The seven additional cases cover
recurring events, late scroll invalidation, narrowing a proposal set, independent
verification and concurrent dispatch. The browser case always enables MCP and its navigation
probe. Reliability always uses client counts `1,2,5`.

`extractExtension` validates the exact sorted ZIP allowlist, build hash, source
revision and each member against the reviewed source. Setup uses this supplied
bundle directly. The transfer fixture also uses the intact extension and the setup popup. Most extension fixtures copy that validated bundle and append
fixture instrumentation in disposable profiles; those tests verify instrumented
copies, rather than byte-identical installed-store execution. Semantic document
and article cases execute the packaged semantic module through a test CDP context.
Isolated, fleet, recurring events, review receipts and application receipts use
the locked isolated engine without a Chrome extension. Both Chrome receipt tests use an
instrumented copy of the supplied extension. Action scope, platform records and both scroll cases cover extension and
isolated transports. The site case uses no extension. `--list` records these modes.

All cases are headless synthetic fixtures. Their human surrogates and native-host
registrations exist only in temporary profiles and fresh owner-only HOME directories.
No personal profile, registration, setup settings or installed extension is reused.
Inherited `AGENTLANE_*`, `NODE_OPTIONS`, secrets and arbitrary environment values are
discarded. Browser sandbox settings remain controlled by the reviewed fixtures.
These results do not establish physical focus, mouse, keyboard or Space isolation.

## Reports, cancellation and evidence

Verified source is copied into a private short-path `/tmp/al-q-*` stage. Relative
legacy output, screenshots and nested fixture reports stay there and are deleted
at the end. Existing tracked evidence and ignored release reports are never fixture
output targets. No Git metadata is copied or synthesized. Reliability and recurring
event fixture Git fields are therefore null; the outer report carries the verified
source revision and whether it came from Git or the source-release inventory.

`createReportOutput` allocates a fresh owner-only
`artifacts/platform/qualification-*` directory. `report.json` is written atomically
with metadata and case outcomes. Stdout contains only case names, status and timing;
the report helper emits its new report path on stderr. Each failed case retains at
most 64 KiB of combined diagnostics in a mode-0600 log. Successful output and raw
screenshots are not copied to the persistent report. Diagnostics may contain
synthetic fixture data and should remain private.

Cases run serially with a fixed 15-minute case budget. Ordinary assertion failures
are recorded and remaining cases continue. Timeout, cancellation or startup error
stops the round. On interruption the runner sends a stop request to a
[private supervisor](../../experiments/scenario-supervisor.mjs). This process
leads the fixture's separate group. It sends SIGTERM, stays alive through a
three-second grace period even if the fixture exits and sends SIGKILL to its
own group. Unexpected loss of the parent connection also starts this cleanup.
The runner never searches for host processes or signals a saved PID.
SIGINT and SIGTERM produce a cancelled report after cleanup. Interrupted actions
are never replayed. Browser processes which create separate groups also depend
on Playwright's termination handler.

An overall pass requires all 31 cases to pass. Partial runs remain failed
or cancelled. Preflight failures retain an error receipt and emit a bounded generic diagnostic
without printing source contents or host configuration.

Focused runner tests use synthetic files and processes, without launching browsers:

```sh
node --test test/qualification.test.js test/personal-matrix.test.js
```

The first 28-case run [failed one read](results/qualification-28.json). The
clean `e4e87b4` checkout [passed all 28](results/qualification-28-storage.json).
The expanded [30-case round](results/qualification-30.json) recorded an
initial settings race. [Three focused reruns](results/popup-loading.json)
passed after the popup waited for current policy.
The [initial 31-case round](results/qualification-31.json) passed all browser
and example cases, including the race for a shared application receipt.
The [later transfer failure](results/qualification-31-files-disclosure.json)
led to a popup-driven consent fixture. Both the [first extracted run](results/qualification-31-release-source.json)
and the [verified source repeat](results/qualification-31-final.json) passed 31/31.
See [integration results](INTEGRATION.md) for the accompanying
Node tests, exact archive hashes and earlier failures. Hosted CI is separate.
