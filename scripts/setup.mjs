import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify, parseArgs } from 'node:util';
import { browsers, HOST_NAME, requireNode } from './host-paths.mjs';
import { isEntrypoint } from './entrypoint.mjs';
import { nativeLauncher } from './native-launcher.mjs';
import { protectedPathAdvisory } from './protected-paths.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(await readFile(new URL('./setup-manifest.json', import.meta.url)));
const source = join(root, 'src/mcp.js');
const skillSource = join(root, 'skills/agentlane-browser');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const info = (path) =>
  lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
function stop(code, action, state = 'blocked') {
  throw Object.assign(new Error(code), { setup: { code, action, state } });
}
async function file(path, max = 16 * 1024 * 1024) {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!handle) return;
  try {
    const entry = await handle.stat();
    if (
      !entry.isFile() ||
      entry.nlink !== 1 ||
      entry.uid !== process.getuid() ||
      entry.mode & 0o022 ||
      entry.size > max
    )
      stop('UNSAFE_FILE', 'Review ownership, links and permissions at ' + path);
    const data = Buffer.alloc(entry.size + 1);
    const result = await handle.read({ buffer: data, offset: 0, length: data.length, position: 0 });
    if (result.bytesRead !== entry.size)
      stop('FILE_CHANGED', 'Retry after the file stops changing.');
    return data.subarray(0, entry.size);
  } finally {
    await handle.close();
  }
}
async function json(path) {
  const data = await file(path);
  if (data) return JSON.parse(data);
}
async function directory(path, privateOnly = false) {
  const entry = await info(path);
  if (
    entry &&
    (!entry.isDirectory() ||
      entry.uid !== process.getuid() ||
      entry.mode & (privateOnly ? 0o077 : 0o022))
  )
    stop('UNSAFE_DIRECTORY', 'Review ownership and permissions at ' + path);
  return entry;
}
async function run(command, args, options = {}) {
  return exec(command, args, { cwd: root, timeout: 15000, maxBuffer: 1024 * 1024, ...options });
}
async function snapshot(path, depth = 0) {
  const entry = await directory(path);
  if (!entry) return;
  const names = await readdir(path);
  if (depth > 4 || names.length > 32) stop('SKILL_CONFLICT', 'Review existing skill files.');
  const result = {};
  for (const name of names.sort()) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(name)) stop('SKILL_CONFLICT', 'Review existing skill files.');
    const child = join(path, name);
    if ((await info(child))?.isDirectory()) {
      result[name] = await snapshot(child, depth + 1);
      continue;
    }
    const data = await file(child);
    if (!data) stop('SKILL_CONFLICT', 'Review existing skill files.');
    result[name] = hash(data);
  }
  return JSON.stringify(result);
}
function equal(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
export function options(argv) {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      offline: { type: 'boolean' },
      'extension-id': { type: 'string' },
      'extension-version': { type: 'string' },
      client: { type: 'string', default: 'codex' },
      mode: { type: 'string', default: 'personal' },
      'browser-path': { type: 'string' },
      wait: { type: 'string', default: '0' },
      revert: { type: 'boolean' },
    },
  });
  const [command = 'status', ...extra] = parsed.positionals;
  const flags = parsed.values;
  if (
    extra.length ||
    !['setup', 'status', 'doctor', 'repair', 'uninstall'].includes(command) ||
    !['personal', 'sdk'].includes(flags.mode) ||
    !manifest.personal.clients.includes(flags.client) ||
    !/^(0|[1-9]\d{0,2})$/.test(flags.wait) ||
    Number(flags.wait) > 300 ||
    (flags['browser-path'] && !isAbsolute(flags['browser-path'])) ||
    (flags['extension-id'] && !/^[a-p]{32}$/.test(flags['extension-id'])) ||
    (flags['extension-version'] && !/^\d{1,5}(\.\d{1,5}){2,3}$/.test(flags['extension-version']))
  )
    throw Error('Invalid setup arguments. See docs/ONBOARDING.md.');
  return { ...flags, command };
}
function missingClientEntry(error, client) {
  return (
    client === 'codex' &&
    error.code === 1 &&
    /^Error: No MCP server named ['`"]?agentlane['`"]? found\.?\s*$/m.test(error.stderr || '')
  );
}
async function clientEntry(client) {
  if (client === 'codex') {
    await file(join(homedir(), '.codex', 'config.toml'));
    try {
      return JSON.parse((await run('codex', ['mcp', 'get', '--json', 'agentlane'])).stdout);
    } catch (error) {
      if (!missingClientEntry(error, client)) throw error;
    }
  } else {
    const config = await json(join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'));
    const project = await json(join(root, '.mcp.json'));
    const local = config?.projects?.[root];
    if (project?.mcpServers?.agentlane || local?.mcpServers?.agentlane)
      stop('MCP_CONFLICT', 'Review the AgentLane entry in the current Claude project.');
    return config?.mcpServers?.agentlane;
  }
}
function matches(entry, client) {
  const t = client === 'codex' ? entry?.transport : entry;
  if (
    !t ||
    t.type !== 'stdio' ||
    t.command !== process.execPath ||
    !equal(t.args, [source]) ||
    (t.env != null &&
      (typeof t.env !== 'object' ||
        Array.isArray(t.env) ||
        Object.entries(t.env).some(
          ([key, value]) =>
            key !== 'AGENTLANE_STATE_DIR' || value !== join(homedir(), '.agentlane'),
        ))) ||
    t.env_vars?.length ||
    t.cwd
  )
    return false;
  if (
    client === 'codex' &&
    (!entry.enabled || entry.enabled_tools != null || entry.disabled_tools?.length)
  )
    return false;
  return true;
}
async function dependencies(opts, mutate) {
  const lockfile = join(root, 'package-lock.json');
  const lockBytes = await file(lockfile);
  const lock = JSON.parse(lockBytes);
  async function installed(base) {
    for (const [path, expected] of Object.entries(lock.packages)) {
      if (!path || expected.dev || expected.optional) continue;
      const current = await json(join(base, path, 'package.json'));
      if (current?.version !== expected.version) return false;
    }
    return true;
  }
  if (await installed(root)) return;
  if (!mutate)
    stop('DEPENDENCIES_MISSING', 'Run setup to install the locked npm dependencies.', 'pending');

  // npm ci removes node_modules before fetching missing artifacts. Keep
  // the current tree usable until a complete replacement has been checked.
  const live = join(root, 'node_modules');
  const prior = await directory(live);
  const manifestPath = join(root, 'package.json');
  const manifestBytes = await file(manifestPath);
  const stage = await mkdtemp(join(root, '.agentlane-deps-'));
  const previous = join(stage, 'previous');
  let keepPrevious = false;
  try {
    await writeFile(join(stage, 'package.json'), manifestBytes, { flag: 'wx' });
    await writeFile(join(stage, 'package-lock.json'), lockBytes, { flag: 'wx' });
    // Keep project registry settings without copying credentials.
    if (await info(join(root, '.npmrc'))) await symlink('../.npmrc', join(stage, '.npmrc'));
    await installLocked(opts, stage);
    const next = join(stage, 'node_modules');
    if (!(await directory(next)) || !(await installed(stage)))
      stop('DEPENDENCIES_INCOMPLETE', 'Retry setup after reviewing the locked npm install.');

    const changed = () =>
      stop('FILE_CHANGED', 'The checkout changed during setup. Review the installation and retry.');
    if (
      !(await file(manifestPath))?.equals(manifestBytes) ||
      !(await file(lockfile))?.equals(lockBytes)
    )
      changed();
    const current = await directory(live);
    if (
      prior?.dev !== current?.dev ||
      prior?.ino !== current?.ino ||
      prior?.ctimeMs !== current?.ctimeMs
    )
      changed();
    if (prior) {
      await rename(live, previous);
      keepPrevious = true;
    }
    try {
      // Check the directory we actually moved. An installer outside our
      // lock can replace the original between the last lookup and rename.
      if (prior) {
        const moved = await info(previous);
        if (moved?.dev !== prior.dev || moved?.ino !== prior.ino) changed();
      }
      await rename(next, live);
      keepPrevious = false;
    } catch (error) {
      if (prior) {
        try {
          if (!(await info(live))) {
            await rename(previous, live);
            keepPrevious = false;
          }
        } catch {
          // Never remove the only remaining copy of a working installation.
        }
        if (keepPrevious)
          stop(
            'DEPENDENCY_RESTORE_REQUIRED',
            'Review node_modules and the saved tree at ' + previous,
          );
      }
      if (error.setup) throw error;
      stop('DEPENDENCY_INSTALL_FAILED', 'Check directory permissions and retry setup.');
    }
  } finally {
    if (!keepPrevious) await rm(stage, { recursive: true, force: true });
  }
}
async function installLocked(opts, cwd) {
  const env = { ...process.env, npm_config_strict_ssl: 'true', NODE_TLS_REJECT_UNAUTHORIZED: '1' };
  try {
    await run(
      'npm',
      [
        'ci',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--strict-ssl=true',
        ...(opts.offline ? ['--offline'] : []),
      ],
      { cwd, timeout: 240000, env },
    );
  } catch (error) {
    const log = error.stderr || '';
    if (/\bENOTCACHED\b/.test(log))
      stop(
        'DEPENDENCY_CACHE_MISS',
        'The npm cache is missing a locked package. Seed the cache for this revision or, with approved network access, rerun without --offline.',
      );
    const code = /CERT_|SELF_SIGNED|certificate/i.test(log)
      ? 'DEPENDENCY_TLS'
      : /E403|ENETUNREACH|ENOTFOUND|ECONN/.test(log)
        ? 'DEPENDENCY_NETWORK'
        : 'DEPENDENCY_INSTALL_FAILED';
    stop(
      code,
      'Check npm connectivity and approved CA configuration, or seed the matching npm cache and rerun with --offline.',
    );
  }
}
async function sdkVerify(opts) {
  const { chromium } = await import('playwright');
  const { isolatedEngine } = await import('../src/platform/engine.js');
  let browserPath = opts['browser-path'];
  if (!browserPath) {
    browserPath = await isolatedEngine().catch(() => undefined);
    if (!browserPath) {
      const bundled = chromium.executablePath();
      if (await info(bundled)) browserPath = bundled;
      else {
        const candidates =
          process.platform === 'darwin'
            ? [
                '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
                '/Applications/Chromium.app/Contents/MacOS/Chromium',
              ]
            : ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium'];
        const discovered = [];
        for (const path of candidates) if (await info(path)) discovered.push(path);
        stop(
          'BROWSER_UNAVAILABLE',
          'With approved network access, run node node_modules/playwright/cli.js install chromium and repeat setup. Offline, provision the pinned engine or supply a trusted Chromium executable with --browser-path.' +
            (discovered.length ? ' Existing browser paths: ' + discovered.join(', ') : ''),
        );
      }
    }
  }
  const browser = await chromium
    .launch({ executablePath: browserPath, chromiumSandbox: true, timeout: 15000 })
    .catch(() =>
      stop(
        'BROWSER_START_FAILED',
        'Check executable compatibility, system libraries and Chromium sandbox support.',
      ),
    );
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    await page.setContent('<h1>AgentLane setup check</h1>', { timeout: 5000 });
    if (
      (await page.getByRole('heading').textContent({ timeout: 5000 })) !== 'AgentLane setup check'
    )
      stop('BROWSER_CHECK_FAILED', 'Retry with a supported Chromium executable.');
    return {
      browserVersion: browser.version(),
      probe: 'disposable-browser',
      explicitExecutable: Boolean(opts['browser-path']),
    };
  } finally {
    await browser.close();
  }
}
// Only publish known protocol categories. Never copy an arbitrary bridge
// error, offered origin or surface into an installation receipt.
const bridgeProblems = new Map([
  [
    'BROWSER_BROKER_CAPACITY',
    'All browser connections are busy. Wait for an existing task to finish or release its connection, then run status again.',
  ],
  [
    'BROWSER_BRIDGE_UPGRADE_REQUIRED',
    'Finish existing tasks and reconnect the matching extension and native host. Check the installed version against docs/ONBOARDING.md.',
  ],
  [
    'BROWSER_JOURNAL_UNAVAILABLE',
    'Run npm run doctor -- --browser-journal. Preserve the journal and inspect storage before reconnecting.',
  ],
]);
const workspaceProblems = new Map([
  [
    'FOCUSED',
    'Switch back to your usual window. Keep the existing AgentLane workspace open and restored.',
  ],
  ['MINIMIZED', 'Restore the existing AgentLane workspace, then switch back to your usual window.'],
  [
    'UNAVAILABLE',
    'Use Create agent window in the AgentLane popup, then leave the workspace restored and unfocused.',
  ],
]);

export async function mcpVerify(allowStatus, statePath = join(homedir(), '.agentlane')) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'agentlane-setup', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [source],
    stderr: 'ignore',
    env: { AGENTLANE_STATE_DIR: statePath },
  });
  try {
    await client.connect(transport, { timeout: 5000 });
    const { tools } = await client.listTools({}, { timeout: 5000 });
    if (tools.length !== 8 || !tools.some((tool) => tool.name === 'lane_open'))
      stop('MCP_PROTOCOL_MISMATCH', 'Check that the MCP server came from this source.');
    if (!allowStatus) return { tools: tools.length };
    const socket = await info(join(statePath, 'browser.sock'));
    if (!socket) return { bridge: false };
    if (!socket.isSocket() || socket.uid !== process.getuid() || (socket.mode & 0o777) !== 0o600)
      stop(
        'UNSAFE_BRIDGE_SOCKET',
        'Run npm run doctor and review the existing socket. Preserve active sessions.',
      );
    let reply;
    try {
      reply = await client.callTool(
        { name: 'lane_open', arguments: { action: 'status' } },
        undefined,
        { timeout: 7000 },
      );
    } catch (error) {
      if (error.code === -32001) return { bridge: false };
      throw error;
    }
    if (reply.isError) {
      const code = reply.structuredContent?.code;
      return bridgeProblems.has(code) ? { bridge: false, code } : { bridge: false };
    }
    const status = reply.structuredContent || JSON.parse(reply.content[0].text);
    return { bridge: true, workspace: status.workspaceState, tools: tools.length };
  } finally {
    await transport.close();
  }
}
async function safeParents(path) {
  // Compare the same lexical form as join() uses for destination paths.
  // Reject symlinked destination components below the operator's home.
  const home = resolve(homedir());
  while (path.startsWith(home + '/')) {
    await directory(path);
    path = dirname(path);
  }
  if (path !== home)
    stop('CUSTOM_PATH', 'Use the manual guide for destinations outside your home.');
}
async function privateLock(path, action) {
  await mkdir(path, { mode: 0o700 }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
    stop(
      'SETUP_LOCKED',
      'Another setup may be running. Check the PID in ' +
        join(path, 'owner') +
        ' before removing the abandoned lock directory.',
    );
  });
  try {
    await writeFile(join(path, 'owner'), String(process.pid) + '\n', { mode: 0o600, flag: 'wx' });
    return await action();
  } finally {
    await rm(join(path, 'owner'), { force: true });
    await rmdir(path);
  }
}
async function approvedExtension(opts, config) {
  const store = opts['extension-id'] === manifest.personal.storeExtensionId;
  const expected = config.version;
  const id = opts['extension-id'];
  if (!id || !opts['extension-version'])
    stop(
      'EXTENSION_CONFIRMATION',
      'In the intended Chrome profile open chrome://extensions, load unpacked from ' +
        join(root, 'extension') +
        ' or install the matching Web Store build. Approve Chrome permissions and rerun with --extension-id and --extension-version from its card.',
      'waiting',
    );
  if (opts['extension-version'] !== expected)
    stop(
      'EXTENSION_VERSION_MISMATCH',
      'Use an extension matching source version ' +
        expected +
        (store
          ? '. If the store version differs, use the unpacked build or its matching manual setup guide.'
          : '. Reload the correct unpacked build.'),
    );
  return {
    id,
    sourceVersion: expected,
    route: store ? 'store' : 'unpacked',
    versionEvidence: 'operator-confirmed',
  };
}
async function personal(opts, stage, preview, mutate, installDeps) {
  const home = homedir();
  if (process.env.AGENTLANE_STATE_DIR || process.env.CLAUDE_CONFIG_DIR || process.env.CODEX_HOME)
    stop(
      'CUSTOM_ENVIRONMENT',
      'Use the manual installation guide for custom state or client paths.',
    );
  const runtime = join(home, '.agentlane');
  const launcher = join(runtime, 'native-host');
  const nativeSource = join(root, 'src/native-host.js');
  const target = join(browsers().chrome, HOST_NAME + '.json');
  const skill = join(
    home,
    opts.client === 'codex' ? '.codex' : '.claude',
    'skills',
    'agentlane-browser',
  );
  const ledger = join(runtime, 'setup-' + opts.client + '.json');
  const peerLedger = join(
    runtime,
    'setup-' + (opts.client === 'codex' ? 'claude' : 'codex') + '.json',
  );
  const lock = join(home, '.agentlane-setup.lock');
  for (const path of [runtime, dirname(target), dirname(skill)]) await safeParents(path);
  const chrome = '/Applications/Google Chrome.app/Contents/Info.plist';
  preview.push(target, launcher, skill, ledger, opts.client + ' user MCP entry agentlane');
  const pkg = await json(join(root, 'package.json'));
  const extension = await json(join(root, 'extension/manifest.json'));
  await stage('compatibility', async () => {
    if (process.platform !== 'darwin' || !manifest.personal.architectures.includes(process.arch))
      stop(
        'PERSONAL_UNSUPPORTED',
        'Personal mode requires Chrome on macOS. Use --mode sdk for disposable checks.',
      );
    let version;
    if (opts.command !== 'uninstall') {
      version = (
        await run('/usr/bin/plutil', [
          '-extract',
          'CFBundleShortVersionString',
          'raw',
          chrome,
        ]).catch(() =>
          stop('CHROME_NOT_FOUND', 'Install supported Google Chrome in /Applications.'),
        )
      ).stdout.trim();
      if (
        !/^\d+\.\d+\.\d+\.\d+$/.test(version) ||
        Number(version.split('.')[0]) < manifest.personal.minimumChrome
      )
        stop('CHROME_VERSION', 'Update Google Chrome to version 134 or newer.');
    }
    const advisory = await protectedPathAdvisory([
      { role: 'node', path: process.execPath },
      { role: 'checkout', path: root },
      { role: 'launcher', path: launcher },
    ]);
    if (advisory) stop('PROTECTED_PATH', advisory);
    await run(opts.client, ['--version']).catch(() =>
      stop('CLIENT_UNAVAILABLE', 'Install the selected coding client and put its CLI on PATH.'),
    );
    return { chrome: version, agentlane: pkg.version };
  });
  if (opts.command !== 'uninstall') await installDeps();
  async function processSetup() {
    const selected = await stage('extension', () => approvedExtension(opts, extension));
    await directory(runtime, true);
    const desired = nativeLauncher(runtime, process.execPath, nativeSource);
    const prior = await json(ledger);
    if (
      prior &&
      (prior.version !== 1 ||
        prior.root !== root ||
        prior.client !== opts.client ||
        prior.extension !== selected.id)
    )
      stop(
        'RECEIPT_CONFLICT',
        'Inspect the earlier setup receipt and use the manual migration guide.',
      );
    const receipt = prior || {
      version: 1,
      root,
      client: opts.client,
      extension: selected.id,
      owned: {},
    };
    const save = async () => {
      const next = ledger + '.' + process.pid;
      await writeFile(next, JSON.stringify(receipt) + '\n', { mode: 0o600, flag: 'wx' });
      await rename(next, ledger);
    };
    const expectedOrigin = 'chrome-extension://' + selected.id + '/';
    async function hostState() {
      const registered = await json(target);
      const actual = await file(launcher);
      if (
        registered &&
        (registered.name !== HOST_NAME ||
          registered.type !== 'stdio' ||
          registered.path !== launcher ||
          !equal(registered.allowed_origins, [expectedOrigin]))
      )
        stop(
          'HOST_CONFLICT',
          'The native registration differs. Follow the reviewed manifest backup and migration procedure.',
        );
      if (
        (actual && ((await info(launcher)).mode & 0o777) !== 0o700) ||
        (actual && actual.toString() !== desired)
      )
        stop(
          'LAUNCHER_CONFLICT',
          'The launcher uses another installation or Node runtime. Follow the manual bridge repair guide.',
        );
      if (registered && (!actual || !((await info(launcher)).mode & 0o100)))
        stop(
          'HOST_INCOMPLETE',
          'The registration exists without an executable launcher. Follow the manual bridge repair guide.',
        );
      return { registered };
    }
    const changes = [];
    async function component(name, check) {
      return stage(name, async () => {
        const value = await check();
        if (!value && opts.command !== 'uninstall') {
          if (!mutate && !opts['dry-run'])
            stop(
              'SETUP_REQUIRED',
              'Review the preview, then run setup to install the missing ' +
                { nativeBridge: 'native bridge', mcp: 'MCP entry', skills: 'browser skill' }[name] +
                '.',
              'pending',
            );
          changes.push(name);
        }
        return value;
      });
    }
    const host = await component('nativeBridge', async () => (await hostState()).registered);
    const mcp = await component('mcp', async () => {
      const entry = await clientEntry(opts.client);
      if (entry && !matches(entry, opts.client))
        stop(
          'MCP_CONFLICT',
          'Review the existing AgentLane MCP entry with your client before replacing it.',
        );
      return entry;
    });
    const expectedSkill = await snapshot(skillSource);
    const existingSkill = await component('skills', async () => {
      const current = await snapshot(skill);
      if (
        opts.command !== 'uninstall' &&
        current &&
        current !== expectedSkill &&
        current !== receipt.owned.skill
      )
        stop(
          'SKILL_CONFLICT',
          'Review the installed skill and preserve customizations before upgrading.',
        );
      return current;
    });
    if (opts.command === 'uninstall') {
      if (!opts.revert || !mutate)
        stop(
          'REMOVE_PREVIEW',
          'Finish active AgentLane tasks, then rerun uninstall with --revert to remove unchanged setup-owned entries.',
          'pending',
        );
      if (!prior) stop('NO_RECEIPT', 'Remove manually installed entries through the manual guide.');
      const removed = [];
      const retained = [runtime, launcher, 'Chrome extension and profile data'];
      async function removeOwned(key, path, present, unchanged, remove) {
        if (present && (!receipt.owned[key] || !unchanged)) {
          retained.push(path);
          return;
        }
        if (present) {
          await remove();
          removed.push(path);
        }
        if (receipt.owned[key]) {
          delete receipt.owned[key];
          await save();
        }
      }
      await removeOwned(
        'mcp',
        opts.client + ' MCP entry',
        mcp,
        mcp && receipt.owned.mcp === hash(JSON.stringify(mcp)),
        () =>
          stage('mcp', async () => {
            await run(opts.client, [
              'mcp',
              'remove',
              ...(opts.client === 'claude' ? ['--scope', 'user'] : []),
              'agentlane',
            ]);
            if (await clientEntry(opts.client))
              stop(
                'MCP_REMOVE_UNVERIFIED',
                'The client still reports an AgentLane MCP entry. Inspect it before retrying removal; the setup receipt and remaining components are preserved.',
              );
          }),
      );
      // The external client removal can take time. Reobserve ownership evidence
      // before deleting a skill that another local writer may have customized.
      const currentSkill = await stage('skills', () => snapshot(skill));
      await removeOwned('skill', skill, currentSkill, currentSkill === receipt.owned.skill, () =>
        rm(skill, { recursive: true }),
      );
      const peer = await json(peerLedger);
      const clientBridgeInUse = Boolean(mcp && !removed.includes(opts.client + ' MCP entry'));
      const bridgeInUse =
        clientBridgeInUse ||
        peer?.bridgeInUse ||
        Boolean(await info(join(runtime, 'browser.sock')));
      await removeOwned(
        'host',
        target,
        host,
        host && !bridgeInUse && receipt.owned.host === hash(await file(target)),
        () => rm(target),
      );
      receipt.bridgeInUse = clientBridgeInUse;
      await save();
      return { removed: true, entriesRemoved: removed, retained };
    }
    if (existingSkill && existingSkill !== expectedSkill)
      stop(
        'SKILL_UPDATE_REQUIRED',
        'Back up the earlier skill before installing the matching copy.',
      );
    if (opts['dry-run']) return { planned: true, changes };
    if (mutate && !host)
      await stage('nativeBridge', async () => {
        await run(process.execPath, [
          'scripts/install-host.mjs',
          selected.id,
          '--preserve-launcher',
        ]);
        await hostState();
        receipt.owned.host = hash(await file(target));
        await save();
      });
    if (mutate && !mcp)
      await stage('mcp', async () => {
        await run(opts.client, [
          'mcp',
          'add',
          ...(opts.client === 'claude' ? ['--scope', 'user'] : []),
          'agentlane',
          '--',
          process.execPath,
          source,
        ]);
        const added = await clientEntry(opts.client);
        if (!matches(added, opts.client))
          stop(
            'MCP_UNVERIFIED',
            'Inspect the new MCP entry with your client. Rerun after correcting its launch command.',
          );
        receipt.owned.mcp = hash(JSON.stringify(added));
        await save();
      });
    if (mutate && !existingSkill)
      await stage('skills', async () => {
        await run(process.execPath, ['scripts/install-skill.mjs', '--target', opts.client]);
        if ((await snapshot(skill)) !== expectedSkill)
          stop('SKILL_UNVERIFIED', 'Review the new skill directory and retry.');
        receipt.owned.skill = expectedSkill;
        await save();
      });
    if (mutate && !receipt.bridgeInUse) {
      receipt.bridgeInUse = true;
      await save();
    }
    async function verifyBridge() {
      try {
        return await mcpVerify(true);
      } catch (error) {
        if (error.setup) throw error;
        stop(
          'MCP_START_FAILED',
          'Run npm run doctor and check the Node executable and native host registration.',
        );
      }
    }
    // The status probe already checks discovery. Do not start another MCP
    // process for that same check or while Chrome has no socket to answer.
    const first = await stage('verification', verifyBridge);
    const result = await stage('permissions', async () => {
      const deadline = performance.now() + Number(opts.wait) * 1000;
      let check = first;
      for (;;) {
        if (check.bridge && check.workspace === 'READY') return check;
        if (check.code === 'BROWSER_BRIDGE_UPGRADE_REQUIRED')
          stop(check.code, bridgeProblems.get(check.code));
        const remaining = deadline - performance.now();
        if (remaining <= 0) break;
        await new Promise((done) => setTimeout(done, Math.min(1000, remaining)));
        if (performance.now() >= deadline) break;
        check = (await info(join(runtime, 'browser.sock')))
          ? await verifyBridge()
          : { bridge: false };
      }
      if (bridgeProblems.has(check.code))
        stop(check.code, bridgeProblems.get(check.code), 'waiting');
      if (workspaceProblems.has(check.workspace))
        stop('WORKSPACE_' + check.workspace, workspaceProblems.get(check.workspace), 'waiting');
      stop(
        'CHROME_ACTION_REQUIRED',
        'In the intended profile open AgentLane, review the screenshot/input disclosure and choose Prepare or Connect. Leave its workspace restored and unfocused, then rerun. For bridge errors run npm run doctor.',
        'waiting',
      );
    });
    return { ...result, extension: selected, freshClientSessionRequired: true };
  }
  return mutate ? privateLock(lock, processSetup) : processSetup();
}
export async function setup(opts) {
  const statuses = Object.fromEntries(manifest.stages.map((name) => [name, { state: 'pending' }]));
  const preview = [];
  let active = 'discovery';
  async function stage(name, work) {
    active = name;
    const result = await work();
    statuses[name] = { state: 'passed' };
    return result;
  }
  const mutate = !opts['dry-run'] && ['setup', 'repair', 'uninstall'].includes(opts.command);
  try {
    await stage('discovery', async () => ({ root }));
    await stage('compatibility', async () => {
      try {
        requireNode();
      } catch {
        stop('NODE_VERSION', 'Install Node 22.13.0 or newer.');
      }
      if (opts.mode === 'sdk' && !['darwin', 'linux'].includes(process.platform))
        stop('SDK_PLATFORM', 'This setup command verifies disposable browsers on macOS or Linux.');
    });
    await stage('download', async () => ({ kind: 'operator-selected source tree' }));
    preview.push(join(root, 'node_modules'));
    // Do not let competing setup invocations modify the dependency tree together.
    const installDeps = () => stage('dependencies', () => dependencies(opts, mutate));
    const prepare = () =>
      mutate ? privateLock(join(root, '.agentlane-setup.lock'), installDeps) : installDeps();
    let result;
    if (opts.mode === 'personal') result = await personal(opts, stage, preview, mutate, prepare);
    else {
      if (opts.command !== 'uninstall') await prepare();
      for (const name of ['extension', 'nativeBridge', 'mcp', 'skills', 'permissions'])
        statuses[name] = { state: 'not-applicable' };
      if (opts.command === 'uninstall')
        stop('SDK_UNINSTALL_MANUAL', 'Remove the disposable checkout when it is idle.');
      result = opts['dry-run']
        ? { planned: true }
        : await stage('verification', () => sdkVerify(opts));
    }
    if (result.planned && result.changes)
      for (const name of result.changes) statuses[name] = { state: 'planned' };
    if (!result.planned && !result.removed) statuses.ready = { state: 'passed' };
    return {
      schemaVersion: 1,
      mode: opts.mode,
      state: result.removed ? 'removed' : result.planned ? 'planned' : 'ready',
      statuses,
      preview,
      result,
    };
  } catch (error) {
    const problem = error.setup || {
      state: 'blocked',
      code: 'SETUP_CHECK_FAILED',
      action:
        'Review the affected stage, client CLI and destination permissions. Run npm run doctor for bridge details.',
    };
    statuses[active] = problem;
    return { schemaVersion: 1, mode: opts.mode, state: problem.state, statuses, preview, problem };
  }
}
if (isEntrypoint(import.meta)) {
  if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
    console.log(`Usage: node scripts/setup.mjs [status|doctor|setup|repair|uninstall] [options]

Start with a preview on macOS with Chrome 134+ and Node.js 22.13+
  node scripts/setup.mjs setup --client codex --dry-run --json

  --client codex|claude       Select the local client (default codex)
  --extension-id ID           Copy the ID from chrome://extensions
  --extension-version VERSION Use the version on that same card
  --wait 0..300               Seconds to wait for Chrome readiness
  --dry-run                   Inspect prerequisites without installing
  --json                      Print a machine-readable stage report
  --offline                   Use the local npm cache
  --mode sdk                  Verify a disposable browser on macOS or Linux
  --browser-path PATH         Use an absolute trusted executable for SDK setup
  --revert                    Remove unchanged setup-owned entries with uninstall

Status is the default. Setup and repair can install missing components.
Read docs/ONBOARDING.md before changing an existing installation.`);
  } else
    try {
      const opts = options(process.argv.slice(2));
      const report = await setup(opts);
      if (opts.json) console.log(JSON.stringify(report));
      else {
        console.log('AgentLane ' + report.mode + ' setup is ' + report.state + '.');
        for (const [name, entry] of Object.entries(report.statuses))
          console.log('  ' + name.padEnd(14) + entry.state);
        if (report.preview.length)
          console.log('Paths and entries in scope\n  ' + report.preview.join('\n  '));
        if (report.problem) console.log(report.problem.code + '  ' + report.problem.action);
        if (report.result?.freshClientSessionRequired)
          console.log('Start a fresh client session, then check lane_open with action status.');
      }
      if (!['ready', 'planned', 'removed'].includes(report.state)) process.exitCode = 2;
    } catch {
      console.error('Invalid setup arguments. See docs/ONBOARDING.md.');
      process.exitCode = 64;
    }
}
