import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { acquireSource } from '../scripts/acquire-source.mjs';
import { planMigration, applyMigration } from '../scripts/migration.mjs';
import { options, mcpVerify } from '../scripts/setup.mjs';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';

const exec = promisify(execFile);
const node = process.execPath;
const source = resolve('.');
const id = 'a'.repeat(32);
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const stubs = `#!${node}
const fs = require('node:fs');
const p = process.env.HOME + '/.fixture-mcp.json';
const [group, action, ...args] = process.argv.slice(2);
if (group === '--version') process.exit(0);
if (group !== 'mcp') process.exit(70);
if (action === 'get') {
  if (fs.existsSync(p)) process.stdout.write(fs.readFileSync(p));
  else { console.error("Error: No MCP server named 'agentlane' found."); process.exitCode = 1; }
} else if (action === 'add') {
  const [command, ...serverArgs] = args.slice(args.indexOf('--') + 1);
  fs.writeFileSync(p, JSON.stringify({name:'agentlane',enabled:true,transport:{type:'stdio',command,args:serverArgs}}),{flag:'wx',mode:0o600});
} else if (action === 'remove') fs.unlinkSync(p);
else process.exit(71);
`;
const claudeStub = `#!${node}
const fs = require('node:fs');
const p = process.env.HOME + '/.claude.json';
const [group, action, scope, user, name, ...args] = process.argv.slice(2);
if (group === '--version') process.exit(0);
if (group !== 'mcp' || scope !== '--scope' || user !== 'user' || name !== 'agentlane')
  process.exit(70);
const config = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p)) : {};
config.mcpServers ||= {};
if (action === 'add' && args[0] === '--' && !config.mcpServers.agentlane) {
  config.mcpServers.agentlane = { type:'stdio', command: args[1], args:args.slice(2), env:{} };
} else if (action === 'remove') delete config.mcpServers.agentlane;
else process.exit(71);
fs.writeFileSync(p, JSON.stringify(config), {mode:0o600});
`;
async function temp(t) {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'al-onboard-')));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
test('schema defaults to read-only personal status and rejects unknown options or invalid targets', () => {
  assert.equal(options([]).command, 'status');
  for (const args of [
    ['setup', '--mode', 'personalish'],
    ['setup', '--extension-id', '../escape'],
    ['setup', '--browser-path', 'relative'],
    ['setup', '--wait', '301'],
    ['setup', ' extra'],
  ])
    assert.throws(() => options(args));
});
async function fixture(
  t,
  { checkoutName = 'checkout', homeName = 'user', homeSuffix = '', syntheticChrome = false } = {},
) {
  const dir = await temp(t);
  const checkout = join(dir, checkoutName);
  const fakeHome = join(dir, homeName);
  const bin = join(dir, 'bin');
  await Promise.all([checkout, fakeHome, bin].map((path) => mkdir(path, { mode: 0o700 })));
  for (const name of ['scripts', 'src', 'skills', 'extension', 'package.json', 'package-lock.json'])
    await cp(join(source, name), join(checkout, name), { recursive: true });
  await symlink(join(source, 'node_modules'), join(checkout, 'node_modules'), 'dir');
  await writeFile(join(bin, 'codex'), stubs, { mode: 0o700 });
  await writeFile(join(bin, 'claude'), claudeStub, { mode: 0o700 });
  const chromeState = join(dir, 'chrome-version');
  const nodeArgs = [];
  if (syntheticChrome) {
    const preload = join(dir, 'chrome-fixture.mjs');
    await writeFile(chromeState, '157.0.0.0');
    await writeFile(
      preload,
      `
      import child from 'node:child_process';
      import { readFileSync } from 'node:fs';
      import { promisify } from 'node:util';
      import { syncBuiltinESMExports } from 'node:module';
      const original = child.execFile;
      const originalPromise = promisify(original);
      child.execFile = (...args) => original(...args);
      child.execFile[promisify.custom] = async (command, args, options) => {
        if (command !== '/usr/bin/plutil') return originalPromise(command, args, options);
        const version = readFileSync(${JSON.stringify(chromeState)}, 'utf8');
        if (version === 'missing') throw Object.assign(Error('Synthetic missing Chrome'), {code:'ENOENT'});
        return {stdout:version,stderr:''};
      };
      syncBuiltinESMExports();
    `,
    );
    nodeArgs.push('--import', preload);
  }
  async function run(...args) {
    const result = await exec(node, [...nodeArgs, 'scripts/setup.mjs', ...args, '--json'], {
      cwd: checkout,
      timeout: 20000,
      env: {
        HOME: fakeHome + homeSuffix,
        PATH: bin + ':' + process.env.PATH,
        TMPDIR: dir,
        npm_config_cache: join(dir, 'npm-cache'),
        PLAYWRIGHT_BROWSERS_PATH: join(dir, 'browsers'),
      },
    }).catch((error) => {
      assert.equal(error.code, 2, error.stderr);
      return error;
    });
    return JSON.parse(result.stdout);
  }
  return { checkout, fakeHome, bin, run, chromeState, nodeArgs };
}

