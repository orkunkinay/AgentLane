---
name: agentlane-rsi
description: Continue AgentLane repository improvement passes by reproducing a baseline, selecting a reliability or coexistence problem, and leaving measured results and a continuation checkpoint. Use for AgentLane engineering, rather than browser tasks through an installed lane.
---

# Continue AgentLane improvement

Read the checkout's `AGENTS.md` and [RSI checkpoint](../../docs/rsi/README.md).
Use the evidence and runtime reports linked there to pick the first unresolved
problem with an independent correctness check. Check the current implementation
and Git state before treating a historical limitation as current.

- Preserve a failing baseline using the same fixture and change one relevant condition at a time. Where an action can race a cancellation or crash, verify the external effect independently of the job status.
- For shared-state scenarios, give actors the same initial revision. Record input acknowledgements, application responses and the authoritative final revision separately. Exercise the ordinary conflict path and check that handback revokes the old observation.
- Track workload success, desktop observations and operator attestation independently. A headless renderer surrogate cannot validate physical input or focus. Keep partial completions, resource refusals and observer failures in the results.
- Run production entry points against disposable profiles, queues and workspaces. Use the measured improvement to decide whether to keep the change. Remove failed prototypes and retain what disqualified them.
- Leave the checkpoint with the next reproducible command, its decision criterion and any manual boundary. Keep complete benchmark records in the existing `docs/benchmark-results/` convention when safe to commit.
