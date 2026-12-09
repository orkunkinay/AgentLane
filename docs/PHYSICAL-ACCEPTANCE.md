# Physical acceptance: deliberate human activity is a separate test

Automated headed fixtures are not physical human participation. The new finite
observer records aggregate change counts only: foreground application/window,
pointer movement, pasteboard revision changes and active-Space notifications at 10 ms sampling. It needs no
Accessibility grant, records no titles, coordinates, clipboard contents, keys or screenshots, exits
within 120 seconds per scenario and is stopped when the scenario ends. It is test
instrumentation, never installed or run as a background health service.

## Automated stationary-desktop acceptance

```sh
swiftc experiments/observe-acceptance.swift -o artifacts/observe-acceptance
AGENTLANE_HEADED=1 AGENTLANE_COUNTS=1,2,5,10 \
AGENTLANE_ACCEPTANCE_OBSERVER=artifacts/observe-acceptance npm run test:reliability
```

Do not touch the desktop during a stationary phase. Launch/setup happen before
observation begins. Each workload measures real stdio/socket/extension operations,
human selected-tab preservation, unique server commits and owned-tab cleanup. The
observer sees application/window/pointer/Space changes during the workload. A change
makes the stationary observation contaminated or failed; it is not automatically
attributed to the agent. Short changes between samples can be missed. Keyboard
input destination is verified only by synthetic field/sentinel checks, not an OS key logger.

The reliability harness records workflow success independently from desktop acceptance.
Without observer data it reports `NOT_MEASURED`. Missing or malformed telemetry yields
`OBSERVER_FAILED`. Each initialized run writes a unique JSON report under
`artifacts/reliability/`. Set `AGENTLANE_RELIABILITY_REPORT` to choose a new file explicitly.
If a scenario fails, the report retains the tool's classification and the
observed effect counts at failure and after client close. It lists later
scenarios as unattempted. An effect can still arrive after client close.

## Physical-human acceptance

```sh
AGENTLANE_HEADED=1 AGENTLANE_PHYSICAL_ACCEPTANCE=1 AGENTLANE_COUNTS=1,2,5,10 \
AGENTLANE_ACCEPTANCE_OBSERVER=artifacts/observe-acceptance npm run test:reliability
```

This mode removes renderer-surrogate typing and fixed active-tab assertions. It does
not record your typed text; it checks only that agent sentinel strings did not reach
the human fixture. Deliberate human tab changes are therefore not falsely classified
as failures. Reports remain **unattested** until a person records the protocol below.
Repeat the command for longer runs; do not use personal accounts or private text.
Visible test Chrome uses a disposable profile, while production still shares the
user's existing authenticated profile. Use only synthetic text in the test windows.

For each client count, record start/end, test version, OS, displays, browser version,
which scenarios were attempted and whether any unexpected change occurred:

1. Type synthetic sentences in the non-agent test Chrome input while agents edit
   their own fields. Scroll and open native selects in a human-owned fixture.
2. Type synthetic text in a scratch document in another app. Confirm every key
   reaches that document; the observer never records the text.
3. Change human tabs/windows, use ordinary keyboard shortcuts, open menus and drag
   a human window. Agent tab edits may be refused during Chrome's drag lock; refusal
   is a supported safe outcome, not permission to focus the lane.
4. Switch macOS Spaces/fullscreen apps while navigation/screenshots continue. A
   compositor failure is a supported refusal, not successful live rendering. Check
   for unsolicited Space switches separately from your deliberate changes.
5. If available, move a human window to another display. Record display count and
   whether the agent window was covered/on another Space. Missing multiple displays
   means that scenario is untested, not passed.
6. Take control in the popup, then deliberately visit the exact agent tab. Input
   must pause. Return to your usual window, explicitly hand back, require a new
   screenshot, and confirm no old command overwrote your changes.
7. Move an agent tab into the human window. Ownership must be revoked and the tab
   preserved. No auto-reclaim is permitted, even after moving it back.

