# Fairness across costs and exclusive resources

The original scheduler prioritized only jobs fitting the free slots at each
claim. An older feasible job could stay outside that ranking forever. Two
SQLite connections reproduced both a three-slot request held off by a stream
of smaller jobs and a request needing two locks that became free in turn.

## Reproduction

Use Node 22.13 or newer in each revision. Run

```sh
node experiments/fleet-fairness.mjs
node --test test/fleet-fairness.test.js  # from 31440bc onward
```

The [recorded results](results/fleet-fairness.json) include the scheduler and
fixture digests. Both runs used exactly the same fixture and Node 24.18.0.
It creates a new temporary database for each trial. It changes the clock
only inside the standalone process and verifies no duplicate claim, conflicting
lock or over-capacity admission. Durations are **virtual seconds**. A value
measures a scheduling decision, independent of machine speed. Browser memory,
model cost and real service throughput are outside this test.

A capacity of three starts with two occupied slots releasing at seconds 1 and 2.
All jobs have the same priority. Arrivals continue for 60 seconds. The weighted
case adds a three-second single-slot job every second. Its target needs all
three slots. The lock case alternates jobs needing A or B. Its target needs
both. Every other second an independent job asks for C. The control uses only
cost-one jobs without locks. The simulation drains every queue after arrivals
stop and includes successful, late and initially blocked work.

| Case | Completed | Target wait | All-job p95 wait | Last finish | Idle slot-seconds |
| --- | ---: | ---: | ---: | ---: | ---: |
| Weighted | 63 | 62 → 32 | 0 → 5 | 65 → 65 | 3 → 3 |
| Alternating locks | 92 | 61 → 31 | 0 → 4 | 64 → 64 | 8 → 8 |
| Ordinary | 63 | 0 → 0 | 1 → 1 | 63 → 63 | 3 → 3 |

Each pair goes from `247be4c` to `31440bc`. The independent C stream had zero
wait in both versions. The two slow requests started before arrivals ended
with the new scheduler. Some later jobs waited longer. Total completion time
and idle slot-seconds stayed the same here. Other durations or priority mixes
can produce idle periods while active holders drain.

This change targets the generic Fleet API. The bundled collection worker
submits unit cost and no named locks. See [the claim rules](FLEET.md) and
[separate browser pool measurements](FLEET-SOAK.md).
