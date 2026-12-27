# AgentLane improvement loop

Start from [installation and repair](2026-12-27-installation.md),
[interruptions and missing browser replies](2026-12-27-browser-rules.md),
[human control and recovery](2026-12-27-recovery.md), the
[installation and reliability checkpoint](2026-12-27.md), the
[previous integration](2026-12-26-integration.md), the
[recovery trials](2026-12-26-recovery.md) and the
[baseline and first investigations](2026-12-26.md). Read the
[previous iteration log](2026-12-10.md) for comparison commands and results.
The [evidence log](../EVIDENCE.md)
describes verified browser behavior, the [runtime report](../RUNTIME-VALIDATION.md)
covers adapters and recovery, and the [benchmark protocol](../benchmarks/METHODOLOGY.md)
defines repeatable conditions. The [repository skill](../../skills/agentlane-rsi/SKILL.md)
is available to future sessions working in this checkout.

## Iteration practice

1. Capture the revision, exact command, configuration and negative result before editing. Prefer the smallest fixture that shows the failure, then test through ordinary entry points using disposable resources.
2. Prioritize loss of human control, wrong-target effects and misleading recovery verdicts ahead of speed. Compare possible fixes by impact, permission and compatibility risk, evidence quality and ongoing maintenance cost.
3. Write a falsifiable prediction and a rollback path. Exercise the failure boundary, concurrent callers and the adjacent success path. Include an independent receipt when a service can commit an action before AgentLane acknowledges it.
4. Record successful and failed trials with raw counts, timing boundaries and missing measurements. Compare matched conditions when claiming a change. Keep resource refusals and observer failures visible.
5. Update the checkpoint with the limitation that matters most, a command that can reproduce it and an observation that would justify accepting or rejecting a change. Update the fixture when the previous method missed a class of failures.

For cancellation experiments, compare the public reply, durable history and
side-effect witness for the same call. Inject both a pre-dispatch refusal and
an interruption after dispatch. Include unavailable control state to verify
that the measured pause count excludes failures with an unverified cause.

For an admission or scheduling change, hold the client cadence constant in at
least one comparison. Report reader completion and verified writer effects
separately. Include slow decisions and observation-only calls so an
optimization for rapid input does not conceal unused reservations.
Test idle connection pressure separately from occupied command slots. When
both operator history and tool replies report an outcome, compare their
classification with the independent effect witness.
When a guard refuses an operation, check its public reply, its recorded
outcome and an independent effect witness where available. Count a definite
refusal separately from a request whose effects could not be confirmed.
For restart experiments, verify the preconditions that survive a process
boundary. Exercise normal setup when recovery depends on persisted consent
or configuration. A fixture connection can start the first process without
establishing those conditions.
When a fix retains file descriptors, sample the healthy, pending, replaced
and disposed states independently. Look for growth across repeated selection
changes and exclude descriptor enumeration from timed refreshes. Use the
[Control Center pressure fixture](../../experiments/vscode-selection-pressure.mjs)
for this lifecycle on macOS.
For mixed-version controls, vary the client and its enforcement process
independently. Check the target effect as well as the reply, then verify
that explicit handback still restores valid work.
For crash recovery, interrupt immediately before and after publication.
Verify the committed state independently of the failed process's reply.
Exercise cleanup with a live writer and with unrelated files present.
For a mixed workload, time the control command, refusal, result and
independent effect separately for each adapter. Check input delivery and
the selected human tab in every measured cycle. Label scripted browser
input separately from physical participation.
For browser handoff, exercise a second owned connection during both the
waiting and human-control states. Check the peer's server effect, the
caller's receipt and the synthetic human tab independently. Exercise
post-handback structure and observation-only pixels before requesting a
fresh input frame.

## Human attention measures

Keep each measure visible with its sampling period, workload and available attribution. Use the [physical acceptance protocol](../PHYSICAL-ACCEPTANCE.md) for human trials.

| Measure | Evidence and status |
| --- | --- |
| Interruption frequency and focus theft | Compare foreground app/window transitions to an attested log of deliberate transitions. The existing finite observer samples every 10 ms. Keep unexpected activations and ambiguous transitions visible. |
| Time interaction is blocked | Measure from the observed failed human input or loss of control until normal input resumes. Existing synthetic field checks cover destination and preserved text. Blocked time remains unmeasured. |
| Unnecessary approvals | The control registry counts handoff requests by state. Record the number independently adjudicated as avoidable along with the total. Avoidability remains unmeasured. |
| Takeover and handback latency | Time from the operator's request to the first positively verified refusal of agent mutation, and from handback to the first valid new action. Include effects dispatched before the fence. Physical timing remains unmeasured. |
| Visual distractions | Record visible unexpected window, prompt or workspace transitions independently of keyboard/pointer events. Occlusion, transient surfaces and user reports require their own evidence. |
| Workflow disruption | Check whether deliberate human input reaches the intended destination and whether the user loses work or must re-enter it. Track causal attribution separately from raw observer counts. |
| Background completion | Report successes, failures, partial effects and safe refusals for every planned cohort. Verify server effects or staged revisions independently and retain launch, CPU and RSS context. |
