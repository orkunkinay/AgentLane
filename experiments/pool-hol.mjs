import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createPoolRunner } from '../src/platform/pool.js';
import { openFleet, validateConfig } from '../src/platform/worker.js';
const root = mkdtempSync(join(tmpdir(), 'pool-hol-'));
const config = validateConfig({
  tenant: 'hol',
  origin: 'https://www.wikipedia.org',
  proxy: 'http://egress:8080',
  directory: join(root, 'q'),
  capacity: 2,
  paths: ['/'],
});
const fleet = openFleet(config, { init: true });
const durations = [240, 30, 30, 30, 30, 30, 30, 30];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function trial(kind) {
  let issued = 0,
    completed = 0,
    active = 0,
    peak = 0;
  const abort = new AbortController();
  const execute = async () => {
    const n = issued++;
    if (n >= durations.length) return { worked: false };
    active++;
    peak = Math.max(peak, active);
    await sleep(durations[n]);
    active--;
    completed++;
    return { worked: true, id: String(n), state: 'succeeded' };
  };
  const start = performance.now();
  if (kind === 'batch') {
    for (let i = 0; i < 4; i++) await Promise.all([execute(), execute()]);
  } else
    await createPoolRunner(execute)(fleet, config, {
      signal: abort.signal,
      onEvent: () => {
        if (completed === 8) abort.abort();
      },
    });
  assert.equal(completed, 8);
  assert.equal(peak, 2);
  assert.equal(active, 0);
  return performance.now() - start;
}
try {
  const results = [];
  for (let i = 0; i < 5; i++) {
    const order = i % 2 ? ['pool', 'batch'] : ['batch', 'pool'];
    const row = {};
    for (const kind of order) row[kind] = await trial(kind);
    results.push(row);
  }
  const median = (key) => results.map((r) => r[key]).sort((a, b) => a - b)[2];
  const report = {
    timestamp: new Date().toISOString(),
    node: process.version,
    fixture: 'deterministic timer executor',
    tasks: 8,
    durationsMs: durations,
    capacity: 2,
    repeats: 5,
    results,
    medianMs: { batch: median('batch'), pool: median('pool') },
    speedup: median('batch') / median('pool'),
    limits: [
      'scheduling control only',
      'no browsers or models',
      'synthetic unequal service times',
      'no cost or browser performance claim',
    ],
  };
  mkdirSync('docs/platform/results', { recursive: true });
  writeFileSync('docs/platform/results/pool-hol.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  fleet.close();
  rmSync(root, { recursive: true, force: true });
}
