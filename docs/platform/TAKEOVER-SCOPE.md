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

## Reproduced release blocker

[The initial reports](results/takeover-scope.json) retain three failed
headless runs and three private window-manager preflights. The original
focus return timed out at `6e8e9d0`. An instrumented diagnostic copy
and `4d18141` showed two simultaneous focused windows despite the return
request. The peer correctly stayed blocked.

With a fresh Linux Xvfb display, Openbox, Chrome 159.0.8154.6 and two
independent clients, the first preflight reached handback. The peer
recorded one effect but the resumed owner recorded none. `1b3116a`
identified an uncertain owner click. `6383d3a` recorded one mouse-down,
no corresponding mouse-up and no click in that owner. Focus returned
to the agent window after the human had switched away. The peer's press,
release and click were all delivered. The broker fenced remaining input
as soon as focus changed. The original owner had already received the
press. No compensating input or interrupted click was replayed.

Chrome distinguishes [a selected tab within a window](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)
from [focus of the window itself](https://developer.chrome.com/docs/extensions/reference/api/windows#event-onFocusChanged).
These trials demonstrate that checking only window focus before dispatch
was insufficient. They establish a specific failure after opening the
held surface. They do not establish identical behavior across platforms
or input methods.

## Refusal before the first press

In the fourth private preflight, `03b2254` returned `BACKGROUND_TAB_REQUIRED`
before dispatch. The held owner's counters were all zero. The peer delivered
one press, one release and one click. The lane remained unfocused after the
person returned to their usual window. The task still failed because the
resumed owner could not progress. This check distinguishes a safe refusal
from a successful handback.

## Return to the background

`ef7b32e` added a notice before explicit handback and offer, and before
opening a tab for a witnessed sign-in return. Only that trusted setup
path can request the switch. The held surface stays under human control
while the extension verifies a [live extension context](https://developer.chrome.com/docs/extensions/reference/api/runtime#method-getContexts)
for its own start page. It checks the exact document, tab membership,
selection, authority, navigation, focus and generation around the
[tab update](https://developer.chrome.com/docs/extensions/reference/api/tabs#method-update).
A failed update is never replayed. A person can select the start page
manually, switch back to their usual window and review the handback
again. A disconnected tab remains disconnected until recovery.

`eb72a94` also restricts optional capture staging to a round trip from
that same start page, with the eventual frame acquired in the background.
Another agent's selected tab cannot be borrowed. Chrome exposes no
atomic select-if-still-in-window operation here. A competing change
can race the API call. Guards fence continuation instead of compensating
by moving another tab or refocusing a window.

Both subsequent preflights and all three consecutive
[qualification runs](results/takeover-scope.json) passed. At `525363b`,
an instrumented private Linux arm64 image with 1,024 MiB, two CPUs,
no external network and Chrome 159.0.8154.6 checked the popup notice and
Chrome's active tab separately from the window focus. Each trial saw
the held tab still selected after the person switched away. The start
page was selected at handback and after the clicks. The usual window
kept focus through both actions. Each owner recorded exactly one press,
one release, one click and one server effect. No interrupted action was
retried. The field called `input.active` in the reports is document
visibility under browser emulation. Only the Chrome tab flags establish
selection. See the [unit races](../../test/lane.test.js) for missing
anchors, revoked authority, ambiguous updates and expired sign-in proof.

These results close the reproduced failure on this fixture. The browser
and OS can still change state between a guard and dispatch. The
headless limitation, physical desktop behavior and arbitrary websites
remain separate qualifications.

## Selected observation-only tab

A second [diagnostic series](results/selected-observation.json) at
`1c22a88` added `-e AGENTLANE_ATTENTION_OBSERVE=1` to the private takeover
command. After the original checks the simulated person chose Observe only
and selected the owned tab inside the unfocused agent window. The MCP
screenshot returned pixels without changing window focus. A click was
refused before dispatch. During a second screenshot the simulated person
brought the window forward. The client received a focus refusal instead
of an image. One preflight and all three repeated trials passed. The
deliberate final focus change is recorded separately. This series tested
the popup's read-only permission. The journal-unavailable inspection path
has [fixture coverage](../../test/lane.test.js) only.

## Offering a prepared tab

One personal-matrix run timed out waiting for the popup to publish an
offer. That receipt does not identify the precise timing. The
[controlled regression](results/offer-readiness.json) kept the main
document loading after its first bytes. At `e998122` the popup enabled
the offer too early. The broker still required a completed document.
At `a0cce14` both check the displayed origin, tab membership and completed
state. The popup disables the action while loading. The broker still
rechecks the tab and requires it to be unselected before publication
and adoption. The same extension passed two delayed trials and one
ordinary trial with restart. Each kept read-only access until a fresh
explicit grant and preserved both drafts. Three additional [private
display runs](results/selected-observation.json) passed handback,
observation-only and focus revocation after this change.

Use `node experiments/browser-adoption-access.mjs --require-preserved-access --restart --hold-offer-document` in the disposable test environment
to hold the document. Omit the last flag for normal loading.
