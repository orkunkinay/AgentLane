# Offscreen native staged editor

The staged editor launches a bounded helper for CoreText layout and hit testing, CoreGraphics bitmap drawing and Foundation string insertion. Its existing executable and JavaScript class names remain compatible. It does not capture a window or order an application to the foreground. The helper has a three second execution timeout, SIGKILL termination, four MiB pipe limit and empty environment. The workspace update occurs only after a valid helper result, cancellation and attention checks, and the version/ownership guarded edit. A helper failure never triggers an automatic retry. Input consumes its observation frame before computing an edit.

Historical full-suite failures reported only `The native editor failed to render staged text.` The subprocess wrapper reduced timeout, output overflow and launch failure to the same null status. Consequently those logs could not distinguish native refusal from a deadline failure. The wrapper now supplies an optional bounded category while preserving its existing default return contract. It exposes no command line, native stderr, process details or staged content through that category. The editor opts into this metadata.

| Error | Meaning |
| --- | --- |
| `EDITOR_RENDER_TIMEOUT` | The helper was terminated at its execution deadline |
| `EDITOR_RENDER_UNAVAILABLE` | The helper could not be launched with the configured permissions/path |
| `EDITOR_OUTPUT_LIMIT` | Helper output exceeded its pipe bound |
| `EDITOR_RENDER_REJECTED` | Native helper completed with a nonzero exit |
| `EDITOR_RENDER_FAILED` | Another incomplete or unexpected helper failure |
| `EDITOR_PROTOCOL_INVALID` | Invalid JSON or an invalid action-specific result |

Parse failures previously could include fragments of private native output in a JavaScript syntax error. They now return a fixed error without parse context. Before publishing an observation or using a computation result, the editor validates its exact response fields, PNG prefix/base64 and size, integer dimensions, top/offset ranges and bounded text. Unexpected helper exceptions are sanitized. Cancellation preserves its existing classification. No watchdog duration, executable, native binary or environment changed.

The writer-control fixture now observes an early renderer failure while waiting for its admission witness and preserves that original error. It cannot lose the diagnosis behind a later missing-witness assertion or an unhandled promise rejection. It never reruns the failed edit to reach the witness. Observation timings and safe result codes are emitted as test diagnostics.

## Recorded validation

On 19 December 2026 the first focused Darwin run reproduced a genuine `EDITOR_RENDER_TIMEOUT` during initial observation. Three other native control scenarios passed. This confirms that at least one recurring failure is actual helper deadline termination, not a stale-frame or policy refusal. The old logs alone do not establish which native stage consumed the time. Startup, TextKit layout, PNG encoding and OS scheduling remain indistinguishable without native instrumentation.

A second focused run passed all four native control scenarios. Its eight observation calls took 299 to 1,040 milliseconds, including IPC and test scheduling. The initial failure is retained in `artifacts/platform/appkit-diagnostic-focused.log`; the passing run and timings are in `artifacts/platform/appkit-diagnostic-focused-2.log`. At that diagnostic stage, the intermittent deadline failure was unresolved. The subsequent investigation and replacement below address the reproduced application/view initialization dependency. The historical failed run remains retained.

Eight focused helper/protocol tests passed, covering actual child timeout, overflow, launch absence and nonzero exit, default-contract compatibility, sanitized parse/exception errors, consumed frames, zero writes and zero replay. Existing cancellation and child shutdown checks also passed. Pure in-process response fixtures do not launch substitute native helpers. No native build, desktop observation, physical input, system setting change or artificial pressure was used.

Run `node --test test/appkit-editor.test.js test/workspace-helper.test.js` and, on Darwin with the existing binary, `node --test --test-name-pattern='AppKit MCP' test/workspace.test.js`. These focused checks do not substitute for the full repository regression suite or real-user acceptance.

All four direct MCP writer-control regressions also passed after the fixture change. Focused formatting and diff checks passed. The initial native timeout was retained for investigation. The following section records the measured implementation change.

## Removal of application initialization

A phase-instrumented copy of the historical helper reproduced three deadline failures in thirty matched requests using its original three second limit. The observation request finished `NSApplication` initialization and then stalled before text view initialization completed. A hit request spent approximately 2.17 seconds creating its text view, finished layout and exceeded the deadline before completing. An insertion request finished layout but stalled inside `NSTextView.insertText`. These tiny fixture documents did not require application lifecycle or text input services. Repeated per-request application/view initialization introduced avoidable work and dependencies. This identifies the reproduced mechanism, without attributing the underlying system service delay to a specific macOS component.

