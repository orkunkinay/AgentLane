# Stop browser access

In the 0.2.0 source popup, **Take control** pauses one agent for a handoff.
**Stop browser access** revokes the AgentLane bridge for this Chrome profile.
Use it when the whole profile should stop accepting work. Other profiles,
isolated Chromium workers, external providers and websites run independently.

1. Click **Stop browser access**. Leave the popup open to check the result.
   The control is available even while settings load or if startup fails.
   It disappears after setup confirms that access is already off.
   Actions already sent to Chrome or a site can finish. A press can be
   interrupted before release. Check the actual site before repeating work.
2. If Chrome could not save the stop, choose **Retry saving stop**. If
   saving remains unavailable, disable the extension before restarting.
   A failed write cannot promise revocation after a full browser restart.
3. Use **Open this tab** only when you want Chrome to show that tab. Review
   the outcome, then **Release tab to me**. This leaves the tab open and ends
   AgentLane's protection of it. **Retry releasing tab** retries cleanup,
   never the website action. If Chrome cannot verify the target or remove
   its rules, review it manually. Do not close a tab containing unsaved work.
4. Resume only when appropriate. Finish releasing old tabs, review the
   starting sites and accept the disclosure again. Optional SDK access
   needs its own decision. Connect and start with fresh ownership. Review
   any unresolved journal receipts before requesting further mutations.

## Enforcement

Only a message from this extension's packaged setup document can request
a stop. The [worker](../../extension/worker.js) invalidates both consents,
settings revision, generation, pending broker confirmations and native
connection before it waits for storage or a renderer. The
[lane](../../extension/lane.js) revokes every offer, control epoch, pending
decision, observation token and automatic return. It blocks later dispatch
and result delivery. It allows at most two seconds for active input
acknowledgements at this step. Chrome and storage operations can take longer.
There is no compensating input or retry of the interrupted operation.

A random local stop marker changes on each stop. A new consent must
acknowledge the same marker. A delayed older consent cannot acknowledge
a later stop. The marker does not identify a user or site. An interrupted
write can leave earlier builds with obsolete settings. Review the current
policy and follow the [downgrade precautions](../MIGRATION.md#source-upgrade-and-rollback).

[Continuity](../../extension/continuity.js) also records the stop in
trusted browser-session memory. Matching window, target, environment, policy
and existing rules are required to recover a held tab for release. This
includes temporary SDK targets. The witness carries an uncertainty flag
and opaque IDs. It carries no grant, observation or queued command. A failed
single-tab release keeps a cleanup handle without stopping independent peers.
During cleanup, an unsuccessful debugger detach requires independent
confirmation that Chrome reports the tab detached. The final release
removes tab rules and retires the witness.

When the worker is still starting or the full checkpoint fails, a separate
stop flag can block access in Chrome session memory. Saving this flag does
not depend on a target lookup or an existing tab. The next successful
checkpoint includes the stopped state and clears the separate flag.
If the local write failed, the popup still requires **Retry saving stop**.
This fallback cannot protect a full browser restart or a worker loss before
Chrome accepts a write.

An extension worker loss differs from extension reload or browser restart.
[Chrome session storage](https://developer.chrome.com/docs/extensions/reference/api/storage#property-session)
has a shorter lifetime than local preferences.
[Debugger target state](https://developer.chrome.com/docs/extensions/reference/api/debugger#type-TargetInfo)
can change. Missing witnesses never grant automation. Neither a successful
stop nor a tab release erases data already held by sites, clients or
providers. This assumes an intact extension, trusted OS account and
unmodified local storage.

## Reproduce

Use a disposable development checkout with the matching helper built. Run
`node --test test/browser-stop.test.js test/worker-stop.test.js` and
`node experiments/emergency-stop.mjs`. Set `AGENTLANE_TEST_EXTENSION` to
the directory extracted from the candidate ZIP to validate packaged files.
The harness copies the extension into a disposable Chrome profile, adds
fixture synchronization hooks, and controls only loopback pages and its
own worker. No paid account is involved. The [recorded drill](results/browser-stop.json)
includes failures and reruns. It does not establish OS keyboard, pointer,
clipboard or Spaces isolation.
