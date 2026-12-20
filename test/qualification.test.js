import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { environment, plan, run, stageSources } from '../experiments/qualification.mjs';
import { scenario } from '../experiments/personal-matrix.mjs';
import { extensionFiles } from '../scripts/extension-files.mjs';
import { archiveReaderAvailable } from '../scripts/archive-reader.mjs';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'al-qual-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('qualification preserves 24 ordered historical cases plus seven explicit regressions', async () => {
  const cases = plan(['--run']).cases;
  assert.equal(cases.length, 31);
  assert.deepEqual(
    cases.map((x) => x.name),
    [
      'setup',
      'settings-authority',
      'emergency-stop',
      'browser',
      'dropdown',
      'boundaries',
      'recovery',
      'lifecycle',
      'browser-jobs',
      'human-friction',
      'reliability',
      'files',
      'demo',
      'objective',
      'semantic',
      'semantic-articles',
      'projection',
      'platform-records',
      'scoped',
      'safety',
      'scroll',
      'isolated',
      'fleet',
      'site',
      'recurring-events',
      'scroll-late-invalidation',
      'action-scope',
      'review-receipts',
      'application-receipts',
      'chrome-receipts',
      'receipt-race',
    ],
  );
  assert.deepEqual(plan().cases, plan(['--list']).cases);
  assert.deepEqual(
    cases.slice(-5).map(({ isolatedEngine, extension }) => [isolatedEngine, extension]),
    [
      [true, 'instrumented-zip-copy'],
      [true, 'locked-isolated-engine'],
      [true, 'locked-isolated-engine'],
      [false, 'instrumented-zip-copy'],
      [false, 'instrumented-zip-copy'],
    ],
  );
  assert.equal(plan().list, true);
  assert.equal(plan(['--run']).list, false);
  for (const item of cases) {
    await readFile(item.script);
    assert.deepEqual(
      item.flags,
      item.name === 'scroll-late-invalidation' ? ['--late-invalidation'] : [],
    );
  }
  for (const args of [['--run', 'all'], ['--headed'], ['--run', '--skip'], ['../script']])
    assert.throws(() => plan(args));
});

test('qualification environment drops authority, Node injection and arbitrary test settings', () => {
  const inherited = {
    PATH: '/bin',
    PLAYWRIGHT_BROWSERS_PATH: '/cache',
    HOME: '/human',
    AGENTLANE_HEADLESS: '0',
    AGENTLANE_TEST_EXTENSION: '/human',
    NODE_OPTIONS: '--import=private',
    SECRET: 'private',
  };
  for (const item of plan().cases) {
    const env = environment('/stage', '/private-home', item, inherited);
    assert.equal(env.HOME, '/private-home');
    assert.equal(env.TMPDIR, '/private-home');
    assert.equal(env.AGENTLANE_TEST_EXTENSION, '/stage/extension');
    assert.equal(env.NODE_OPTIONS, undefined);
    assert.equal(env.SECRET, undefined);
    assert.equal(env.AGENTLANE_HEADLESS, undefined);
    assert.equal(env.AGENTLANE_MCP, item.name === 'browser' ? '1' : undefined);
    assert.equal(env.AGENTLANE_COUNTS, item.name === 'reliability' ? '1,2,5' : undefined);
  }
});

