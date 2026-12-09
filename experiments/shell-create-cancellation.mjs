import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import { mkdtemp, rm, chmod } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openEngine, openShell } from '../src/isolated-shell.js';
import { containerId, removeOwned } from '../src/container-ownership.js';
import { ShellProcess } from '../src/shell-process.js';

const [socket, image] = process.argv.slice(2);
const { control } = await openEngine(socket, image);
const root = await mkdtemp(join(tmpdir(), 'al-create-stop-'));
const proxySocket = join(root, 'engine.sock');
const events = new EventEmitter();
let trial;

async function read(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 128 * 1024) throw Error('Fixture response exceeded its cap');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function forward(req, body) {
  const upstream = request({
    socketPath: socket,
    path: req.url,
    method: req.method,
    headers: req.headers,
  });
  const response = once(upstream, 'response');
  upstream.end(body);
  const [incoming] = await response;
  return { status: incoming.statusCode, headers: incoming.headers, body: await read(incoming) };
}

const proxy = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname.replace(/^\/v[\d.]+\//, '/');
  const create = req.method === 'POST' && path === '/containers/create';
  const owned = trial?.container;
  try {
    const body = await read(req);
    if (create && trial && !owned) {
      const config = JSON.parse(body);
      assert.equal(config.Image, image);
      assert.equal(config.Labels['org.agentlane.ephemeral'], 'true');
      const owner = config.Labels['org.agentlane.owner'];
      assert.match(owner, /^[a-f0-9-]{36}$/);
      const result = await forward(req, body);
      assert.equal(result.status, 201);
      trial.container = { id: containerId(JSON.parse(result.body).Id), owner, image };
      events.emit('created');
      await trial.release.promise;
      res.writeHead(result.status, result.headers).end(result.body);
    } else if (req.method === 'DELETE' && path === '/containers/' + owned?.id) {
      if (trial.refuseRemoval) {
        res
          .writeHead(500, { 'Content-Type': 'application/json' })
          .end('{"message":"fixture refusal"}');
      } else {
        const result = await forward(req, body);
        res.writeHead(result.status, result.headers).end(result.body);
      }
    } else if (
      (req.method === 'HEAD' && path === '/_ping') ||
      (req.method === 'GET' &&
        (path === '/_ping' || path === '/version' || path === `/images/${image}/json`))
    ) {
      const result = await forward(req, body);
      res.writeHead(result.status, result.headers).end(result.body);
    } else {
      if (trial) trial.unexpected.push(`${req.method} ${path}`);
      res.writeHead(403).end();
    }
  } catch (error) {
    if (trial) trial.error = error;
    res.writeHead(500).end();
  }
});
const inspect = (id) => control(['container', 'inspect', '--format', '{{.State.Status}}', id]);
try {
  await new Promise((resolve) => proxy.listen(proxySocket, resolve));
  await chmod(proxySocket, 0o600);
  const shell = new ShellProcess(await openShell(proxySocket, image), new AbortController().signal);
  const results = [];
  for (const refuseRemoval of [false, true]) {
    trial = { release: Promise.withResolvers(), refuseRemoval, unexpected: [] };
    const created = once(events, 'created', { signal: AbortSignal.timeout(8000) });
    const { id } = shell.start("printf 'guest started'");
    try {
      await created;
      assert.equal((await inspect(trial.container.id)).stdout.trim(), 'created');
      const requested = performance.now();
      const stopping = shell.cancel(id);
      trial.release.resolve();
      const result = await stopping;
      const stopReceiptMs = performance.now() - requested;
      assert.deepEqual(trial.unexpected, []);
      assert.equal(trial.error, undefined);
      assert.equal(result.state, refuseRemoval ? 'outcome_unknown' : 'cancelled');
      assert.equal(shell.read(id).stdout.available, 0);
      if (refuseRemoval) assert.equal((await inspect(trial.container.id)).stdout.trim(), 'created');
      else await assert.rejects(inspect(trial.container.id), /No such (object|container)/i);
      results.push({
        removeRefused: refuseRemoval,
        state: result.state,
        stopReceiptMs: Math.round(stopReceiptMs),
        independentVerificationMs: Math.round(performance.now() - requested),
        guestStartRequests: 0,
      });
    } finally {
      trial.release.resolve();
      await shell.cancel(id);
      if (trial.container) {
        await removeOwned(control, trial.container);
        await assert.rejects(inspect(trial.container.id), /No such (object|container)/i);
      }
    }
  }
  console.log(JSON.stringify(results));
} finally {
  proxy.closeAllConnections();
  await new Promise((resolve) => proxy.close(resolve));
  await rm(root, { recursive: true, force: true });
}
