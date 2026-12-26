// Disposable test registration. Production installation uses separate scripts.
import { mkdir, writeFile, symlink, rm, lstat, readFile, open, access } from 'node:fs/promises';
import { join, resolve, isAbsolute, relative } from 'node:path';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Chrome launches the native helper with its own environment. Forward the
// desktop and locale settings it needs, without copying the caller's MCP
// credentials, profile selection, companion bindings or Node preloads.
const browserKeys = new Set([
  'HOME',
  'PATH',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMP',
  'TEMP',
  'TMPDIR',
  'LANG',
  'LANGUAGE',
  'TZ',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'XDG_SESSION_TYPE',
  'CHROME_DEVEL_SANDBOX',
  'AGENTLANE_RESOURCE_MODE',
]);
export async function fixtureBrowserEnvironment(profile, inherited = process.env) {
  const environment = Object.fromEntries(
    Object.entries(inherited).filter(
      ([name]) => browserKeys.has(name) || /^LC_[A-Z_]+$/.test(name),
    ),
  );
  if (process.platform !== 'linux') return environment;
  const info = await lstat(profile);
  if (
    !isAbsolute(profile) ||
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid() ||
    info.mode & 0o077
  )
    throw Error('Select a private disposable browser profile');
  const home = join(profile, 'fixture-home');
  await mkdir(home, { recursive: true, mode: 0o700 });
  return {
    ...environment,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_STATE_HOME: join(home, '.local/state'),
    AGENTLANE_TEST_NATIVE_PROFILE: profile,
    AGENTLANE_TEST_NATIVE_NODE: process.execPath,
    AGENTLANE_TEST_NATIVE_MODULE: fileURLToPath(import.meta.url),
  };
}
export async function registerFixtureNativeHost({
  profile,
  extensionId,
  launcher,
  stateDir,
  script = resolve('src/native-host.js'),
  pidFile,
  nativeLog,
  preload = [],
  resourceMode,
}) {
  if (process.platform === 'linux') await fixtureBrowserEnvironment(profile);
  if (
    !inside(profile, stateDir) ||
    !inside(profile, launcher) ||
    (pidFile && !inside(profile, pidFile)) ||
    (nativeLog && !inside(profile, nativeLog))
  )
    throw Error('Fixture paths must remain in the disposable profile');
  if (!/^[a-p]{32}$/.test(extensionId)) throw Error('Invalid fixture extension identity');
  const hosts = join(profile, 'NativeMessagingHosts');
  await mkdir(hosts, { recursive: true, mode: 0o700 });
  const external =
    process.platform === 'linux' ? process.env.AGENTLANE_TEST_NATIVE_LAUNCHER : undefined;
  if (external && (!isAbsolute(external) || !(await lstat(external)).isFile()))
    throw Error('Select an executable test-installed native launcher');
  if (external) await access(external, constants.X_OK);
  const manifest = join(hosts, 'org.agentlane.browser.json');
  await writeFile(
    manifest,
    JSON.stringify({
      name: 'org.agentlane.browser',
      description: 'Disposable AgentLane fixture',
      path: external || launcher,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${extensionId}/`],
    }),
    { mode: 0o600 },
  );
  if (process.platform === 'linux') {
    const environment = await fixtureBrowserEnvironment(profile);
    await writeFile(
      join(profile, 'native-fixture.json'),
      JSON.stringify({ script, stateDir, pidFile, nativeLog, preload, resourceMode }),
      { mode: 0o600 },
    );
    for (const product of ['chromium', 'google-chrome', 'google-chrome-for-testing']) {
      const dir = join(environment.XDG_CONFIG_HOME, product, 'NativeMessagingHosts');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const target = join(dir, 'org.agentlane.browser.json');
      await rm(target, { force: true });
      // One owned registration source lets recovery fixtures disable all variants atomically.
      await symlink(manifest, target);
    }
  }
  return manifest;
}
function inside(profile, path) {
  if (!isAbsolute(path)) return false;
  const value = relative(profile, path);
  return !!value && value !== '..' && !value.startsWith('../') && !isAbsolute(value);
}
async function runHost() {
  const profile = process.env.AGENTLANE_TEST_NATIVE_PROFILE;
  if (process.platform !== 'linux' || !profile || !isAbsolute(profile))
    throw Error('Private Linux fixture profile required');
  const directory = await lstat(profile),
    configPath = join(profile, 'native-fixture.json'),
    info = await lstat(configPath);
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid() ||
    directory.mode & 0o077 ||
    !info.isFile() ||
    info.uid !== process.getuid() ||
    info.mode & 0o077 ||
    info.nlink !== 1
  )
    throw Error('Private fixture configuration required');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  if (
    !isAbsolute(config.script) ||
    !isAbsolute(config.stateDir) ||
    !Array.isArray(config.preload) ||
    !inside(profile, config.stateDir) ||
    (config.pidFile && !inside(profile, config.pidFile)) ||
    (config.nativeLog && !inside(profile, config.nativeLog))
  )
    throw Error('Invalid native fixture configuration');
  const log = config.nativeLog ? await open(config.nativeLog, 'a', 0o600) : undefined;
  const child = spawn(
    process.execPath,
    [...config.preload, config.script, ...process.argv.slice(3)],
    {
      env: {
        ...process.env,
        AGENTLANE_STATE_DIR: config.stateDir,
        ...(config.resourceMode ? { AGENTLANE_RESOURCE_MODE: config.resourceMode } : {}),
      },
      stdio: ['inherit', 'inherit', log?.fd ?? 'inherit'],
    },
  );
  if (config.pidFile) await writeFile(config.pidFile, String(child.pid), { mode: 0o600 });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
  child.on('error', () => {
    process.exitCode = 1;
  });
  child.on('exit', async (code) => {
    await log?.close();
    process.exitCode = code ?? 1;
  });
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url) &&
  process.argv[2] === '--host'
)
  await runHost();
