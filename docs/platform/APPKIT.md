# Optional offscreen AppKit renderer diagnostics

The staged editor launches the existing application-local helper for TextKit layout, hit testing and insertion computation. It does not capture a window or order an application to the foreground. The helper has a three second execution timeout, SIGKILL termination, four MiB pipe limit and empty environment. The workspace update occurs only after a valid helper result, cancellation and attention checks, and the version/ownership guarded edit. A helper failure never triggers an automatic retry. Input consumes its observation frame before computing an edit.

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

A second focused run passed all four native control scenarios. Its eight observation calls took 299 to 1,040 milliseconds, including IPC and test scheduling. The initial failure is retained in `artifacts/platform/appkit-diagnostic-focused.log`; the passing run and timings are in `artifacts/platform/appkit-diagnostic-focused-2.log`. This passing run does not resolve the intermittent native deadline failure. The optional editor remains unreliable under some observed host conditions and must fail closed. No deterministic performance fix is claimed.

Eight focused helper/protocol tests passed, covering actual child timeout, overflow, launch absence and nonzero exit, default-contract compatibility, sanitized parse/exception errors, consumed frames, zero writes and zero replay. Existing cancellation and child shutdown checks also passed. Pure in-process response fixtures do not launch substitute native helpers. No native build, desktop observation, physical input, system setting change or artificial pressure was used.

Run `node --test test/appkit-editor.test.js test/workspace-helper.test.js` and, on Darwin with the existing binary, `node --test --test-name-pattern='AppKit MCP' test/workspace.test.js`. These focused checks do not substitute for the full repository regression suite or real-user acceptance.

All four direct MCP writer-control regressions also passed after the fixture change. Focused formatting and diff checks passed. The known native timeout remains an explicit unresolved reliability limitation.
