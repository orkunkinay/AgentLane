import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ContainerPty } from '../src/container-pty.js';
import { openEngine } from '../src/isolated-shell.js';
import { createPtyLease, destroyPtyLease } from '../src/pty-lease.js';

const run = promisify(execFile);
const [socket, image, mode = '--after-start', workerPath] = process.argv.slice(2);
assert(
  [
    '--before-submission',
    '--delayed-create',
    '--before-start',
    '--after-start',
    '--lost-cleanup',
    '--after-remove',
  ].includes(mode),
);
const engine = await openEngine(socket, image);
if (workerPath) {
  const witness = async (id, command) => {
    // Hold the IPC channel open even before Docker attach creates a live socket.
    const released = once(process, 'message');
    process.send({ id, command });
    await released;
  };
  const pty = new ContainerPty(
    {
      ...engine,
      control: async (args) => {
        if (mode === '--delayed-create' && args[0] === 'create') await witness(null, args);
        const result = await engine.control(args);
        if (mode === '--before-start' && args[0] === 'create') await witness(result.stdout.trim());
        if (mode === '--after-remove' && args[0] === 'rm') await witness(args.at(-1));
        return result;
      },
    },
    socket,
    image,
  );
  if (mode === '--before-submission') pty.open = async () => witness(null);
  else if (mode === '--after-start') {
    const open = pty.open.bind(pty);
    pty.open = async (...args) => {
      await open(...args);
      await witness(pty.session.id);
    };
  }
  if (mode === '--after-remove') await destroyPtyLease(workerPath, pty);
  else await createPtyLease(workerPath, pty);
  throw Error('Disposable worker did not reach its gated operation.');
}

const root = await mkdtemp(join(tmpdir(), 'al-pty-crash-'));
const path = join(root, 'grant');
const env = { ...process.env, AGENTLANE_STATE_DIR: root };
let child, exited, originalId, published;
const operate = (op) =>
  run(process.execPath, ['scripts/pty-workspace.mjs', op, path, socket, image], {
    env,
    timeout: 5000,
  });
const inspect = (id) => engine.control(['inspect', '--type', 'container', id]);
async function startWorker(stage) {
  child = fork(resolve('experiments/pty-lease-crash.mjs'), [socket, image, stage, path], { env });
  exited = once(child, 'exit');
  const [started] = await Promise.race([
    once(child, 'message'),
    exited.then(([code]) => {
      throw Error('Disposable worker exited before the expected boundary: ' + code);
    }),
  ]);
  if (started.id !== null) assert.match(started.id, /^[a-f0-9]{64}$/);
  return started;
}
async function killWorker() {
  child.kill('SIGKILL');
  const [, signal] = await exited;
  assert.equal(signal, 'SIGKILL');
}
try {
  const running = mode === '--after-start' || mode === '--lost-cleanup';
  const stage = running ? '--after-start' : mode;
  const started = await startWorker(stage);
  originalId = started.id;
  if (originalId)
    assert.equal(JSON.parse((await inspect(originalId)).stdout)[0].State.Running, running);
  const concurrent = await operate('destroy').catch((error) => error);
  assert.match(concurrent.stderr, /database is locked/i);
  if (originalId)
    assert.equal(JSON.parse((await inspect(originalId)).stdout)[0].State.Running, running);
  await killWorker();
  if (mode === '--lost-cleanup') {
    assert.equal((await startWorker('--after-remove')).id, originalId);
    await killWorker();
    await assert.rejects(inspect(originalId), { stderr: /No such (container|object)/i });
  }
  let delayedCleanupRefused;
  if (mode === '--delayed-create') {
    const absent = await operate('destroy').catch((error) => error);
    assert.match(absent.stderr, /creation is unconfirmed/);
    assert((await stat(path)).isFile());
    // Complete the single withheld Engine request, then run the operator cleanup again.
    const delayed = await engine.control(started.command);
    originalId = delayed.stdout.trim();
    assert.match(originalId, /^[a-f0-9]{64}$/);
    delayedCleanupRefused = true;
  }
  const before = await stat(path);
  const began = performance.now();
  const cleanup = await operate('destroy').catch((error) => error);
  const cleanupMs = performance.now() - began;
  const containerRemoved = originalId
    ? await inspect(originalId).then(
        () => false,
        (error) => {
          assert.match(error.stderr, /No such (container|object)/i);
          return true;
        },
      )
    : null;
  const released = await stat(path).then(
    () => false,
    (error) => {
      assert.equal(error.code, 'ENOENT');
      return true;
    },
  );
  console.log(
    JSON.stringify({
      cleanupExit: cleanup.code ?? 0,
      mode,
      reservedBytes: before.size,
      containerRemoved,
      reservationReleased: released,
      concurrentToolRefused: true,
      cleanupMs,
      ...(delayedCleanupRefused ? { delayedCleanupRefused } : {}),
    }),
  );
  assert.equal(cleanup.code ?? 0, 0, cleanup.stderr);
  if (originalId) assert(containerRemoved);
  assert(released);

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
  if (originalId)
    await engine.control(['rm', '--force', originalId]).catch((error) => {
      assert.match(error.stderr, /No such (container|object)/i);
    });
  await rm(root, { recursive: true, force: true });
}
