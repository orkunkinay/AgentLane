import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { Workspace } from '../src/workspace.js';
import { createRig } from './benchmark/rig.mjs';

assert(
  process.env.AGENTLANE_LEGACY_SOURCE,
  'Set AGENTLANE_LEGACY_SOURCE to a disposable 39c10fc checkout.',
);
const legacy = resolve(process.env.AGENTLANE_LEGACY_SOURCE);
const current = resolve('.');
const prototype = process.argv.includes('--prototype');
const controllerSource = resolve(process.env.AGENTLANE_CONTROLLER_SOURCE ?? current);
const fileController = process.argv.includes('--file-controller');
assert(!(prototype && fileController));
const legacyProtected = !fileController;
const prototypeScript = join(current, 'experiments/pause-directory-prototype.mjs');
const root = await mkdtemp(join(tmpdir(), 'al-mixed-emergency-'));
const preload = join(root, 'crash.mjs');
const writes = new Map();
const fixture = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  const peer = searchParams.get('peer');
  if (req.method === 'POST' && pathname === '/save') {
    writes.set(peer, (writes.get(peer) ?? 0) + 1);
    return res.end('Saved');
  }
  res.setHeader('content-type', 'text/html');
  res.end(
    `<button style="width:160px;height:80px" onclick="fetch('/save'+location.search,{method:'POST'})">Save</button>`,
  );
});
await new Promise((ready) => fixture.listen(0, '127.0.0.1', ready));
const origin = 'http://127.0.0.1:' + fixture.address().port;

async function connect(source, state, launcher, ...args) {
  const client = new Client({ name: 'mixed-emergency-fixture', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(source, 'src', launcher), ...args],
        env: { ...process.env, AGENTLANE_STATE_DIR: state },
        stderr: 'pipe',
      }),
    );
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}

function crashResume(state) {
  if (prototype) {
    const pause = spawnSync(process.execPath, [prototypeScript, 'pause', state], {
      timeout: 5000,
      encoding: 'utf8',
    });
    assert.equal(pause.status, 0, pause.stderr);
    const resume = spawnSync(process.execPath, [prototypeScript, 'resume', state, 'kill'], {
      timeout: 7000,
      encoding: 'utf8',
    });
    assert.equal(resume.signal, 'SIGKILL', resume.stderr);
    assert.equal(attentionControl('status', state), true);
    return;
  }
  const pause = controller(state, 'pause');
  assert.equal(pause.status, 0, pause.stderr);
  const result = controller(state, 'resume', { crash: true });
  assert.match(result.stdout, /emergency-pause-published/);
  assert.equal(result.signal, 'SIGKILL', result.stderr);
  assert.equal(attentionControl('status', state), true);
}

function controller(state, action, { crash = false, source = controllerSource } = {}) {
  return spawnSync(
    process.execPath,
    [...(crash ? ['--import', preload] : []), join(source, 'scripts/attention.mjs'), action],
    {
      timeout: 6000,
      encoding: 'utf8',
      env: {
        ...process.env,
        AGENTLANE_STATE_DIR: state,
        AGENTLANE_FIXTURE_FILE_MARKER: String(fileController),
      },
    },
  );
}

async function workspacePeers(state) {
  const directory = join(root, 'staged');
  const config = join(root, 'runtime.json');
  const workspace = new Workspace(directory, [
    { name: 'old.txt', body: 'original' },
    { name: 'new.txt', body: 'original' },
  ]);
  const clients = [];
  try {
    await writeFile(config, JSON.stringify({ workspace: directory }), { mode: 0o600 });
    for (const source of [legacy, current])
      clients.push(await connect(source, state, 'runtime-mcp.js', config));
    const results = await Promise.all(
      clients.map((client, index) =>
        client.callTool(
          {
            name: 'runtime_execute',
            arguments: {
              adapter: 'workspace',
              intent: 'edit',
              arguments: {
                name: index === 0 ? 'old.txt' : 'new.txt',
                version: 1,
                body: 'committed',
              },
            },
          },
          undefined,
          { timeout: 5000 },
        ),
      ),
    );
    const [old, upgraded] = results;
    assert.equal(Boolean(old.isError), legacyProtected, old.content[0].text);
    assert(upgraded.isError);
    assert.equal(workspace.read('old.txt').version, legacyProtected ? 1 : 2);
    assert.equal(workspace.read('new.txt').version, 1);
    return {
      legacyEditCommitted: !legacyProtected,
      upgradedEditCommitted: false,
      upgradedCode: upgraded.structuredContent?.code,
    };
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
    workspace.close();
  }
}

