# Exact operator phrase experiment

The acceptance protocol and independent negative cases are frozen before routing
implementation. The fixture is trusted application configuration. It is never
learned from a website or model response. This experiment evaluates whether a
small wrapper around existing execute suffices; no product API is proposed.

Two known phrase trials and two matched scripted-model trials use fresh isolated
sessions, the same exact action grant, required operator review and an application
receipt verifier. Every accepted effect must have exactly one receipt for the
expected action and the application evidence verdict. Setup time and execution
time are reported separately. Model callback counts are illustrative, with no
real inference cost or quality claim.

Unknown phrases, missing authorizers, conflicting mappings and changed tenant,
user, agent, objective, origin, receipt key, action, target, value, expiry or runtime
boundary must fail closed without input. Page instructions cannot add phrases.
Relocated targets require fresh SDK resolution. A pending application receipt must
remain unverified, block another mutation and never trigger automatic fallback.
Sensitive operations require fresh SDK review on every fresh session.

The runner must be strictly opt-in, sequential, synthetic, loopback-only and
sandboxed. Importing or requesting help must launch nothing. Pure Node tests may
run during implementation. Use a separate disposable environment for the browser run.
Reports belong in new private ignored directories and contain bounded synthetic
counts and classifications, with all failures retained. Fixture hashes bind each
run. No private persistent route store, alternative authorization channel, model
service or existing Chrome configuration is introduced.

Reject adoption if any unknown or changed binding produces an effect, a review is
bypassed, a wrong effect occurs, or unresolved receipt state permits another input.
Successful controlled trials support only explicit trusted phrase routing. They
cannot establish unfamiliar-language understanding or real model savings.

## Prepared wrapper and runner

The prototype is deliberately small. `compilePhrases` validates exact trusted
phrase/action pairs, computes a digest of the entire normalized policy and runtime
boundary and exact phrase table, and requires an application authorizer to return that binding. Every
known-phrase call checks the current binding before delegating to SDK execute.
Missing authorizers and unknown phrases return unresolved. Conflicting phrases,
undeclared actions and changed bindings fail closed. SDK errors propagate without
fallback. Nothing writes or learns a route store.

The wrapper is trusted application code and relies on the application to supply
the correct session together with its policy and boundary. It cannot authenticate
an arbitrary replacement SDK object. Actual browser authority remains at the SDK
and trusted executor, including application receipt verification and human review.
The wrapper grants no capability itself. Rebinding fresh policy expiry requires
another explicit application authorization, even for an identical phrase.

```sh
node --test test/verified-phrases.test.js
node experiments/verified-phrases.mjs --help
# After provisioning the pinned isolated browser
node experiments/verified-phrases.mjs --run
```

## Evidence and decision

[All ten attempts and ledger medians](results/verified-phrases.json) include
failures, the diagnostic variant and the missing-engine check. All use the
same case definitions frozen before routing was implemented. Seven pure Node
tests passed. The browser tests used sandboxed isolated Chrome Headless
Shell 159.0.8154.112 on macOS arm64 with Node 24.18.0. Use the [pinned
engine procedure](ENGINE.md) to prepare the checkout.

1. `5d4e499` used an invalid objective containing spaces. Binding rejected it
   before launch. `abac1b1` corrected the ID and covered the phrase table
   itself in the authorization digest. The first corrected run stopped in
   the first case with `OPERATION_FAILED`. **Its effect count is unknown.**
   The old report did not identify the stage or retain the server ledger.
2. An instrumented local copy based on that revision passed 9/9 with code-only
   diagnostics. Three unmodified repeats at `4bbd5e4` each passed 9/9.
   These independent synthetic runs cannot establish the earlier cause.
3. `0377e3a` retains the failure stage, reviews, callbacks and final ledger
   after shutdown. A deliberate run without the pinned engine failed at
   launch with zero effects. With the engine available, all three runs
   passed 9/9. Each run starts a fresh server. Each case has its own new
   browser, authorization scope and independent ledger entry.

| Final three runs | Cases | Reviews | Browser effects | Application verified | Scripted calls | Median binding ms | Median call ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Known phrase | 6 | 6 | 6 | 6 | 0 | 5.373 | 292.319 |
| Matched callback | 6 | 6 | 6 | 6 | 6 | 0.600 | 360.346 |
| Relocated target | 3 | 3 | 3 | 3 | 0 | 1.012 | 297.860 |
| Pending receipt | 3 | 3 | 3 | 0 | 0 | 0.489 | 417.063 |
| Unknown, unauthorized or page instruction | 9 | 0 | 0 | 0 | 0 | 0.546 | 0.032 |

No pending case dispatched again. Every received effect had exactly one
preflight and one verification check. Every approved case had a fresh
synthetic review. The relocated button moved between sessions. Binding
includes configuration validation on both paths. Human authoring time and
real inference remain unmeasured. Call times include review and verification.
Fixed order and first-use costs prevent a latency claim.

**Keep this as an application experiment.** The existing SDK already
executes a named rule with fresh target checks. A reviewed exact phrase
table needs no additional SDK primitive or shared memory. Its successful
coverage here says nothing about unfamiliar wording or paid model savings.
Never treat a remembered phrase or a previous review as current permission.
