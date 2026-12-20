import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const run = promisify(execFile);

test('repair guidance preserves existing registrations and fails before any host starts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'al-repair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home'),
    state = join(root, 'state'),
    hosts = join(root, 'hosts');
  await mkdir(home);
  const env = { ...process.env, HOME: home, AGENTLANE_STATE_DIR: state };
  const id = 'abcdefghijklmnopabcdefghijklmnop';
  const install = () =>
    run(process.execPath, [resolve('scripts/install-host.mjs'), id, hosts], { cwd: root, env });
  await install();
  const path = join(hosts, 'org.agentlane.browser.json'),
    before = await readFile(path);
  const manifest = JSON.parse(before);
  const launcher = await readFile(manifest.path, 'utf8');
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${id}/`]);
  await assert.rejects(
    install(),
    (error) =>
      error.stderr.includes('Manifest exists') && error.stderr.includes('inspect and back it up'),
  );
  assert.deepEqual(await readFile(path), before);
  assert.equal(await readFile(manifest.path, 'utf8'), launcher);
  const guidance = 'docs/MANUAL-SETUP.md#repair-a-moved-or-outdated-bridge';
  const missingSource = await run(manifest.path, [], { cwd: root, env }).catch((error) => error);
  assert.equal(missingSource.code, 127);
  assert.ok(missingSource.stderr.includes(guidance));
  assert.match(missingSource.stderr, /checkout moved/);
  assert.doesNotMatch(missingSource.stderr, /Re-run/);
  // Only this fixture copy changes fallback candidates. No host can be executed.
  const missingNode = join(root, 'missing-node');
  await writeFile(
    missingNode,
    launcher
      .replace(/^NODE=.*$/m, "NODE='/nonexistent-agentlane-fixture-node'")
      .replace(
        /for candidate in .*; do/,
        'for candidate in /nonexistent-agentlane-fixture-node; do',
      ),
    { mode: 0o700 },
  );
  const noNode = await run(missingNode, [], { cwd: root, env }).catch((error) => error);
  assert.equal(noNode.code, 127);
  assert.match(noNode.stderr, /Node\.js was not found/);
  assert.ok(noNode.stderr.includes(guidance));
  assert.doesNotMatch(noNode.stderr, /Re-run/);
  assert.ok(
    (await readFile('docs/MANUAL-SETUP.md', 'utf8')).includes(
      '## Repair a moved or outdated bridge',
    ),
  );
  const standard = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts');
  await mkdir(standard, { recursive: true });
  const registration = join(standard, 'org.agentlane.browser.json');
  const cases = [
    JSON.stringify(manifest),
    '{',
    JSON.stringify({ ...manifest, allowed_origins: ['*'] }),
    JSON.stringify({ ...manifest, path: join(root, 'missing-launcher') }),
  ];
  for (const bytes of cases) {
    await writeFile(registration, bytes, { mode: 0o600 });
    const diagnosed = await run(process.execPath, [resolve('scripts/doctor.mjs')], {
      cwd: root,
      env,
    }).catch((error) => error);
    assert.equal(diagnosed.code, 1);
    assert.ok(diagnosed.stdout.includes(guidance));
    assert.doesNotMatch(
      diagnosed.stdout,
      /remove it and re-run|run node scripts\/install-host.mjs again/,
    );
    assert.equal(await readFile(registration, 'utf8'), bytes);
  }
  await assert.rejects(readFile(join(state, 'browser.sock')), /ENOENT/);
});