test('offline dry-run reports absent dependencies without invoking npm', async (t) => {
  const f = await fixture(t);
  await rm(join(f.checkout, 'node_modules'));
  const result = await f.run('setup', '--mode', 'sdk', '--offline', '--dry-run');
  assert.equal(result.problem.code, 'DEPENDENCIES_MISSING');
  await assert.rejects(readFile(join(f.checkout, '.agentlane-setup.lock', 'owner')), {
    code: 'ENOENT',
  });
});

test('dry-run detects a missing transitive runtime dependency', async (t) => {
  const f = await fixture(t);
  await rm(join(f.checkout, 'node_modules'));
  const lock = JSON.parse(await readFile(join(f.checkout, 'package-lock.json')));
  const direct = new Set(
    Object.keys(lock.packages[''].dependencies).map((name) => 'node_modules/' + name),
  );
  const missing = Object.keys(lock.packages).find(
    (path) =>
      path && !direct.has(path) && !lock.packages[path].dev && !lock.packages[path].optional,
  );
  assert(missing);
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || path === missing) continue;
    await mkdir(join(f.checkout, path), { recursive: true });
    await writeFile(
      join(f.checkout, path, 'package.json'),
      JSON.stringify({ version: entry.version }),
    );
  }
  const result = await f.run('setup', '--mode', 'sdk', '--offline', '--dry-run');
  assert.equal(result.problem.code, 'DEPENDENCIES_MISSING');
});

test('dependency certificate and registry failures are classified with no raw diagnostics', async (t) => {
  const f = await fixture(t);
  await rm(join(f.checkout, 'node_modules'));
  for (const [failure, code] of [
    ['SELF_SIGNED_CERT_IN_CHAIN', 'DEPENDENCY_TLS'],
    ['E403', 'DEPENDENCY_NETWORK'],
    ['ENOTCACHED', 'DEPENDENCY_CACHE_MISS'],
  ]) {
    const npm = join(f.bin, 'npm');
    await writeFile(
      npm,
      '#!/bin/sh\nprintf "%s\\n" "' + failure + ' PRIVATE_FIXTURE_TEXT" >&2\nexit 1\n',
      { mode: 0o700 },
    );
    const result = await f.run('setup', '--mode', 'sdk', '--offline');
    assert.equal(result.problem.code, code);
    if (failure === 'ENOTCACHED') assert.match(result.problem.action, /cache.*--offline/i);
    assert(!JSON.stringify(result).includes('PRIVATE_FIXTURE_TEXT'));
  }
});

test('missing SDK browser gives the exact local provisioning command without downloading', async (t) => {
  if (!['darwin', 'linux'].includes(process.platform)) return t.skip('SDK platform');
  const f = await fixture(t);
  await writeFile(
    join(f.checkout, 'src/platform/engine.js'),
    'export async function isolatedEngine() { throw Error("No pinned engine"); }',
  );
  const result = await f.run('setup', '--mode', 'sdk', '--offline');
  assert.equal(result.problem.code, 'BROWSER_UNAVAILABLE');
  assert.match(result.problem.action, /node node_modules\/playwright\/cli\.js install chromium/);
  assert.match(result.problem.action, /--browser-path/);
  await assert.rejects(readFile(join(f.checkout, '..', 'browsers')), { code: 'ENOENT' });
});

test('dependency repair never replaces a linked dependency directory', async (t) => {
  if (!['darwin', 'linux'].includes(process.platform)) return t.skip('SDK platform');
  const f = await fixture(t);
  const modules = join(f.checkout, 'node_modules');
  const linked = join(f.fakeHome, 'shared');
  await rm(modules);
  await mkdir(linked);
  await writeFile(join(linked, 'prior'), 'shared');
  await symlink(linked, modules, 'dir');
  const result = await f.run('repair', '--mode', 'sdk', '--offline');
  assert.equal(result.problem.code, 'UNSAFE_DIRECTORY');
  assert.equal(await realpath(modules), linked);
  assert.equal(await readFile(join(linked, 'prior'), 'utf8'), 'shared');
});

test('offline repair keeps the old dependency tree when npm has an empty cache', async (t) => {
  if (!['darwin', 'linux'].includes(process.platform)) return t.skip('SDK platform');
  const f = await fixture(t);
  const modules = join(f.checkout, 'node_modules');
  await rm(modules);
  await mkdir(join(modules, 'playwright'), { recursive: true });
  const prior = join(modules, 'playwright/package.json');
  await writeFile(prior, '{"version":"0.0.1"}');
  const result = await f.run('repair', '--mode', 'sdk', '--offline');
  assert.equal(result.problem.code, 'DEPENDENCY_CACHE_MISS');
  assert.equal(await readFile(prior, 'utf8'), '{"version":"0.0.1"}');
  assert(!(await readdir(f.checkout)).some((name) => name.startsWith('.agentlane-')));
});

