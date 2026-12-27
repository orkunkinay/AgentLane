import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import {
  plan,
  extractExtension,
  stageSources,
  scenario,
  fixtureEnvironment,
} from '../experiments/personal-matrix.mjs';
import { extensionFiles } from '../scripts/extension-files.mjs';
import { archiveReaderAvailable } from '../scripts/archive-reader.mjs';

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'personal-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test('personal regression selection is explicit and fixed, with no extra script or flag', async () => {
  const list = plan([]);
  assert.equal(list.list, true);
  assert.deepEqual(list, plan(['--list']));
  const all = plan(['--run', 'all']);
  assert(!all.list);
  assert.deepEqual(all.cases, list.cases);
  assert.deepEqual(
    all.cases,
    ['authority', 'capacity', 'collaboration'].flatMap((group) => plan(['--run', group]).cases),
  );
  assert.equal(new Set(all.cases.map((x) => JSON.stringify(x))).size, 84);
  const scenarios = (group, name) =>
    plan(['--run', group])
      .cases.filter(({ script }) => script === 'experiments/' + name + '.mjs')
      .map((x) => x.flags);
  assert.deepEqual(scenarios('authority', 'browser-creation-return'), [
    ['--return'],
    ['--draft'],
    ['--select'],
    ['--draft', '--rules'],
    ['--active', '--rules'],
    ['--select', '--rules'],
    ['--select', '--guarded'],
  ]);
  assert.deepEqual(scenarios('authority', 'browser-preparation-takeover'), [
    [],
    ['--changed-page'],
    ['--cleanup'],
  ]);
  assert.deepEqual(scenarios('authority', 'browser-close-unknown'), [
    ['--restart'],
    ['--stall-detach'],
  ]);
  assert.deepEqual(scenarios('capacity', 'browser-close-unknown'), [
    ['--stdio', '--stall', '--restart'],
  ]);
  assert.deepEqual(scenarios('capacity', 'browser-opening-disconnect'), [[]]);
  assert.deepEqual(scenarios('capacity', 'browser-tab-deadline'), [
    ['--lookup'],
    ['--create'],
    ['--attach'],
    ['--update'],
    ['--rules'],
  ]);
  assert.deepEqual(scenarios('capacity', 'browser-rule-reply'), [
    ['--install'],
    ['--pending-install'],
    ['--release'],
    ['--pending-release'],
  ]);
  assert(
    plan(['--run', 'authority']).cases.some(
      (c) => c.script === 'experiments/browser-account-change.mjs',
    ),
  );
  assert.deepEqual(
    plan(['--run', 'authority'])
      .cases.filter(({ script }) => script === 'experiments/browser-scoped-handoff-exit.mjs')
      .map((x) => x.flags),
    [['--focused'], ['--selected', '--restart'], ['--close', '--during-receipt', '--restart']],
  );
  assert.deepEqual(
    plan(['--run', 'authority'])
      .cases.filter(({ script }) => script === 'experiments/browser-access-storage.mjs')
      .map((x) => x.flags),
    [[], ['--restrict'], ['--interrupt'], ['--restrict', '--interrupt']],
  );
  assert(
    plan(['--run', 'authority']).cases.some(
      (c) => c.script === 'experiments/browser-stop-restart.mjs',
    ),
  );
  assert.deepEqual(
    plan(['--run', 'authority'])
      .cases.filter(({ script }) => script === 'experiments/browser-open-takeover.mjs')
      .map((x) => x.flags),
    [[], ['--stop'], ['--restart'], ['--focus']],
  );
  assert(
    plan(['--run', 'capacity']).cases.some(
      (c) => c.script === 'experiments/browser-open-order.mjs',
    ),
  );
  assert.deepEqual(
    all.cases
      .filter(({ script }) => script === 'experiments/browser-restart-move.mjs')
      .map((x) => x.flags),
    [[], ['--lookup-failure'], ['--interrupted-recovery'], ['--checkpoint-failure']],
  );
  for (const { script, flags } of all.cases) {
    assert.match(script, /^experiments\/[a-z0-9-]+\.mjs$/);
    const source = await readFile(script, 'utf8');
    assert(!/headed:\s*true\b/.test(source));
    for (const flag of flags) {
      assert.match(flag, /^--[a-z0-9-]+$/);
      assert.doesNotMatch(flag, /headed|observer|physical|manual-handback|automatic/);
      assert(source.includes(flag));
    }
  }
  for (const args of [
    ['--run'],
    ['all'],
    ['--run', '__proto__'],
    ['--run', 'constructor'],
    ['--run', '../other'],
    ['--run', 'all', '--headed'],
    ['--list', '--run', 'all'],
  ])
    assert.throws(() => plan(args), /Use --list/);
});

