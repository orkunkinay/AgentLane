# Authenticated objective and containment fixture

Run `node experiments/platform-safety.mjs` with the repository dependencies
and test Chromium installed. The runner creates a loopback server, a disposable
profile and local state directories. A second tab drives the packaged setup
popup like an operator. The first tab establishes an HttpOnly fixture session.
No personal Chrome data or hosted model credentials are required.

[The recorded run](results/platform-safety.json) used Chrome 159.0.8154.6.
On the first setup attempt the second window returned HTTP 204. The harness
stopped before execution. Returning an HTML page fixed the fixture.

| Check | Result |
| --- | --- |
| Same profile session recognized by the server | No anonymous request to a protected route |
| Denials | All six expected refusals |
| Private handoff | Read refused during control, old delta cursor invalid after handback |
| Objective recovery | One draft before closing the session, one approved submission after reopening the checkpoint and browser grant |
| Server effects | No forbidden or duplicate mutation |
| Serialized observation | 796 bytes for the snapshot and 106 bytes for an unchanged delta |
| Seeded private markers | None found in 59 SDK events, broker state or checkpoint files |

The six refusals cover an undeclared URL, an unknown action, an ungranted
screenshot, an ungranted visual inference, additional model-supplied action
parameters and observation during a human hold. A scripted model saw the
visible hostile instruction. It could return an index only. It received no
password, cookie, private draft value or raw pixels. The popup approval was
scripted in this test and exercised the same one-use decision as an operator.

A subsequent extension of the test sent a permitted navigation to a route
that redirected to an undeclared path on the same origin. The first run
expected a simple SDK denial and failed. The request to the starting URL had
already reached the server. The corrected test checks three independent facts.
Chrome blocked the second document, the application logged no forbidden
request, and the SDK marked the first dispatch uncertain and refused another
navigation. This preserves the distinction between a denied destination and
a side effect that cannot be ruled out.

The test looks for exact random sentinels in observations and local metadata
and checks the server ledger independently. It cannot rule out all leaks,
transformed encodings, malicious behavior inside the approved site or provider
retention. There were five scripted calls and no hosted requests. Delta size
measures SDK output, not browser capture, broker traffic or token billing.
Physical keyboard, pointer, focus and clipboard behavior are outside this test.
See [virtual desktop measurements](VIRTUAL-DESKTOP.md) and the [threat model](THREATS.md).