for (const scenario of [
  'incomplete',
  'source changed',
  'modules changed',
  'late replacement',
  'swap failed',
  'concurrent install',
  'verified',
]) {
  test('dependency repair publishes only a verified replacement when ' + scenario, async (t) => {
    if (!['darwin', 'linux'].includes(process.platform)) return t.skip('SDK platform');
    const f = await fixture(t);
    const modules = join(f.checkout, 'node_modules');
    await rm(modules);
    await mkdir(modules);
    await writeFile(join(modules, 'prior'), 'installed');
    await writeFile(join(f.checkout, '.npmrc'), 'fund=false\n');
    if (['swap failed', 'concurrent install', 'late replacement'].includes(scenario)) {
      const preload = join(f.bin, 'swap.mjs');
      await writeFile(
        preload,
        `
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.rename;
const live = ${JSON.stringify(modules)};
const mode = ${JSON.stringify(scenario)};
fs.rename = async (from, to) => {
  if (from === live && mode === 'late replacement') {
    await rename(live, live + '.old');
    await fs.mkdir(live);
    await fs.writeFile(live + '/prior', 'concurrent');
  }
  if (to === live && from.endsWith('/node_modules')) {
    if (mode === 'swap failed') throw Error('synthetic rename failure');
    if (mode === 'concurrent install') {
      await fs.mkdir(live);
      await fs.writeFile(live + '/prior', 'concurrent');
    }
  }
  return rename(from, to);
};
syncBuiltinESMExports();
`,
      );
      f.nodeArgs.push('--import', preload);
    }
    // Use a minimal lock to separate replacement from the browser probe.
    const lock = join(f.checkout, 'package-lock.json');
    await writeFile(
      lock,
      JSON.stringify({ packages: { 'node_modules/example': { version: '1' } } }),
    );
    await writeFile(
      join(f.bin, 'npm'),
      `#!${node}
const fs = require('node:fs');
const root = ${JSON.stringify(f.checkout)};
const scenario = ${JSON.stringify(scenario)};
if (fs.readFileSync('.npmrc', 'utf8') !== 'fund=false\\n') process.exit(71);
if (scenario === 'source changed') fs.appendFileSync(root + '/package-lock.json', ' ');
if (scenario === 'modules changed') {
  fs.renameSync(root + '/node_modules', root + '/other-install');
  fs.mkdirSync(root + '/node_modules');
  fs.writeFileSync(root + '/node_modules/prior', 'concurrent');
}
fs.mkdirSync('node_modules/example', {recursive:true});
fs.writeFileSync('node_modules/example/package.json', JSON.stringify({version:scenario === 'incomplete'?'0':'1'}));
`,
      { mode: 0o700 },
    );
    const result = await f.run('repair', '--mode', 'sdk', '--offline');
    if (scenario === 'verified') {
      assert.equal(result.statuses.dependencies.state, 'passed');
      assert.deepEqual(await readdir(modules), ['example']);
    } else {
      const code =
        {
          incomplete: 'DEPENDENCIES_INCOMPLETE',
          'swap failed': 'DEPENDENCY_INSTALL_FAILED',
          'concurrent install': 'DEPENDENCY_RESTORE_REQUIRED',
        }[scenario] ?? 'FILE_CHANGED';
      assert.equal(result.problem.code, code);
      assert.deepEqual(await readdir(modules), ['prior']);
      assert.equal(
        await readFile(join(modules, 'prior'), 'utf8'),
        ['modules changed', 'late replacement', 'concurrent install'].includes(scenario)
          ? 'concurrent'
          : 'installed',
      );
    }
    assert.equal(await readFile(join(f.checkout, '.npmrc'), 'utf8'), 'fund=false\n');
    const left = (await readdir(f.checkout)).filter((name) => name.startsWith('.agentlane-'));
    if (scenario === 'concurrent install') {
      assert.equal(left.length, 1);
      const saved = join(f.checkout, left[0], 'previous');
      assert(result.problem.action.includes(saved));
      assert.equal(await readFile(join(saved, 'prior'), 'utf8'), 'installed');
    } else assert.deepEqual(left, []);
  });
}

