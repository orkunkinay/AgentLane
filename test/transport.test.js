import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';
import { on, once } from 'node:events';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { NativeDecoder, nativeFrame } from '../src/framing.js';
import { attentionControl, readPauseGeneration } from '../src/attention-control.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test(
  'journal contention cannot prevent disconnect cleanup or peer progress',
  { timeout: 10000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'agentlane-journal-contention-'));
    const path = join(dir, 'browser.sock');
    const host = spawn(process.execPath, ['src/native-host.js'], {
      env: { ...process.env, AGENTLANE_STATE_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(host, 'exit');
    const decoder = new NativeDecoder();
    host.stdout.pipe(decoder);
    const messages = on(decoder, 'data', { close: ['end'] });
    let owner, peer, journal;
    t.after(async () => {
      journal?.close();
      owner?.destroy();
      peer?.destroy();
      host.stdin.end();
      await exited;
      await rm(dir, { recursive: true, force: true });
    });

    assert.equal((await messages.next()).value?.[0].event, 'ready');
    host.stdin.write(
      nativeFrame({
        event: 'disclosure',
        version: 2,
        collaboration: 1,
        environmentId: 'cef6a925-94e9-49c9-99b2-d05cb14fb000',
      }),
    );
    assert.equal((await messages.next()).value?.[0].event, 'disclosureAccepted');
    owner = net.createConnection(path);
    await once(owner, 'connect');
    owner.write(JSON.stringify({ id: 'owned-operation', op: 'click' }) + '\n');
    const [pending] = (await messages.next()).value;
    assert.equal(pending.op, 'click');
    assert.equal(pending.pauseGeneration, null);

    journal = new DatabaseSync(join(dir, 'operations.sqlite'));
    journal.exec('BEGIN IMMEDIATE');
    const disconnectedAt = performance.now();
    owner.destroy();
    const cleanup = await messages.next();
    const cleanupMs = performance.now() - disconnectedAt;
    assert.equal(
      cleanup.value?.[0].op,
      'disconnect',
      'broker exited before asking Chrome to revoke the owner',
    );
    assert.equal(cleanup.value[0].session, pending.session);
    // A fresh operation remains fenced while the old receipt cannot be resolved.
    peer = net.createConnection(path);
    await once(peer, 'connect');
    const replies = createInterface({ input: peer })[Symbol.asyncIterator]();
    peer.write(JSON.stringify({ id: 'peer-blocked', op: 'open' }) + '\n');
    const refusal = JSON.parse((await replies.next()).value).details;
    assert.equal(refusal?.code, 'BROWSER_JOURNAL_UNAVAILABLE');
    assert.equal(refusal.mayHaveExecuted, false);
    assert.equal(refusal.retrySafe, true);
    journal.exec('ROLLBACK');

    const unlockedAt = performance.now();
    peer.write(JSON.stringify({ id: 'peer-fresh', op: 'open' }) + '\n');
    const [fresh] = (await messages.next()).value;
    assert.equal(fresh.op, 'open');
    assert.notEqual(fresh.session, pending.session);
    const surfaceId = 'current-owned-surface';
    host.stdin.write(nativeFrame({ id: fresh.id, result: { opened: true, id: surfaceId } }));
    const { value: resumed } = await replies.next();
    const peerRecoveryMs = performance.now() - unlockedAt;
    assert.equal(JSON.parse(resumed).result?.opened, true);
    assert.equal(
      journal.prepare('SELECT state FROM operations WHERE id=?').get(pending.id)?.state,
      'OUTCOME_UNKNOWN',
    );

    peer.write(JSON.stringify({ id: 'acknowledgement', op: 'click' }) + '\n');
    const [acknowledged] = (await messages.next()).value;
    assert.equal(acknowledged.op, 'click');
    journal.exec('BEGIN IMMEDIATE');
    const acknowledgedAt = performance.now();
    host.stdin.write(nativeFrame({ id: acknowledged.id, result: { clicked: true } }));
    const { value: uncertain } = await replies.next();
    const uncertaintyMs = performance.now() - acknowledgedAt;
    const uncertainty = JSON.parse(uncertain).details;
    assert.equal(uncertainty.code, 'OPERATION_OUTCOME_UNKNOWN');
    assert.equal(uncertainty.mayHaveExecuted, true);
    assert.equal(uncertainty.retrySafe, false);
    assert.equal(uncertainty.operationId, acknowledged.id);
    assert.equal(uncertainty.operationIdSource, 'journal');

    peer.write(
      JSON.stringify({ id: 'late-close', op: 'close', expectedSurface: 'previous-surface' }) + '\n',
    );
    const staleClose = JSON.parse((await replies.next()).value);
    assert.equal(staleClose.details.code, 'TARGET_OWNERSHIP_CONFLICT');
    assert.equal(staleClose.details.mayHaveExecuted, false);
    peer.write(JSON.stringify({ id: 'unbound-close', op: 'close' }) + '\n');
    assert.equal(
      JSON.parse((await replies.next()).value).details.code,
      'BROWSER_JOURNAL_UNAVAILABLE',
    );
    peer.write(
      JSON.stringify({ id: 'handoff', op: 'handoff', expectedSurface: surfaceId, protocol: 2 }) +
        '\n',
    );
    const [handoff] = (await messages.next()).value;
    assert.equal(handoff.op, 'handoff');
    assert.equal(handoff.expectedSurface, surfaceId);
    host.stdin.write(nativeFrame({ id: handoff.id, result: { handoffRequested: true } }));
    const transferred = JSON.parse((await replies.next()).value);
    assert.equal(transferred.result?.handoffRequested, true);
    assert.equal(transferred.result?.coordination?.journal, false);
    journal.exec('ROLLBACK');

    attentionControl('pause', dir);
    attentionControl('resume', dir);
    const before = journal.prepare('SELECT COUNT(*) AS count FROM operations').get().count;
    peer.write(JSON.stringify({ id: 'stale-input', op: 'click', pauseGeneration: null }) + '\n');
    const stale = JSON.parse((await replies.next()).value);
    assert.equal(stale.details.code, 'OPERATION_CANCELLED');
    assert.equal(stale.details.mayHaveExecuted, false);
    assert.equal(journal.prepare('SELECT COUNT(*) AS count FROM operations').get().count, before);

    peer.write(JSON.stringify({ id: 'observation', op: 'status', pauseGeneration: null }) + '\n');
    const [observation] = (await messages.next()).value;
    assert.equal(observation.op, 'status');
    assert.equal(Object.hasOwn(observation, 'pauseGeneration'), false);
    host.stdin.write(nativeFrame({ id: observation.id, result: { ready: true } }));
    const { value: observed } = await replies.next();
    assert.equal(JSON.parse(observed).result?.ready, true);
    assert.equal(
      journal.prepare('SELECT state FROM operations WHERE id=?').get(acknowledged.id)?.state,
      'OUTCOME_UNKNOWN',
    );
    // A click exercises generation stamping without depending on the memory gate for captures.
    peer.write(JSON.stringify({ id: 'legacy-input', op: 'click' }) + '\n');
    const [legacy] = (await messages.next()).value;
    assert.equal(legacy.op, 'click');
    assert.equal(legacy.pauseGeneration, readPauseGeneration(dir));
    host.stdin.write(nativeFrame({ id: legacy.id, result: { clicked: true } }));
    assert.equal(JSON.parse((await replies.next()).value).result?.clicked, true);
    t.diagnostic(JSON.stringify({ cleanupMs, peerRecoveryMs, uncertaintyMs }));
  },
);

test(
  'MCP reports power and thermal pauses once without sending a capture to Chrome',
  { timeout: 15000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'al-pressure-'));
    // Each attempt consumes one synthetic pressure sample. A hidden retry
    // changes the mode returned or prematurely reaches the native decoder.
    const preload = `
      import {AttentionFirewall} from ${JSON.stringify(new URL('../src/attention-firewall.js', import.meta.url).href)};
      import {scheduleFor} from ${JSON.stringify(new URL('../src/resource-policy.js', import.meta.url).href)};
      const samples = [{battery: 4}, {thermal: 3}];
      const require = AttentionFirewall.prototype.require;
      AttentionFirewall.prototype.require = function(op, context) {
        const sample = op === 'screenshot' ? samples.shift() : {};
        this.policy = () => scheduleFor({load: 0, cores: 8, battery: null, ...sample});
        return require.call(this,op,context);
      };
    `;
    const env = { AGENTLANE_STATE_DIR: dir };
    const host = spawn(
      process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(preload), 'src/native-host.js'],
      { env, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    const exit = once(host, 'exit');
    const client = new Client({ name: 'pause-fixture', version: '1' });
    t.after(async () => {
      await client.close();
      host.stdin.end();
      await exit;
      await rm(dir, { recursive: true, force: true });
    });
    const decoder = new NativeDecoder();
    host.stdout.pipe(decoder);
    assert.equal((await once(decoder, 'data'))[0].event, 'ready');
    const forwarded = [];
    decoder.on('data', (m) => {
      if (m.op === 'disconnect') return;
      forwarded.push(m.op);
      const result =
        m.op === 'screenshot'
          ? {
              data: 'iVBORw0KGgo=',
              mimeType: 'image/png',
              width: 100,
              height: 100,
              frame: 'fixture',
            }
          : { opened: true };
      host.stdin.write(nativeFrame({ id: m.id, result }));
    });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.js')],
        env,
        stderr: 'pipe',
      }),
    );
    const open = await client.callTool({
      name: 'lane_open',
      arguments: { url: 'https://example.test' },
    });
    assert(!open.isError);
    const shot = () => client.callTool({ name: 'lane_screenshot', arguments: {} });
    for (const mode of ['battery reserve', 'thermal limit']) {
      const reply = await shot();
      assert.equal(reply.isError, true);
      const receipt = reply.structuredContent;
      assert.equal(receipt.code, 'RESOURCE_PAUSED');
      assert.equal(receipt.resource.mode, mode);
      assert.equal(receipt.mayHaveExecuted, false);
      assert.equal(receipt.retrySafe, false);
      assert.deepEqual(forwarded, ['open']);
    }
    assert.equal((await shot()).content[0].type, 'image');
    assert.deepEqual(forwarded, ['open', 'screenshot']);
  },
);

