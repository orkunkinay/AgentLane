import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { issueDisplay } from '../src/display-lease.js';
import { openEngine } from '../src/isolated-shell.js';
import { VirtualDisplay } from '../src/virtual-display.js';

const [socket, image, mode = '--after-run', workerPath] = process.argv.slice(2);
assert(['--after-run', '--before-submission', '--delayed-run'].includes(mode));
const engine = await openEngine(socket, image);
if (workerPath) {
  const hold = async (details) => {
    const released = once(process, 'message');
    process.send(details);
    await released;
  };
  if (mode === '--before-submission') VirtualDisplay.prototype.open = () => hold({});
  await issueDisplay(
    workerPath,
    {
      ...engine,
      control: async (args) => {
        if (args[0] === 'run' && mode === '--delayed-run') await hold({ command: args });
        const result = await engine.control(args);
        if (args[0] === 'run') await hold({ id: result.stdout.trim() });
        return result;
      },
    },
    image,
    socket,
  );
  throw Error('Fixture did not reach the display provisioning boundary.');
}

const root = await mkdtemp(join(tmpdir(), 'al-display-crash-'));
const path = join(root, 'lease');
const env = { ...process.env, AGENTLANE_STATE_DIR: root };
const operate = (op) =>
  promisify(execFile)(
    process.execPath,
    ['scripts/display-workspace.mjs', op, path, socket, image],
    {
      env,
      timeout: 10000,
    },
  );
let child, exited, id, published;
try {
  child = fork(resolve('experiments/display-lease-crash.mjs'), [socket, image, mode, path], {
    env,
  });
  exited = once(child, 'exit');
  const [held] = await Promise.race([
    once(child, 'message'),
    exited.then(([code]) => {
      throw Error('Fixture creator exited before its witness: ' + code);
    }),
  ]);
  id = held.id;
  if (id) assert.match(id, /^[a-f0-9]{64}$/);
  const competing = await operate('destroy').catch((error) => error);
  assert.match(competing.stderr, /database is locked/i);
  child.kill('SIGKILL');
  assert.equal((await exited)[1], 'SIGKILL');
  let unknownCreationPreserved;
  if (mode === '--delayed-run') {
    const absent = await operate('destroy').catch((error) => error);
    assert.match(absent.stderr, /creation is unconfirmed/);
    assert((await stat(path)).isFile());
    const received = await engine.control(held.command);
    id = received.stdout.trim();
    assert.match(id, /^[a-f0-9]{64}$/);
    unknownCreationPreserved = true;
  }
  const reservedBytes = (await stat(path)).size;
  const start = performance.now();
  const destroyed = await operate('destroy').catch((error) => error);
  const cleanupMs = performance.now() - start;
  const released = await stat(path).then(
    () => false,
    (error) => {
      assert.equal(error.code, 'ENOENT');
      return true;
    },
  );
  const containerRemoved = id
    ? await engine.control(['inspect', '--type', 'container', id]).then(
        () => false,
        (error) => {
          assert.match(error.stderr, /No such (container|object)/i);
          return true;
        },
      )
    : null;
  console.log(
    JSON.stringify({
      mode,
      cleanupExit: destroyed.code ?? 0,
      released,
      containerRemoved,
      reservedBytes,
      cleanupMs,
      concurrentDestroyRefused: true,
      unknownCreationPreserved,
    }),
  );
  assert.equal(destroyed.code ?? 0, 0, destroyed.stderr);
  assert.equal(released, true);
  if (id) assert.equal(containerRemoved, true);
  await operate('create');
  published = true;
  await operate('destroy');
  published = false;
  console.log(JSON.stringify({ samePathReused: true }));
} finally {
  if (child?.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await exited;
  }
  if (published) await operate('destroy');
  if (id)
    await engine.control(['rm', '--force', id]).catch((error) => {
      assert.match(error.stderr, /No such (container|object)/i);
    });
  await rm(root, { recursive: true, force: true });
}
