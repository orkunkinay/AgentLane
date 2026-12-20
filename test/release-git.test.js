import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('release Git reads ignore inherited routing, HOME/XDG configuration and command config', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'al-git-isolation-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const home = join(parent, 'home');
  await mkdir(home);
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  Object.assign(clean, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'xdg'),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  });
  const git = (root, ...args) =>
    execFileSync('git', args, {
      cwd: root,
      env: clean,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  async function repository(name) {
    const root = join(parent, name);
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/main.js'), 'export const name=' + JSON.stringify(name));
    git(root, 'init', '-q');
    git(root, 'add', '.');
    git(
      root,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'Fixture',
    );
    return root;
  }
  const root = await repository('selected'),
    other = await repository('unrelated');
  const expected = git(root, 'rev-parse', 'HEAD');
  const marker = join(home, 'monitor-called');
  const monitor = join(home, 'monitor');
  await writeFile(monitor, '#!/bin/sh\ntouch "' + marker + '"\n', { mode: 0o700 });
  await writeFile(join(home, 'ignore'), 'src/untracked.js\n');
  const config =
    '[core]\n worktree = ' +
    other +
    '\n excludesFile = ' +
    join(home, 'ignore') +
    '\n fsmonitor = ' +
    monitor +
    '\n';
  await writeFile(join(home, '.gitconfig'), config);
  await mkdir(join(home, 'xdg/git'), { recursive: true });
  await writeFile(join(home, 'xdg/git/config'), config);
  const env = {
    ...clean,
    GIT_DIR: join(other, '.git'),
    GIT_WORK_TREE: other,
    GIT_INDEX_FILE: join(other, '.git/index'),
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.worktree',
    GIT_CONFIG_VALUE_0: other,
  };
  const helper = pathToFileURL(resolve('scripts/release-git.mjs')).href;
  const release = pathToFileURL(resolve('scripts/release-artifacts.mjs')).href;
  const inspect = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import{releaseGit}from ${JSON.stringify(helper)};import{reviewedReleasePaths}from ${JSON.stringify(release)};console.log(JSON.stringify({head:releaseGit(process.cwd(),['rev-parse','HEAD']).trim(),paths:reviewedReleasePaths(process.cwd())}));`,
        ],
        { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    );
  assert.deepEqual(inspect(), { head: expected, paths: ['src/main.js'] });
  // Also exercise implicit HOME and XDG lookup, without explicit config overrides.
  delete env.GIT_CONFIG_GLOBAL;
  delete env.GIT_CONFIG_COUNT;
  delete env.GIT_CONFIG_KEY_0;
  delete env.GIT_CONFIG_VALUE_0;
  assert.equal(inspect().head, expected);
  await writeFile(join(root, 'src/untracked.js'), 'void 0;');
  assert.throws(inspect, /Commit reviewed/);
  await rm(join(root, 'src/untracked.js'));
  await writeFile(join(root, 'src/main.js'), 'changed');
  assert.throws(inspect, /Commit reviewed/);
  await assert.rejects(readFile(marker), /ENOENT/);
});
