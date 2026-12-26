// Start the real runtime and hold SQLite from a second connection. The
// disposable bridge only acknowledges the environment probe. No worker runs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { ExecutionQueue } from '../src/execution-queue.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const root = await mkdtemp(join(tmpdir(), 'al-job-lock-'));
const directory = join(root, 'jobs');
const environment = randomUUID();
const config = join(root, 'runtime.json');
const queue = new ExecutionQueue(directory, root, environment, true, 'browser');
const client = new Client({ name: 'browser-job-pressure', version: '1' });
const call = (name, args = {}) =>
  client.callTool({ name: 'runtime_' + name, arguments: args }, undefined, { timeout: 10000 });
let handshake,
  probes = 0;
const server = createServer((socket) => {
  createInterface({ input: socket }).on('line', (line) => {
    const { id, op } = JSON.parse(line);
    assert.equal(op, '__hello');
    probes++;
    socket.once('close', handshake.resolve);
    const result = { protocol: 2, journal: true, browserEnvironmentId: environment };
    socket.write(JSON.stringify({ id, result }) + '\n');
  });
});
const rows = [];
try {
  server.listen(join(root, 'browser.sock'));
  await once(server, 'listening');
  await writeFile(config, JSON.stringify({ browser: { queue: directory } }), { mode: 0o600 });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(source, 'src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: root },
      stderr: 'pipe',
    }),
  );
  for (const lock of ['writer', 'reader']) {
    for (const pause of [true, false]) {
      const id = randomUUID();
      handshake = Promise.withResolvers();
      const before = probes;
      queue.db.exec(lock === 'writer' ? 'BEGIN IMMEDIATE' : 'BEGIN; SELECT id FROM job');
      let released = false;
      let check;
      const submission = call('browser_submit', {
        id,
        workflow: { url: 'https://example.test/', steps: [{ action: 'observe' }] },
      });
      try {
        await Promise.race([
          handshake.promise,
          submission.then(() => {
            throw Error('Job settled without the expected probe');
          }),
        ]);
        await delay(60);
        if (pause) {
          attentionControl('pause', root);
          attentionControl('resume', root);
        }
        const began = performance.now();
        check = call('status').then((reply) => ({
          statusMs: Math.round(performance.now() - began),
          beforeRelease: !released,
          statusOk: !reply.isError,
        }));
        await delay(400);
      } finally {
        queue.db.exec('ROLLBACK');
        released = true;
      }
      const result = await submission;
      const count = queue.db.prepare('SELECT count(*) AS n FROM job WHERE id=?').get(id).n;
      const row = {
        lock,
        pause,
        probes: probes - before,
        code: result.isError ? (result.structuredContent?.code ?? 'ERROR') : 'ACCEPTED',
        queued: count,
        ...(await check),
      };
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
  for (const row of rows) {
    assert.equal(row.probes, 1);
    assert(row.statusOk);
    assert.equal(row.queued, row.pause ? 0 : 1);
    assert.equal(row.code, row.pause ? 'OPERATION_CANCELLED' : 'ACCEPTED');
    assert(row.beforeRelease, 'Status was blocked by the queue transaction');
  }
} finally {
  await client.close();
  await new Promise((done) => server.close(done));
  queue.close();
  await rm(root, { recursive: true, force: true });
}
