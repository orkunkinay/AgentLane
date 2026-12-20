// Importing this module performs no filesystem access or report publication.
import {
  mkdtempSync,
  mkdirSync,
  lstatSync,
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
  renameSync,
  unlinkSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
function directory(path, privateMode = true) {
  const s = lstatSync(path);
  if (
    !s.isDirectory() ||
    s.isSymbolicLink() ||
    s.uid !== process.getuid() ||
    (privateMode && s.mode & 0o077)
  )
    throw Error('Expected an owner-only report directory.');
  return s;
}
export function writePrivateReport(input, report) {
  const path = resolve(input),
    parent = dirname(path);
  directory(parent);
  try {
    const s = lstatSync(path);
    if (
      !s.isFile() ||
      s.isSymbolicLink() ||
      s.nlink !== 1 ||
      s.uid !== process.getuid() ||
      s.mode & 0o077
    )
      throw Error('Unsafe report target.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const payload = JSON.stringify(report, null, 2);
  if (payload === undefined) throw Error('Report must be JSON serializable.');
  const encoded = payload + '\n';
  const temp = join(parent, '.report-' + randomUUID() + '.tmp');
  let fd;
  try {
    fd = openSync(temp, 'wx', 0o600);
    writeFileSync(fd, encoded);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, path);
    const dir = openSync(parent, 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(temp);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return path;
}
export function createReportOutput(fixture, { root = process.cwd() } = {}) {
  if (typeof fixture !== 'string' || !/^[a-z][a-z0-9-]{0,79}$/.test(fixture))
    throw Error('Invalid fixture report name.');
  const artifacts = resolve(root, 'artifacts');
  mkdirSync(artifacts, { recursive: true, mode: 0o700 });
  directory(artifacts, false);
  const parent = join(artifacts, 'platform');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  directory(parent, false);
  const pathDirectory = mkdtempSync(join(parent, fixture + '-')),
    identity = directory(pathDirectory);
  const path = join(pathDirectory, 'report.json');
  process.stderr.write(JSON.stringify({ reportPath: path }) + '\n');
  return Object.freeze({
    directory: pathDirectory,
    path,
    write(report) {
      const current = directory(pathDirectory);
      if (current.ino !== identity.ino || current.dev !== identity.dev)
        throw Error('Report directory changed.');
      return writePrivateReport(path, report);
    },
  });
}
export function gitText(args, { cwd = process.cwd() } = {}) {
  try {
    const root = realpathSync(cwd);
    const marker = lstatSync(join(root, '.git'));
    if (marker.isSymbolicLink() || (!marker.isDirectory() && !marker.isFile())) return null;
    // A release extracted inside another repository is not that repository.
    // Inherited Git environment must not redirect provenance to a different tree.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
    );
    const options = {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000,
    };
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], options).trim();
    if (realpathSync(top) !== root) return null;
    return execFileSync('git', args, options).trim();
  } catch {
    return null;
  }
}