test('matrix children receive only fixture settings even with a configured human environment', () => {
  const settings = fixtureEnvironment('/stage', '/private-home', {
    PATH: '/bin',
    HOME: '/original',
    TMPDIR: '/original',
    NODE_OPTIONS: '--trace-warnings',
    AGENTLANE_HEADED: '0',
    AGENTLANE_CHROME: '/original',
    AGENTLANE_OBSERVER: '1',
    AGENTLANE_TEST_SOURCE: '/original',
    AGENTLANE_TEST_EXTENSION: '/original',
    AGENTLANE_STATE_DIR: '/original',
    PLAYWRIGHT_BROWSERS_PATH: '/cache',
    FORWARDED_SECRET: 'private',
  });
  assert.deepEqual(settings, {
    PATH: '/bin',
    LANG: 'en_US.UTF-8',
    HOME: '/private-home',
    TMPDIR: '/private-home',
    PLAYWRIGHT_BROWSERS_PATH: '/cache',
    AGENTLANE_TEST_EXTENSION: '/stage/extension',
  });
});

test(
  'a reviewed ZIP and exact clean source are both required',
  { skip: !archiveReaderAvailable() },
  async (t) => {
    const root = await temporary(t);
    const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
    const stage = () => mkdtemp(join(root, 'stage-'));
    const build = join(root, 'artifacts', 'chrome-store');
    const ext = join(root, 'extension');
    await mkdir(build, { recursive: true });
    await cp('extension', ext, { recursive: true });
    const version = '0.2.0';
    await writeFile(join(root, 'package.json'), JSON.stringify({ version }));
    const revision = 'a'.repeat(40);
    const zip = join(build, 'agentlane-' + version + '.zip');
    const sourceFiles = {};
    for (const name of extensionFiles) sourceFiles[name] = digest(await readFile(join(ext, name)));
    const receipt = async (delta = {}) => {
      const bytes = await readFile(zip);
      const sha256 = digest(bytes);
      await writeFile(
        join(build, 'build-info.json'),
        JSON.stringify({
          version,
          sha256,
          bytes: bytes.length,
          sourceCommit: revision,
          sourceDirty: false,
          sourceFiles,
          files: extensionFiles,
          ...delta,
        }),
      );
      return sha256;
    };
    execFileSync('zip', ['-Xq', zip, ...extensionFiles], { cwd: ext });
    const expected = await receipt();
    const dest = await stage();
    assert.equal(await extractExtension(root, dest, revision), expected);
    assert.deepEqual(
      await readFile(join(dest, 'extension/worker.js')),
      await readFile(join(ext, 'worker.js')),
    );
    // Import from a staged source release, where the checkout's scripts/
    // directory cannot mask a missing dependency of the browser fixtures.
    const files = [];
    for (const path of ['experiments/stage-fixture.mjs', 'scripts/extension-files.mjs']) {
      const bytes = await readFile(path);
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), bytes);
      files.push({ path, sha256: digest(bytes) });
    }
    await mkdir(join(root, 'node_modules'));
    await writeFile(
      join(root, 'source-provenance.json'),
      JSON.stringify({ sourceCommit: revision, sourceDirty: false, files }),
    );
    const release = await stage();
    await stageSources(root, release);
    const fixture = await import(pathToFileURL(join(release, 'experiments/stage-fixture.mjs')));
    assert.equal(typeof fixture.stageExtension, 'function');
    for (const change of [
      { sourceDirty: true },
      { sourceCommit: 'd'.repeat(40) },
      { sha256: '1'.repeat(64) },
      { files: extensionFiles.slice(1) },
      { sourceFiles: { ...sourceFiles, 'setup.js': null } },
    ]) {
      await receipt(change);
      await assert.rejects(extractExtension(root, await stage(), revision));
    }
    await receipt();
    await writeFile(join(ext, 'worker.js'), '// stale');
    await assert.rejects(extractExtension(root, await stage(), revision), /reviewed source/);
    await cp('extension/worker.js', join(ext, 'worker.js'));
    await writeFile(join(ext, 'extra.js'), '// unexpected');
    execFileSync('zip', ['-Xq', zip, 'extra.js'], { cwd: ext });
    await receipt();
    await assert.rejects(extractExtension(root, await stage(), revision), /reviewed source/);
    await rm(zip);
    execFileSync('zip', ['-Xq', zip, ...extensionFiles.slice(0, -1)], { cwd: ext });
    await receipt();
    await assert.rejects(extractExtension(root, await stage(), revision), /Missing/);
    await rm(zip);
    await symlink(join(ext, 'worker.js'), zip);
    await assert.rejects(extractExtension(root, await stage(), revision), /regular files/);
  },
);

