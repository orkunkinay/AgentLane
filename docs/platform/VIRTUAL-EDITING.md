# Predeclared virtual editing qualification

This protocol extends the existing private [virtual desktop qualification](VIRTUAL-DESKTOP.md).
The protocol was frozen before execution. The [measured results](#results)
include all preflights, workloads, the one refusal and the follow-up pairs.
No statement here qualifies physical macOS keyboard, focus, Spaces or clipboard.

Use the existing sandboxed private Linux Xvfb image and documented resource/security
flags, rebuilt with the separate editing helper. No host display, X socket, home,
profile, clipboard or Docker socket may be mounted. Networking remains disabled.
The new mode additionally requires private tmpfs mounts for `/tmp` and
`/tmp/.X11-unix`, rejects nested X-socket mounts and refuses to attach to an existing
`:99` socket/lock. The root-owned image marker and existing private-display guard
remain required. The new native helper checks those markers and the exact display
and explicit editing flag before opening X. A malicious operator who forges the
private environment remains outside this accidental-invocation guard's boundary.

Select exactly one cohort with environment variables before the image.

```text
AGENTLANE_ATTENTION_EDITING=1
AGENTLANE_ATTENTION_OWNERS=3
```

The second cohort uses `AGENTLANE_ATTENTION_OWNERS=5`. Each owner is an independent
MCP connection with an owned agent tab. Each submits eight distinct fixed values
through fresh screenshot tokens and the existing visual click/type API. There are
24 or 40 independently counted server effects. No input or navigation is retried
by the harness after an uncertain acknowledgment or refusal. The ordinary two-owner
and mixed SDK modes retain their existing entrypoint and native observer.
Editing mode cannot be combined with enabled mixed SDK mode.

The synthetic human begins with its own focused empty text field. A separate
fixed-command XTest helper performs the following sequence once per numbered cycle.
All text is fixture-owned ASCII with a cycle-specific marker.

1. Select all and enter `draft-0000-abcd`.
2. Select the final four characters with Shift+Left and delete that selection.
3. Enter `edit`, yielding `draft-0000-edit`.
4. Select the whole field and verify the exact selection range.
5. Copy the selection. Retrieve and verify its exact CLIPBOARD bytes through X11.
6. Move to the end and paste the copied value, yielding two copies of the draft.
7. Replace the helper-owned clipboard with the changing `clip-0000` sentinel.
8. Paste that sentinel and verify the exact final field value.

Every step waits for its dispatch acknowledgment and independently checks field
text and, where specified, selection endpoints. Reads do not focus or repair the
page. A failed text/selection check ends human work without replay or focus repair.
The helper accepts only fixed verbs and sequential cycle indices, with no arbitrary
text, key codes, selectors or process/window arguments. DOM inspection is confined
to these known synthetic human fields. Agent operations remain through MCP.

The human performs at least four full cycles and continues until all owners settle,
with a nominal one-second cycle cadence. The maximum is 120 cycles. New commands
stop at 150 seconds. An outstanding owner request retains its normal twenty-second
tool deadline. The observer stops by 180 seconds, and a 210-second private-controller
watchdog emits failure if teardown stalls. The outer container runtime remains
responsible for removing that private desktop after a watchdog exit. Normal
cleanup stops only its own helper, clients, browser and display processes.

Clipboard ownership changes are planned only at the exact copy command and explicit
sentinel rotation. Copy permits one ownership handoff and requires the cycle's exact
copied payload before acknowledgment. All other observed ownership/content changes
remain violations. Focus, active-window and pointer sampling stay enabled throughout.
Clipboard requests have unique properties and generation tags. A reply belonging
to an earlier planned clipboard generation is counted as stale, rather than compared
against a newer sentinel. Every noninitial generation must nevertheless receive a
successful current-generation verification. No broad observer suspension or
unrestricted clipboard-transition window is used. A final in-flight periodic check
is reported separately. Copy proof and exact paste results must already have passed.
The protocol covers CLIPBOARD and text selection, without claiming X11 PRIMARY
selection isolation.

Optional tab switching is a separate diagnostic variant using
`AGENTLANE_ATTENTION_TABS=1`. It sends Ctrl+Tab only between completed cycles in the
known two-tab human window. An exact intended destination and 1.5-second deadline
are armed before dispatch. Chrome events count planned matches separately from
unexpected activations. A wrong destination, duplicate activation, expired intent,
unfinished plan or foreground-window change fails the trial. X focus/window/pointer
changes still have zero tolerance, with no tab-related whitelist. Browser focus
behavior may make this variant infeasible. A coincident unexpected activation of
exactly the intended tab within the intent interval cannot be causally distinguished
from the injected shortcut. Report that limitation and keep this variant separate.
The primary cohorts run with tab switching off and require zero human-tab activation.

A passing trial requires every owner outcome fulfilled, its exact 24/40-value ledger,
no duplicates, four or more fully verified editing cycles, exact final values in both
human fields, no agent text leakage, and zero observed unexpected X focus, active
window, pointer, clipboard, Chrome human-tab or foreground changes. It also requires
matching native/harness cycle counts, verified copied payloads, one changed sentinel
per cycle and verification of both clipboard generations in every cycle. Planned
copy/sentinel ownership and optional planned tab events are recorded explicitly.
No clipboard or focus change is hidden by subtracting an arbitrary total.

Retain the image digest, complete Docker flags, Node/browser versions, source and
compiled-helper hashes, all outcomes, partial owner progress, final effects, native
observer counts, sample gaps and per-step human confirmation latencies. These
latencies include IPC and page polling, and are synthetic responsiveness measures.
The native observer targets ten-millisecond sampling and reports its actual longest
gap. Shorter transitions can be missed. Xvfb, test pages and planned ASCII input do
not represent physical user behavior, arbitrary sites, native prompts or GPU desktops.

Predeclare three repeated trials for each of the 3- and 5-owner primary cohorts,
using the same immutable image and resource limits. Preserve preflights separately.
If an actual trial fails or cannot finish under those bounds, retain it as failed.
Do not widen permissions, hide events, change the workload or substitute retries to
make that trial pass. Any revised protocol requires a new source/version record.
Evaluate optional tab-switch diagnostics separately, without pooling them into the
zero-tab primary acceptance count. Pure checks run with
`node --test test/virtual-editing-plan.test.js` and do not open a display.

## Predeclared response to the five-owner refusal

On `525363b` all three three-owner trials passed. The third five-owner
trial stopped one owner before its second-round click, with a shared
`RESOURCE_BUSY` refusal. Other owners continued. This is an incomplete
workload even though it was correctly stopped before dispatch. Keep
that series and the two optional tab-switch trials intact.

Test whether waiting for **two** spare shared units before reading an
ordinary visual frame when at least three clients are connected can
address the overlap. The extension can settle two ordinary reads at
once. Keep the existing one-unit owner margin, debit only the actual
frame cost, keep the same refill deadlines and never hold a reserved
credit or queue input. Extra connections could slow a read-only burst.
A deterministic interleaving must show that only the later frame waits
while both independent inputs can pass their ordinary checks.

Run three fresh pairs with five owners in automatic mode, alternating
order starting with the control. Use `525363b` as control and the same
1,280 MiB, two-CPU, private network-disabled setup on both sides. Require
all 120 candidate effects, every observer check and no lost agent, with
median workload time at most 20% above the control. Require three more
successful three-owner trials for the candidate. An unsuccessful control
remains in the timing comparison. If the outcome or latency bar fails,
do not retain the change on the strength of a unit test. If both sides
pass, report the tie and limit any claim to the deterministic race.

## Results

The [20-run ledger](results/virtual-editing.json) records synthetic
human edits and independent MCP owners on Chrome 159.0.8154.6, Linux
arm64, Node 24.24.0 and private Xvfb. The images used the offline
[base and overlay procedure](VIRTUAL-DESKTOP.md#mixed-workloads-and-capture-admission)
with the two experiment files `experiments/takeover-scope.mjs` and
`experiments/report-output.mjs` and the helper compiled with
`gcc -O2 -Wall -Wextra`. Both comparison copies had 131 verified files.
Only `src/native-host.js` and `src/attention-firewall.js` differed.
The ledger includes source and binary hashes, container settings, sample
gaps and every observer result. Draft text was compared locally and omitted.

| Revision and cohort | Trials passed | Effects | Editing steps | Planned tab switches | Median workload, ms | Editing step p95, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `ef7b32e` preflights, mixed sizes | 3/3 | 88/88 | 256 | 9 | 9,016 | 202 |
| `525363b` three owners | 3/3 | 72/72 | 288 | 0 | 9,000 | 201 |
| `525363b` five owners | 2/3 | 113/120 | 488 | 0 | 20,003 | 203 |
| `525363b` optional switching, both sizes | 2/2 | 64/64 | 184 | 23 | 11,512 | 202 |
| `525363b` five-owner paired control | 3/3 | 120/120 | 336 | 0 | 14,006 | 203 |
| `11afecf` five-owner paired candidate | 3/3 | 120/120 | 336 | 0 | 14,012 | 203 |
| `11afecf` three-owner candidate | 3/3 | 72/72 | 216 | 0 | 9,007 | 203 |

The third initial five-owner run completed 33 of 40 effects. A shared
rate refusal before dispatch stopped one owner after one effect. The
other four completed their eight effects each. No input was replayed.
Across the ledger the observer recorded zero unexpected pointer,
clipboard, focus, foreground or tab changes. Each verified clipboard
generation and both human fields matched. Scheduled copies, sentinel
rotations and tab changes are counted separately. Step p95 pools
all step latencies within a row by nearest rank. The longest sample
gap was 50 ms. Brief disruptions could escape sampling.

The paired comparison was a tie on task completion. The candidate
median increased by 6 ms, within the predeclared tolerance. Retain
the narrower [admission change](ADMISSION.md) for the demonstrated
[two-read interleaving](../../test/attention-firewall.test.js).
The measurements cannot establish a general reduction in refusals or
a throughput advantage. A third spender can still use the spare budget.