async function browserPeers(broker) {
  const rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: broker,
    skipOpen: true,
    timeout: 10000,
  });
  const clients = [];
  try {
    await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
    await rig.human2.locator('#origins').fill(origin);
    await rig.human2.locator('#consent').check();
    await rig.human2.locator('#prepare').click();
    await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
    await rig.human2.goto(origin + '/human-two');
    const call = (index, op, options) =>
      clients[index].callTool({ name: 'lane_' + op, arguments: options }, undefined, {
        timeout: 7000,
      });
    const prefixes =
      broker === legacy
        ? ['legacy-on-legacy', 'current-on-legacy']
        : ['legacy-on-current', 'current-on-current'];
    async function frame(index) {
      const result = await call(index, 'screenshot', {});
      assert(!result.isError, result.content[0].text);
      return JSON.parse(result.content[1].text).frame;
    }
    const previous = [];
    for (const [index, source] of [legacy, current].entries()) {
      clients.push(await connect(source, rig.bridgeState, 'mcp.js'));
      const opened = await call(index, 'open', { url: origin + '/agent?peer=' + prefixes[index] });
      assert(!opened.isError, opened.content[0].text);
      const deadline = performance.now() + 3000;
      let page;
      while (!page && performance.now() < deadline) {
        page = rig.context
          .pages()
          .find((page) => page.url() === origin + '/agent?peer=' + prefixes[index]);
        if (!page) await delay(10);
      }
      assert(page);
      await page.locator('button').waitFor();
      previous.push(await frame(index));
    }
    crashResume(rig.bridgeState);
    const olderCanWrite = broker === legacy && !legacyProtected;
    const olderFrame = olderCanWrite ? await frame(0) : previous[0];
    const olderClick = await call(0, 'click', { frame: olderFrame, x: 50, y: 40 });
    const upgradedClick = await call(1, 'click', { frame: previous[1], x: 50, y: 40 });
    assert.equal(Boolean(olderClick.isError), !olderCanWrite, olderClick.content[0].text);
    assert(upgradedClick.isError);
    if (olderCanWrite) {
      const deadline = performance.now() + 1500;
      while ((writes.get(prefixes[0]) ?? 0) === 0 && performance.now() < deadline) await delay(10);
    }
    const legacyWrites = writes.get(prefixes[0]) ?? 0;
    const upgradedWrites = writes.get(prefixes[1]) ?? 0;
    assert.equal(legacyWrites, olderCanWrite ? 1 : 0);
    assert.equal(upgradedWrites, 0);
    const workspace = broker === legacy ? await workspacePeers(rig.bridgeState) : undefined;
    let legacyResumeRefused;
    if (legacyProtected) {
      const attempted = controller(rig.bridgeState, 'resume', { source: legacy });
      assert.notEqual(attempted.status, 0);
      assert.match(attempted.stderr, /ENOTDIR|EISDIR/);
      assert.equal(attentionControl('status', rig.bridgeState), true);
      legacyResumeRefused = true;
    }
    if (prototype) {
      const resume = spawnSync(process.execPath, [prototypeScript, 'resume', rig.bridgeState], {
        timeout: 5000,
        encoding: 'utf8',
      });
      assert.equal(resume.status, 0, resume.stderr);
    } else {
      const resumed = controller(rig.bridgeState, 'resume');
      assert.equal(resumed.status, 0, resumed.stderr);
      assert.match(resumed.stdout, /Background dispatch enabled/);
    }
    for (let index = 0; index < clients.length; index++) {
      const result = await call(index, 'click', { frame: await frame(index), x: 50, y: 40 });
      assert(!result.isError, result.content[0].text);
      const expected = (index === 0 ? legacyWrites : upgradedWrites) + 1;
      const deadline = performance.now() + 1500;
      while ((writes.get(prefixes[index]) ?? 0) < expected && performance.now() < deadline)
        await delay(10);
      assert.equal(writes.get(prefixes[index]), expected);
    }
    return {
      broker: broker === legacy ? 'legacy' : 'upgraded',
      legacyWrites,
      upgradedWrites,
      legacyCode: olderClick.structuredContent?.code,
      upgradedCode: upgradedClick.structuredContent?.code,
      legacyResumeRefused,
      freshBrowserWritesVerified: true,
      workspace,
    };
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
    await rig.close();
  }
}

try {
  await writeFile(
    preload,
    `
    import fs from 'node:fs';
    import { spawnSync } from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    function interleave() {
      const pause = spawnSync(process.execPath, [process.argv[1], 'pause'], {
        env: process.env, encoding: 'utf8', timeout: 3000,
      });
      if (pause.status !== 0) throw Error(pause.stderr);
      process.stdout.write('emergency-pause-published\\n');
    }
    const original = fs.renameSync;
    fs.renameSync = function(from, to) {
      if (process.env.AGENTLANE_FIXTURE_FILE_MARKER !== 'true' ||
          !from.endsWith('/attention-paused') || !to.endsWith('/attention-last-pause'))
        return original(from, to);
      interleave();
      original(from, to);
      process.kill(process.pid, 'SIGKILL');
    };
    const remove = fs.rmdirSync;
    fs.rmdirSync = function(path) {
      if (process.env.AGENTLANE_FIXTURE_FILE_MARKER === 'true' || !path.endsWith('/attention-paused'))
        return remove(path);
      interleave();
      try { return remove(path); }
      finally { process.kill(process.pid, 'SIGKILL'); }
    };
    syncBuiltinESMExports();
  `,
    { mode: 0o600 },
  );
  console.log(
    JSON.stringify({
      marker: prototype
        ? 'directory prototype'
        : fileController
          ? 'legacy file'
          : 'directory controller',
      trials: [await browserPeers(legacy), await browserPeers(current)],
    }),
  );
} finally {
  await new Promise((done) => fixture.close(done));
  await rm(root, { recursive: true, force: true });
}
