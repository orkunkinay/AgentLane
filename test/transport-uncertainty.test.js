import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { once, on } from 'node:events';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { NativeDecoder, nativeFrame } from '../src/framing.js';

test(
  'raw unknown replies stay unknown in the journal and preserve persistent open ownership',
  { timeout: 10000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'al-unknown-receipt-'));
    const host = spawn(process.execPath, ['src/native-host.js'], {
      env: { ...process.env, AGENTLANE_STATE_DIR: dir },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const exited = once(host, 'exit'),
      decoder = new NativeDecoder();
    host.stdout.pipe(decoder);
    const messages = on(decoder, 'data', { close: ['end'] });
    let db;
    const sockets = [];
    t.after(async () => {
      db?.close();
      for (const socket of sockets) socket.destroy();
      host.stdin.end();
      await exited;
      await rm(dir, { recursive: true, force: true });
    });
    assert.equal((await messages.next()).value[0].event, 'ready');
    host.stdin.write(
      nativeFrame({
        event: 'disclosure',
        version: 2,
        collaboration: 1,
        environmentId: 'cef6a925-94e9-49c9-99b2-d05cb14fb000',
      }),
    );
    assert.equal((await messages.next()).value[0].event, 'disclosureAccepted');
    db = new DatabaseSync(join(dir, 'operations.sqlite'));
    let sequence = 0;
    for (const [code, flag, uncertain] of [
      ['OPERATION_OUTCOME_UNKNOWN', false, true],
      ['OPERATION_OUTCOME_UNKNOWN', undefined, true],
      ['CAPABILITY_DENIED', false, false],
    ]) {
      const socket = net.createConnection(join(dir, 'browser.sock'));
      sockets.push(socket);
      await once(socket, 'connect');
      const replies = createInterface({ input: socket })[Symbol.asyncIterator]();
      const call = async (op, args = {}) => {
        socket.write(JSON.stringify({ id: String(++sequence), op, args }) + '\n');
        let response;
        do {
          response = JSON.parse((await replies.next()).value);
        } while (response.event === 'accepted');
        return response;
      };
      assert.equal((await call('__hello')).result.protocol, 2);
      assert(
        (await call('__resume', { token: String(sequence).padStart(64, 'a') })).result.sessionId,
      );
      socket.write(
        JSON.stringify({
          id: String(++sequence),
          op: 'open',
          args: { url: 'https://fixture.invalid/' },
        }) + '\n',
      );
      const pending = (await messages.next()).value[0];
      assert.equal(pending.op, 'open');
      host.stdin.write(
        nativeFrame({
          id: pending.id,
          error: 'Synthetic interrupted open',
          details: {
            code,
            retrySafe: true,
            ...(flag === undefined ? {} : { mayHaveExecuted: flag }),
          },
        }),
      );
      let reply;
      do {
        reply = JSON.parse((await replies.next()).value);
      } while (reply.event === 'accepted');
      assert.equal(
        db.prepare('SELECT state FROM operations WHERE id=?').get(pending.id).state,
        uncertain ? 'OUTCOME_UNKNOWN' : 'FAILED',
      );
      assert.equal(
        db.prepare('SELECT opened FROM sessions WHERE session=?').get(pending.session).opened,
        uncertain ? 1 : 0,
      );
      assert.equal(reply.details.mayHaveExecuted, uncertain);
      assert.equal(reply.details.retrySafe, !uncertain);
    }
  },
);
