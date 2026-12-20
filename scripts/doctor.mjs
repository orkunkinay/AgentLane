// Diagnoses the local AgentLane install without changing anything.
import { readFile, access, stat, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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

try {
  const info = await lstat(state);
  if (info.isSymbolicLink() || !info.isDirectory()) bad(`${state} is not a plain directory`);
  else if ((info.mode & 0o077) !== 0)
    bad(
      `${state} is accessible by others (${(info.mode & 0o777).toString(8)})`,
      `chmod 700 ${state}`,
    );
  else ok(`state directory ${state} is owner-only`);
} catch {
  warn(`state directory ${state} does not exist yet (created on install or first connect)`);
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
    manifest = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    bad(`${name}: manifest is not valid JSON (${file})`, repair);
    continue;
  }
  if (manifest.name !== HOST_NAME) bad(`${name}: unexpected host name ${manifest.name}`);
  const origins = manifest.allowed_origins;
  if (
    Array.isArray(origins) &&
    origins.length === 1 &&
    /^chrome-extension:\/\/[a-p]{32}\/$/.test(origins[0])
  )
    ok(`${name}: allows only ${origins[0]} (must equal the ID shown at chrome://extensions)`);
  else bad(`${name}: allowed_origins is not exactly one extension ID`, repair);
  locationTargets.push({ role: 'launcher', path: manifest.path });
  if (await exists(manifest.path, constants.X_OK)) {
    ok(`${name}: launcher ${manifest.path} is executable`);
    const launcher = await readFile(manifest.path, 'utf8');
    const node = launcher.match(/^NODE='(.*)'$/m)?.[1];
    const source = launcher.match(/\[ ! -f '(.*)' \]/)?.[1];
    if (node) locationTargets.push({ role: 'node', path: node });
    if (source) locationTargets.push({ role: 'source', path: source });
    if (node && !(await exists(node, constants.X_OK)))
      warn(
        `${name}: recorded Node ${node} is gone; launcher will try its fallback. If connection fails, ${repair}`,
      );
    if (source && !(await exists(source)))
      bad(`${name}: ${source} is missing (checkout moved?)`, repair);
  } else bad(`${name}: launcher ${manifest.path} missing or not executable`, repair);
}
if (!manifests)
  bad('no native host manifest found', 'node scripts/install-host.mjs <extension-id>');

const socket = join(state, 'browser.sock');
if (await exists(socket)) {
  const live = await new Promise((resolve) => {
    const probe = net.createConnection(socket);
    probe.once('connect', () => (probe.destroy(), resolve(true)));
    probe.once('error', () => resolve(false));
  });
  const mode = (await stat(socket)).mode & 0o777;
  if (mode !== 0o600) bad(`socket mode is ${mode.toString(8)}, expected 600`);
  else if (live) ok('bridge is running (Chrome has connected the extension)');
  else warn('stale socket from a crashed host; it is reclaimed on next connect');
} else warn('bridge is not running: open the AgentLane extension in Chrome and press Connect');

const locationAdvisory = await protectedPathAdvisory(locationTargets);
if (locationAdvisory) warn(locationAdvisory);
await checkBrowserJournal();
await finish();