test('personal setup resumes after missing bridge, prevents competing runs and removes only owned entries', async (t) => {
  const supported =
    process.platform === 'darwin' &&
    (await readFile('/Applications/Google Chrome.app/Contents/Info.plist').then(
      () => true,
      () => false,
    ));
  const f = await fixture(t);
  const ext = ['--extension-id', id, '--extension-version', '0.2.0'];
  if (!supported) {
    if (process.platform !== 'darwin')
      assert.equal((await f.run('setup', ...ext)).problem.code, 'PERSONAL_UNSUPPORTED');
    else t.skip('Chrome app prerequisite unavailable on this macOS test host');
    return;
  }
  assert.equal(
    (await f.run('setup', '--extension-id', id, '--extension-version', '0.1.1')).problem.code,
    'EXTENSION_VERSION_MISMATCH',
  );
  const lock = join(f.fakeHome, '.agentlane-setup.lock');
  await mkdir(lock);
  assert.equal((await f.run('setup', ...ext)).problem.code, 'SETUP_LOCKED');
  await rm(lock, { recursive: true });
  const preview = await f.run('setup', ...ext, '--dry-run');
  assert.equal(preview.state, 'planned');
  for (const stage of ['nativeBridge', 'mcp', 'skills'])
    assert.equal(preview.statuses[stage].state, 'planned');
  assert.deepEqual(preview.result.changes, ['nativeBridge', 'mcp', 'skills']);
  const incomplete = await f.run('status', ...ext);
  assert.equal(incomplete.statuses.nativeBridge.code, 'SETUP_REQUIRED');
  assert.equal(incomplete.statuses.skills.state, 'pending');
  await assert.rejects(readFile(join(f.fakeHome, '.fixture-mcp.json')), { code: 'ENOENT' });
  await writeFile(
    join(f.fakeHome, '.fixture-mcp.json'),
    JSON.stringify({ transport: { type: 'http' } }),
    { mode: 0o600 },
  );
  assert.equal((await f.run('setup', ...ext)).problem.code, 'MCP_CONFLICT');
  await rm(join(f.fakeHome, '.fixture-mcp.json'));
  const host = join(
    f.fakeHome,
    'Library/Application Support/Google/Chrome/NativeMessagingHosts/org.agentlane.browser.json',
  );
  const runtime = join(f.fakeHome, '.agentlane');
  // Count MCP process starts without changing its protocol or calls.
  const starts = join(f.fakeHome, 'mcp-starts');
  await appendFile(
    join(f.checkout, 'src/mcp.js'),
    '\nimport { appendFileSync } from "node:fs"; appendFileSync(' +
      JSON.stringify(starts) +
      ', "1");\n',
  );

  assert.equal((await f.run('setup', ...ext)).problem.code, 'CHROME_ACTION_REQUIRED');
  assert.equal(await readFile(starts, 'utf8'), '1');
  const before = await readFile(host);
  assert.deepEqual((await f.run('setup', ...ext, '--dry-run')).result.changes, []);
  assert.deepEqual(JSON.parse(before).allowed_origins, ['chrome-extension://' + id + '/']);
  assert.equal(
    (await f.run('repair', ...ext, '--wait', '2')).problem.code,
    'CHROME_ACTION_REQUIRED',
  );
  assert.equal(await readFile(starts, 'utf8'), '11');
  assert.deepEqual(await readFile(host), before);
  const owned = JSON.parse(await readFile(join(runtime, 'setup-codex.json')));
  assert.equal(owned.owned.host, sha(before));
  const claude = ['--client', 'claude', ...ext];
  const config = join(f.fakeHome, '.claude.json');
  await writeFile(config, JSON.stringify({ mcpServers: { other: { type: 'http' } } }), {
    mode: 0o600,
  });
  assert.equal((await f.run('setup', ...claude)).problem.code, 'CHROME_ACTION_REQUIRED');
  const result = JSON.parse(await readFile(config)).mcpServers;
  assert.equal(result.agentlane.type, 'stdio');
  assert.equal(result.other.type, 'http');
  const firstRemoval = await f.run('uninstall', ...ext, '--revert');
  assert.equal(firstRemoval.state, 'removed');
  assert(firstRemoval.result.retained.includes(host));
  assert.deepEqual(await readFile(host), before);
  await assert.rejects(readFile(join(f.fakeHome, '.fixture-mcp.json')), { code: 'ENOENT' });
  assert.equal((await f.run('uninstall', ...claude, '--revert')).state, 'removed');
  assert.deepEqual(JSON.parse(await readFile(config)).mcpServers, { other: { type: 'http' } });
  assert.equal((await f.run('uninstall', ...ext, '--revert')).state, 'removed');
  await assert.rejects(readFile(host), { code: 'ENOENT' });
  assert(await readFile(join(runtime, 'native-host')));
  assert.deepEqual(JSON.parse(await readFile(join(runtime, 'setup-codex.json'))).owned, {});
});

test('offline artifact acquisition checks digest and selected revision before returning source', async (t) => {
  const r = await temp(t);
  const directory = join(r, 'input');
  await mkdir(directory);
  const data = {
    'package.json': '{"version":"0.2.0"}',
    'package-lock.json': '{"version":"0.2.0"}',
    'sbom.cdx.json': '{}',
    'THIRD-PARTY-NOTICES.txt': 'fixture',
  };
  const row = (path) => ({ path, bytes: Buffer.byteLength(data[path]), sha256: sha(data[path]) });
  const revision = 'a'.repeat(40);
  data['source-provenance.json'] = JSON.stringify({
    format: 2,
    sourceCommit: revision,
    sourceDirty: false,
    lockSha256: sha(data['package-lock.json']),
    files: ['package.json', 'package-lock.json'].map(row),
    generated: ['sbom.cdx.json', 'THIRD-PARTY-NOTICES.txt'].map(row),
  });
  for (const [path, bytes] of Object.entries(data)) await writeFile(join(directory, path), bytes);
  const zip = join(r, 'source.zip');
  execFileSync(
    '/usr/bin/python3',
    [
      '-c',
      'import sys,zipfile,os\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n for n in os.listdir("."): z.write(n)',
      zip,
    ],
    { cwd: directory },
  );
  const sum = sha(await readFile(zip));
  const dest = join(r, 'installation');
  await assert.rejects(acquireSource(zip, '0'.repeat(64), revision, dest), /ZIP_DIGEST/);
  await assert.rejects(acquireSource(zip, sum, 'b'.repeat(40), dest), /revision differs/);
  const receipt = await acquireSource(zip, sum, revision, dest);
  assert.equal(receipt.revisionMatched, true);
  assert.equal(receipt.files, 5);
  const original = await readFile(join(dest, 'package.json'));
  await assert.rejects(acquireSource(zip, sum, revision, dest), { code: 'EEXIST' });
  assert.deepEqual(await readFile(join(dest, 'package.json')), original);
});

