// Diagnoses the local AgentLane install without changing anything.
import { open, access, lstat, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join, isAbsolute, resolve } from 'node:path';
import net from 'node:net';
import { HOST_NAME, browsers } from './host-paths.mjs';
import { browserJournalDiagnostics } from './browser-journal-diagnostics.mjs';
import { protectedPathAdvisory } from './protected-paths.mjs';
import { fileURLToPath } from 'node:url';

const repair =
  'finish affected sessions, inspect and back up this registration, then follow docs/MANUAL-SETUP.md#repair-a-moved-or-outdated-bridge';
const lines = [];
let failed = false;
const ok = (m) => lines.push(`  ok    ${m}`);
const warn = (m) => lines.push(`  warn  ${m}`);
const bad = (m, fix) => {
  failed = true;
  lines.push(`  FAIL  ${m}${fix ? `\n          fix: ${fix}` : ''}`);
};
const exists = (p, mode = constants.F_OK) =>
  access(p, mode).then(
    () => true,
    () => false,
  );

// Match the launcher's file tests without opening configured executable/source
// contents. stat follows a symlink to a regular file, as the shell launcher does.
const regularTarget = (path) =>
  stat(path).then(
    (info) => info.isFile(),
    () => false,
  );

async function diagnosticText(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 64 * 1024) throw Error('Unsupported diagnostic file');
    const buffer = Buffer.alloc(64 * 1024 + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 64 * 1024) throw Error('Diagnostic file exceeds limit');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

// Decode only the literal single-quote encoding emitted by nativeLauncher.
// Never evaluate shell text or execute the registered launcher.
function launcherLiteral(value) {
  if (!value || !/^'(?:[^']|'\\'')*'$/.test(value)) return undefined;
  return value.slice(1, -1).replaceAll("'\\''", "'");
}

const state = process.env.AGENTLANE_STATE_DIR || join(homedir(), '.agentlane');
async function checkBrowserJournal() {
  for (const { target, status } of await browserJournalDiagnostics(state)) {
    switch (status) {
      case 'healthy':
        ok(`${target}: read-only SQLite check passed`);
        break;
      case 'empty-lock':
        ok(`${target}: private lock file present`);
        break;
      case 'missing':
        warn(`${target}: missing (created on first connect)`);
        break;
      case 'uninitialized':
        warn(`${target}: absent or empty (initialized by the host)`);
        break;
      case 'read-only':
        bad(
          `${target}: storage is read-only or access is denied`,
          'check the owner’s write access and the volume mount',
        );
        break;
      case 'unsafe':
        bad(
          `${target}: unexpected type, ownership or permissions`,
          'review the path in the configured private state directory',
        );
        break;
      case 'damaged':
        bad(`${target}: damaged SQLite contents`, 'preserve the file for review');
        break;
      case 'unsupported':
        bad(
          `${target}: unsupported format or version`,
          'check the matching AgentLane and Node.js versions and preserve existing data',
        );
        break;
      case 'unchecked':
        warn(
          `${target}: inspection deferred (transaction files, a lock, or size limit); preserve the files and retry when idle`,
        );
        break;
      default:
        bad(
          `${target}: unavailable for inspection`,
          'check the configured state directory and storage',
        );
    }
  }
}
async function finish() {
  await new Promise((done) =>
    process.stdout.write(`AgentLane doctor\n${lines.join('\n')}\n`, done),
  );
  process.exitCode = failed ? 1 : 0;
}
if (process.argv.includes('--browser-journal')) {
  await checkBrowserJournal();
  await finish();
  process.exit();
}
const [major, minor] = process.versions.node.split('.').map(Number);
if (major > 22 || (major === 22 && minor >= 13)) ok(`Node.js ${process.versions.node}`);
else bad(`Node.js ${process.versions.node} is too old`, 'install Node.js 22.13 or newer');

if (process.platform === 'darwin') ok('macOS');
else bad(`${process.platform} is not supported`, 'AgentLane supports macOS with Chrome');

let safeState = false;
try {
  const info = await lstat(state);
  if (info.isSymbolicLink() || !info.isDirectory()) bad(`${state} is not a plain directory`);
  else if (info.uid !== process.getuid()) bad('state directory belongs to another owner');
  else if ((info.mode & 0o077) !== 0)
    bad(
      `${state} is accessible by others (${(info.mode & 0o777).toString(8)})`,
      `chmod 700 ${state}`,
    );
  else {
    safeState = true;
    ok(`state directory ${state} is owner-only`);
  }
} catch (error) {
  if (error.code === 'ENOENT')
    warn(`state directory ${state} does not exist yet (created on install or first connect)`);
  else bad('state directory cannot be inspected');
}

