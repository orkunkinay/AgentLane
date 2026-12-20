# Observation privacy regression evidence

`test/observation-privacy.test.js` checks the SDK, model request shaping and broker
metadata store using newly generated synthetic private markers on every run. It
uses an in-memory browser backend, disposable owner-only SQLite state and an
in-process replacement for `fetch`. No browser, account, real provider or external
service is contacted. Literal provider/origin URLs are assertions, never targets.

The tests distinguish intended private-data disclosure from diagnostic leakage.

| Path | Expected recipient | Checked exclusion |
| --- | --- | --- |
| SDK inspection and extraction result | Authorized application | No claim that the receiving application cannot retain data |
| Custom model adapter | Authorized heading labels and instruction | Other granted client roles, browser element references and pixels are absent |
| SDK events, usage callbacks and statistics | Trusted operator observability | No observation, instruction, result or private error marker |
| Adapter failure | Application error and telemetry | Fixed classification excludes private adapter error text |
| Revoked inference | Existing trusted adapter may already hold inputs | Late output does not reach the application; telemetry contains no input/output marker |
| Broker journal and operation projection | Trusted local operator | Request/capability plaintext absent; projected columns contain only operation metadata |
| Built-in OpenAI adapter with mocked transport | Fixed provider-shaped request | Extra item properties and API key absent from body; malformed response content absent from error |

The provider-shaped request intentionally contains the authorized label and an
Authorization header. The test verifies `store:false`, redirect rejection and no
model tools. It cannot establish provider retention or deletion. The custom adapter
also intentionally retains its authorized request in this test, demonstrating that
revocation cannot erase a recipient's existing copy.

The broker test follows the caller contract by supplying a digested persistent
credential. It checks a fresh request identifier is digested and scans current
broker database files for those plaintext markers. Its `list()` projection must
retain exactly `created`, `id`, `op`, `session` and `state`. This store API never
accepts browser reply content. The existing `test/platform-host.test.js` separately
exercises real local native framing/socket routing, revoked late observations,
masked pixels and exclusion of browser contents from the journal. These are local
synthetic transport tests, with no Chrome or real account involved.

## Validation

```sh
node --test test/observation-privacy.test.js test/models.test.js test/platform-host.test.js
```

At introduction, all 12 tests pass, including five new canary cases. Targeted
formatting, syntax and diff checks pass. Early test construction failures involved
an invalid mock element-reference shape and an assertion expecting a normal object
instead of the SDK's intentionally null-prototype extraction result. They did not
indicate runtime privacy failures.

## Limits

These tests establish selected disclosure fences and metadata projections, not
complete secure erasure. They do not inspect process heaps, swap, crash dumps,
backups, older database free pages, browser profiles, client logs or provider
copies. A closed SDK object can retain policy and adapter closures; clearing
observation caches does not mean every private value or key has been erased from
memory. Callback implementations and custom adapters run as trusted operator code.

Permitted page labels and pixels can themselves contain secrets. Role selection
is an authorization boundary, not universal redaction or semantic data-loss
prevention. A caller authorized to inspect text may intentionally receive more
than a particular model adapter is allowed to receive. This difference is tested.

Broker metadata and opaque identities still have privacy value and operational
retention. Store-level tests do not authenticate arbitrary direct callers of that
internal module, replace native boundary tests, or qualify the extension's human
control lifecycle. Separate Fleet and execution queue retention tests cover their
payloads and WAL behavior. SEC-013 still requires accurate operator retention,
crash-artifact handling and external-copy limitations; these canary tests do not
make those responsibilities disappear.

## Worker and gateway

On 20 December 2026, `a523ac2` ran the [private Compose fixture](NETWORK-TESTS.md)
twice on Linux arm64, using [these pinned worker and gateway builds](results/deadline-images.json).
Use both `orchestrate` and `orchestrate-records` with that fixture. Each server
returned a fresh random marker as the heading. Its exact value had to reach the
authorized result. The fixture checked the marker prefix, along with known article
values, against six routine projections, the final report and both streams of each
service log. It required real service events to detect missing log capture.

| [Run](results/container-privacy.json) | Worker log bytes, stdout / stderr | Gateway log bytes, stdout / stderr | Terminal payloads purged | Marker present before / after |
| --- | ---: | ---: | ---: | --- |
| Single heading | 101 / 75 | 25 / 0 | 1 | yes / no |
| Heading, complete listing, incomplete listing | 112 / 222 | 25 / 0 | 3 | yes / no |

The six projections were status, health, monitor, timeline, retention status
and Prometheus metrics. The worker was paused and both services were stopped
before inspecting database files and running the purge in one-off containers.
Both stopped stores had only a main database file. Both retained the completed
ID with null payload and result. The fixture removed the projects and volumes.
[WAL and backup tests](BACKUPS.md) separately demonstrate older snapshots,
blocked checkpoints and a stale paused copy. See `test/platform-fleet-retention.test.js`
for resubmission after purge.

These are plaintext checks of selected synthetic values. They do not establish
erasure of all encodings, storage media, client copies, external logs, backups,
browser process memory or provider records. In particular, the recipient
of the explicit `result` command already has a copy. Keep it private.
