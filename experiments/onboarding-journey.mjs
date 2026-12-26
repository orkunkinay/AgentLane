// Run on macOS with both supported client CLIs and the Playwright Chromium fixture.
// Use an independent working tree and installation home. Never import operator config.
import assert from 'node:assert/strict';
import {
  cp,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { HOST_NAME } from '../scripts/host-paths.mjs';

assert.equal(process.platform, 'darwin');
const migrate = process.argv[2] === '--migrate';
if (process.argv.length !== (migrate ? 3 : 2))
  throw Error('Usage: node experiments/onboarding-journey.mjs [--migrate]');
const exec = promisify(execFile);
const base = await mkdtemp('/private/tmp/al-journey-');
const home = join(base, 'home');
const checkout = join(base, 'source');
const profile = join(base, 'chrome');
const state = join(home, '.agentlane');
const hostDir = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts');
const target = join(hostDir, HOST_NAME + '.json');
const env = {
  HOME: home,
  TMPDIR: base,
  PATH: process.env.PATH,
  LANG: 'en_US.UTF-8',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
};
const started = performance.now();
const log = (stage, info = {}) =>
  console.log(
    JSON.stringify({ stage, elapsedMs: Math.round(performance.now() - started), ...info }),
  );
let context;
let effects = 0;
const server = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/saved') effects++;
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(
    `<button style="position:absolute;left:30px;top:50px;width:200px;height:70px" onclick="fetch('/saved',{method:'POST'}).then(()=>this.textContent='Saved')">Save synthetic note</button>`,
  );
});

