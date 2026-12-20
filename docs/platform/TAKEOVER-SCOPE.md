# Takeover and the shared window

Taking control of one tab stops input to that tab. Explicitly opening it
also brings the shared window forward. Every agent there must wait for the
window to return to the background. A fresh observation is required before
more input. This is an intentional pause. Agents cannot return the window
to the background on the human's behalf.

## Protocol

The [two-owner fixture](../../experiments/takeover-scope.mjs) exercises a
real popup, MCP clients and two independent synthetic ledgers. Check that
the other owner can observe during the initial hold. Require the warning
before opening the held tab. After the simulated person opens it, refuse
both the peer read and input. Record the browser's flags for the two
fixture windows. A returned foreground belongs to the usual window alone.
On explicit handback the peer's old token must still be refused. Require
one fresh verified effect per owner, no extra effect, unchanged owner
identities and an unchanged draft.

The headless command `node experiments/takeover-scope.mjs` may report both
windows as focused. Treat this as failed qualification. Do not simulate
a successful return by changing the extension's guard or recreating the
tabs. After diagnosing the headless limitation, run the same test with an
actual private window manager using the [virtual desktop setup](VIRTUAL-DESKTOP.md)
and `-e AGENTLANE_ATTENTION_TAKEOVER=1` before the image. Keep the container
offline with no host mounts. Retain development preflights and then run
three consecutive trials on one image. A missing handback, extra input,
changed draft or unsupported focus state fails a trial. No desktop-wide
observer runs in this mode. Physical macOS input and Spaces are unmeasured.
