import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBrokerStore } from '../src/broker-store.js';

const source = await readFile(new URL('../src/broker-store.js', import.meta.url), 'utf8');
const anchor = '    const generation = randomUUID();';
assert.equal(source.split(anchor).length, 2);
const root = await mkdtemp(join(tmpdir(), 'al-journal-storage-'));
const results = [];
try {
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n');
  await mkdir(join(root, 'extension'));
  await cp(new URL('../extension/errors.js', import.meta.url), join(root, 'extension/errors.js'));
  const faults = [
    {
      mode: 'read-only',
      setup: "db.exec('PRAGMA query_only=ON');",
      pattern: /readonly|read-only/i,
    },
    {
      mode: 'page limit',
      setup:
        "db.exec('PRAGMA max_page_count=' + db.prepare('PRAGMA page_count').get().page_count);",
      pattern: /full/i,
    },
  ];
  for (const { mode, setup, pattern } of faults) {
    const dir = join(root, mode);
    await mkdir(dir, { mode: 0o700 });
    const modulePath = join(dir, 'broker-store.mjs');
    await writeFile(modulePath, source.replace(anchor, `    ${setup}\n${anchor}`));
    let store = await openBrokerStore(dir);
    const { session } = store.resolveSession('synthetic-session', 'synthetic-browser');
    const completed = store.start(session, 'known-effect', 'click');
    store.finish(completed, 'COMPLETED');
    store.close();

    const limited = await import(pathToFileURL(modulePath).href);
    store = await limited.openBrokerStore(dir);
    let admitted = 0;
    let refusal;
    try {
      for (; admitted < 256; admitted++) {
        let id;
        try {
          id = store.start(session, 'fixture-' + admitted, 'screenshot');
        } catch (error) {
          refusal = error;
          break;
        }
        store.finish(id, 'FAILED');
      }
      assert.match(refusal?.message ?? '', pattern);
      const rows = store.list();
      assert.equal(rows.length, admitted + 1);
      assert.equal(rows.find(({ id }) => id === completed)?.state, 'COMPLETED');
      assert.equal(rows.filter(({ state }) => state === 'RUNNING').length, 0);
    } finally {
      store.close();
    }

    store = await openBrokerStore(dir);
    try {
      const id = store.start(session, 'recovered', 'screenshot');
      store.finish(id, 'COMPLETED');
      results.push({ mode, admittedBeforeRefusal: admitted, strandedReceipts: 0, resumed: true });
    } finally {
      store.close();
    }
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
