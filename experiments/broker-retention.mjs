// Compare full-journal admission and acknowledged completion, including durable SQLite writes.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { quantile } from './benchmark/statistics.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const { openBrokerStore } = await import(pathToFileURL(join(source, 'src/broker-store.js')));
const dir = await mkdtemp(join(tmpdir(), 'al-retention-'));
let store, db;
try {
  store = await openBrokerStore(dir);
  db = new DatabaseSync(join(dir, 'operations.sqlite'));
  const pending = store.start('peer', 'pending', 'click');
  db.exec(`WITH RECURSIVE indices(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM indices WHERE i<4095)
    INSERT INTO operations SELECT 'row-'||i, 'dedupe-'||i, 'seed', 'status', 'COMPLETED', i FROM indices`);
  const start = [],
    finish = [];
  let cpu;
  for (let i = -8; i < 128; i++) {
    if (i === 0) cpu = process.cpuUsage();
    const a = performance.now();
    const id = store.start('observer', String(i), 'status');
    const b = performance.now();
    store.finish(id, 'COMPLETED');
    const c = performance.now();
    if (i >= 0) {
      start.push(b - a);
      finish.push(c - b);
    }
  }
  const { user, system } = process.cpuUsage(cpu);
  const rows = store.list();
  assert.equal(rows.length, 4096);
  assert.equal(rows.filter((r) => r.session === 'observer').length, 136);
  assert.equal(rows.find((r) => r.id === pending)?.state, 'RUNNING');
  // Simulate clock correction by advancing historical timestamps, never the host clock.
  db.exec('UPDATE operations SET created=9000000000000');
  const intent = 'a'.repeat(64);
  const action = store.start('writer', 'change', 'semanticAction', false, undefined, intent);
  store.finish(action, 'OUTCOME_UNKNOWN');
  store.finish(store.start('observer', 'later', 'status'), 'COMPLETED');
  const retained =
    db.prepare('SELECT state FROM operations WHERE id=?').get(action)?.state === 'OUTCOME_UNKNOWN';
  const reserved = !!db.prepare('SELECT 1 FROM receipt_intents WHERE operation=?').get(action);
  const stats = (values) => ({ p50Ms: quantile(values, 0.5), p95Ms: quantile(values, 0.95) });
  console.log(
    JSON.stringify({
      samples: start.length,
      admit: stats(start),
      finish: stats(finish),
      cpuMs: (user + system) / 1000,
      retained,
      reserved,
    }),
  );
  assert.ok(retained && reserved, 'Recent action and reservation must survive a clock correction');
} finally {
  db?.close();
  store?.close();
  await rm(dir, { recursive: true, force: true });
}
