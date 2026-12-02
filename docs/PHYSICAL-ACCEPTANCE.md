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
