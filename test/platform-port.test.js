import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createPort } from '../src/platform/port.js';
function peer(t, code) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  return child;
}
function session() {
  const calls = [];
  return {
    calls,
    open: async (url) => {
      calls.push(['open', url]);
      return { status: 'navigated' };
    },
    inspect: async () => ({ items: [{ role: 'heading', name: 'Approved fixture' }] }),
    collect: async () => ({ answer: 42 }),
    collectRecords: async () => ({ extent: 'viewport', records: [{ title: 'One', price: 42 }] }),
    waitFor: async () => true,
    observe: async () => [],
    execute: async (id) => {
      calls.push(['execute', id]);
      return { status: 'verified' };
    },
    act: async () => ({ status: 'verified' }),
    agent: async () => ({ status: 'verified' }),
    extract: async () => ({ answer: 42 }),
    stats: () => ({ actions: 0 }),
    revoke: async () => {
      calls.push(['revoke']);
    },
    close: async () => {
      calls.push(['close']);
    },
  };
}
test('exact aliases invoke snapshotted templates and per-alias use caps deny replay', async (t) => {
  const child = peer(
    t,
    `import readline from 'node:readline';let n=1;console.log(JSON.stringify({n,action:'approved'}));readline.createInterface({input:process.stdin}).on('line',line=>{const response=JSON.parse(line);if(n===1){if(!response.ok||response.result.status!=='verified')process.exit(7);n++;console.log(JSON.stringify({n,action:'approved'}));}else {if(response.ok||response.error!=='DENIED')process.exit(8);process.exit(0);}});`,
  );
  const s = session();
  const map = { approved: { method: 'execute', input: { id: 'fixed-action' }, uses: 1 } };
  const port = createPort({ session: s, child, capabilities: map });
  map.approved.input.id = 'changed';
  const report = await port.closed;
  assert.deepEqual(s.calls[0], ['execute', 'fixed-action']);
  assert.equal(report.requests, 2);
  assert.equal(report.successful, 1);
  assert(report.cleanupComplete);
  assert(s.calls.some((c) => c[0] === 'revoke'));
  assert(s.calls.some((c) => c[0] === 'close'));
});
test('duplicates out of order and client parameters never execute', async (t) => {
  for (const frame of [
    '{"n":2,"action":"open"}',
    '{"n":1,"action":"open","url":"https://secret.invalid"}',
    '{"n":1,"n":1,"action":"open"}',
    '{"n":1,"action":"open"}\n{"n":2,"action":"open"}',
  ]) {
    const child = peer(
      t,
      `process.stdout.write(${JSON.stringify(frame + '\n')});setInterval(()=>{},1000);`,
    );
    const s = session();
    const report = await createPort({
      session: s,
      child,
      capabilities: {
        open: { method: 'open', input: { url: 'https://approved.invalid' }, uses: 1 },
      },
    }).closed;
    assert.equal(s.calls.filter((c) => c[0] === 'open').length, 0);
    assert(['invalid-request', 'pipelining-denied'].includes(report.reason));
  }
});
test(
  'a returning field requires an explicit fixed operator template',
  { timeout: 10000 },
  async (t) => {
    const child = peer(
      t,
      `
    import readline from 'node:readline';
    console.log(JSON.stringify({n:1,action:'show'}));
    readline.createInterface({input:process.stdin}).once('line',line=>{
      const reply=JSON.parse(line);
      process.exit(reply.ok && reply.result.returned.price===42 ? 0 : 1);
    });
  `,
    );
    const price = { name: 'price', role: 'heading', type: 'number', prefix: 'Price' };
    const s = session();
    const template = {
      method: 'execute',
      uses: 1,
      input: { id: 'fixed-action', returning: [price] },
    };
    assert.throws(() =>
      createPort({
        session: s,
        child,
        capabilities: {
          show: { ...template, input: { ...template.input, returning: [price, price] } },
        },
      }),
    );
    let projection;
    s.execute = async (id, options) => {
      projection = options.returning;
      return { status: 'verified', returned: { price: 42 } };
    };
    // The pipe can reach EOF before the child's exit status is available.
    const exit = once(child, 'exit');
    const port = createPort({ session: s, child, capabilities: { show: template } });
    price.prefix = 'Other';
    const report = await port.closed;
    assert.equal(report.successful, 1);
    assert.equal(projection[0].prefix, 'Price');
    assert.deepEqual(await exit, [0, null]);
    assert.doesNotMatch(JSON.stringify(report), /price|Price|returned/);
  },
);
test('timeout masks errors and reports uncertain effects without repeating', async (t) => {
  const child = peer(t, `console.log('{"n":1,"action":"send"}');setInterval(()=>{},1000);`);
  const s = session();
  let calls = 0;
  s.execute = () => {
    calls++;
    return new Promise(() => {});
  };
  const report = await createPort({
    session: s,
    child,
    capabilities: { send: { method: 'execute', input: { id: 'fixed' }, uses: 1 } },
    limits: { operationMs: 50, cleanupMs: 50 },
  }).closed;
  assert.equal(calls, 1);
  assert(report.mayHaveExecuted);
  assert.equal(report.reason, 'operation-failed');
  assert(!JSON.stringify(report).includes('fixed'));
});
test('pipe loss cancels active authority and cleanup is bounded even if session stalls', async (t) => {
  const child = peer(
    t,
    `console.log('{"n":1,"action":"send"}');setTimeout(()=>process.exit(),30);`,
  );
  const s = session();
  s.execute = () => new Promise(() => {});
  s.revoke = () => new Promise(() => {});
  s.close = () => new Promise(() => {});
  const start = Date.now();
  const report = await createPort({
    session: s,
    child,
    capabilities: { send: { method: 'execute', input: { id: 'fixed' }, uses: 1 } },
    limits: { cleanupMs: 40, operationMs: 100 },
  }).closed;
  assert(report.mayHaveExecuted);
  assert.equal(report.cleanupComplete, false);
  assert(Date.now() - start < 3000);
});
test('trusted template validation rejects dynamic handlers and caller freeze is preserved', async (t) => {
  const child = peer(t, 'setInterval(()=>{},1000)');
  const s = session();
  const nested = Object.freeze({ id: 'fixed' }),
    caps = Object.freeze({ fixed: Object.freeze({ method: 'execute', input: nested, uses: 1 }) });
  const port = createPort({ session: s, child, capabilities: caps });
  await port.revoke();
  assert.equal(nested.id, 'fixed');
  assert(Object.isFrozen(nested));
  assert.throws(() =>
    createPort({
      session: s,
      child,
      capabilities: { dynamic: { method: 'execute', input: { id: { id: 'proposal' } }, uses: 1 } },
    }),
  );
  assert.throws(() =>
    createPort({
      session: s,
      child,
      capabilities: { dynamic: { method: 'evaluate', input: { code: 'x' }, uses: 1 } },
    }),
  );
});
test('a replayed request number after success never repeats its effect', async (t) => {
  const child = peer(
    t,
    `import readline from 'node:readline';console.log('{"n":1,"action":"send"}');readline.createInterface({input:process.stdin}).once('line',()=>console.log('{"n":1,"action":"send"}'));setInterval(()=>{},1000);`,
  );
  const s = session();
  const report = await createPort({
    session: s,
    child,
    capabilities: { send: { method: 'execute', input: { id: 'fixed' }, uses: 2 } },
  }).closed;
  assert.equal(report.reason, 'invalid-request');
  assert.equal(s.calls.filter((c) => c[0] === 'execute').length, 1);
  assert.equal(report.successful, 1);
});
test('oversized frames and blocked response writes revoke within bounded time', async (t) => {
  const huge = peer(t, `process.stdout.write('x'.repeat(300));setInterval(()=>{},1000);`);
  const first = await createPort({
    session: session(),
    child: huge,
    capabilities: { read: { method: 'stats', uses: 1 } },
    limits: { frameBytes: 128 },
  }).closed;
  assert.equal(first.reason, 'input-limit');
  const child = peer(t, `console.log('{"n":1,"action":"read"}');setInterval(()=>{},1000);`);
  // Hold the real child pipe's write callback deterministically. An unread pipe
  // alone depends on OS buffer capacity, and repeated timed requests race the
  // write deadline against the separate (correct) pipelining rejection.
  child.stdin.cork();
  const s = session();
  s.stats = () => ({ payload: 'x'.repeat(60000) });
  const start = Date.now();
  const report = await createPort({
    session: s,
    child,
    capabilities: { read: { method: 'stats', uses: 20 } },
    limits: { resultBytes: 65536, writeMs: 40, lifetimeMs: 3000 },
  }).closed;
  assert.equal(report.reason, 'operation-failed');
  assert.equal(report.requests, 1);
  assert.equal(report.successful, 0);
  assert(report.outputBytes > 60000);
  assert(Date.now() - start < 4000);
  assert.equal(report.mayHaveExecuted, false);
  assert(report.cleanupComplete);
});
test('all supported fixed templates dispatch named arguments without granting handlers', async (t) => {
  const s = session();
  const templates = {
    open: { method: 'open', uses: 1 },
    inspect: { method: 'inspect', input: { roles: ['heading'] }, uses: 1 },
    collect: {
      method: 'collect',
      input: { fields: [{ name: 'title', role: 'heading', type: 'string' }] },
      uses: 1,
    },
    articles: {
      method: 'collectRecords',
      input: {
        fields: [
          { name: 'title', role: 'heading', type: 'string' },
          { name: 'price', role: 'text', type: 'number', prefix: 'Price' },
        ],
      },
      uses: 1,
    },
    wait: {
      method: 'waitFor',
      input: { expected: { role: 'heading', name: 'Ready' }, timeoutMs: 100 },
      uses: 1,
    },
    observe: { method: 'observe', input: { instruction: 'Find permitted action' }, uses: 1 },
    execute: { method: 'execute', input: { id: 'fixed' }, uses: 1 },
    act: {
      method: 'act',
      input: { instruction: 'Use permitted action', expect: { role: 'status', name: 'Saved' } },
      uses: 1,
    },
    agent: {
      method: 'agent',
      input: {
        instruction: 'Complete permitted objective',
        goal: { role: 'status', name: 'Saved' },
      },
      uses: 1,
    },
    extract: {
      method: 'extract',
      input: {
        instruction: 'Read approved value',
        schema: {
          type: 'object',
          properties: { answer: { type: 'integer' } },
          required: ['answer'],
          additionalProperties: false,
        },
      },
      uses: 1,
    },
    stats: { method: 'stats', uses: 1 },
  };
  const names = Object.keys(templates);
  const child = peer(
    t,
    `import readline from 'node:readline';const names=${JSON.stringify(names)};let n=1;console.log(JSON.stringify({n,action:names[n-1]}));readline.createInterface({input:process.stdin}).on('line',line=>{if(!JSON.parse(line).ok)process.exit(9);if(n===names.length)process.exit(0);n++;console.log(JSON.stringify({n,action:names[n-1]}));});`,
  );
  const invoked = [];
  for (const name of names) {
    const method = templates[name].method,
      original = s[method].bind(s);
    s[method] = (...args) => {
      invoked.push([method, args]);
      return original(...args);
    };
  }
  const port = createPort({ session: s, child, capabilities: templates });
  const report = await port.closed;
  assert.equal(report.successful, names.length);
  assert.deepEqual(
    invoked.map((r) => r[0]),
    names.map((n) => templates[n].method),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(invoked.find((r) => r[0] === 'act')[1])), [
    'Use permitted action',
    { expect: { role: 'status', name: 'Saved' } },
  ]);
});
test('unknown objective receipts stop admission and mark effects uncertain', async (t) => {
  const child = peer(t, `console.log('{"n":1,"action":"goal"}');setInterval(()=>{},1000);`);
  const s = session();
  s.agent = async () => ({ status: 'unknown', verified: false, steps: 1 });
  const report = await createPort({
    session: s,
    child,
    capabilities: {
      goal: {
        method: 'agent',
        input: { instruction: 'Approved goal', goal: { role: 'status', name: 'Saved' } },
        uses: 2,
      },
    },
  }).closed;
  assert(report.mayHaveExecuted);
  assert.equal(report.reason, 'operation-failed');
  assert.equal(report.successful, 0);
  assert.equal(report.requests, 1);
});
test('explicit predispatch refusal is certain and revocation precedes a stalled error reply', async (t) => {
  const child = peer(t, `console.log('{"n":1,"action":"send"}');setInterval(()=>{},1000);`);
  const order = [],
    s = session();
  s.execute = async () => {
    throw Object.assign(Error('PRIVATE_ERROR'), { details: { mayHaveExecuted: false } });
  };
  s.revoke = async () => {
    order.push('revoke');
  };
  child.stdin.write = () => {
    order.push('write');
    return false;
  };
  const report = await createPort({
    session: s,
    child,
    capabilities: { send: { method: 'execute', input: { id: 'fixed' }, uses: 1 } },
    limits: { writeMs: 50 },
  }).closed;
  assert.deepEqual(order, ['revoke', 'write']);
  assert.equal(report.mayHaveExecuted, false);
  assert(report.cleanupComplete);
});
test('a delayed second chunk during an operation is rejected without buffering or a second call', async (t) => {
  const child = peer(
    t,
    `console.log('{"n":1,"action":"send"}');setTimeout(()=>console.log('{"n":2,"action":"send"}'),30);setInterval(()=>{},1000);`,
  );
  const s = session();
  let calls = 0;
  s.execute = () => {
    calls++;
    return new Promise(() => {});
  };
  const report = await createPort({
    session: s,
    child,
    capabilities: { send: { method: 'execute', input: { id: 'fixed' }, uses: 2 } },
  }).closed;
  assert.equal(report.reason, 'pipelining-denied');
  assert.equal(calls, 1);
  assert(report.mayHaveExecuted);
  assert(report.cleanupComplete);
});
test('array getters holes extra properties null inputs and inherited limit names are rejected', (t) => {
  const child = peer(t, 'setInterval(()=>{},1000)'),
    s = session();
  let getters = 0;
  const accessor = [];
  Object.defineProperty(accessor, '0', {
    enumerable: true,
    get() {
      getters++;
      return { name: 'x', role: 'heading', type: 'string' };
    },
  });
  const hole = Array(1),
    extra = [{ name: 'x', role: 'heading', type: 'string' }];
  extra.other = 'x';
  for (const fields of [accessor, hole, extra])
    assert.throws(() =>
      createPort({
        session: s,
        child,
        capabilities: { read: { method: 'collect', input: { fields }, uses: 1 } },
      }),
    );
  assert.equal(getters, 0);
  assert.throws(() =>
    createPort({
      session: s,
      child,
      capabilities: { read: { method: 'stats', input: null, uses: 1 } },
    }),
  );
  assert.throws(() =>
    createPort({
      session: s,
      child,
      capabilities: { read: { method: 'stats', uses: 1 } },
      limits: { toString: 1 },
    }),
  );
});