async function sourceFixture(t) {
  const root = await temp(t),
    source = join(root, 'source');
  await mkdir(source);
  const paths = new Set([
    ...plan().cases.map((x) => x.script),
    'package.json',
    'package-lock.json',
    'src/native-host.js',
    'src/platform/engine.js',
    'experiments/report-output.mjs',
    'scripts/prepare-isolated.mjs',
    '.gitignore',
  ]);
  for (const path of paths) {
    await mkdir(dirname(join(source, path)), { recursive: true });
    await writeFile(join(source, path), '// synthetic fixture');
  }
  await cp('extension', join(source, 'extension'), { recursive: true });
  const version = JSON.parse(await readFile('package.json')).version;
  await writeFile(join(source, 'package.json'), JSON.stringify({ version }));
  await writeFile(join(source, '.gitignore'), 'artifacts/\n');
  const git = (...args) =>
    execFileSync('git', args, { cwd: source, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('add', '.');
  git('commit', '-qm', 'Fixture');
  const revision = git('rev-parse', 'HEAD');
  const out = join(source, 'artifacts/chrome-store');
  await mkdir(out, { recursive: true });
  const zip = join(out, 'agentlane-' + version + '.zip');
  execFileSync('zip', ['-X', '-q', zip, ...extensionFiles], { cwd: join(source, 'extension') });
  const bytes = await readFile(zip);
  const sourceFiles = {};
  for (const path of extensionFiles)
    sourceFiles[path] = digest(await readFile(join(source, 'extension', path)));
  await writeFile(
    join(out, 'build-info.json'),
    JSON.stringify({
      sourceCommit: revision,
      sourceDirty: false,
      version,
      files: extensionFiles,
      sourceFiles,
      bytes: bytes.length,
      sha256: digest(bytes),
    }),
  );
  return { root, source, git, revision };
}

test(
  'staging verifies clean Git or digest-bound release and never copies Git metadata',
  { skip: !archiveReaderAvailable() },
  async (t) => {
    const { root, source, git, revision } = await sourceFixture(t);
    const stage = await mkdtemp(join(root, 'stage-'));
    const result = await stageSources(source, stage);
    assert.equal(result.sourceCommit, revision);
    assert.equal(result.sourceKind, 'git');
    await assert.rejects(readFile(join(stage, '.git')));
    const stage2 = () => mkdtemp(join(root, 'stage-'));
    await writeFile(join(source, 'src/native-host.js'), 'changed');
    await assert.rejects(stageSources(source, await stage2()), /clean/);
    git('checkout', '--', 'src/native-host.js');
    const proof = { sourceCommit: revision, sourceDirty: false, files: [] };
    for (const path of git('ls-files', '-z').split('\0').filter(Boolean))
      proof.files.push({ path, sha256: digest(await readFile(join(source, path))) });
    await writeFile(join(source, 'source-provenance.json'), JSON.stringify(proof));
    await rm(join(source, '.git'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: root });
    const release = await stageSources(source, await stage2());
    assert.equal(release.sourceKind, 'source-release');
    await writeFile(join(source, 'src/native-host.js'), 'tampered');
    await assert.rejects(stageSources(source, await stage2()), /Modified/);
    await assert.rejects(stageSources(source, stage), /empty private/);
    const link = join(root, 'link');
    await symlink(await stage2(), link);
    await assert.rejects(stageSources(source, link), /private/);
  },
);

test('fixed child environment and existing process-group timeout work without a browser', async (t) => {
  const root = await temp(t);
  await mkdir(join(root, 'experiments'));
  const item = { name: 'synthetic', script: 'experiments/fixture.mjs', flags: [] };
  await writeFile(
    join(root, item.script),
    `if(process.env.NODE_OPTIONS||process.env.AGENTLANE_HEADLESS)process.exit(7);process.stdout.write('x'.repeat(90000));process.exitCode=3`,
  );
  const signal = new AbortController().signal;
  const env = environment(root, root, item, {
    PATH: '/bin',
    PLAYWRIGHT_BROWSERS_PATH: '/cache',
    NODE_OPTIONS: 'bad',
    AGENTLANE_HEADLESS: '0',
  });
  const failure = await scenario(root, item, root, signal, 3000, env);
  assert.equal(failure.receipt.result, 'failed');
  assert.equal(failure.diagnostic.length, 65536);
  await writeFile(join(root, item.script), 'setInterval(()=>{},1000)');
  assert.equal((await scenario(root, item, root, signal, 100, env)).receipt.result, 'timeout');
});

test('timeout kills a synthetic offscreen descendant in the same private process group', async (t) => {
  const root = await temp(t);
  const file = join(root, 'fixture.mjs');
  await writeFile(
    file,
    `import{spawn}from'node:child_process';process.on('SIGTERM',()=>{});const c=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)`,
  );
  const item = { name: 'process-group', script: 'fixture.mjs', flags: [] };
  const result = await scenario(
    root,
    item,
    root,
    new AbortController().signal,
    400,
    environment(root, root, item),
  );
  assert.equal(result.receipt.result, 'timeout');
  const pid = Number(result.diagnostic.toString().trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  // PID reuse is possible, so test absence promptly without signalling another process.
  assert.throws(
    () => process.kill(pid, 0),
    (error) => error.code === 'ESRCH',
  );
});

test('preflight failures retain a private receipt and preserve existing evidence', async (t) => {
  const root = await temp(t);
  await mkdir(join(root, 'docs/platform/results'), { recursive: true });
  const evidence = join(root, 'docs/platform/results/previous.json');
  await writeFile(evidence, 'preserve');
  await assert.rejects(run(plan(['--run']), root), /Qualification stopped/);
  const names = await readdir(join(root, 'artifacts/platform'));
  assert.equal(names.length, 1);
  const receipt = JSON.parse(
    await readFile(join(root, 'artifacts/platform', names[0], 'report.json')),
  );
  assert.equal(receipt.status, 'error');
  assert.deepEqual(receipt.runs, []);
  assert.equal(await readFile(evidence, 'utf8'), 'preserve');
});
