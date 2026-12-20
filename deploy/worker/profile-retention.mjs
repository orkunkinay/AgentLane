// Run only on stdin inside a disposable worker image with a fresh /tmp tmpfs.
// Child actions and inspection are confined to that container's synthetic fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { mkdtemp, readFile, readdir, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';

async function exercise() {
  const { launchFixture } = await import('./src/platform/isolated.js');
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const server = createServer((_, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<h1>Controlled test</h1>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const control = new AbortController();
  const backend = await launchFixture({ origin, stable: true, signal: control.signal });
  const ctx = {
    signal: control.signal,
    check() {
      this.signal.throwIfAborted();
    },
    readRoles: ['heading'],
  };
  await backend.open(origin + '/', ctx);
  const state = await backend.read(ctx);
  if (state.items[0]?.name !== 'Controlled test') throw Error('No heading');
  const response = once(process, 'message');
  process.send('opened');
  const [mode] = await response;
  if (mode === 'abort') control.abort();
  await Promise.all([backend.close(), backend.close()]);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  process.send('closed');
  process.disconnect();
}

async function summarize(root) {
  const names = await readdir(root);
  const dirs = await Promise.all(names.map((name) => stat(join(root, name)).catch(() => null)));
  return {
    entries: names.length,
    profiles: names.filter((name) => name.startsWith('playwright_chromiumdev_profile-')).length,
    artifacts: names.filter((name) => name.startsWith('playwright-artifacts-')).length,
    browserHomes: names.filter((name) => name.startsWith('al-isolated-')).length,
    otherAccessible: dirs.filter((stat) => stat?.isDirectory() && stat.mode & 0o077).length,
  };
}
async function sample(mode) {
  const root = await mkdtemp('/tmp/probe-');
  const child = spawn(
    process.execPath,
    ['--input-type=module', '--eval', 'await (' + exercise.toString() + ')()'],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      cwd: '/app',
      env: { TMPDIR: root, HOME: root, PATH: process.env.PATH },
    },
  );
  let settled = false;
  const opened = Promise.withResolvers();
  const ended = new Promise((resolve) => {
    child.on('message', (event) => {
      if (event === 'opened') opened.resolve();
      if (event === 'closed') settled = true;
    });
    child.on('error', () => opened.reject(Error('Unable to start disposable child')));
    child.on('exit', (code, signal) => {
      opened.reject(Error('Child stopped before observing the synthetic document'));
      resolve({ code, signal });
    });
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 45000);
  try {
    await opened.promise;
    const live = await summarize(root);
    assert.equal(live.profiles, 1);
    if (mode === 'kill') child.kill('SIGKILL');
    else child.send(mode);
    const receipt = await ended;
    assert.equal(settled, mode !== 'kill');
    if (mode === 'kill') assert.equal(receipt.signal, 'SIGKILL');
    else assert.equal(receipt.code, 0);
    await delay(500);
    const remaining = await summarize(root);
    return { mode, joined: settled, live, remaining };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
  }
}

assert(process.platform === 'linux' && process.getuid() === 1000 && process.cwd() === '/app');
assert((await stat('/.dockerenv')).isFile());
assert(
  (await readFile('/proc/self/mountinfo', 'utf8'))
    .split('\n')
    .some((line) => line.split(' ')[4] === '/tmp' && line.includes(' - tmpfs ')),
);
assert(
  Object.values(networkInterfaces())
    .flat()
    .every((entry) => entry.internal),
);
const cases = [];
for (const mode of ['close', 'abort', 'kill']) cases.push(await sample(mode));
console.log(JSON.stringify({ schema: 1, event: 'isolated-profile-lifetime', cases }));
for (const item of cases.slice(0, 2)) assert.equal(item.remaining.entries, 0);
