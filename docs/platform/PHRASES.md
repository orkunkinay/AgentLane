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
run during implementation. The coordinator executes browser trials after review.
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
boundary, and requires an application authorizer to return that binding. Every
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
# Coordinator-authorized browser execution only
node experiments/verified-phrases.mjs --run
```

Six pure Node tests pass without browser or model execution. The browser runner is
prepared for nine frozen rows, using one isolated browser at a time. Its matched
baseline is a scripted callback selecting the authorized action, not a measured
language model. Setup milliseconds cover configuration validation and binding;
human phrase authoring effort is unmeasured. Call milliseconds include review and
application verification. A relocated case changes the target position between
fresh sessions, requiring current SDK resolution rather than saved coordinates.

Browser acceptance remains unexecuted in this implementation task. The coordinator
must retain the private report and examine every failed row before adopting even
this application-specific example. Existing execute already supplies the browser
mechanics. This experiment adds exact task wording, with no evidence of general
language understanding or a need for a new production API.
