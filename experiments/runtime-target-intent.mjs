// Verify actual document visits and draft survival when a client misspells a
// companion routing field. The only destinations are a disposable loopback app.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const root = await mkdtemp(join(tmpdir(), 'al-runtime-routing-'));
const control = join(root, 'control');
const registry = new ControlRegistry(control, true);
const visits = [];
const app = createServer((req, res) => {
  if (req.headers['sec-fetch-dest'] === 'document') visits.push(req.url);
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<input aria-label="Disposable draft">');
});
const runtime = new Client({ name: 'browser-routing', version: '1' });
let rig;
try {
  await new Promise((done) => app.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + app.address().port;
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: source,
    timeout: 30000,
    skipOpen: true,
  });
  const session = join(root, 'session.json');
  const config = join(root, 'runtime.json');
  await createSessionKey(session);
  await writeFile(config, JSON.stringify({ browser: { companions: true }, control }), {
    mode: 0o600,
  });
  await runtime.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(source, 'src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: session },
      stderr: 'pipe',
    }),
  );
  const call = (name, args) =>
    runtime.callTool({ name, arguments: args }, undefined, { timeout: 30000 });
  const execute = (intent, args, routing = {}) =>
    call('runtime_execute', { adapter: 'browser', intent, arguments: args, ...routing });
  const verified = async (result) => {
    const r = await result;
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const openPage = async (path, command) => {
    const [page, metadata] = await Promise.all([
      rig.context.waitForEvent('page'),
      verified(command()),
    ]);
    await page.waitForURL(origin + path);
    await page.locator('input').evaluate((el, draft) => {
      el.value = draft;
    }, path);
    return { page, metadata };
  };
  const primary = await openPage('/primary', () => execute('open', { url: origin + '/primary' }));
  const child = await openPage('/child', () =>
    call('runtime_browser_open_companion', { url: origin + '/child' }),
  );
  const target = child.metadata.id;
  assert.ok(target);
  const before = visits.length;
  const malformed = await execute('navigate', { url: origin + '/wrong' }, { targetId: target });
  const read = async (page) => page.locator('input').inputValue();
  const primaryIntact = (await read(primary.page)) === '/primary';
  const companionIntact = (await read(child.page)) === '/child';
  await verified(execute('navigate', { url: origin + '/correct' }, { target }));
  await child.page.waitForURL(origin + '/correct');
  const primaryAfter = await read(primary.page);
  const actual = visits.slice(before);
  console.log(
    JSON.stringify({ refused: malformed.isError === true, primaryIntact, companionIntact, actual }),
  );
  await verified(execute('close', {}, { target }));
  await verified(execute('close', {}));
  assert.deepEqual(actual, ['/correct']);
  assert(primaryIntact && companionIntact);
  assert.equal(primaryAfter, '/primary');
  assert.equal(malformed.isError, true);
  assert.match(malformed.content[0].text, /not dispatched/i);
} finally {
  await runtime.close();
  await rig?.close();
  registry.close();
  app.close();
  await rm(root, { recursive: true, force: true });
}