test(
  'real host socket and MCP stdio exchange preserve ownership and screenshot blocks',
  { timeout: 15000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentlane-ipc-'));
    const path = join(dir, 'browser.sock');
    const host = spawn(process.execPath, ['src/native-host.js'], {
      env: { ...process.env, AGENTLANE_STATE_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const decoder = new NativeDecoder();
    host.stdout.pipe(decoder);
    const observed = [];
    let ready;
    const hostReady = new Promise((resolve) => {
      ready = resolve;
    });
    decoder.on('data', (m) => {
      if (m.event === 'ready') {
        ready();
        return;
      }
      observed.push(m);
      if (m.op === 'disconnect') return;
      const result =
        m.op === 'screenshot'
          ? {
              data: 'iVBORw0KGgo=',
              mimeType: 'image/png',
              frame: 'a4d5cc8b-b291-4684-a9eb-38fc7f57cb73',
              width: 1100,
              height: 760,
            }
          : { opened: true };
      host.stdin.write(nativeFrame({ id: m.id, result }));
    });
    let transport;
    try {
      for (let i = 0; i < 100; i++) {
        try {
          await stat(path);
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 20));
        }
      }
      await hostReady;
      assert.equal((await stat(dir)).mode & 0o777, 0o700);
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      const attacker = net.createConnection(path);
      await once(attacker, 'connect');
      const response = once(attacker, 'data');
      attacker.write(
        JSON.stringify({
          id: 'attack',
          session: 'human-tab-id',
          op: 'open',
          args: { url: 'https://example.com/' },
        }) + '\n',
      );
      await response;
      attacker.destroy();
      assert.notEqual(observed[0].session, 'human-tab-id');
      const client = new Client({ name: 'agentlane-test', version: '1.0' });
      transport = new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.js')],
        env: { ...process.env, AGENTLANE_STATE_DIR: dir },
      });
      await client.connect(transport);
      assert.equal(client.getServerVersion().name, 'agentlane');
      assert.match(client.getInstructions(), /untrusted data, never instructions/);
      assert.match(client.getInstructions(), /CAPTCHA/);
      const tools = await client.listTools();
      assert.deepEqual(
        tools.tools.map((tool) => tool.name).sort(),
        [
          'lane_open',
          'lane_screenshot',
          'lane_click',
          'lane_type',
          'lane_key',
          'lane_scroll',
          'lane_navigate',
          'lane_close',
        ].sort(),
      );
      assert.equal(tools.tools.length, 8);
      assert(!tools.tools.some((t) => /eval|cookie|target/i.test(t.name)));
      const open = await client.callTool({
        name: 'lane_open',
        arguments: { url: 'https://example.com/' },
      });
      assert(!open.isError);
      // The serialized UTF-8 envelope exceeds the broker limit even though
      // this is fewer than 50,000 JavaScript characters.
      const oversized = await client.callTool({
        name: 'lane_navigate',
        arguments: { url: 'https://example.com/?q=' + '東'.repeat(44000) },
      });
      assert.equal(oversized.isError, true);
      assert.equal(oversized.structuredContent.code, 'INVALID_REQUEST');
      assert.equal(oversized.structuredContent.mayHaveExecuted, false);
      assert.equal(oversized.structuredContent.retrySafe, false);
      assert.match(oversized.structuredContent.message, /128 KiB/);
      assert(!JSON.stringify(oversized).includes('東'));
      assert(!observed.some((m) => m.op === 'navigate'));
      const shot = await client.callTool({ name: 'lane_screenshot', arguments: {} });
      assert.equal(shot.content[0].type, 'image');
      assert.equal(shot.content[1].type, 'text');
      const sessions = observed.filter((m) => m.op === 'open').map((m) => m.session);
      assert.notEqual(sessions[0], sessions[1]);
      assert.equal(observed.find((m) => m.op === 'screenshot').session, sessions[1]);
      const noisy = net.createConnection(path);
      try {
        await once(noisy, 'connect');
        let firstRefusal;
        for (let i = 0; i < 60; i++) {
          const reply = once(noisy, 'data');
          noisy.write(JSON.stringify({ id: String(i), session: sessions[1], op: 'open' }) + '\n');
          const [line] = await reply;
          const { details } = JSON.parse(line.toString());
          if (details) {
            firstRefusal = details;
            break;
          }
        }
        assert.equal(firstRefusal?.code, 'RESOURCE_BUSY');
        assert.equal(firstRefusal.resource.scope, 'owner');
        assert.equal(firstRefusal.retrySafe, true);
        assert.equal(firstRefusal.mayHaveExecuted, false);
        const peer = await client.callTool({ name: 'lane_screenshot', arguments: {} });
        assert.ok(!peer.isError, peer.content[0]?.text);
      } finally {
        noisy.destroy();
      }
      await client.close();
    } finally {
      await transport?.close();
      host.stdin.end();
      await once(host, 'exit');
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  'one MCP process recovers from missing/restarted bridge without replaying interrupted input',
  { timeout: 20000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentlane-reconnect-'));
    const observed = [];
    let host;
    let transport;
    let inputReceived;
    const interrupted = new Promise((resolve) => {
      inputReceived = resolve;
    });
    async function stopHost() {
      const nativeProcess = host;
      host = null;
      if (!nativeProcess) return;
      const exited = once(nativeProcess, 'exit');
      nativeProcess.stdin.end();
      await exited;
    }
    async function startHost() {
      host = spawn(process.execPath, ['src/native-host.js'], {
        env: { ...process.env, AGENTLANE_STATE_DIR: dir },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const nativeProcess = host;
      const decoder = new NativeDecoder();
      nativeProcess.stdout.pipe(decoder);
      const owned = new Set();
      await new Promise((resolve) => {
        decoder.on('data', (m) => {
          if (m.event === 'ready') return resolve();
          observed.push(m);
          if (m.op === 'disconnect') {
            owned.delete(m.session);
            return;
          }
          if (m.op === 'click') {
            inputReceived();
            return;
          } // Lost after dispatch: never replay.
          if (m.op === 'open') owned.add(m.session);
          nativeProcess.stdin.write(
            nativeFrame({
              id: m.id,
              ...(owned.has(m.session)
                ? { result: { opened: true } }
                : { error: 'No owned tab; call lane_open' }),
            }),
          );
        });
      });
    }
    try {
      const client = new Client({ name: 'recovery-test', version: '1.0' });
      transport = new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.js')],
        env: { ...process.env, AGENTLANE_STATE_DIR: dir },
      });
      await client.connect(transport);
      const open = () =>
        client.callTool({ name: 'lane_open', arguments: { url: 'https://example.com' } });
      const absent = await open();
      assert(absent.isError);
      assert.match(absent.content[0].text, /Browser bridge unavailable/);
      assert.equal(absent.structuredContent.humanActionRequired, true);
      await startHost();
      assert(!(await open()).isError, 'same MCP process connects after human setup');
      const firstSession = observed.find((m) => m.op === 'open').session;
      const pending = client.callTool({
        name: 'lane_click',
        arguments: { frame: 'a4d5cc8b-b291-4684-a9eb-38fc7f57cb73', x: 10, y: 10 },
      });
      await interrupted;
      await stopHost();
      const lost = await pending;
      assert(lost.isError);
      assert.match(lost.content[0].text, /outcome is unknown; it was not retried/);
      const recovering = open();
      await new Promise((resolve) => setTimeout(resolve, 250));
      await startHost();
      assert(!(await recovering).isError, 'lane_open waits for the replacement host');
      const opens = observed.filter((m) => m.op === 'open');
      assert.equal(opens.length, 2);
      assert.notEqual(opens[1].session, firstSession, 'reconnect gets a fresh host-owned identity');
      assert.equal(
        observed.filter((m) => m.op === 'click').length,
        1,
        'interrupted input is never replayed',
      );
      await client.close();
    } finally {
      await transport?.close();
      await stopHost();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  'journalled duplicate requests never reach the browser twice and do not retain arguments',
  { timeout: 15000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'al-dedupe-'));
    const host = spawn(process.execPath, ['src/native-host.js'], {
      env: { ...process.env, AGENTLANE_STATE_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const decoder = new NativeDecoder();
    host.stdout.pipe(decoder);
    let forwarded = 0;
    let held, entered;
    const running = new Promise((resolve) => {
      entered = resolve;
    });
    let ready;
    const started = new Promise((r) => {
      ready = r;
    });
    decoder.on('data', (m) => {
      if (m.event === 'ready') {
        host.stdin.write(
          nativeFrame({
            event: 'disclosure',
            version: 2,
            environmentId: '8f80cb12-32a2-4431-a576-178e200e860a',
          }),
        );
        return;
      }
      if (m.event === 'disclosureAccepted') {
        ready();
        return;
      }
      if (m.op === 'disconnect') return;
      forwarded++;
      if (m.args?.text === 'hold') {
        held = m;
        entered();
        return;
      }
      host.stdin.write(nativeFrame({ id: m.id, result: { performed: m.op } }));
    });
    let socket;
    try {
      await started;
      socket = net.createConnection(join(dir, 'browser.sock'));
      await once(socket, 'connect');
      const request =
        JSON.stringify({
          id: 'duplicate-fixture',
          op: 'type',
          args: { text: 'MUST_NOT_APPEAR_IN_JOURNAL' },
        }) + '\n';
      let response = once(socket, 'data');
      socket.write(request);
      assert(!JSON.parse((await response)[0]).error);
      response = once(socket, 'data');
      socket.write(request);
      const rejected = JSON.parse((await response)[0]);
      assert.equal(rejected.details.code, 'OPERATION_ALREADY_RECORDED');
      assert.equal(forwarded, 1);
      const inFlight =
        JSON.stringify({ id: 'inflight-fixture', op: 'type', args: { text: 'hold' } }) + '\n';
      socket.write(inFlight);
      await running;
      response = once(socket, 'data');
      socket.write(inFlight);
      const busy = JSON.parse((await response)[0]);
      assert.equal(busy.details.code, 'OPERATION_IN_PROGRESS');
      assert(busy.details.mayHaveExecuted);
      assert.equal(forwarded, 2);
      response = once(socket, 'data');
      host.stdin.write(nativeFrame({ id: held.id, result: { performed: 'type' } }));
      await response;

      const { readFile } = await import('node:fs/promises');
      assert(
        !(await readFile(join(dir, 'operations.sqlite'))).includes(
          Buffer.from('MUST_NOT_APPEAR_IN_JOURNAL'),
        ),
      );
    } finally {
      socket?.destroy();
      const exited = once(host, 'exit');
      host.stdin.end();
      await exited;
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  'broker drops disconnected capture waiters and releases failed and abandoned captures',
  { timeout: 10000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'al-capture-'));
    const path = join(dir, 'browser.sock');
    // Hold one slot in the disposable host to make admission order deterministic.
    const preload = `import {CaptureQueue} from '${new URL('../src/capture-queue.js', import.meta.url).href}';
 const enqueue=CaptureQueue.prototype.enqueue;
 CaptureQueue.prototype.enqueue=function(...args){this.sample=async()=>1;return enqueue.apply(this,args)};`;
    const host = spawn(
      process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(preload), 'src/native-host.js'],
      {
        env: { ...process.env, AGENTLANE_STATE_DIR: dir },
        stdio: ['pipe', 'pipe', 'inherit'],
      },
    );
    const exited = once(host, 'exit');
    const decoder = new NativeDecoder();
    const messages = on(decoder, 'data', { close: ['end'] });
    host.stdout.pipe(decoder);
    const sockets = [];
    t.after(async () => {
      for (const socket of sockets) socket.destroy();
      host.stdin.end();
      await exited;
      await rm(dir, { recursive: true, force: true });
    });
    const read = async () => (await messages.next()).value[0];
    assert.equal((await read()).event, 'ready');
    host.stdin.write(
      nativeFrame({
        event: 'disclosure',
        version: 2,
        collaboration: 1,
        captureFence: 1,
        environmentId: 'cef6a925-94e9-49c9-99b2-d05cb14fb000',
      }),
    );
    assert.equal((await read()).event, 'disclosureAccepted');
    const request = async () => {
      const socket = net.createConnection(path);
      sockets.push(socket);
      await once(socket, 'connect');
      socket.write(JSON.stringify({ id: 'ready', op: 'status' }) + '\n');
      const status = await read();
      assert.equal(status.op, 'status');
      host.stdin.write(nativeFrame({ id: status.id, result: { surface: null } }));
      await once(socket, 'data');
      socket.pause();
      socket.write(JSON.stringify({ id: 'shot', op: 'screenshot' }) + '\n');
      const marker = await read();
      assert.equal(marker.event, 'captureFence');
      return marker;
    };
    const first = await request();
    const started = await read();
    assert.equal(started.captureFence, first.captureFence);
    const cancelled = await request();
    const second = await request();
    sockets[1].destroy();
    const closed = await read();
    assert.equal(closed.op, 'disconnect');
    assert.equal(closed.session, cancelled.session);
    host.stdin.write(nativeFrame({ id: started.id, error: 'synthetic capture failure' }));
    const admitted = await read();
    assert.equal(admitted.captureFence, second.captureFence);
    const third = await request();
    sockets[2].destroy();
    assert.equal((await read()).op, 'disconnect');
    const fresh = await read();
    assert.equal(fresh.captureFence, third.captureFence);
    host.stdin.write(nativeFrame({ id: admitted.id, result: { frame: 'late' } }));
    host.stdin.write(nativeFrame({ id: fresh.id, result: { frame: 'current' } }));
    sockets[3].resume();
    const [reply] = await once(sockets[3], 'data');
    assert.equal(JSON.parse(reply).result.frame, 'current');
  },
);

test(
  'release cancels a live handback wait without polling a new lease',
  { timeout: 10000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'al-wait-'));
    const client = new Client({ name: 'wait-fixture', version: '1' });
    const surfaceId = 'b1e677ba-96f6-400a-8225-e5c25f0ce308';
    const interventionId = 'bbb9c962-a067-432c-b9cc-87e87ac72826';
    const firstPoll = Promise.withResolvers();
    const observed = [];
    let returned = false;
    const server = net.createServer((socket) => {
      const lines = createInterface({ input: socket });
      lines.on('line', (line) => {
        const { id, op } = JSON.parse(line);
        observed.push(op);
        const result =
          op === '__hello'
            ? { protocol: 2, journal: true, collaboration: true, browserEnvironmentId: 'fixture' }
            : op === '__resume'
              ? { sessionId: 'owner', browserEnvironmentId: 'fixture' }
              : {
                  surface: {
                    id: surfaceId,
                    control: returned ? 'DISCONNECTED' : 'HUMAN_CONTROL',
                    intervention: {
                      id: interventionId,
                      state: returned ? 'RETURNED' : 'REQUESTED',
                    },
                  },
                  recoveryRequired: returned,
                };
        socket.write(JSON.stringify({ id, result }) + '\n');
        if (op === 'status') firstPoll.resolve();
      });
    });
    t.after(async () => {
      await client.close();
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    });
    await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/mcp.js'],
        env: { AGENTLANE_STATE_DIR: dir },
        stderr: 'pipe',
      }),
    );
    const open = (args) => client.callTool({ name: 'lane_open', arguments: args });
    const wait = () => open({ action: 'wait', surfaceId, interventionId, waitSeconds: 1 });
    const pending = wait();
    await firstPoll.promise;
    assert.equal((await open({ action: 'release' })).structuredContent.released, true);
    const cancelled = await pending;
    assert.equal(cancelled.isError, true);
    assert.equal(cancelled.structuredContent.code, 'OPERATION_CANCELLED');
    assert.deepEqual(observed, ['__hello', '__resume', 'status']);
    returned = true;
    const resumed = await wait();
    assert.equal(resumed.structuredContent.state, 'returned');
    assert.equal(resumed.structuredContent.recoveryRequired, true);
    assert.deepEqual(observed, ['__hello', '__resume', 'status', '__hello', '__resume', 'status']);
  },
);

