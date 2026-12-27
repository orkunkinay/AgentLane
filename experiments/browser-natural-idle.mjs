// No worker code injection, forced termination, status polling or client
// traffic during each quiet interval. A worker object can outlive its global.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { idleBrowser } from './idle-browser.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { registerFixtureNativeHost } from './native-host-fixture.mjs';

const quiet = Number(process.env.AGENTLANE_QUIET_MS ?? 65000);
assert(Number.isSafeInteger(quiet) && quiet >= 35000 && quiet <= 600000);
const interrupted = new AbortController();
const cancel = () => interrupted.abort();
process.once('SIGTERM', cancel);
process.once('SIGINT', cancel);
const profile = await mkdtemp(join(tmpdir(), 'al-quiet-'));
const stateDir = join(profile, 'state');
const extension = resolve(process.env.AGENTLANE_TEST_EXTENSION || 'extension');
let context, popup, protocol, setupUrl, human;
let visits = 0;
const fixture = createServer((request, response) => {
  if (request.url === '/owned') visits++;
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<title>Private idle fixture</title><input value="draft"><button>Review</button>');
});
const message = (payload) => popup.message(payload);
async function openSetup() {
  popup = await context.setup(setupUrl);
  const state = await message({ op: 'status' });
  assert.ok(state?.setupVersion?.instance);
  return state;
}
async function rest(stage, before) {
  await popup.close();
  const start = performance.now();
  await delay(quiet, undefined, { signal: interrupted.signal });
  const ms = Math.round(performance.now() - start);
  const current = await openSetup();
  const restarted = current.setupVersion.instance !== before.setupVersion.instance;
  console.log(
    JSON.stringify({
      stage,
      ms,
      restarted,
      connected: current.bridge === 'connected',
      stopped: current.accessStopped,
      owners: current.activeSessions,
      visits,
    }),
  );
  assert.equal(await human.draft(), 'human draft');
  assert.equal(current.needsReload, false);
  assert.equal(current.stopSaveFailed, false);
  return { current, restarted };
}
async function tool(name, args = {}) {
  const reply = await protocol.callTool({ name: 'lane_' + name, arguments: args }, undefined, {
    timeout: 20000,
  });
  assert(!reply.isError, name + ' failed: ' + (reply.structuredContent?.code ?? 'unknown'));
  return JSON.parse(reply.content[name === 'screenshot' ? 1 : 0].text);
}
try {
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + fixture.address().port;
  context = await idleBrowser(profile, extension, origin);
  human = await context.human();
  await human.fill();
  const url = await context.workerUrl();
  assert.equal(url.protocol, 'chrome-extension:');
  setupUrl = new URL('setup.html', url).href;
  const launcher = join(profile, 'native');
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  await writeFile(
    launcher,
    `#!/bin/sh\nAGENTLANE_STATE_DIR=${quote(stateDir)} exec ${quote(process.execPath)} ${quote(resolve('src/native-host.js'))} "$@"\n`,
    { mode: 0o700 },
  );
  await registerFixtureNativeHost({ profile, extensionId: url.host, launcher, stateDir });
  const initial = await openSetup();
  assert.equal(initial.consentRequired, true);
  if (process.argv.includes('--attached-control')) {
    // Same process, permissions and launch flags. The first wait keeps the
    // debugger attached. Detach before the next otherwise identical wait.
    const detach = await context.attachControl();
    const pinned = await rest('disconnected with worker debugger', initial);
    assert.equal(pinned.restarted, false);
    assert.equal(pinned.current.bridge, 'disconnected');
    assert.equal(pinned.current.activeSessions, 0);
    assert.equal(pinned.current.consentRequired, true);
    await detach();
  }
  const cold = await rest('disconnected', initial);
  assert(cold.restarted, 'No natural worker retirement observed in the disconnected control');
  assert.equal(cold.current.activeSessions, 0);
  assert.equal(cold.current.consentRequired, true);
  assert.equal(cold.current.bridge, 'disconnected');
  const prepared = await message({
    op: 'prepare',
    mode: 'selected',
    origins: [origin],
    consent: true,
    settingsVersion: cold.current.settingsVersion,
  });
  assert.equal(prepared.prepared, true, prepared.error);
  assert.equal(prepared.bridge, 'connected');
  const connected = await rest('native port only', prepared);
  assert.equal(connected.restarted, false);
  assert.equal(connected.current.bridge, 'connected');
  assert.equal(connected.current.activeSessions, 0);
  protocol = new Client({ name: 'idle-fixture', version: '1' });
  await protocol.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('src/mcp.js')],
      env: { AGENTLANE_STATE_DIR: stateDir },
      stderr: 'pipe',
    }),
  );
  await tool('open', { url: origin + '/owned' });
  const first = await tool('screenshot');
  assert(first.frame);
  const owned = await message({ op: 'status' });
  assert.equal(owned.activeSessions, 1);
  const active = await rest('native port and owned tab', owned);
  assert.equal(active.restarted, false);
  assert.equal(active.current.bridge, 'connected');
  assert.equal(active.current.activeSessions, 1);
  assert.equal(active.current.sessions[0].surfaceId, owned.sessions[0].surfaceId);
  const second = await tool('screenshot');
  assert(second.frame && first.frame !== second.frame);
  assert.equal(visits, 1);
  const stopped = await message({ op: 'stopAccess' });
  assert(stopped.accessStopped && !stopped.stopping);
  assert.equal(stopped.bridge, 'disconnected');
  await protocol.close();
  protocol = null;
  const held = await rest('stopped with tab held for release', stopped);
  assert(held.current.accessStopped && held.current.consentRequired);
  assert.equal(held.current.bridge, 'disconnected');
  assert.equal(held.current.activeSessions, 1);
  const row = held.current.sessions[0];
  assert(row.releaseOnly && row.control === 'HUMAN_CONTROL');
  assert.equal(row.surfaceId, owned.sessions[0].surfaceId);
  const released = await message({
    op: 'release',
    session: row.id,
    controlEpoch: row.controlEpoch,
    surfaceId: row.surfaceId,
    setupInstance: held.current.setupVersion.instance,
  });
  assert.equal(released.activeSessions, 0, released.error);
  const final = await rest('stopped and released', released);
  assert(final.restarted, 'No retirement after releasing the held tab');
  assert(final.current.accessStopped && final.current.consentRequired);
  assert.equal(final.current.activeSessions, 0);
  assert.equal(final.current.bridge, 'disconnected');
  assert.equal(await context.releasedDraft(), 'draft');
  assert.equal(visits, 1);
} finally {
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
  await protocol?.close().catch(() => {});
  await context?.close();
  fixture.closeAllConnections();
  fixture.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