test('setup distinguishes broker refusal and workspace state without leaking status data', async (t) => {
  const dir = await temp(t);
  const socketPath = join(dir, 'browser.sock');
  let mode;
  const observed = [];
  const server = createServer((socket) => {
    createInterface({ input: socket }).on('line', (line) => {
      const { id, op } = JSON.parse(line);
      observed.push(op);
      const reply =
        op === '__hello'
          ? { result: { protocol: mode === 'legacy' ? 1 : 2, collaboration: true } }
          : mode === 'busy'
            ? {
                error: 'private sentinel',
                details: { code: 'BROWSER_BROKER_CAPACITY', message: 'private sentinel' },
              }
            : { result: { workspaceState: mode, offers: [{ origin: 'private sentinel' }] } };
      socket.write(JSON.stringify({ id, ...reply }) + '\n');
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await chmod(socketPath, 0o600);
  for (const [state, expected] of [
    ['busy', { bridge: false, code: 'BROWSER_BROKER_CAPACITY' }],
    ['legacy', { bridge: false, code: 'BROWSER_BRIDGE_UPGRADE_REQUIRED' }],
    ['FOCUSED', { bridge: true, workspace: 'FOCUSED', tools: 8 }],
    ['MINIMIZED', { bridge: true, workspace: 'MINIMIZED', tools: 8 }],
    ['READY', { bridge: true, workspace: 'READY', tools: 8 }],
  ]) {
    mode = state;
    assert.deepEqual(await mcpVerify(true, dir), expected);
  }
  assert(observed.every((op) => ['__hello', 'status'].includes(op)));
});

test('setup help does not run the requested installation', async (t) => {
  const home = await temp(t);
  const result = await exec(node, ['scripts/setup.mjs', 'setup', '--help'], {
    env: { HOME: home },
  });
  assert.match(result.stdout, /--dry-run/);
  assert.match(result.stdout, /--extension-version/);
  assert.match(result.stdout, /docs\/ONBOARDING.md/);
  await assert.rejects(readFile(join(home, '.agentlane', 'native-host')), { code: 'ENOENT' });
});

test('guided setup recognizes migrated default state without owning preexisting entries', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
  const f = await fixture(t);
  const hostDir = join(
    f.fakeHome,
    'Library/Application Support/Google/Chrome/NativeMessagingHosts',
  );
  const legacy = join(f.fakeHome, '.still');
  const codeHome = join(f.fakeHome, '.codex');
  await mkdir(hostDir, { recursive: true });
  await mkdir(legacy, { mode: 0o700 });
  await mkdir(codeHome);
  const launcher = join(legacy, 'native-host');
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  await writeFile(
    launcher,
    '#!/bin/sh\nexec ' +
      quote(node) +
      ' ' +
      quote(join(f.checkout, 'src/native-host.js')) +
      ' "$@"\n',
    { mode: 0o700 },
  );
  await writeFile(
    join(hostDir, 'org.still.browser.json'),
    JSON.stringify({
      name: 'org.still.browser',
      type: 'stdio',
      path: launcher,
      allowed_origins: ['chrome-extension://' + id + '/'],
    }),
    { mode: 0o600 },
  );
  const configs = {
    still: {
      name: 'still',
      enabled: true,
      transport: { type: 'stdio', command: node, args: [join(f.checkout, 'src/mcp.js')] },
    },
  };
  const mcp = {
    get: async (name) => configs[name] ?? null,
    add: async (name, command, args, env) => {
      configs[name] = { name, enabled: true, transport: { type: 'stdio', command, args, env } };
    },
    remove: async (name) => {
      delete configs[name];
    },
  };
  const plan = () =>
    planMigration({
      home: f.fakeHome,
      codeHome,
      hostDir,
      repo: f.checkout,
      nodePath: node,
      oldMcp: configs.still ?? null,
      newMcp: configs.agentlane ?? null,
    });
  await applyMigration(await plan(), mcp);
  await applyMigration(await plan(), mcp);
  await writeFile(join(f.fakeHome, '.fixture-mcp.json'), JSON.stringify(configs.agentlane), {
    mode: 0o600,
  });
  const args = ['--extension-id', id, '--extension-version', '0.2.0'];
  for (const command of ['setup', 'repair'])
    assert.equal((await f.run(command, ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  const host = await readFile(join(hostDir, 'org.agentlane.browser.json'));
  const config = await readFile(join(f.fakeHome, '.fixture-mcp.json'));
  assert.equal((await f.run('uninstall', ...args, '--revert')).state, 'removed');
  assert.deepEqual(await readFile(join(hostDir, 'org.agentlane.browser.json')), host);
  assert.deepEqual(await readFile(join(f.fakeHome, '.fixture-mcp.json')), config);
  assert(await readFile(join(codeHome, 'skills/agentlane-browser/SKILL.md')));
  for (const env of [
    { AGENTLANE_STATE_DIR: join(f.fakeHome, '.agentlane'), EXTRA: 'refused' },
    { AGENTLANE_STATE_DIR: join(f.fakeHome, 'other-state') },
    [],
    'invalid',
  ]) {
    configs.agentlane.transport.env = env;
    await writeFile(join(f.fakeHome, '.fixture-mcp.json'), JSON.stringify(configs.agentlane), {
      mode: 0o600,
    });
    assert.equal((await f.run('setup', ...args)).problem.code, 'MCP_CONFLICT');
  }
});

test('uninstall verifies client removal before retiring ownership or shared components', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
  const f = await fixture(t);
  const args = ['--extension-id', id, '--extension-version', '0.2.0'];
  assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  const receipt = join(f.fakeHome, '.agentlane/setup-codex.json');
  const host = join(
    f.fakeHome,
    'Library/Application Support/Google/Chrome/NativeMessagingHosts/org.agentlane.browser.json',
  );
  const config = join(f.fakeHome, '.fixture-mcp.json');
  const skill = join(f.fakeHome, '.codex/skills/agentlane-browser/SKILL.md');
  const before = await Promise.all([receipt, host, config, skill].map((path) => readFile(path)));
  await writeFile(join(f.bin, 'codex'), stubs.replace('fs.unlinkSync(p)', 'undefined'), {
    mode: 0o700,
  });
  const failed = await f.run('uninstall', ...args, '--revert');
  assert.equal(failed.state, 'blocked', JSON.stringify(failed));
  assert.equal(failed.problem.code, 'MCP_REMOVE_UNVERIFIED');
  assert.equal(failed.statuses.mcp.state, 'blocked');
  for (const [index, path] of [receipt, host, config, skill].entries())
    assert.deepEqual(await readFile(path), before[index]);
  await writeFile(join(f.bin, 'codex'), stubs, { mode: 0o700 });
  const removed = await f.run('uninstall', ...args, '--revert');
  assert.equal(removed.state, 'removed');
  await assert.rejects(readFile(config), { code: 'ENOENT' });
  await assert.rejects(readFile(skill), { code: 'ENOENT' });
  await assert.rejects(readFile(host), { code: 'ENOENT' });
});

for (const mutation of ['edited', 'replaced']) {
  test(
    'uninstall preserves a skill ' + mutation + ' while the client CLI removes its registration',
    async (t) => {
      if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
      const f = await fixture(t);
      const args = ['--extension-id', id, '--extension-version', '0.2.0'];
      assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
      const skill = join(f.fakeHome, '.codex/skills/agentlane-browser');
      const ledger = join(f.fakeHome, '.agentlane/setup-codex.json');
      const originalOwnership = JSON.parse(await readFile(ledger, 'utf8')).owned.skill;
      const text = 'Synthetic user customization made during MCP removal';
      await writeFile(
        join(f.bin, 'codex'),
        stubs.replace(
          'fs.unlinkSync(p)',
          `(() => {
      const skill = process.env.HOME + '/.codex/skills/agentlane-browser';
      if (${JSON.stringify(mutation)} === 'replaced') {
        fs.renameSync(skill, skill + '.saved');
        fs.mkdirSync(skill);
      }
      fs.writeFileSync(process.env.HOME + '/.codex/skills/agentlane-browser/SKILL.md', ${JSON.stringify(text)});
      fs.unlinkSync(p);
    })()`,
        ),
        { mode: 0o700 },
      );
      const removed = await f.run('uninstall', ...args, '--revert');
      assert.equal(removed.state, 'removed', JSON.stringify(removed));
      assert.equal(await readFile(join(skill, 'SKILL.md'), 'utf8'), text);
      assert(removed.result.retained.includes(skill));
      const again = await f.run('uninstall', ...args, '--revert');
      assert.equal(again.state, 'removed', JSON.stringify(again));
      assert.equal(await readFile(join(skill, 'SKILL.md'), 'utf8'), text);
      assert(again.result.retained.includes(skill));
      const receipt = JSON.parse(await readFile(ledger, 'utf8'));
      assert.equal(receipt.owned.skill, originalOwnership);
      assert.equal(receipt.owned.mcp, undefined);
      assert.equal(receipt.bridgeInUse, false);
    },
  );
}

test('uninstall retains a customized skill present before invocation and removes its own MCP entry', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
  const f = await fixture(t);
  const args = ['--extension-id', id, '--extension-version', '0.2.0'];
  assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  const skill = join(f.fakeHome, '.codex/skills/agentlane-browser');
  await writeFile(join(skill, 'SKILL.md'), 'Synthetic preexisting customization');
  assert.equal((await f.run('repair', ...args)).problem.code, 'SKILL_CONFLICT');
  const removed = await f.run('uninstall', ...args, '--revert');
  assert.equal(removed.state, 'removed', JSON.stringify(removed));
  assert.equal(
    await readFile(join(skill, 'SKILL.md'), 'utf8'),
    'Synthetic preexisting customization',
  );
  assert(removed.result.retained.includes(skill));
  await assert.rejects(readFile(join(f.fakeHome, '.fixture-mcp.json')), { code: 'ENOENT' });
});

test('uninstall refuses an unsupported linked skill before removal and resumes after explicit restoration', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
  const f = await fixture(t);
  const args = ['--extension-id', id, '--extension-version', '0.2.0'];
  assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  const skill = join(f.fakeHome, '.codex/skills/agentlane-browser');
  const original = skill + '.saved';
  const unrelated = join(f.fakeHome, 'unrelated');
  await mkdir(unrelated);
  await writeFile(join(unrelated, 'SKILL.md'), 'Synthetic unrelated target');
  await rename(skill, original);
  await symlink(unrelated, skill, 'dir');
  const blocked = await f.run('uninstall', ...args, '--revert');
  assert.equal(blocked.problem.code, 'UNSAFE_DIRECTORY');
  assert.equal(blocked.statuses.skills.state, 'blocked');
  assert(await readFile(join(f.fakeHome, '.fixture-mcp.json')));
  assert.equal(await readFile(join(unrelated, 'SKILL.md'), 'utf8'), 'Synthetic unrelated target');
  await rm(skill);
  await rename(original, skill);
  assert.equal((await f.run('uninstall', ...args, '--revert')).state, 'removed');
  assert.equal(await readFile(join(unrelated, 'SKILL.md'), 'utf8'), 'Synthetic unrelated target');
});

test('setup repair and uninstall preserve exact paths containing spaces apostrophes and Unicode', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
  const f = await fixture(t, {
    checkoutName: "Source d'Ω avec espaces",
    homeName: "Utilisateur d'épreuve Ω",
  });
  const args = ['--extension-id', id, '--extension-version', '0.2.0'];
  assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  assert.equal((await f.run('repair', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  const ledger = join(f.fakeHome, '.agentlane/setup-codex.json');
  const before = await readFile(ledger);
  await rename(join(f.bin, 'codex'), join(f.bin, 'codex.saved'));
  // An installed CLI elsewhere on PATH must not enter this synthetic fixture.
  await writeFile(join(f.bin, 'codex'), '#!/bin/sh\nexit 127\n', { mode: 0o700 });
  assert.equal((await f.run('repair', ...args)).problem.code, 'CLIENT_UNAVAILABLE');
  assert.deepEqual(await readFile(ledger), before);
  await rm(join(f.bin, 'codex'));
  await rename(join(f.bin, 'codex.saved'), join(f.bin, 'codex'));
  assert.equal((await f.run('repair', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  assert.equal((await f.run('uninstall', ...args, '--revert')).state, 'removed');
  assert.equal((await f.run('uninstall', ...args, '--revert')).state, 'removed');
});

test('setup accepts a syntactically equivalent home path ending in a separator', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
  const f = await fixture(t, { homeSuffix: '/' });
  const args = ['--extension-id', id, '--extension-version', '0.2.0'];
  assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  assert.equal((await f.run('repair', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  assert.equal((await f.run('uninstall', ...args, '--revert')).state, 'removed');
});

test('relocated source cannot overwrite the earlier installation receipt and original path can recover', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
  const f = await fixture(t);
  const args = ['--extension-id', id, '--extension-version', '0.2.0'];
  assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  const ledger = join(f.fakeHome, '.agentlane/setup-codex.json');
  const host = join(
    f.fakeHome,
    'Library/Application Support/Google/Chrome/NativeMessagingHosts/org.agentlane.browser.json',
  );
  const config = join(f.fakeHome, '.fixture-mcp.json');
  const before = await Promise.all([ledger, host, config].map((path) => readFile(path)));
  const moved = f.checkout + ' relocated Ω';
  await rename(f.checkout, moved);
  try {
    const result = await exec(node, ['scripts/setup.mjs', 'repair', ...args, '--json'], {
      cwd: moved,
      env: { HOME: f.fakeHome, PATH: f.bin + ':' + process.env.PATH, TMPDIR: tmpdir() },
    }).catch((error) => {
      assert.equal(error.code, 2, error.stderr);
      return error;
    });
    assert.equal(JSON.parse(result.stdout).problem.code, 'RECEIPT_CONFLICT');
    for (const [index, path] of [ledger, host, config].entries())
      assert.deepEqual(await readFile(path), before[index]);
  } finally {
    await rename(moved, f.checkout);
  }
  assert.equal((await f.run('repair', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
  assert.equal((await f.run('uninstall', ...args, '--revert')).state, 'removed');
});

test('normalized home comparison still rejects a symlinked client configuration parent', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
  const f = await fixture(t, { homeSuffix: '/' });
  const other = join(f.fakeHome, 'other');
  await mkdir(other);
  await symlink(other, join(f.fakeHome, '.codex'), 'dir');
  const result = await f.run('setup', '--extension-id', id, '--extension-version', '0.2.0');
  assert.equal(result.problem.code, 'UNSAFE_DIRECTORY');
  await assert.rejects(readFile(join(f.fakeHome, '.agentlane/setup-codex.json')), {
    code: 'ENOENT',
  });
});

for (const failure of ['nonzero exit', 'termination']) {
  test(
    'partial MCP add with ' + failure + ' preserves the bridge needed by the retained entry',
    async (t) => {
      if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
      const f = await fixture(t);
      const args = ['--extension-id', id, '--extension-version', '0.2.0'];
      await writeFile(
        join(f.bin, 'codex'),
        stubs
          .replace(
            "const [command, ...serverArgs] = args.slice(args.indexOf('--') + 1);",
            "fs.appendFileSync(process.env.HOME + '/add-attempts', 'attempt'); const [command, ...serverArgs] = args.slice(args.indexOf('--') + 1);",
          )
          .replace(
            "args:serverArgs}}),{flag:'wx',mode:0o600});",
            "args:serverArgs}}),{flag:'wx',mode:0o600}); " +
              (failure === 'termination'
                ? "process.kill(process.pid, 'SIGTERM');"
                : 'process.exit(1);'),
          ),
        { mode: 0o700 },
      );
      const failed = await f.run('setup', ...args);
      assert.equal(failed.state, 'blocked');
      assert.equal(failed.statuses.mcp.state, 'blocked');
      await assert.rejects(readFile(join(f.fakeHome, '.agentlane-setup.lock/owner')), {
        code: 'ENOENT',
      });
      const config = join(f.fakeHome, '.fixture-mcp.json');
      const host = join(
        f.fakeHome,
        'Library/Application Support/Google/Chrome/NativeMessagingHosts/org.agentlane.browser.json',
      );
      const ledger = join(f.fakeHome, '.agentlane/setup-codex.json');
      const entry = await readFile(config);
      const registration = await readFile(host);
      const partial = JSON.parse(await readFile(ledger, 'utf8'));
      assert(partial.owned.host);
      assert.equal(partial.owned.mcp, undefined);
      assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
      assert.equal(await readFile(join(f.fakeHome, 'add-attempts'), 'utf8'), 'attempt');
      const removed = await f.run('uninstall', ...args, '--revert');
      assert.equal(removed.state, 'removed');
      assert(removed.result.retained.includes('codex MCP entry'));
      assert(removed.result.retained.includes(host));
      assert.deepEqual(await readFile(config), entry);
      assert.deepEqual(await readFile(host), registration);
      assert.equal(JSON.parse(await readFile(ledger, 'utf8')).bridgeInUse, true);
      const again = await f.run('uninstall', ...args, '--revert');
      assert.equal(again.state, 'removed');
      assert.deepEqual(await readFile(host), registration);
      // The fixture operator explicitly removes the retained entry. A later
      // uninstall can now retire its own host without a stale usage flag.
      await rm(config);
      assert.equal((await f.run('uninstall', ...args, '--revert')).state, 'removed');
      await assert.rejects(readFile(host), { code: 'ENOENT' });
      assert.equal(JSON.parse(await readFile(ledger, 'utf8')).bridgeInUse, false);
    },
  );
}

for (const version of ['missing', '133.0.0.0']) {
  test(
    'uninstall uses ownership after Chrome becomes ' +
      version +
      ' while install commands stay gated',
    async (t) => {
      if (process.platform !== 'darwin') return t.skip('Personal setup requires macOS');
      const f = await fixture(t, { syntheticChrome: true });
      const args = ['--extension-id', id, '--extension-version', '0.2.0'];
      assert.equal((await f.run('setup', ...args)).problem.code, 'CHROME_ACTION_REQUIRED');
      const ledger = join(f.fakeHome, '.agentlane/setup-codex.json');
      const host = join(
        f.fakeHome,
        'Library/Application Support/Google/Chrome/NativeMessagingHosts/org.agentlane.browser.json',
      );
      const config = join(f.fakeHome, '.fixture-mcp.json');
      const skill = join(f.fakeHome, '.codex/skills/agentlane-browser/SKILL.md');
      const before = await Promise.all([ledger, host, config, skill].map((path) => readFile(path)));
      await writeFile(f.chromeState, version);
      for (const command of ['setup', 'repair', 'status']) {
        const blocked = await f.run(command, ...args);
        assert.equal(
          blocked.problem.code,
          version === 'missing' ? 'CHROME_NOT_FOUND' : 'CHROME_VERSION',
        );
      }
      const preview = await f.run('uninstall', ...args, '--dry-run');
      assert.equal(preview.problem.code, 'REMOVE_PREVIEW');
      for (const [index, path] of [ledger, host, config, skill].entries())
        assert.deepEqual(await readFile(path), before[index]);
      let server;
      if (version === 'missing') {
        server = createServer((peer) => peer.end());
        await new Promise((done) =>
          server.listen(join(f.fakeHome, '.agentlane/browser.sock'), done),
        );
        t.after(() => (server.listening ? new Promise((done) => server.close(done)) : undefined));
      }
      const removed = await f.run('uninstall', ...args, '--revert');
      assert.equal(removed.state, 'removed', JSON.stringify(removed));
      await assert.rejects(readFile(config), { code: 'ENOENT' });
      await assert.rejects(readFile(skill), { code: 'ENOENT' });
      if (server) {
        assert.deepEqual(await readFile(host), before[1]);
        assert(removed.result.retained.includes(host));
        await new Promise((done) => server.close(done));
        assert.equal((await f.run('uninstall', ...args, '--revert')).state, 'removed');
      }
      await assert.rejects(readFile(host), { code: 'ENOENT' });
      assert.deepEqual(JSON.parse(await readFile(ledger, 'utf8')).owned, {});
    },
  );
}
