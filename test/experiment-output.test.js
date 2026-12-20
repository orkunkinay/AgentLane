import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  lstatSync,
  writeFileSync,
  symlinkSync,
  linkSync,
  unlinkSync,
  rmSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createReportOutput, writePrivateReport, gitText } from '../experiments/report-output.mjs';
const moduleUrl = pathToFileURL(join(process.cwd(), 'experiments/report-output.mjs')).href;
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'report-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
test('helper import has no output or filesystem effects outside Git', (t) => {
  const root = fixture(t);
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(moduleUrl)});`],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  assert.deepEqual(readdirSync(root), []);
  assert.equal(gitText(['rev-parse', 'HEAD'], { cwd: root }), null);
});
test('unique private reports preserve archived evidence and atomic checkpoint updates', (t) => {
  const root = fixture(t);
  mkdirSync(join(root, 'docs/platform/results'), { recursive: true });
  const historical = join(root, 'docs/platform/results/sentinel.json');
  writeFileSync(historical, 'historical evidence\n');
  let notices = '';
  const previous = process.stderr.write;
  process.stderr.write = function (chunk) {
    notices += chunk;
    return true;
  };
  let first, second;
  try {
    first = createReportOutput('fixture', { root });
    second = createReportOutput('fixture', { root });
  } finally {
    process.stderr.write = previous;
  }
  assert.notEqual(first.path, second.path);
  assert.equal(lstatSync(first.directory).mode & 0o777, 0o700);
  first.write({ state: 'checkpoint' });
  first.write({ state: 'final' });
  assert.throws(() => first.write(undefined));
  const circular = {};
  circular.self = circular;
  assert.throws(() => first.write(circular));
  assert.equal(lstatSync(first.path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(first.path, 'utf8')), { state: 'final' });
  assert.deepEqual(readdirSync(first.directory), ['report.json']);
  assert.equal(readFileSync(historical, 'utf8'), 'historical evidence\n');
  assert.equal(notices.trim().split('\n').length, 2);
  assert.equal(JSON.parse(notices.split('\n')[0]).reportPath, first.path);
});
test('report writes reject links and unsafe target directories', (t) => {
  const root = fixture(t),
    outside = join(root, 'outside');
  writeFileSync(outside, 'unchanged', { mode: 0o600 });
  const linked = join(root, 'linked.json');
  symlinkSync(outside, linked);
  assert.throws(() => writePrivateReport(linked, { x: 1 }));
  unlinkSync(linked);
  linkSync(outside, linked);
  assert.throws(() => writePrivateReport(linked, { x: 1 }));
  assert.equal(readFileSync(outside, 'utf8'), 'unchanged');
  mkdirSync(join(root, 'public'), { mode: 0o755 });
  assert.throws(() => writePrivateReport(join(root, 'public/report.json'), {}));
  assert.throws(() => createReportOutput('../escape', { root }));
});
test('missing Git binaries and archive HEAD produce no fatal diagnostics', (t) => {
  const root = fixture(t);
  const code = `const {gitText}=await import(${JSON.stringify(moduleUrl)});process.stdout.write(JSON.stringify(gitText(['rev-parse','HEAD'])));`;
  for (const env of [process.env, { ...process.env, PATH: root }]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, 'null');
    assert.equal(result.stderr, '');
  }
});

test('archive preparation reports missing baselines without launching measurements', (t) => {
  const root = fixture(t);
  symlinkSync(join(process.cwd(), 'src'), join(root, 'src'), 'dir');
  symlinkSync(join(process.cwd(), 'extension'), join(root, 'extension'), 'dir');
  for (const name of ['attention-latency', 'admission-refill']) {
    const script = join(process.cwd(), 'experiments', name + '.mjs');
    const result = spawnSync(process.execPath, [script, '--prepare-only'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert(!result.stderr.includes('fatal:'));
    assert(!result.stderr.includes('HEAD'));
    const notice = result.stderr
      .trim()
      .split('\n')
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .find((value) => value?.reportPath);
    assert(notice);
    const report = JSON.parse(readFileSync(notice.reportPath, 'utf8'));
    assert.equal(report.baselineAvailable, false);
    assert.equal(report.prepared, true);
    assert.deepEqual(report.trials, []);
    assert(notice.reportPath.startsWith(join(realpathSync(root), 'artifacts', 'platform')));
  }
});
test('named fixture scripts publish only through private report factory', () => {
  for (const name of [
    'recurring-events',
    'admission-refill',
    'reuse',
    'pool-hol',
    'fleet-soak',
    'attention-latency',
    'shared-platform',
  ]) {
    const source = readFileSync(join(process.cwd(), 'experiments', name + '.mjs'), 'utf8');
    assert(source.includes(`createReportOutput('${name}')`), name);
    assert(!source.includes('docs/platform/results'), name);
    assert(source.includes('output.write('), name);
  }
});

test('Git evidence belongs only to the supplied tree root and ignores inherited Git paths', (t) => {
  const root = fixture(t),
    parent = join(root, 'parent'),
    other = join(root, 'other');
  mkdirSync(parent);
  mkdirSync(other);
  for (const path of [parent, other])
    execFileSync('git', ['init', '--quiet', path], { stdio: 'ignore' });
  const archive = join(parent, 'release');
  mkdirSync(archive);
  assert.equal(
    realpathSync(gitText(['rev-parse', '--show-toplevel'], { cwd: parent })),
    realpathSync(parent),
  );
  assert.equal(gitText(['rev-parse', '--show-toplevel'], { cwd: archive }), null);
  const oldDir = process.env.GIT_DIR,
    oldTree = process.env.GIT_WORK_TREE;
  try {
    process.env.GIT_DIR = join(other, '.git');
    process.env.GIT_WORK_TREE = other;
    assert.equal(gitText(['rev-parse', '--show-toplevel'], { cwd: archive }), null);
    assert.equal(
      realpathSync(gitText(['rev-parse', '--show-toplevel'], { cwd: parent })),
      realpathSync(parent),
    );
  } finally {
    if (oldDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = oldDir;
    if (oldTree === undefined) delete process.env.GIT_WORK_TREE;
    else process.env.GIT_WORK_TREE = oldTree;
  }
});
