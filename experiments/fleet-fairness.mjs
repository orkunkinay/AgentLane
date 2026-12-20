// Run only as a disposable process. Virtual time changes Date.now during each
// trial; the queue, its two connections and all admission decisions are real.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fleet } from '../src/platform/fleet.js';
import { createReportOutput, gitText } from './report-output.mjs';

const capacity = 3;
const horizon = 60;
export function trial(kind) {
  assert.ok(['weighted', 'locks', 'ordinary'].includes(kind));
  const root = mkdtempSync(join(tmpdir(), 'al-fairness-'));
  const args = [join(root, 'queue'), 'test', 'a'.repeat(64)];
  const clock = Date.now;
  let tick = 0,
    turns = 0,
    peakCost = 0,
    used = 0,
    incumbent,
    peer;
  const active = new Map(),
    started = new Set(),
    completed = new Set();
  const waits = [],
    unrelated = [];
  let targetWait;
  Date.now = () => 1700000000000 + tick * 1000;
  try {
    incumbent = Fleet.init(...args, { capacity, leaseMs: 15000 });
    peer = new Fleet(...args);
    const locks = kind === 'locks';
    const submit = (id, duration, resources = [], cost = 1) => {
      incumbent.submit({
        id,
        resources,
        cost,
        payload: { duration, resources, cost, arrived: tick },
      });
    };
    const fill = () => {
      for (;;) {
        const i = turns++ % 2;
        const lease = (i ? peer : incumbent).claim({ workerId: 'w' + i, capacity });
        if (!lease) break;
        const {
          id,
          payload: { duration, resources, arrived },
        } = lease;
        assert(!started.has(id), 'duplicate');
        started.add(id);
        for (const { lease: other } of active.values())
          assert(!other.payload.resources.some((name) => resources.includes(name)), 'overlap');
        active.set(id, { lease, end: tick + duration });
        const wait = tick - arrived;
        waits.push(wait);
        if (id === 'target') targetWait = wait;
        if (id.startsWith('peer')) unrelated.push(wait);
      }
    };
    submit('first', 1, locks ? ['a'] : []);
    submit('second', 2, locks ? ['b'] : []);
    fill();
    submit('target', 3, locks ? ['a', 'b'] : [], kind === 'weighted' ? 3 : 1);
    for (; tick < 120; tick++) {
      for (const [id, { lease, end }] of active) {
        if (end !== tick) continue;
        peer.finish(lease, 'succeeded');
        completed.add(id);
        active.delete(id);
      }
      if (tick < horizon) {
        if (locks) {
          if (tick) submit('next' + tick, 2, tick % 2 ? ['a'] : ['b']);
          if (tick % 2 === 0) submit('peer' + tick, 2, ['c']);
        } else submit('next' + tick, 3);
      }
      fill();
      const cost = [...active.values()].reduce((n, { lease }) => n + lease.payload.cost, 0);
      assert(cost <= capacity);
      used += cost;
      peakCost = Math.max(peakCost, cost);
      if (tick >= horizon && !active.size) break;
    }
    const expected = 3 + (locks ? horizon - 1 + horizon / 2 : horizon);
    assert.equal(completed.size, expected);
    assert.equal(started.size, expected);
    waits.sort((a, b) => a - b);
    return {
      kind,
      completed: expected,
      targetWait,
      admittedDuringArrivals: targetWait < horizon,
      lastFinish: tick,
      p95Wait: waits[Math.ceil(waits.length * 0.95) - 1],
      maxWait: waits.at(-1),
      independentMaxWait: locks ? Math.max(...unrelated) : null,
      peakCost,
      used,
      idle: tick * capacity - used,
    };
  } finally {
    Date.now = clock;
    peer?.close();
    incumbent?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = createReportOutput('fleet-fairness');
  const hash = (input) => createHash('sha256').update(readFileSync(input)).digest('hex');
  const report = {
    version: 1,
    sourceCommit: gitText(['rev-parse', 'HEAD']),
    schedulerSha256: hash(new URL('../src/platform/fleet.js', import.meta.url)),
    fixtureSha256: hash(new URL(import.meta.url)),
    node: process.version,
    capacity,
    horizon,
    unit: 'virtual seconds',
    runs: [],
  };
  for (const kind of ['weighted', 'locks', 'ordinary']) {
    report.runs.push(trial(kind));
    output.write(report);
  }
  console.log(JSON.stringify(report));
}
