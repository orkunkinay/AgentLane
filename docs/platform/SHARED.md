# Shared browser benchmark

Current invocations write new private reports under the ignored
`artifacts/platform/shared-platform-<unique>/report.json`, with the absolute path printed
once on stderr. Report directories are mode 0700 and files mode 0600. Existing
linked results below are reviewed historical snapshots. Running the command does
not modify them. Publishing a reviewed report is a separate operator action.


Run `node experiments/shared-platform.mjs` from the repository root. Its private output path is described above. The fixture starts a loopback server, temporary Chrome profile, source extension and native messaging host confined to that profile. Popup automation explicitly accepts both the existing access disclosure and the separate scoped SDK disclosure. It changes no personal Chrome configuration.

The same visible Mark button and exact server receipt oracle are used for personal MCP and scoped SDK execution with one, two and five independently owned surfaces. Each owner performs one routine click. Opens are staged sequentially, then observations and mutations overlap. The model-free SDK verifies a Done status. MCP acknowledges dispatch, and the benchmark independently waits for Done and checks the server ledger. Both paths must produce one receipt per surface.

A synthetic human page repeatedly edits its own draft during each cell. The fixture measures round-trip edit latency, completion spread, tab activation events and exact screenshot target IDs. It pauses the first agent, requires its observation to fail, verifies an independent peer can observe, then explicitly hands the surface back through the trusted extension control. SDK cells additionally reject simultaneous operations on the same session and reject public screenshot access without pixel authority. SDK events are checked for the human draft text. A new ephemeral SDK connection can inspect a newly opened surface after closing its predecessor without repeating its prior mutation. This is fresh ownership and does not restore a lost scoped lease.

Screenshot-target counts establish that the capture commands in this finite run did not target the unrelated human page or setup page. They do not establish redaction, isolation of shared account state, or absence of other information channels. Aggregate event checks use a fixture sentinel and do not establish general secret scanning. Completion spread is a finite fairness observation, and cannot prove starvation freedom.

The JSON retains failures and individual completion receipts. Elapsed time includes staging, human handoff, observations and cleanup. SDK cells also include grant creation and fresh reconnection. These differences make this an integration and noninterruption qualification fixture, not a throughput ranking between interfaces. Each cell runs once. The initial development run passed all sixteen mutations before capture auditing and fresh reconnection were added. The checked result is the complete rerun with those checks.

Physical pointer, keyboard, clipboard, application focus and Space interference remain unmeasured. The headless human surrogate measures only page automation responsiveness. Use the headed acceptance protocol for physical noninterruption claims. No model inference, CPU, memory or cost claim follows from these measurements.

The checked run used Chrome 159.0.8154.6 on 19 December 2026. All sixteen mutations completed with exactly one server receipt each. No unexpected tab activation or unrelated human/setup screenshot target was recorded. Every paused owner refused observation, each available peer observed successfully, and all three SDK cells refused one overlapping operation and completed fresh reconnection without replay.

| Interface | Owners | Cell elapsed ms | Human edit median / max ms | Completion spread ms |
| --- | --- | --- | --- | --- |
| MCP | 1 | 2,337 | 57 / 167 | 0 |
| MCP | 2 | 3,336 | 50 / 140 | 53 |
| MCP | 5 | 11,733 | 45 / 367 | 574 |
| Scoped SDK | 1 | 3,598 | 97 / 340 | 0 |
| Scoped SDK | 2 | 5,299 | 136 / 535 | 226 |
| Scoped SDK | 5 | 8,020 | 109 / 373 | 200 |

Synthetic human edit latency reached 535 milliseconds. The run sets no acceptance ceiling and establishes no improvement against a prior revision. A controlled idle reference, repeated counterbalanced trials and real headed acceptance are required before claiming improved human responsiveness.

The [virtual desktop follow-up](VIRTUAL-DESKTOP.md#mixed-workloads-and-capture-admission)
pairs MCP and scoped clients on an isolated Linux desktop and measures
simulated input and clipboard activity during repeated submissions.
Its results apply only to that display and the stated synthetic inputs.
