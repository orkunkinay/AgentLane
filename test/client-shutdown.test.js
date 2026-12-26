import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test(
  'close cancels an active recovery loop while allowing a later explicit call',
  { timeout: 5000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'al-client-stop-'));
    const source = `
    import assert from 'node:assert/strict';
    import net from 'node:net';
    import { createInterface } from 'node:readline';
    import { join } from 'node:path';
    import { BrowserClient } from ${JSON.stringify(new URL('../src/client.js', import.meta.url).href)};
    const client = new BrowserClient({ environment: 'fixture', ephemeral: true });
    const seen = [];
    let first = true;
    const server = net.createServer((socket) => {
      createInterface({ input: socket }).on('line', (line) => {
        const request = JSON.parse(line);
        seen.push(request.op);
        const result = request.op === '__hello'
          ? { protocol: 2, collaboration: true, journal: !first, browserEnvironmentId: 'fixture' }
          : { id: 'owned' };
        socket.write(JSON.stringify({ id: request.id, result }) + '\\n');
      });
      if (first) socket.once('close', () => { first = false; client.close(); });
    });
    await new Promise((resolve) => server.listen(join(process.env.AGENTLANE_STATE_DIR, 'browser.sock'), resolve));
    try {
      await assert.rejects(client.call('open'), (error) => error.details?.code === 'OPERATION_CANCELLED' && !error.details.mayHaveExecuted);
      assert.deepEqual(seen, ['__hello']);
      assert.deepEqual(await client.call('open'), { id: 'owned' });
      assert.deepEqual(seen, ['__hello', '__hello', 'open']);
      console.log(JSON.stringify({ seen, cancelled: true, reused: true }));
    } finally {
      client.close();
      await new Promise((resolve) => server.close(resolve));
    }
  `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
      env: { ...process.env, AGENTLANE_STATE_DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(async () => {
      if (child.exitCode === null) child.kill('SIGKILL');
      await rm(dir, { recursive: true, force: true });
    });
    let output = '',
      error = '';
    child.stdout.setEncoding('utf8').on('data', (part) => {
      output += part;
    });
    child.stderr.setEncoding('utf8').on('data', (part) => {
      error += part;
    });
    const [code] = await once(child, 'close');
    assert.equal(code, 0, error);
    assert.deepEqual(JSON.parse(output), {
      seen: ['__hello', '__hello', 'open'],
      cancelled: true,
      reused: true,
    });
  },
);
