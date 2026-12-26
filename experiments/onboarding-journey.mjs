// Run on macOS with both supported client CLIs and the Playwright Chromium fixture.
// Use an independent working tree and installation home. Never import operator config.
import assert from 'node:assert/strict';
import { cp, copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { HOST_NAME } from '../scripts/host-paths.mjs';

assert.equal(process.platform, 'darwin');
const exec = promisify(execFile);
const base = await mkdtemp('/private/tmp/al-journey-');
const home = join(base, 'home');
const checkout = join(base, 'source');
const profile = join(base, 'chrome');
const state = join(home, '.agentlane');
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
async function useRegistration(client, origin) {
  const transport =
    client === 'codex'
      ? JSON.parse(
          (
            await exec('codex', ['mcp', 'get', '--json', 'agentlane'], {
              cwd: checkout,
              env,
              timeout: 15000,
            })
          ).stdout,
        ).transport
      : JSON.parse(await readFile(join(home, '.claude.json'), 'utf8')).mcpServers.agentlane;
  assert.equal(transport.command, process.execPath);
  assert.deepEqual(transport.args, [join(checkout, 'src/mcp.js')]);
  const peer = new Client({ name: 'first-read-' + client, version: '1' });
  try {
    await peer.connect(
      new StdioClientTransport({
        command: transport.command,
        args: transport.args,
        env,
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
  await setup('codex', 'setup', [...args, '--dry-run'], 'planned');
  await setup('codex', 'setup', args, 'CHROME_ACTION_REQUIRED');
  const target = join(
    home,
    'Library/Application Support/Google/Chrome/NativeMessagingHosts',
    HOST_NAME + '.json',
  );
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
  await assert.rejects(stat(target), { code: 'ENOENT' });
  for (const client of ['codex', 'claude']) {
    const receipt = JSON.parse(await readFile(join(state, 'setup-' + client + '.json'), 'utf8'));
    assert.deepEqual(receipt.owned, {});
    await assert.rejects(stat(join(home, '.' + client, 'skills', 'agentlane-browser')), {
      code: 'ENOENT',
    });
  }
  assert.equal(effects, 2);
  log('complete', { effects, profile: 'disposable', physicalInput: 'unmeasured' });
} finally {
  await context?.close();
  server.close();
  await rm(base, { recursive: true, force: true });
}