Do not record credentials, real screens or private input. Write a small attestation
with `operatorConfirmed: true` only after actual participation, the attempted steps,
failures and timestamps. Keep names unnecessary. Aggregate observer counts cannot
determine causality during deliberate human movement. Correlate your action notes,
agent timing and synthetic invariants; label ambiguous changes NEEDS_REVIEW. An
unexpected activation followed by focus restoration is still a failure.

Current source has automated headed results; new physical-human acceptance remains
pending. Historical human reports are not re-used as validation of this implementation.

The December 2 runs and the operator's interruption report are recorded with their
separate observation intervals in [the runtime validation report](RUNTIME-VALIDATION.md).

## Reproduce the cross-application scenarios

Run each experiment from the checkout using the fixture prerequisites in the
[operator guide](BACKGROUND-RUNTIME.md). Use a disposable workspace throughout.
The hardware, workload sizes, observed counts and failed trials for this Mac
are in the [engineering report](RUNTIME-VALIDATION.md).

| Scenario | Fixture or procedure | Evidence still requiring a person or another environment |
|---|---|---|
| 1. Type in VS Code during Chrome activity | `experiments/editor-responsiveness.mjs` with the headed observer | Type a known synthetic passage in a scratch buffer and compare after a completed background workload. |
| 2. Browse in another Chrome target | `experiments/reliability.mjs` and the physical protocol above | Record intentional window or Space changes independently of agent timestamps. |
| 3. Edit in separate worktrees | `test/git-stage.test.js` with a dirty working tree and staged index | Repeat during real editing and review the branch diff. |
| 4. Preserve unsaved edits | `experiments/vscode.mjs` drives real unsaved buffers, review, conflict and undo | Repeat with representative language extensions. |
| 5. Operate multiple applications | `experiments/runtime.mjs` exercises Chrome, staged documents and containers together | Simultaneous physical editing and browser/terminal multi-agent saturation remain open. |
| 6. Handle popups and sign-in | `experiments/companion-targets.mjs` and `experiments/browser-boundaries.mjs` | Real identity-provider flows and OS sheets require operator participation. |
| 7–8. Transfer files and edit rich text | Navigation-enabled `npm run test:browser` | Repeat with representative editor implementations and intended file formats. |
| 9. Commands that might launch GUI programs | `experiments/isolated-shell.mjs` and `experiments/virtual-display.mjs` | Check desktop observers during the intended command in its granted container. |
| 10. Native interaction during human work | `experiments/appkit-editor.mjs` and `experiments/native-surfaces.swift` | Third-party app observation needs its own TCC grant. Third-party mutation needs an application-specific safe path. |
| 11–12. Foreground and clipboard changes | `test/lane.test.js`, browser boundary tests and the finite observer | Compare revision counts without reading clipboard contents. Attribute intentional human changes separately. |
| 13–15. Restarts, crashes and disconnects | `experiments/lifecycle.mjs`, `recovery.mjs`, `browser-jobs.mjs` and `shell-queue.mjs` in the experiments directory | Verify real application-specific external effects before resolving an ambiguous job. |
| 16–17. Resource conflicts and takeover | Workspace job tests, live VS Code and AppKit editor fixtures | Exercise explicit handback during an actual shared coding task. |
| 18. Resource pressure | Headed reliability sweep and job benchmarks | Repeat on battery and other machines. Record partial submissions on refusal. |
| 19–20. Partial cancellation, duplicates and ambiguity | Workspace jobs, shell queue, browser jobs and browser recovery fixtures | Confirm the external service outcome with synthetic requests. |
| 21. Permission requests and modal dialogs | Browser boundary fixture and native permission probe | Exercise a permission-granted host, then revoke its grant between actions. |
| 22. Workspace creation, recovery and cleanup | `experiments/display-recovery.mjs`, Git staging tests and container ownership tests | Inspect the owned worktree or container identity before any manual cleanup. |
