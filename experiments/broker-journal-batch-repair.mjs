import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrokerStore } from '../src/broker-store.js';

const samples = { individual: [], batch: [] };
for (const mode of ['individual', 'batch', 'batch', 'individual']) {
  const root = await mkdtemp(join(tmpdir(), 'al-receipt-repair-'));
  let store;
  try {
    store = await openBrokerStore(root);
    for (let trial = 0; trial <= 5; trial++) {
      const receipts = new Map();
      const closures = new Set();
      for (let index = 0; index < 64; index++) {
        const session = `fixture-${index}`;
        const id = store.start(session, `receipt-${trial}-${index}`, 'click');
        receipts.set(id, { state: 'OUTCOME_UNKNOWN' });
      }
      for (let index = 0; index < 4; index++) {
        const { session } = store.resolveSession(`closure-${index}`, 'fixture');
        const open = store.start(session, `open-${trial}`, 'open', true);
        store.finish(open, 'COMPLETED');
        const close = store.start(session, `close-${trial}`, 'close');
        receipts.set(close, { state: 'OUTCOME_UNKNOWN', sessionToClose: session });
        closures.add(session);
      }
      const started = performance.now();
      if (mode === 'batch') store.reconcile(receipts, closures);
      else
        for (const [id, { state, sessionToClose }] of receipts)
          store.finish(id, state, sessionToClose);
      const elapsedMs = performance.now() - started;
      const repaired = store.list().filter(({ id }) => receipts.has(id));
      assert.equal(repaired.length, 68);
      assert(repaired.every(({ state }) => state === 'OUTCOME_UNKNOWN'));
      for (let index = 0; index < 4; index++)
        assert.equal(store.resolveSession(`closure-${index}`, 'fixture').opened, 0);
      if (trial > 0) samples[mode].push(elapsedMs);
    }
  } finally {
    store?.close();
    await rm(root, { recursive: true, force: true });
  }
}
console.log(JSON.stringify({ receiptsPerTrial: 68, pairedClosures: 4, samples }, null, 2));