test('the personal runner retains failures without replay and bounds timeout and cancellation', async (t) => {
  const dir = await temporary(t);
  const item = plan(['--run', 'authority']).cases[0];
  const file = join(dir, item.script);
  await mkdir(join(dir, 'experiments'));
  const controller = new AbortController();
  await writeFile(file, 'process.stderr.write("x".repeat(90000));process.exitCode=3');
  const { receipt, diagnostic } = await scenario(dir, item, dir, controller.signal);
  assert.equal(receipt.result, 'failed');
  assert.equal(receipt.exitCode, 3);
  assert.equal(diagnostic.length, 65536);
  assert(!JSON.stringify(receipt).includes('xxxx'));
  await writeFile(file, 'setInterval(()=>{},1000)');
  const slow = await scenario(dir, item, dir, controller.signal, 150);
  assert.equal(slow.receipt.result, 'timeout');
  const pending = scenario(dir, item, dir, controller.signal);
  controller.abort();
  assert.equal((await pending).receipt.result, 'cancelled');
  assert.equal((await scenario(dir, item, dir, controller.signal)).receipt.elapsedMs, 0);
});

test('scenario supervision preserves ordinary exit and signal receipts', async (t) => {
  const dir = await temporary(t);
  const item = { script: 'fixture.mjs', flags: [] };
  const signal = new AbortController().signal;
  await writeFile(join(dir, item.script), 'process.exitCode=0');
  const passed = await scenario(dir, item, dir, signal);
  assert.equal(passed.receipt.result, 'passed');
  assert.equal(passed.receipt.exitCode, 0);
  assert.equal(passed.receipt.signal, null);
  await writeFile(join(dir, item.script), "process.kill(process.pid,'SIGTERM')");
  const signalled = await scenario(dir, item, dir, signal);
  assert.equal(signalled.receipt.result, 'failed');
  assert.equal(signalled.receipt.exitCode, null);
  assert.equal(signalled.receipt.signal, 'SIGTERM');
});

test(
  'private supervisor stops on control-channel loss and rejects standalone invocation',
  { timeout: 20000 },
  async (t) => {
    const dir = await temporary(t);
    const helper = fileURLToPath(
      new URL('../experiments/scenario-supervisor.mjs', import.meta.url),
    );
    const target = join(dir, 'fixture.mjs');
    await writeFile(
      target,
      "process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)",
    );
    assert.throws(
      () => execFileSync(process.execPath, [helper], { stdio: 'pipe' }),
      (error) => error.status === 1 && error.stdout.length === 0,
    );
    const child = spawn(process.execPath, [helper, target], {
      cwd: dir,
      env: fixtureEnvironment(dir, dir),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    t.after(() => {
      if (child.connected) child.disconnect();
    });
    const closed = new Promise((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })),
    );
    child.on('message', (message) => {
      if (message.type === 'ready') child.send({ type: 'start' });
    });
    await new Promise((resolve, reject) => {
      child.stdout.once('data', resolve);
      child.once('error', reject);
    });
    child.disconnect();
    assert.deepEqual(await closed, { code: null, signal: 'SIGKILL' });
  },
);
