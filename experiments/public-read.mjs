// Opt-in read-only exercise of two real, public documents. Browser actions go
// through MCP. Playwright supplies setup and independent test observations only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { nativeLauncher } from '../scripts/native-launcher.mjs';
import { fixtureBrowserEnvironment, registerFixtureNativeHost } from './native-host-fixture.mjs';

const sites = [
  { name: 'project', url: 'https://orkunkinay.github.io/AgentLane/', marker: 'AgentLane' },
  {
    name: 'rfc',
    url: 'https://www.rfc-editor.org/rfc/rfc2606.txt',
    marker: 'Reserved Top Level DNS Names',
  },
];
if (process.argv.length !== 3 || process.argv[2] !== '--live') {
  console.log('Pass --live to read the public project page and RFC 2606 in disposable Chrome.');
  process.exitCode = 2;
} else await measure();

async function measure() {
  const profile = await mkdtemp(join(tmpdir(), 'al-public-'));
  const stateDir = join(profile, 'bridge');
  const extension = resolve(process.env.AGENTLANE_TEST_EXTENSION || 'extension');
  const origins = sites.map((site) => new URL(site.url).origin);
  const started = performance.now();
  const owners = sites.map((site) => ({
    ...site,
    client: new Client({ name: 'public-' + site.name, version: '1' }),
  }));
  const log = (stage, details = {}) =>
    console.log(
      JSON.stringify({ stage, elapsedMs: Math.round(performance.now() - started), ...details }),
    );
  let context,
    blocked = 0;
  async function call(owner, tool, args = {}) {
    const result = await owner.client.callTool(
      { name: 'lane_' + tool, arguments: args },
      undefined,
      { timeout: 30000 },
    );
    if (result.isError)
      throw Error(owner.name + ' ' + tool + ' ' + (result.structuredContent?.code || 'failed'));
    if (result.content[0].type === 'image') {
      const meta = JSON.parse(result.content[1].text);
      assert.ok(meta.frame);
      assert.equal(
        createHash('sha256').update(result.content[0].data, 'base64').digest('hex'),
        meta.sha256,
      );
      return meta;
    }
    return JSON.parse(result.content[0].text);
  }
  try {
    context = await chromium.launchPersistentContext(profile, {
      env: await fixtureBrowserEnvironment(profile),
      chromiumSandbox: true,
      headless: true,
      channel: 'chromium',
      viewport: { width: 1100, height: 760 },
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    context.setDefaultTimeout(15000);
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const launcher = join(profile, 'host');
    await writeFile(
      launcher,
      nativeLauncher(stateDir, process.execPath, resolve('src/native-host.js')),
      { mode: 0o700 },
    );
    await registerFixtureNativeHost({
      profile,
      extensionId: new URL(worker.url()).host,
      launcher,
      stateDir,
    });
    const setup = context.pages()[0];
    await setup.goto(new URL('setup.html', worker.url()).href);
    await setup.locator('#origins').fill(origins.join('\n'));
    await setup.locator('#consent').check();
    await setup.locator('#prepare').click();
    await setup.getByText('Connected', { exact: true }).waitFor();
    const selected = () =>
      worker.evaluate(async () =>
        (await chrome.tabs.query({ active: true })).map((tab) => tab.id).sort(),
      );
    const original = await selected();
    await context.route(/^https?:/, (route) => {
      const request = route.request();
      if (
        ['GET', 'HEAD'].includes(request.method()) &&
        origins.includes(new URL(request.url()).origin)
      )
        return route.continue();
      blocked++;
      return route.abort();
    });
    const each = async (fn) => {
      const results = await Promise.allSettled(owners.map(fn));
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    };
    await each(async (owner) => {
      await owner.client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [resolve('src/mcp.js')],
          env: { AGENTLANE_STATE_DIR: stateDir },
          stderr: 'pipe',
        }),
      );
      assert.equal((await call(owner, 'open', { action: 'status' })).workspaceState, 'READY');
    });
    log('ready', { browser: context.browser().version() });
    await each(async (owner) => {
      // The new tab starts on about:blank. Subscribe before opening so a
      // delayed navigation cannot race the one-time page creation event.
      const [response, { id }] = await Promise.all([
        context.waitForEvent('response', {
          predicate: (r) => r.request().isNavigationRequest() && r.url() === owner.url,
        }),
        call(owner, 'open', { url: owner.url }),
      ]);
      assert.ok(id);
      owner.id = id;
      const page = response.frame().page();
      await page.waitForLoadState('load');
      assert.equal(response.status(), 200);
      assert.ok(
        (await page.locator('body').innerText()).includes(owner.marker),
        'Expected public document marker',
      );
      owner.page = page;
      log('document', { site: owner.name, status: response.status() });
    });
    assert.notEqual(owners[0].id, owners[1].id);
    await each(async (owner) => {
      const structure = await call(owner, 'screenshot', { format: 'structure' });
      assert.ok(structure.roles.length && structure.roles.length <= 128);
      assert.ok(!structure.frame);
      const shot = await call(owner, 'screenshot');
      owner.frame = shot.frame;
      owner.digest = shot.sha256;
      log('observed', {
        site: owner.name,
        roles: structure.roles.length,
        truncated: structure.truncated,
        captureAttempts: shot.captureAttempts,
      });
    });
    assert.notEqual(owners[0].digest, owners[1].digest);
    const [left, right] = owners;
    assert.equal((await call(left, 'open', { action: 'release' })).released, true);
    await call(right, 'scroll', { frame: right.frame, x: 540, y: 420, deltaX: 0, deltaY: 500 });
    await right.page.waitForFunction(() => scrollY > 0, undefined, { polling: 100 });
    assert.equal(await left.page.evaluate(() => scrollY), 0);
    const status = await call(left, 'open', { action: 'status' });
    assert.equal(status.surface?.id, left.id);
    assert.equal(status.recoveryRequired, true);
    const resumed = await call(left, 'open', { action: 'resume' });
    assert.equal(resumed.id, left.id);
    assert.equal(resumed.recovered, true);
    await each(async (owner) => {
      const shot = await call(owner, 'screenshot');
      assert.notEqual(shot.frame, owner.frame);
      assert.ok(context.pages().includes(owner.page) && owner.page.url() === owner.url);
      if (owner === right) assert.notEqual(shot.sha256, owner.digest);
    });
    assert.deepEqual(await selected(), original);
    await each(async (owner) => assert.equal((await call(owner, 'close')).closed, true));
    assert.deepEqual(await selected(), original);
    log('complete', {
      documents: 2,
      independentScroll: true,
      exactResume: true,
      selectionPreserved: true,
      blocked,
      physicalInput: 'unmeasured',
    });
  } finally {
    await Promise.allSettled(owners.map((owner) => owner.client.close()));
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}
