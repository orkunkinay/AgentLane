# Release integration evidence

[Recorded runs](results/integration.json) include every completed scenario of
these rehearsals, including failures. Each uses a fresh checkout of the named
commit with no remote, a private home, synthetic data and the dependency lock.
The test host is a shared macOS arm64 machine. Exit status determines success.
Compare counts within the same set of cases. Elapsed times include startup,
host pressure and concurrent workloads.

| Commit | Node tests | Browser and example cases | Failures |
| --- | ---: | ---: | --- |
| `1e48902` | 445/446 | 19/20 | A synthetic syntax fixture lacked a website asset. The jobs workflow read during a document transition. |
| `7f60e0d` | 511/514 | 22/24 | Three workspace tests failed during resource admission. The second projection browser timed out. Scroll planning saw a late navigation invalidation. |

The second suite added settings authority, emergency stop, article semantics
and grouped data collection. Both sequences included setup, MCP navigation,
dropdowns, boundaries, recovery, lifecycle, durable browser jobs, human
handoff, 1/2/5-owner reliability, file transfer, simple and objective examples,
semantic observation, projection, scoped Chrome, policy enforcement, scrolling,
the isolated engine, Fleet and responsive website checks.

## Reproduce

For the expanded 26-case sequence, use [the qualification runner](QUALIFICATION.md).
The earlier rehearsals used the following procedure.

Use [headless validation](../VALIDATION.md#headless-checks) in a clean checkout
outside protected folders. Build native helpers, the extension ZIP and source
release before `npm test`. Verify the isolated engine and extract the matching
extension into a new directory. Supply `AGENTLANE_TEST_EXTENSION` for the serial
browser runs. Some fixtures install test probes into a disposable copy or use
a separate execution surface. The presence of the environment variable does
not establish that a given test used the packaged Chrome extension.
[The personal matrix](PERSONAL-MATRIX.md) exercises further instrumented cases.

## Follow-up

- `8a94640` supplied the missing asset. `45b65ed` retries only a proved
  pre-dispatch navigation refusal. The targeted browser workflow passed twice.
- `cccff19` made workspace admission deterministic in child fixtures and added
  an explicit high-pressure refusal before launch. Two runs passed 18/18.
  Production resource policy stayed in force.
- `d3ab44d` separated concurrent projection launches under the original timeout.
  Both targeted reruns passed. `b120de4` bounds and charges transitional reads
  after an acknowledged navigation. An injected late invalidation required one
  reread. The normal case needed none. Both reported one verified effect.
- A later rejection of an inconsistent extension member left a ZIP reader
  waiting for unread output to close. A synthetic unread tail reproduced the
  unresolved await. `eb9e0b3` closes the pipe on failure or cancellation.
  Three targeted rounds passed 21/21 tests, including a 4 MiB unread tail.

These were local runs. Hosted CI, public destinations, paid inference, physical
desktop input and real credentials are outside these results.