async function setup(client, command, args, expected) {
  const { stdout } = await exec(
    process.execPath,
    ['scripts/setup.mjs', command, '--client', client, '--json', ...args],
    { cwd: checkout, env, timeout: 300000 },
  ).catch((error) => {
    if (error.code === 2) return error;
    throw Error('Installer process did not complete: ' + (error.code ?? error.signal));
  });
  const report = JSON.parse(stdout);
  log(command, {
    client,
    state: report.state,
    code: report.problem?.code,
    changes: report.result?.changes,
  });
  assert.equal(report.problem?.code ?? report.state, expected);
  return report;
}
async function codexEntry(name) {
  const { stdout } = await exec('codex', ['mcp', 'get', '--json', name], {
    cwd: checkout,
    env,
    timeout: 15000,
  });
  return JSON.parse(stdout);
}
async function migrateLegacy(id) {
  const legacy = join(home, '.still');
  const launcher = join(legacy, 'native-host');
  const oldSkill = join(home, '.codex/skills/still-browser');
  const backup = join(home, '.codex/skill-backups');
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  for (const dir of [hostDir, legacy, oldSkill]) await mkdir(dir, { recursive: true, mode: 0o700 });
  const plain =
    '#!/bin/sh\nexec ' +
    quote(process.execPath) +
    ' ' +
    quote(join(checkout, 'src/native-host.js')) +
    ' "$@"\n';
  await writeFile(launcher, plain, { mode: 0o700, flag: 'wx' });
  await writeFile(join(oldSkill, 'SKILL.md'), 'local legacy instructions', {
    mode: 0o600,
    flag: 'wx',
  });
  await writeFile(
    join(hostDir, 'org.still.browser.json'),
    JSON.stringify({
      name: 'org.still.browser',
      path: launcher,
      type: 'stdio',
      allowed_origins: ['chrome-extension://' + id + '/'],
      description: 'Disposable legacy bridge',
    }),
    { mode: 0o600, flag: 'wx' },
  );
  const opts = { cwd: checkout, env, timeout: 30000 };
  await exec(
    'codex',
    ['mcp', 'add', 'still', '--', process.execPath, join(checkout, 'src/mcp.js')],
    opts,
  );
  const prior = await codexEntry('still');
  const preview = await exec(process.execPath, ['scripts/migrate-installation.mjs'], opts);
  assert.match(preview.stdout, /No changes made/);
  assert.deepEqual(await codexEntry('still'), prior);
  assert.equal(await readFile(launcher, 'utf8'), plain);
  await assert.rejects(stat(target), { code: 'ENOENT' });
  log('migration preview', { unchanged: true });
  let replacement;
  for (let pass = 1; pass <= 2; pass++) {
    await exec(process.execPath, ['scripts/migrate-installation.mjs', '--apply'], opts);
    const entry = await codexEntry('agentlane');
    assert.deepEqual(entry.transport.env, { AGENTLANE_STATE_DIR: state });
    if (replacement) assert.deepEqual(entry, replacement);
    replacement = entry;
    await assert.rejects(
      codexEntry('still'),
      (e) => e.code === 1 && /No MCP server named 'still' found/.test(e.stderr),
    );
    assert.equal(await readFile(launcher + '.pre-agentlane', 'utf8'), plain);
    const archives = await readdir(backup);
    assert.equal(archives.length, 1);
    assert.equal(
      await readFile(join(backup, archives[0], 'still-browser/SKILL.md'), 'utf8'),
      'local legacy instructions',
    );
    log('migration apply', { pass, verified: true, archives: archives.length });
  }
  return replacement;
}
async function useRegistration(client, origin) {
  const transport =
    client === 'codex'
      ? (await codexEntry('agentlane')).transport
      : JSON.parse(await readFile(join(home, '.claude.json'), 'utf8')).mcpServers.agentlane;
  assert.equal(transport.command, process.execPath);
  assert.deepEqual(transport.args, [join(checkout, 'src/mcp.js')]);
  assert.deepEqual(
    transport.env ?? {},
    migrate && client === 'codex' ? { AGENTLANE_STATE_DIR: state } : {},
  );
  const peer = new Client({ name: 'first-read-' + client, version: '1' });
  try {
    await peer.connect(
      new StdioClientTransport({
        command: transport.command,
        args: transport.args,
        env: { ...env, ...transport.env },
        stderr: 'pipe',
      }),
    );
    const call = async (name, args = {}) => {
      const answer = await peer.callTool({ name: 'lane_' + name, arguments: args });
      assert.ok(!answer.isError, answer.structuredContent?.code);
      return JSON.parse(answer.content[name === 'screenshot' ? 1 : 0].text);
    };
    assert.equal((await peer.listTools()).tools.length, 8);
    assert.equal((await call('open', { action: 'status' })).workspaceState, 'READY');
    const [page] = await Promise.all([
      context.waitForEvent('page'),
      call('open', { url: origin + '/first' }),
    ]);
    await page.waitForURL(origin + '/first');
    const shot = await call('screenshot');
    assert.ok(shot.frame);
    const before = effects;
    await call('click', { frame: shot.frame, x: 90, y: 75 });
    await page.getByText('Saved', { exact: true }).waitFor();
    assert.equal(effects, before + 1);
    assert.equal((await call('close')).closed, true);
    log('task', { client, effects });
  } finally {
    await peer.close();
  }
}
try {
  await mkdir(home, { mode: 0o700 });
  await mkdir(checkout, { mode: 0o700 });
  for (const path of ['package.json', 'package-lock.json', 'scripts', 'src', 'extension', 'skills'])
    await cp(resolve(path), join(checkout, path), { recursive: true });
  const { stdout } = await exec(process.execPath, ['-p', 'require("node:os").homedir()'], {
    env,
    cwd: checkout,
  });
  assert.equal(stdout.trim(), home);
  env.npm_config_cache = join(base, 'cache');
  await setup('codex', 'setup', ['--dry-run'], 'DEPENDENCIES_MISSING');
  await setup('codex', 'setup', [], 'EXTENSION_CONFIRMATION');
  await setup('codex', 'setup', ['--dry-run', '--offline'], 'EXTENSION_CONFIRMATION');
  const extension = join(checkout, 'extension');
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium',
    chromiumSandbox: true,
    env,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const id = new URL(worker.url()).host;
  const version = await worker.evaluate(() => chrome.runtime.getManifest().version);
  const args = ['--extension-id', id, '--extension-version', version];
  const migrated = migrate ? await migrateLegacy(id) : null;
  const preview = await setup('codex', 'setup', [...args, '--dry-run'], 'planned');
  assert.deepEqual(preview.result.changes, migrate ? [] : ['nativeBridge', 'mcp', 'skills']);
  await setup('codex', 'setup', args, 'CHROME_ACTION_REQUIRED');
  const registration = JSON.parse(await readFile(target, 'utf8'));
  assert.equal(registration.path, join(state, 'native-host'));
  assert.deepEqual(registration.allowed_origins, ['chrome-extension://' + id + '/']);
  // Chrome for Testing discovers manifests relative to its user-data directory.
  // Copy the exact installer output, never touch the user's registration.
  const hosts = join(profile, 'NativeMessagingHosts');
  await mkdir(hosts, { recursive: true, mode: 0o700 });
  await copyFile(target, join(hosts, HOST_NAME + '.json'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const popup = context.pages()[0];
  await popup.goto(new URL('setup.html', worker.url()).href);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await popup.getByText('Connected', { exact: true }).waitFor({ timeout: 15000 });
  for (const client of ['codex', 'claude']) {
    await setup(client, client === 'codex' ? 'repair' : 'setup', args, 'ready');
    await setup(client, 'status', args, 'ready');
    await useRegistration(client, origin);
  }
  await context.close();
  context = undefined;
  for (const client of ['codex', 'claude', 'codex']) {
    await setup(client, 'uninstall', [...args, '--revert'], 'removed');
  }
  if (migrate) {
    assert.deepEqual(await codexEntry('agentlane'), migrated);
    assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), registration);
  } else await assert.rejects(stat(target), { code: 'ENOENT' });
  for (const client of ['codex', 'claude']) {
    const receipt = JSON.parse(await readFile(join(state, 'setup-' + client + '.json'), 'utf8'));
    assert.deepEqual(receipt.owned, {});
    const skill = join(home, '.' + client, 'skills/agentlane-browser');
    if (migrate && client === 'codex')
      assert.deepEqual(
        await readFile(join(skill, 'SKILL.md')),
        await readFile(join(checkout, 'skills/agentlane-browser/SKILL.md')),
      );
    else await assert.rejects(stat(skill), { code: 'ENOENT' });
  }
  assert.equal(effects, 2);
  log('complete', {
    effects,
    profile: 'disposable',
    physicalInput: 'unmeasured',
    ...(migrate ? { migratedInstallationPreserved: true } : {}),
  });
} finally {
  await context?.close();
  server.close();
  await rm(base, { recursive: true, force: true });
}