const locationTargets = [
  { role: 'node', path: process.execPath },
  { role: 'checkout', path: fileURLToPath(new URL('..', import.meta.url)) },
];
let manifests = 0;
for (const [name, dir] of Object.entries(browsers())) {
  const file = join(dir, `${HOST_NAME}.json`);
  if (!(await exists(file))) continue;
  manifests++;
  let manifest;
  try {
    manifest = JSON.parse(await diagnosticText(file));
  } catch {
    bad(`${name}: manifest is unreadable, unsafe or not valid JSON (${file})`, repair);
    continue;
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    bad(`${name}: manifest must be a JSON object`, repair);
    continue;
  }
  if (manifest.name !== HOST_NAME) bad(`${name}: unexpected host name`);
  if (manifest.type !== 'stdio') bad(`${name}: native host type must be stdio`, repair);
  if (
    typeof manifest.path !== 'string' ||
    !isAbsolute(manifest.path) ||
    manifest.path.includes('\0')
  ) {
    bad(`${name}: launcher path must be absolute`, repair);
    continue;
  }
  const origins = manifest.allowed_origins;
  if (
    Array.isArray(origins) &&
    origins.length === 1 &&
    typeof origins[0] === 'string' &&
    /^chrome-extension:\/\/[a-p]{32}\/$/.test(origins[0])
  )
    ok(`${name}: allows only ${origins[0]} (must equal the ID shown at chrome://extensions)`);
  else bad(`${name}: allowed_origins is not exactly one extension ID`, repair);
  locationTargets.push({ role: 'launcher', path: manifest.path });
  if (await exists(manifest.path, constants.X_OK)) {
    ok(`${name}: launcher ${manifest.path} is executable`);
    let launcher;
    try {
      launcher = await diagnosticText(manifest.path);
    } catch {
      bad(`${name}: launcher is unreadable or is not a bounded regular file`, repair);
      continue;
    }
    const node = launcherLiteral(launcher.match(/^NODE=(.*)$/m)?.[1]);
    const source = launcherLiteral(launcher.match(/^if \[ ! -f (.*) \]; then$/m)?.[1]);
    const registeredState = launcherLiteral(
      launcher.match(/^export AGENTLANE_STATE_DIR=(.*)$/m)?.[1],
    );
    if (!registeredState || !isAbsolute(registeredState))
      warn(
        `${name}: launcher state directory could not be verified; inspect the registration before recovery`,
      );
    else if (resolve(registeredState) !== resolve(state))
      warn(
        `${name}: launcher uses a different state directory from this diagnostic/client environment; its bridge readiness is not checked here. Select the matching AGENTLANE_STATE_DIR and preserve other profiles and active sessions`,
      );
    if (node) locationTargets.push({ role: 'node', path: node });
    if (source) locationTargets.push({ role: 'source', path: source });
    if (node && !(await exists(node, constants.X_OK)))
      warn(
        `${name}: recorded Node ${node} is gone; launcher will try its fallback. If connection fails, ${repair}`,
      );
    else if (node && !(await regularTarget(node)))
      bad(`${name}: recorded Node is not a regular executable file`, repair);
    if (source && !(await exists(source)))
      bad(`${name}: ${source} is missing (checkout moved?)`, repair);
    else if (source && (!(await regularTarget(source)) || !(await exists(source, constants.R_OK))))
      bad(`${name}: source target is not a readable regular file`, repair);
  } else bad(`${name}: launcher ${manifest.path} missing or not executable`, repair);
}
if (!manifests)
  bad('no native host manifest found', 'node scripts/install-host.mjs <extension-id>');

const socket = join(state, 'browser.sock');
let socketInfo;
try {
  if (safeState) socketInfo = await lstat(socket);
} catch (error) {
  if (error.code !== 'ENOENT') bad('bridge socket cannot be inspected');
}
if (socketInfo) {
  const mode = socketInfo.mode & 0o777;
  if (!socketInfo.isSocket() || socketInfo.uid !== process.getuid() || mode !== 0o600)
    bad('bridge socket has unexpected type, ownership or permissions');
  else {
    const live = await new Promise((resolve) => {
      const probe = net.createConnection(socket);
      const finish = (value) => {
        probe.destroy();
        resolve(value);
      };
      probe.setTimeout(1000, () => finish('timeout'));
      probe.once('connect', () => finish('connected'));
      probe.once('error', () => finish('unavailable'));
    });
    if (live === 'connected')
      ok(
        'local bridge socket accepts connections (extension readiness and profile identity are unverified)',
      );
    else if (live === 'timeout')
      warn(
        'bridge probe timed out; preserve active sessions and inspect the selected state directory',
      );
    else
      warn(
        'bridge socket is not accepting connections; stale recovery requires native-host ownership checks on the next connect',
      );
  }
} else if (!safeState)
  warn('bridge probe skipped because the state directory is missing or unsafe');
else warn('bridge is not running: open the AgentLane extension in Chrome and press Connect');

const locationAdvisory = await protectedPathAdvisory(locationTargets);
if (locationAdvisory) warn(locationAdvisory);
await checkBrowserJournal();
await finish();
