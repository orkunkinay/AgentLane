import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createPort } from '../src/platform/port.js';

const python = spawnSync('python3', ['-IBS', '-c', 'pass']).status === 0;
const client = readFileSync(
  new URL('../integrations/python/agentlane_port.py', import.meta.url),
  'utf8',
);
function launch(t, program, session, capabilities, limits = {}) {
  const child = spawn('python3', ['-IBS', '-c', client + '\n' + program], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  const exited = once(child, 'close');
  const port = createPort({ session, child, capabilities, limits });
  return { child, exited, port };
}
function session() {
  const calls = [];
  return {
    calls,
    stats: () => ({ title: 'Café 東京', count: 42 }),
    execute: async () => {
      calls.push('execute');
      return { status: 'verified' };
    },
    revoke: async () => {
      calls.push('revoke');
    },
    close: async () => {
      calls.push('close');
    },
  };
}

test(
  'Python child interoperates with fixed aliases, Unicode results and denial continuation',
  { skip: !python, timeout: 15000 },
  async (t) => {
    const s = session();
    const { port, exited } = launch(
      t,
      `
port = AgentLanePort()
try:
    port.request('missing')
    raise AssertionError('Expected denial')
except PortError as error:
    assert error.code == 'DENIED' and not error.may_have_executed
assert port.request('read') == {'title': 'Café 東京', 'count': 42}
assert port.request('show') == {'status': 'verified'}
`,
      s,
      {
        read: { method: 'stats', uses: 1 },
        show: { method: 'execute', input: { id: 'show' }, uses: 1 },
      },
    );
    const [[code], report] = await Promise.all([exited, port.closed]);
    assert.equal(code, 0);
    assert.equal(report.requests, 3);
    assert.equal(report.successful, 2);
    assert.equal(report.mayHaveExecuted, false);
    assert.equal(report.cleanupComplete, true);
    assert.deepEqual(s.calls, ['execute', 'revoke', 'close']);
  },
);

test(
  'Python child retires its client after a timed out effect and the late result is withheld',
  { skip: !python, timeout: 15000 },
  async (t) => {
    const s = session();
    let finish;
    s.execute = async () => {
      s.calls.push('execute');
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    const { port, exited } = launch(
      t,
      `
port = AgentLanePort()
try:
    port.request('show')
    raise AssertionError('Expected unknown outcome')
except PortError as error:
    assert error.may_have_executed
    assert error.code in ('OUTCOME_UNKNOWN', 'REPLY_LOST')
try:
    port.request('show')
    raise AssertionError('Expected retired client')
except PortError as error:
    assert error.code == 'PORT_CLOSED'
`,
      s,
      { show: { method: 'execute', input: { id: 'show' }, uses: 2 } },
      { operationMs: 20 },
    );
    const [[code], report] = await Promise.all([exited, port.closed]);
    finish({ status: 'verified', private: 'LATE' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(code, 0);
    assert.equal(report.requests, 1);
    assert.equal(report.successful, 0);
    assert.equal(report.mayHaveExecuted, true);
    assert.equal(report.cleanupComplete, true);
    assert.deepEqual(s.calls, ['execute', 'revoke', 'close']);
  },
);

test(
  'Python process death during an effect preserves uncertainty and revokes once',
  { skip: !python, timeout: 15000 },
  async (t) => {
    const s = session();
    let finish;
    s.execute = async () => {
      s.calls.push('execute');
      run.child.kill('SIGTERM');
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    const run = launch(t, 'AgentLanePort().request("show")', s, {
      show: { method: 'execute', input: { id: 'show' }, uses: 2 },
    });
    const [[code, signal], report] = await Promise.all([run.exited, run.port.closed]);
    finish({ status: 'verified' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(code, null);
    assert.equal(signal, 'SIGTERM');
    assert.equal(report.requests, 1);
    assert.equal(report.successful, 0);
    assert.equal(report.mayHaveExecuted, true);
    assert.equal(report.cleanupComplete, true);
    assert.deepEqual(s.calls, ['execute', 'revoke', 'close']);
  },
);

test(
  'Python preserves uncertainty and retires after a contradictory coordinator error',
  { skip: !python, timeout: 15000 },
  async (t) => {
    const s = session();
    s.execute = async () => {
      s.calls.push('execute');
      throw Object.assign(Error('Lost synthetic acknowledgement'), {
        details: { code: 'OPERATION_OUTCOME_UNKNOWN', mayHaveExecuted: false },
      });
    };
    const { port, exited } = launch(
      t,
      `
port = AgentLanePort()
try:
    port.request('show')
    raise AssertionError('Expected uncertainty')
except PortError as error:
    assert error.code == 'OUTCOME_UNKNOWN' and error.may_have_executed
try:
    port.request('show')
    raise AssertionError('Client must retire')
except PortError as error:
    assert error.code == 'PORT_CLOSED'
`,
      s,
      { show: { method: 'execute', input: { id: 'show' }, uses: 2 } },
    );
    const [[code], report] = await Promise.all([exited, port.closed]);
    assert.equal(code, 0);
    assert.equal(report.requests, 1);
    assert.equal(report.mayHaveExecuted, true);
    assert.deepEqual(s.calls, ['execute', 'revoke', 'close']);
  },
);