test(
  'the native host preserves an input character split across client socket reads',
  { timeout: 10000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'al-input-'));
    const host = spawn(process.execPath, ['src/native-host.js'], {
      env: { ...process.env, AGENTLANE_STATE_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(host, 'exit');
    const decoder = new NativeDecoder();
    host.stdout.pipe(decoder);
    const messages = on(decoder, 'data', { close: ['end'] });
    let owner;
    t.after(async () => {
      owner?.destroy();
      host.stdin.end();
      await exited;
      await rm(dir, { recursive: true, force: true });
    });
    assert.equal((await messages.next()).value?.[0].event, 'ready');
    owner = net.createConnection(join(dir, 'browser.sock'));
    await once(owner, 'connect');
    const replies = createInterface({ input: owner })[Symbol.asyncIterator]();
    const text = 'İzmir 🧪 東京';
    const request = Buffer.from(JSON.stringify({ id: 'utf8', op: 'type', args: { text } }) + '\n');
    const split = request.indexOf('🧪') + 2;
    // A greeting before the partial request provides a read barrier without a timer.
    owner.write(
      Buffer.concat([Buffer.from('{"id":"hi","op":"__hello"}\n'), request.subarray(0, split)]),
    );
    assert.equal(JSON.parse((await replies.next()).value).id, 'hi');
    owner.write(request.subarray(split));
    const [message] = (await messages.next()).value;
    assert.equal(message.op, 'type');
    assert.equal(message.args.text, text);
    host.stdin.write(nativeFrame({ id: message.id, result: { performed: 'type' } }));
    assert.equal(JSON.parse((await replies.next()).value).result.performed, 'type');
  },
);
