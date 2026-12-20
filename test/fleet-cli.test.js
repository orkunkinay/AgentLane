import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openFleet, validateConfig } from '../src/platform/worker.js';

const script = resolve('scripts/fleet.mjs');
function run(args, target = script) {
  const child = spawnSync(process.execPath, ['--no-warnings', target, ...args], {
    encoding: 'utf8',
    timeout: 12000,
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  return child;
}
function failed(child, code = 'INVALID_COMMAND') {
  assert.equal(child.status, 1);
  assert.equal(child.stdout, '');
  assert.deepEqual(JSON.parse(child.stderr.split('\n')[0]), { ok: false, code });
  assert.doesNotMatch(child.stderr, /PRIVATE_|\.json|node:internal|\.mjs:/);
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'PRIVATE_config.json');
  const config = validateConfig({
    tenant: 'PRIVATE_tenant',
    directory: join(dir, 'db'),
    capacity: 1,
    // This origin only satisfies the policy parser. These tests never connect.
    origin: 'https://www.wikipedia.org',
    proxy: 'http://egress:8080',
    paths: ['/'],
  });
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  return { dir, file, config };
}

test('expired collection submission is classified without disclosing the job or writing a queue entry', (t) => {
  const { dir, file, config } = fixture(t);
  const job = join(dir, 'PRIVATE_job.json');
  writeFileSync(
    job,
    JSON.stringify({
      id: 'PRIVATE_id',
      path: '/',
      fields: [{ name: 'title', role: 'heading', type: 'string' }],
      deadline: 1,
    }),
    { mode: 0o600 },
  );
  const fleet = openFleet(config, { init: true });
  t.after(() => fleet.close());
  failed(run(['submit', file, job]), 'DEADLINE_EXPIRED');
  assert.equal(fleet.status('PRIVATE_id'), null);
});

test('fleet command discovery is offline and discloses effects', () => {
  const help = run(['--help']);
  assert.equal(help.status, 0);
  const parsed = JSON.parse(help.stdout);
  assert.deepEqual(parsed.privateOutput, ['result']);
  assert.deepEqual(parsed.removesDeduplication, ['cleanup']);
  assert.deepEqual(parsed.commands.revoke, []);
  assert.deepEqual(parsed.commands.purge, ['cutoffMs', 'auditCutoffMs?']);
  assert.deepEqual(parsed.commands.work, ['--private-egress?']);
});

test('malformed commands cannot initialize, mutate, disclose or retire a job', (t) => {
  const { file, config } = fixture(t);
  failed(run(['init', file, 'PRIVATE_unexpected']));
  assert(!existsSync(config.directory));
  const f = openFleet(config, { init: true });
  t.after(() => f.close());
  f.submit({ id: 'done', payload: { input: 'PRIVATE_input' } });
  const lease = f.claim({ workerId: 'fixture' });
  f.dispatched(lease);
  f.finish(lease, 'succeeded', { value: 'PRIVATE_value' });
  f.submit({ id: 'waiting', payload: {} });
  const before = String(Date.now());
  for (const [cmd, ...args] of [
    ['__proto__'],
    ['revoke', '--dry-run'],
    ['pause', 'done'],
    ['cancel', 'waiting', 'PRIVATE_extra'],
    ['work', '--private-egress', 'ignored'],
    ['result'],
    ['result', 'done', '--public'],
    ['dispose', 'done', 'waiting'],
    ['cleanup'],
    ['cleanup', ''],
    ['cleanup', '1e12'],
    ['cleanup', '0xFF'],
    ['purge', before, ''],
    ['purge', before, '0', '--dry-run'],
    ['purge', '1', '2'],
    ['purge', '9999999999999999'],
  ])
    failed(run([cmd, file, ...args]));
  assert(!f.stats().revoked && !f.stats().paused);
  assert.equal(f.status('waiting').state, 'queued');
  assert.equal(f.retentionStatus().lastPurge, null);
  const status = run(['status', file, 'done']);
  assert.equal(status.status, 0);
  assert.doesNotMatch(status.stdout, /PRIVATE_/);
  const result = run(['result', file, 'done']);
  assert.equal(JSON.parse(result.stdout).result.value, 'PRIVATE_value');
  assert.equal(JSON.parse(run(['purge', file, String(Date.now()), '0']).stdout).disposed, 1);
  assert.equal(f.status('done', { includePrivate: true }).result, null);
  assert.equal(f.status('waiting').state, 'queued');
  assert.equal(JSON.parse(run(['cleanup', file, String(Date.now())]).stdout).removed, 1);
  assert.equal(f.status('done'), null);
});

test('unknown work needs one exact reconciliation document', (t) => {
  const { file, dir, config } = fixture(t);
  const f = openFleet(config, { init: true });
  t.after(() => f.close());
  f.submit({ id: 'work', payload: {} });
  const lease = f.claim({ workerId: 'fixture' });
  f.dispatched(lease);
  f.finish(lease, 'unknown');
  const { attempt, epoch } = f.status('work');
  const receipt = { id: 'work', attempt, epoch, evidenceDigest: 'c'.repeat(64), outcome: 'failed' };
  const path = join(dir, 'PRIVATE_review.json');
  writeFileSync(path, JSON.stringify({ ...receipt, skipReview: true }));
  failed(run(['reconcile', file, path]), 'INVALID_RECONCILIATION');
  assert.equal(f.status('work').state, 'unknown');
  writeFileSync(path, JSON.stringify(receipt));
  assert.equal(run(['reconcile', file, path]).status, 0);
  assert.equal(f.status('work').state, 'failed');
});

test('CLI stops a worker after teardown failure and withholds raw provider text', (t) => {
  const { dir, file, config } = fixture(t);
  openFleet(config, { init: true }).close();
  // This copy has a synthetic browser only. No Chromium or relay is launched.
  const target = join(dir, 'scripts/fleet.mjs');
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'src/platform'), { recursive: true });
  copyFileSync(script, target);
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const name of ['metrics', 'pool', 'pressure', 'operator-file', 'private-egress', 'worker']) {
    symlinkSync(resolve('src/platform', name + '.js'), join(dir, 'src/platform', name + '.js'));
  }
  writeFileSync(
    join(dir, 'src/platform/isolated.js'),
    `
    export async function launchIsolated(){
      return {async close(){
        throw Object.assign(Error('PRIVATE_content'),{code:'BROWSER_CLEANUP_FAILED'});
      }};
    }`,
  );
  const failure = run(['ready', file], target);
  failed(failure, 'BROWSER_CLEANUP_FAILED');
  assert.match(failure.stderr, /Stop this worker/);
});