test('an unavailable delegated executable closes its port without crashing the supervisor', async () => {
  const source = `
    import { spawn } from 'node:child_process';
    import { createPort } from ${JSON.stringify(new URL('../src/platform/port.js', import.meta.url).href)};
    const calls = [];
    const child = spawn('/agentlane-fixture-missing-executable', [], { stdio: ['pipe', 'pipe', 'ignore'] });
    const port = createPort({
      child,
      session: {
        stats: () => ({}),
        revoke: async () => { calls.push('revoke'); },
        close: async () => { calls.push('close'); },
      },
      capabilities: { stats: { method: 'stats', uses: 1 } },
      limits: { lifetimeMs: 2000 },
    });
    const report = await port.closed;
    console.log(JSON.stringify({ report, calls }));
  `;
  const supervisor = spawn(process.execPath, ['--input-type=module', '-e', source], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  supervisor.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  supervisor.stderr.resume();
  const [code] = await once(supervisor, 'exit');
  assert.equal(code, 0, 'a child spawn failure must not crash the supervisor');
  const { report, calls } = JSON.parse(output);
  assert.equal(report.reason, 'peer-error');
  assert.equal(report.requests, 0);
  assert.equal(report.mayHaveExecuted, false);
  assert.equal(report.cleanupComplete, true);
  assert.deepEqual(calls.sort(), ['close', 'revoke']);
});

test('session close observers cannot restart port cleanup or overwrite its cancellation reason', async (t) => {
  const { executionSession } = await import('../src/platform/session.js');
  for (const mode of ['cancel', 'refusal']) {
    const controller = new AbortController();
    const child = peer(
      t,
      mode === 'cancel'
        ? 'process.stdin.resume();'
        : 'console.log(JSON.stringify({n:1,action:"execute"}));process.stdin.resume();',
    );
    let port,
      revokes = 0,
      closes = 0,
      backendCloses = 0;
    const browser = executionSession({
      policy: {
        tenant: 'fixture',
        user: 'fixture',
        agent: 'fixture',
        objective: 'fixture',
        origin: 'https://fixture.invalid',
        urls: ['https://fixture.invalid/'],
        expiresAt: Date.now() + 30000,
      },
      backend: {
        close: async () => {
          backendCloses++;
        },
      },
      onEvent: (event) => {
        if (event.event === 'session.closed') void port.revoke();
      },
    });
    t.after(() => browser.close());
    port = createPort({
      child,
      signal: controller.signal,
      session: {
        ...browser,
        revoke: () => {
          revokes++;
          return browser.revoke();
        },
        close: () => {
          closes++;
          return browser.close();
        },
      },
      capabilities: { execute: { method: 'execute', input: { id: 'fixture' }, uses: 1 } },
    });
    if (mode === 'cancel') controller.abort();
    const report = await port.closed;
    assert.equal(report.reason, mode === 'cancel' ? 'cancelled' : 'revoked');
    assert.equal(report.cleanupComplete, true);
    assert.equal(report.mayHaveExecuted, false);
    assert.equal(revokes, 1);
    assert.equal(closes, 1);
    assert.equal(backendCloses, 1);
  }
});

test('an unknown-outcome error code remains uncertain despite a contradictory no-effect flag', async (t) => {
  const child = peer(
    t,
    `
    import readline from 'node:readline';
    console.log(JSON.stringify({n:1,action:'show'}));
    readline.createInterface({input:process.stdin}).once('line',line=>{
      const reply=JSON.parse(line);
      process.exit(!reply.ok && reply.error==='OUTCOME_UNKNOWN' && reply.mayHaveExecuted===true ? 0 : 7);
    });
  `,
  );
  const exited = once(child, 'close');
  const s = session();
  s.execute = async () => {
    throw Object.assign(Error('lost result'), {
      details: { code: 'OPERATION_OUTCOME_UNKNOWN', mayHaveExecuted: false },
    });
  };
  const report = await createPort({
    session: s,
    child,
    capabilities: { show: { method: 'execute', input: { id: 'show' }, uses: 1 } },
  }).closed;
  const [code] = await exited;
  assert.equal(code, 0);
  assert.equal(report.mayHaveExecuted, true);
});
