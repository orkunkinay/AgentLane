import {
  mkdir,
  writeFile,
  readFile,
  chmod,
  access,
  lstat,
  rename,
  link,
  rm,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { HOST_NAME, browsers, requireNode } from './host-paths.mjs';
import { nativeLauncher } from './native-launcher.mjs';
import { protectedPathAdvisory } from './protected-paths.mjs';

const args = process.argv.slice(2);
const browserFlag = args.find((a) => a.startsWith('--browser='))?.slice('--browser='.length);
const preserveLauncher = args.includes('--preserve-launcher');
const [id, explicitDir] = args.filter((a) => !a.startsWith('--'));
const usage = `Usage: node scripts/install-host.mjs <extension-id> [manifest-directory] [--browser=${Object.keys(browsers()).join('|')}]`;
if (!/^[a-p]{32}$/.test(id || '')) throw Error(usage);
requireNode();
let dir;
if (explicitDir) dir = resolve(explicitDir);
else {
  if (process.platform !== 'darwin')
    throw Error(
      "AgentLane currently supports macOS only. To experiment elsewhere, pass the browser's native messaging directory explicitly.",
    );
  const known = browsers();
  const name = browserFlag || 'chrome';
  if (!Object.hasOwn(known, name))
    throw Error(`Unknown browser "${name}". Choose one of: ${Object.keys(known).join(', ')}.`);
  dir = known[name];
}
const target = join(dir, `${HOST_NAME}.json`);
try {
  await access(target, constants.F_OK);
  throw Error(
    'Manifest exists; inspect and back it up using docs/MANUAL-SETUP.md#repair-a-moved-or-outdated-bridge before replacing it',
  );
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
const runtime = resolve(process.env.AGENTLANE_STATE_DIR || join(homedir(), '.agentlane'));
await mkdir(runtime, { recursive: true, mode: 0o700 });
const info = await lstat(runtime);
if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid())
  throw Error('Unsafe native host directory');
await chmod(runtime, 0o700);
const launcher = join(runtime, 'native-host');
const source = resolve('src/native-host.js');
const locationAdvisory = await protectedPathAdvisory([
  { role: 'node', path: process.execPath },
  { role: 'checkout', path: source },
  { role: 'launcher', path: launcher },
]);
if (locationAdvisory) console.warn(locationAdvisory);
// Chrome starts the host without a shell profile, so nvm/asdf shims are not on PATH.
// Prefer the exact Node that ran this installer, then well-known locations, then PATH.
const script = nativeLauncher(runtime, process.execPath, source);
// The setup path can reuse an exact launcher left by an interrupted registration.
let reuse = false;
try {
  const existing = await lstat(launcher);
  if (!existing.isFile() || existing.uid !== process.getuid())
    throw Error('Unsafe native host launcher');
  if (preserveLauncher) {
    if (
      existing.nlink !== 1 ||
      (existing.mode & 0o777) !== 0o700 ||
      existing.size !== Buffer.byteLength(script) ||
      (await readFile(launcher, 'utf8')) !== script
    )
      throw Error('Existing native host launcher differs');
    reuse = true;
  }
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
if (!reuse) {
  const staged = launcher + '.' + process.pid;
  await writeFile(staged, script, { mode: 0o700, flag: 'wx' });
  try {
    await chmod(staged, 0o700);
    if (preserveLauncher) await link(staged, launcher);
    else await rename(staged, launcher);
  } finally {
    await rm(staged, { force: true });
  }
}
await mkdir(dir, { recursive: true });
await writeFile(
  target,
  JSON.stringify(
    {
      name: HOST_NAME,
      description: 'AgentLane local visual browser bridge',
      path: launcher,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${id}/`],
    },
    null,
    2,
  ) + '\n',
  { mode: 0o600, flag: 'wx' },
);
console.log(
  `Installed ${target}\nNative host uses ${process.execPath} (falls back to Homebrew or PATH if it moves). Source checkout must remain at its current path.\nCheck the setup any time with: npm run doctor`,
);