The replacement uses CoreText frames and lines directly. CoreGraphics draws a bounded 1000 by 760 bitmap, with only viewport lines painted. ImageIO encodes the PNG. Hit testing uses the same lines and origins as drawing. Insertion performs a bounded UTF-16 `NSString` replacement before creating fonts or layout. It does not construct an application, text view, window or text input context. Linked framework inspection confirms no direct AppKit dependency. It requests no additional permissions and captures no desktop or application content.

The protocol, three second helper deadline, process termination, input/output bounds, observation frame consumption, cancellation, workspace version and ownership checks remain unchanged. No failed operation is automatically retried. Invalid ranges and oversized text still return a bounded nonzero exit without output. The current source-checkout binary was rebuilt through `node scripts/build-native.mjs`, which updated its local build receipt. Installed copies were untouched.

In ten counterbalanced repetitions of observation, hit and insertion requests, the historical helper had three deadline failures among thirty calls. The CoreText prototype completed all thirty. Recorded durations were 288–3,063 ms for historical observation, 253–3,022 ms for hit and 290–3,076 ms for insertion, including the failed calls. Prototype observation took 65–494 ms, hit 37–187 ms and insertion 11–93 ms. All trials and phase markers remain under `artifacts/native/appkit-investigation/comparison.json`. Instrumentation existed only in the ignored historical build and emitted phase names and monotonic times, with no staged text.

The final viewport-limited implementation passed four native regressions. These verify literal UTF-16 replacement including emoji and combining characters, fixed PNG dimensions and size, selection changes, empty text, shared hit coordinates, long-line wrapping, scrolling, invalid ranges and oversized text. Thirty additional repeated calls all completed within the unchanged helper deadline, with observation at 15–311 ms, hit at 9–145 ms and insertion at 7–83 ms. The current PNG was visually inspected. The first full set of four MCP human-control scenarios passed with observation calls at 17–911 ms. Raw focused logs remain under `artifacts/native/appkit-investigation/`.

This removes the reproduced expensive initialization path and demonstrates no corresponding timeout in these finite candidate runs. It cannot guarantee a process will always run within three seconds under arbitrary host starvation. CoreText uses Menlo with explicit margins, so font appearance, wrapping and hit geometry can differ from the former system-font TextKit renderer. Always request a fresh frame after upgrading or rebuilding the helper. Complex bidirectional selection painting and exhaustive typography parity remain unverified. The new helper provides literal insertion and does not invoke interactive smart substitution services. Existing frame, privacy and human control guarantees continue to come from the JavaScript authorization and workspace transaction boundaries.

The reproducible functional qualification is `node --test test/native-editor.test.js`, followed by the focused MCP command above. The native test uses the already-built source-checkout helper and skips when it is unavailable. No desktop observation, physical input, personal profile, system setting change or artificial CPU load is involved.

A second independent MCP run also passed all four scenarios, with eight observation calls completing in 94–440 milliseconds. The final combined native/protocol/helper suite passed twelve tests, including a further thirty repeated native calls with zero timeout. These final calls measured observation at 29–206 ms, hit at 22–214 ms and insertion at 8–34 ms. Both successful and failed historical measurements remain retained. Focused syntax/formatting and diff checks passed; a broad concurrent repository suite was deliberately left to the coordinator.

## Hitting the visible line

In the original four-line Menlo fixture, ink for line two occupied y=34–45
but the nearest-baseline calculation switched to line two only at y=37.
A click past the end of line one in `AAAA\r\nBBBB` returned UTF-16 offset 6.
The editor now uses each line's ascent and descent for vertical hits and
stops at offset 4 before CRLF. Blank lines keep their own insertion point.
Soft wraps still share the next line's starting offset. The direct MCP test
in `test/workspace.test.js` checks that a fresh frame inserts text before
the line ending exactly once and a consumed frame cannot write.

For a document of 65,535 newlines and one final character the measured
height was 1,245,209 points. The old one-million-point scroll limit left
the bottom unreachable. The `top` argument now accepts 0–10,000,000,
matching the existing layout ceiling. The helper clamps it to the last
viewport. Use the returned top, documentHeight and height to page through
text. Rebuild with `npm run build:native` and restart the workspace MCP
process after updating from source. Capture a new frame before input.

For the current helper, a successful process exit alone cannot authorize
a staged edit. The protocol check compares the returned document and
caret against literal replacement at the observed UTF-16 range. Hit
results must use that viewport and a valid character boundary. Observations
must have the expected PNG header, 1,000 by 760 dimensions and end marker.
These structural checks do not decode image content. A protocol mismatch
consumes the input frame and leaves the workspace unchanged.
