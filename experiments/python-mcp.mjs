// Optional interoperability experiment. All traffic stays on loopback and in
// a private profile. No CLI registration, persistent login or physical input.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { createRig } from './benchmark/rig.mjs';

const python = process.argv[2];
if (process.argv.length !== 3 || !isAbsolute(python))
  throw Error(
    'Supply the absolute Python executable from a separate environment with the MCP SDK.',
  );
const exec = promisify(execFile);
const script = resolve('integrations/python/probe_mcp.py');
const root = await mkdtemp(join(tmpdir(), 'al-py-'));
const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH };
const probe = async (...args) => {
  const { stdout } = await exec(python, ['-IB', script, '--node', process.execPath, ...args], {
    env,
    timeout: 40000,
    maxBuffer: 65536,
  }).catch((error) => {
    throw Error(
      'Python MCP probe failed. Check the SDK installation and run the standalone probe. Exit ' +
        (error.code ?? error.signal),
    );
  });
  const data = JSON.parse(stdout);
  assert.equal(data.tools, 8);
  for (const key of ['strictSchemas', 'structuredOpen', 'imageHash', 'schemaRefusal'])
    assert.equal(data[key], true);
  return data;
};
const started = performance.now();
const arrived = Promise.withResolvers();
let released = false,
  deadline,
  began;
const waiting = [];
const visits = [];
const effects = [];
const html = `<input style="position:absolute;top:140px">
<button style="position:absolute;left:10px;top:10px;width:160px;height:70px"
onclick="fetch('/save'+location.pathname,{method:'POST'}).then(()=>this.textContent='Saved')">Save</button>`;
const server = createServer((req, res) => {
  if (req.url === '/seed')
    res.setHeader('Set-Cookie', 'fixture=active; Path=/; HttpOnly; SameSite=Strict');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html');
  const signedIn = req.headers.cookie === 'fixture=active';
  if (req.method !== 'GET') {
    effects.push({ path: req.url, signedIn, method: req.method });
    return res.end('ok');
  }
  if (req.url === '/python-one' || req.url === '/python-two') {
    visits.push({ path: req.url, signedIn, arrivalMs: Math.round(performance.now() - began) });
    if (released) return res.end(html);
    waiting.push(res);
    if (waiting.length === 1) deadline = setTimeout(() => arrived.resolve('held'), 3500);
    if (waiting.length === 2) arrived.resolve('both');
    return;
  }
  res.end(html);
});
let rig, watchdog, clients;
const release = () => {
  released = true;
  clearTimeout(deadline);
  for (const res of waiting.splice(0)) res.end(html);
};
try {
  const fixture = await probe();
  assert(
    fixture.localTimeoutUncertain &&
      fixture.explicitCancellationUncertain &&
      fixture.unknownNotReplayed,
  );
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', timeout: 25000 });
  const { human2, metadata, worker } = rig;
  const mapping = () =>
    worker.evaluate(async (humanWindow) => {
      const lane = globalThis.benchLane;
      const owners = Array.from(lane.sessions.values(), ({ surfaceId, tabId }) => ({
        surfaceId,
        tabId,
      }));
      return {
        queued: lane.queued,
        owners,
        selected: (await chrome.tabs.query({ windowId: humanWindow, active: true }))[0]?.id,
      };
    }, metadata.humanWindow);
  await human2.locator('input').fill('synthetic draft');
  const original = await mapping();
  assert.equal(original.owners.length, 1);
  assert(Number.isInteger(original.selected));
  began = performance.now();
  clients = Promise.allSettled(
    ['one', 'two'].map((name) =>
      probe('--state-dir', rig.bridgeState, '--url', origin + '/python-' + name),
    ),
  );
  watchdog = setTimeout(() => arrived.resolve('no overlap'), 15000);
  const outcome = await Promise.race([arrived.promise, clients.then(() => 'ended')]);
  clearTimeout(watchdog);
  const together = await mapping();
  const overlapMs = Math.round(performance.now() - began);
  release();
  const results = await clients;
  console.log(
    JSON.stringify({
      outcome,
      heldOwners: together.owners.length,
      queued: together.queued,
      visits: visits.map(({ arrivalMs, signedIn }) => ({ arrivalMs, signedIn })),
      statuses: results.map((r) => r.status),
      releaseMs: overlapMs,
    }),
  );
  for (const result of results) {
    if (result.status !== 'fulfilled') throw result.reason;
    assert.equal(result.value.mode, 'disposable-browser');
    assert.equal(result.value.mcp, fixture.mcp);
  }
  assert.equal(together.selected, original.selected);
  assert.equal(outcome, 'both');
  assert.equal(together.owners.length, 3);
  for (const field of ['tabId', 'surfaceId'])
    assert.equal(new Set(together.owners.map((row) => row[field])).size, 3);
  assert.deepEqual(together.owners[0], original.owners[0]);
  assert.deepEqual(await mapping(), original);
  assert.deepEqual(visits.map((row) => row.path).sort(), ['/python-one', '/python-two']);
  assert(visits.every((row) => row.signedIn));
  assert.deepEqual(effects, []);
  const shot = await rig.call('screenshot');
  await rig.call('click', { frame: shot.frame, x: 70, y: 40 });
  await (await rig.page()).getByText('Saved', { exact: true }).waitFor();
  assert.deepEqual(effects, [{ path: '/save/agent', signedIn: true, method: 'POST' }]);
  assert.equal(await human2.locator('input').inputValue(), 'synthetic draft');
  assert.deepEqual(await mapping(), original);
  await rig.call('close');
  assert.equal((await mapping()).owners.length, 0);
  console.log(
    JSON.stringify({
      node: process.version,
      python: fixture.python,
      mcp: fixture.mcp,
      chrome: metadata.browserVersion.product,
      tools: fixture.tools,
      overlappingPythonClients: 2,
      authenticatedLoads: visits.length,
      validatedImages: 2,
      pythonMutations: 0,
      peerSaves: effects.length,
      survivingPeer: true,
      draftPreserved: true,
      selectionPreserved: true,
      remainingOwners: 0,
      physicalInput: 'unmeasured',
      syntheticBridge: {
        timeout: fixture.localTimeoutUncertain,
        cancellation: fixture.explicitCancellationUncertain,
        lostReply: fixture.unknownNotReplayed,
      },
      overlapMs,
      elapsedMs: Math.round(performance.now() - started),
    }),
  );
} finally {
  clearTimeout(watchdog);
  release();
  await clients;
  await rig?.close();
  server.close();
  await rm(root, { recursive: true });
}
