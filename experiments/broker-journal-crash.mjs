import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { openBrokerStore } from '../src/broker-store.js';

const source = await readFile(new URL('../src/broker-store.js', import.meta.url), 'utf8');
const root = await mkdtemp(join(tmpdir(), 'al-journal-crash-'));
const crash = "process.kill(process.pid, 'SIGKILL');";
const cases = [
  {
    operation: 'open',
    anchor: 'if (markOpened) markOpenedStatement.run(session);',
    afterCrash: { opened: 0, verified: 0, receipt: null },
  },
  {
    operation: 'close',
    anchor: 'if (update.run(state, id).changes && sessionToClose) clearOpened.run(sessionToClose);',
    afterCrash: { opened: 1, verified: 1, receipt: 'RUNNING' },
  },
];
const results = [];
try {
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n');
  await mkdir(join(root, 'extension'));
  await cp(new URL('../extension/errors.js', import.meta.url), join(root, 'extension/errors.js'));
  for (const { operation, anchor, afterCrash } of cases) {
    assert.equal(source.split(anchor).length, 2);
    const dir = join(root, operation);
    await mkdir(dir, { mode: 0o700 });
    const modulePath = join(dir, 'broker-store.mjs');
    await writeFile(modulePath, source.replace(anchor, `${anchor}\n          ${crash}`));
    let store = await openBrokerStore(dir);
    const { session } = store.resolveSession('synthetic-session', 'synthetic-browser');
    try {
      if (operation === 'close') {
        const open = store.start(session, 'already-open', 'open', true);
        store.finish(open, 'COMPLETED');
      }
    } finally {
      store.close();
    }

    const worker = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { openBrokerStore } = await import(process.argv[1]);
const [directory, session, operation] = process.argv.slice(2);
const store = await openBrokerStore(directory);
if (operation === 'close') {
  const requestId = store.start(session, 'close', 'close');
  store.finish(requestId, 'COMPLETED', session);
} else store.start(session, 'new-open', 'open', true);`,
        pathToFileURL(modulePath).href,
        dir,
        session,
        operation,
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    const [exitCode, signal] = await once(worker, 'exit');
    assert.deepEqual({ exitCode, signal }, { exitCode: null, signal: 'SIGKILL' });
    // Open writable so SQLite can recover the hot rollback journal if needed.
    const journal = new DatabaseSync(join(dir, 'operations.sqlite'));
    let durable;
    try {
      const marker = journal
        .prepare('SELECT opened, verified_open FROM sessions WHERE session=?')
        .get(session);
      durable = {
        opened: marker.opened,
        verified: marker.verified_open,
        receipt:
          journal.prepare('SELECT state FROM operations WHERE op=?').get(operation)?.state ?? null,
      };
      assert.deepEqual(durable, afterCrash);
    } finally {
      journal.close();
    }

    store = await openBrokerStore(dir);
    try {
      const reconciled = store.list().find((row) => row.op === operation)?.state ?? null;
      assert.equal(reconciled, operation === 'close' ? 'OUTCOME_UNKNOWN' : null);
      results.push({ operation, childTerminated: signal, durable, reconciled });
    } finally {
      store.close();
    }
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
