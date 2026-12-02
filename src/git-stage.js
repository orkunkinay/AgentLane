import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  lstatSync,
} from 'node:fs';
import { basename, dirname, join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Workspace } from './workspace.js';

function git(repo, args, input, index) {
  return execFileSync(
    '/usr/bin/git',
    [
      '--no-replace-objects',
      '--literal-pathspecs',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'commit.gpgsign=false',
      '-C',
      repo,
      ...args,
    ],
    {
      env: {
        PATH: '/usr/bin:/bin',
        LC_ALL: 'C',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_PAGER: 'cat',
        ...(index ? { GIT_INDEX_FILE: index } : {}),
      },
      input,
      timeout: 10000,
      maxBuffer: 256 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
}
function id(buffer) {
  const value = buffer.toString('ascii').trim();
  if (!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw Error('Invalid Git object identity.');
  return value;
}
export function importGit(directory, repository, revision, paths) {
  if (
    !paths.length ||
    paths.length > 32 ||
    new Set(paths.map((p) => basename(p))).size !== paths.length
  )
    throw Error('Select up to 32 files with distinct names.');
  const repo = realpathSync(repository);
  const base = id(git(repo, ['rev-parse', '--verify', '--end-of-options', revision + '^{commit}']));
  const files = [],
    documents = [];
  for (const path of paths) {
    if (
      path.split('/').some((part) => !part || part === '.' || part === '..') ||
      /[\x00-\x1f]/.test(path)
    )
      throw Error('Expected a relative Git path.');
    const row = git(repo, ['ls-tree', '-z', base, '--', path]).toString('utf8');
    const match = /^(100644|100755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(row);
    if (!match || match[3] !== path) throw Error('Select regular tracked files from this commit.');
    const bytes = git(repo, ['cat-file', 'blob', match[2]]);
    if (bytes.length > 65536) throw Error('Source file exceeds the workspace limit.');
    const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    files.push({ name: basename(path), path, mode: match[1] });
    documents.push({ name: basename(path), body });
  }
  const workspace = new Workspace(directory, documents);
  try {
    const grant = { repo, base, files, ref: 'refs/heads/agentlane/' + randomUUID() };
    writeFileSync(join(directory, 'git-source.json'), JSON.stringify(grant), {
      flag: 'wx',
      mode: 0o600,
    });
    return { base, ref: grant.ref };
  } finally {
    workspace.close();
  }
}
export function exportGit(directory) {
  const ws = new Workspace(directory);
  try {
    const { repo, base, files, ref } = JSON.parse(
      readFileSync(join(directory, 'git-source.json'), 'utf8'),
    );
    const snapshot = new Map(
      ws.db
        .prepare('SELECT name,body FROM document')
        .all()
        .map((row) => [row.name, row.body]),
    );
    const temp = mkdtempSync(join(directory, 'index-'));
    const index = join(temp, 'index');
    try {
      git(repo, ['read-tree', base], undefined, index);
      for (const file of files) {
        if (!snapshot.has(file.name)) throw Error('Staged document is missing.');
        const blob = id(
          git(repo, ['hash-object', '-w', '--stdin'], Buffer.from(snapshot.get(file.name))),
        );
        git(
          repo,
          ['update-index', '--add', '--cacheinfo', file.mode, blob, file.path],
          undefined,
          index,
        );
      }
      const tree = id(git(repo, ['write-tree'], undefined, index));
      // Never update an existing branch. Reconcile an uncertain previous export by its parent and tree.
      function existing() {
        const tip = id(git(repo, ['rev-parse', '--verify', ref]));
        const ancestry = git(repo, ['rev-list', '--parents', '-1', tip]).toString().trim();
        if (ancestry !== tip + ' ' + base || id(git(repo, ['rev-parse', tip + '^{tree}'])) !== tree)
          throw Error(
            'Review branch already contains different work. Preserve it and start a fresh workspace.',
          );
        return { ref, commit: tip };
      }
      const identity = [];
      for (const key of ['user.name', 'user.email']) {
        const value = execFileSync('/usr/bin/git', ['-C', repo, 'config', '--get', key], {
          encoding: 'utf8',
          timeout: 3000,
          maxBuffer: 4096,
        }).trim();
        if (!value) throw Error('Configure Git author identity before exporting.');
        identity.push('-c', key + '=' + value);
      }
      const commit = id(
        git(repo, [
          ...identity,
          'commit-tree',
          tree,
          '-p',
          base,
          '-m',
          'Review staged document changes',
        ]),
      );
      try {
        git(repo, ['update-ref', ref, commit, '0'.repeat(base.length)]);
      } catch {
        return existing();
      }
      return { ref, commit };
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  } finally {
    ws.close();
  }
}

// Populate only selected regular blobs, without running checkout filters on repository data.
export function reviewWorktree(directory, parent) {
  const { repo, files } = JSON.parse(readFileSync(join(directory, 'git-source.json'), 'utf8'));
  if (!isAbsolute(parent)) throw Error('Select an absolute parent for the new worktree.');
  const destinationParent = realpathSync(parent);
  const parentStat = lstatSync(destinationParent);
  if (!parentStat.isDirectory() || parentStat.uid !== process.getuid() || parentStat.mode & 0o077)
    throw Error('Select a private operator-owned directory.');
  for (const { path } of files) {
    if (!path.split('/').every((part) => /^[A-Za-z0-9_-][A-Za-z0-9._ -]{0,99}$/.test(part)))
      throw Error('Choose simple relative filenames for the review worktree.');
  }
  const { commit } = exportGit(directory);
  const destination = mkdtempSync(join(destinationParent, 'agentlane-review-'));
  let registered = false;
  try {
    git(repo, ['worktree', 'add', '--detach', '--no-checkout', '--', destination, commit]);
    registered = true;
    git(destination, ['read-tree', commit]);
    const all = git(destination, ['ls-files', '-z']);
    git(destination, ['update-index', '--skip-worktree', '-z', '--stdin'], all);
    for (const { path, mode } of files) {
      const full = join(destination, path);
      mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
      const blob = git(repo, ['cat-file', 'blob', commit + ':' + path]);
      writeFileSync(full, blob, { flag: 'wx', mode: mode === '100755' ? 0o700 : 0o600 });
      git(destination, ['update-index', '--no-skip-worktree', '--', path]);
    }
    return { directory: destination, commit, files: files.length };
  } catch (error) {
    // Preserve the failed tree for human inspection, including any concurrent human writes.
    throw Error(
      'Review worktree preparation failed. Inspect ' +
        destination +
        (registered ? ' and its Git registration.' : '.'),
      { cause: error },
    );
  }
}
