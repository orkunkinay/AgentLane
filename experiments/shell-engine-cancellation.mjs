import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import { mkdtemp, rm, chmod } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { createConnection } from 'node:net';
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
const clients = new Set();
let trial;
const apiPath = (req) => new URL(req.url, 'http://localhost').pathname.replace(/^\/v[\d.]+\//, '/');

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

async function upstreamResponse(req, body) {
  const upstream = request({
    socketPath: socket,
    path: req.url,
    method: req.method,
    headers: req.headers,
  });
  const response = once(upstream, 'response');
  upstream.end(body);
  const [incoming] = await response;
  return incoming;
}

async function forward(req, body) {
  const incoming = await upstreamResponse(req, body);
  return { status: incoming.statusCode, headers: incoming.headers, body: await read(incoming) };
}

const proxy = createServer(async (req, res) => {
  const path = apiPath(req);
  const create = req.method === 'POST' && path === '/containers/create';
  const current = trial;
  const owned = current?.container;
  const attachedStart = owned && current.phase !== 'create';
  current?.requests.push(`${req.method} ${path}`);
  try {
    const body = await read(req);
    if (create && current && !owned) {
      const config = JSON.parse(body);
      assert.equal(config.Image, image);
      assert.equal(config.Labels['org.agentlane.ephemeral'], 'true');
      const owner = config.Labels['org.agentlane.owner'];
      assert.match(owner, /^[a-f0-9-]{36}$/);
      const result = await forward(req, body);
      assert.equal(result.status, 201);
      current.container = { id: containerId(JSON.parse(result.body).Id), owner, image };
      events.emit('created');
      if (current.phase === 'create') await current.release.promise;
      res.writeHead(result.status, result.headers).end(result.body);
    } else if (req.method === 'DELETE' && path === '/containers/' + owned?.id) {
      if (current.refuseRemoval) {
        res
          .writeHead(500, { 'Content-Type': 'application/json' })
          .end('{"message":"fixture refusal"}');
      } else {
        const result = await forward(req, body);
        res.writeHead(result.status, result.headers).end(result.body);
      }
    } else if (
      attachedStart &&
      req.method === 'POST' &&
      path === `/containers/${owned?.id}/start`
    ) {
      current.starts++;
      if (current.phase === 'before_start') {
        events.emit('before_start');
        await current.release.promise;
      }
      const result = await forward(req, body);
      events.emit('start_response', result.status);
      if (current.phase === 'after_start') await current.release.promise;
      res.writeHead(result.status, result.headers).end(result.body);
    } else if (attachedStart && req.method === 'POST' && path === `/containers/${owned.id}/wait`) {
      const incoming = await upstreamResponse(req, body);
      res.writeHead(incoming.statusCode, incoming.headers).flushHeaders();
      res.on('close', () => incoming.destroy());
      incoming.on('error', () => res.destroy());
      incoming.pipe(res);
    } else if (
      (req.method === 'HEAD' && path === '/_ping') ||
      (req.method === 'GET' &&
        (path === '/_ping' ||
          path === '/version' ||
          path === `/images/${image}/json` ||
          path === `/containers/${owned?.id}/json`))
    ) {
      const result = await forward(req, body);
      res.writeHead(result.status, result.headers).end(result.body);
    } else {
      if (current) current.unexpected.push(`${req.method} ${path}`);
      res.writeHead(403).end();
    }
  } catch (error) {
    if (current) current.error = error;
    res.writeHead(500).end();
  }
});
proxy.on('connection', (clientSocket) => {
  clients.add(clientSocket);
  clientSocket.on('close', () => clients.delete(clientSocket));
});

// Docker CLI uses an HTTP upgrade for the attached stdin/stdout connection.
proxy.on('upgrade', (req, clientSocket, head) => {
  trial?.requests.push(`upgrade ${apiPath(req)}`);
  if (
    !trial?.container ||
    trial.phase === 'create' ||
    req.method !== 'POST' ||
    apiPath(req) !== `/containers/${trial.container.id}/attach`
  ) {
    trial?.unexpected.push(`${req.method} ${apiPath(req)}`);
    clientSocket.destroy();
    return;
  }
  const upstream = createConnection(socket);
  upstream.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => upstream.destroy());
  clientSocket.on('close', () => upstream.destroy());
  upstream.on('close', () => clientSocket.destroy());
  const headers = Object.entries(req.headers)
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join('');
  upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers}\r\n`);
  upstream.write(head);
  clientSocket.pipe(upstream).pipe(clientSocket);
});
const inspect = (id) => control(['container', 'inspect', '--format', '{{.State.Status}}', id]);
try {
  await new Promise((resolve) => proxy.listen(proxySocket, resolve));
  await chmod(proxySocket, 0o600);
  const shell = new ShellProcess(await openShell(proxySocket, image), new AbortController().signal);
  const results = [];
  for (const [phase, refuseRemoval] of [
    ['create', false],
    ['create', true],
    ['before_start', false],
    ['after_start', false],
  ]) {
    trial = {
      phase,
      release: Promise.withResolvers(),
      refuseRemoval,
      unexpected: [],
      starts: 0,
      requests: [],
    };
    const event =
      phase === 'create' ? 'created' : phase === 'before_start' ? phase : 'start_response';
    const reached = once(events, event, { signal: AbortSignal.timeout(8000) });
    const { id } = shell.start("sleep 6; printf 'guest finished'");
    let boundary = 'reaching phase';
    try {
      const [status] = await reached;
      if (phase === 'after_start') assert.equal(status, 204);
      assert.equal(
        (await inspect(trial.container.id)).stdout.trim(),
        phase === 'after_start' ? 'running' : 'created',
      );
      const requested = performance.now();
      const stopping = shell.cancel(id);
      if (phase === 'create') trial.release.resolve();
      const result = await stopping;
      const stopReceiptMs = performance.now() - requested;
      assert.deepEqual(trial.unexpected, []);
      assert.equal(trial.error, undefined);
      assert.equal(result.state, refuseRemoval ? 'outcome_unknown' : 'cancelled');
      assert.equal(shell.read(id).stdout.available, 0);
      if (refuseRemoval) assert.equal((await inspect(trial.container.id)).stdout.trim(), 'created');
      else await assert.rejects(inspect(trial.container.id), /No such (object|container)/i);
      const independentVerificationMs = Math.round(performance.now() - requested);
      if (phase === 'before_start') {
        boundary = 'forwarding delayed start';
        const late = once(events, 'start_response', { signal: AbortSignal.timeout(8000) });
        trial.release.resolve();
        assert.deepEqual(await late, [404]);
      }
      results.push({
        phase,
        removeRefused: refuseRemoval,
        state: result.state,
        stopReceiptMs: Math.round(stopReceiptMs),
        independentVerificationMs,
        guestStartRequests: trial.starts,
      });
    } catch (error) {
      throw Error(`${phase} failed while ${boundary}. Requests: ${trial.requests.join(', ')}`, {
        cause: error,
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
  for (const clientSocket of clients) clientSocket.destroy();
  await new Promise((resolve) => proxy.close(resolve));
  await rm(root, { recursive: true, force: true });
}
