import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBrokerStore } from '../src/broker-store.js';

const source = await readFile(new URL('../src/broker-store.js', import.meta.url), 'utf8');
const anchor = '    const generation = randomUUID();';
const openAnchor = '    const db = new DatabaseSync(path);';
assert.equal(source.split(anchor).length, 2);
assert.equal(source.split(openAnchor).length, 2);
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

  const directory = join(root, 'read-only startup');
  await mkdir(directory, { mode: 0o700 });
  const journal = join(directory, 'operations.sqlite');
  const modulePath = join(directory, 'broker-store.mjs');
  await writeFile(
    modulePath,
    source.replace(
      openAnchor,
      "    const db = new DatabaseSync(path, { readOnly: name === 'operations.sqlite' });",
    ),
  );
  let store = await openBrokerStore(directory);
  const { session } = store.resolveSession('startup-owner', 'synthetic-browser');
  const completed = store.start(session, 'known-save', 'click');
  store.finish(completed, 'COMPLETED');
  const interrupted = store.start(session, 'pending-save', 'click');
  store.close();

  const before = await readFile(journal);
  const readOnly = await import(pathToFileURL(modulePath).href);
  await assert.rejects(readOnly.openBrokerStore(directory), /readonly|read-only/i);
  assert.deepEqual(await readFile(journal), before);

  store = await openBrokerStore(directory);
  try {
    const stored = new Map(store.list().map(({ id, state }) => [id, state]));
    assert.equal(stored.get(completed), 'COMPLETED');
    assert.equal(stored.get(interrupted), 'OUTCOME_UNKNOWN');
    results.push({
      mode: 'read-only startup',
      preservedJournalBytes: true,
      recoveredCompleted: stored.get(completed),
      recoveredInterrupted: stored.get(interrupted),
    });
  } finally {
    store.close();
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
