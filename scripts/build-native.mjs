// Build source-checkout helpers without installing anything or requesting OS permissions.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
if (process.platform !== 'darwin')
  throw Error('The native helpers require macOS and Xcode Command Line Tools.');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(root, 'artifacts', 'native');
mkdirSync(out, { recursive: true });
const receipt = join(out, 'build-receipt.json');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const compiler = '/usr/bin/swiftc';
const toolchain =
  execFileSync(compiler, ['--version'], { encoding: 'utf8' }) +
  execFileSync('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'], { encoding: 'utf8' });
const names = ['window-observer', 'render-document', 'staged-editor', 'resource-sample'];
let previous = {};
try {
  previous = JSON.parse(readFileSync(receipt, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
const temp = mkdtempSync(join(out, '.build-'));
const next = {},
  changed = [];
try {
  for (const name of names) {
    const source = join(root, 'native', name + '.swift');
    const sourceBytes = readFileSync(source);
    const key = digest(
      Buffer.concat([Buffer.from(toolchain + '\n' + process.arch + '\n-O\n'), sourceBytes]),
    );
    const installed = join(out, name);
    if (previous[name]?.key === key) {
      try {
        if (digest(readFileSync(installed)) === previous[name].sha256) {
          next[name] = previous[name];
          continue;
        }
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    const binary = join(temp, name);
    const captured = join(temp, name + '.swift');
    writeFileSync(captured, sourceBytes);
    execFileSync(compiler, ['-O', captured, '-o', binary], {
      timeout: 120000,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    next[name] = { key, sha256: digest(readFileSync(binary)) };
    changed.push(name);
  }
  writeFileSync(join(temp, 'receipt'), JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  for (const name of changed) renameSync(join(temp, name), join(out, name));
  renameSync(join(temp, 'receipt'), receipt);
  console.log(
    changed.length
      ? 'Built ' + changed.join(', ')
      : 'All four native helpers match the verified build receipt.',
  );
  if (changed.includes('window-observer'))
    console.log(
      'Check the helper permission status from the native runtime before protected observation.',
    );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
