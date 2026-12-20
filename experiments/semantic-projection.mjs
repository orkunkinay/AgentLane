// Synthetic disposable Chrome/native transport projection fixture.
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { launchFixture } from '../src/platform/isolated.js';
import { issueGrant } from '../src/platform/grants.js';
import { executionSession } from '../src/platform/session.js';
import { invalidateNextSemanticRead } from './benchmark/late-document.mjs';
import { createRig } from './benchmark/rig.mjs';
const lateInvalidation = process.argv.includes('--late-invalidation');
const attempts = [];
let opens = 0;
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<h1>Permitted heading</h1><p>PRIVATE_UNREQUESTED_BODY</p>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
// Use independent browser lifetimes. Both transports see the same fixture,
// but the projection contract does not need two Chrome instances at once.
async function verifyPersonalProjection() {
  let rig, client, grant, session;
  try {
    rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
    process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
    const { BrowserClient } = await import('../src/client.js');
    const popup = rig.human2;
    await popup.goto(new URL('setup.html', rig.worker.url()).href);
    await popup.locator('#origins').fill(origin);
    await popup.locator('#consent').check();
    await popup.locator('#sdk-access > summary').click();
    await popup.locator('#semantic-consent').check();
    await popup.locator('#prepare').click();
    await popup.locator('#access-consent').waitFor({ state: 'hidden' });
    const probe = new BrowserClient({ ephemeral: true });
    await probe.connect();
    const environment = probe.environment;
    probe.close();
    grant = issueGrant(
      rig.bridgeState,
      environment,
      {
        tenant: 't',
        user: 'u',
        agent: 'a',
        objective: 'projection',
        origin,
        urls: [origin + '/'],
        readRoles: ['heading', 'text'],
        expiresAt: Date.now() + 60000,
      },
      probe.grantBinding,
    );
    client = new BrowserClient({ environment, ephemeral: true, grant });
    // Exercise the real SDK navigation budget, but assert the projection on
    // the raw broker reply, before SDK validation or filtering could hide it.
    session = executionSession({
      policy: grant.policy,
      boundary: 'fixture',
      backend: {
        async open(url, ctx) {
          opens++;
          assert((await client.call('open', { url }, { signal: ctx.signal })).opened);
        },
        async read(ctx) {
          assert.deepEqual(ctx.readRoles, ['heading']);
          attempts.push([...ctx.readRoles]);
          const reply = await client.call(
            'semantic',
            { roles: ctx.readRoles },
            { signal: ctx.signal },
          );
          assert.deepEqual(
            reply.items.map((item) => item.name),
            ['Permitted heading'],
          );
          assert(!JSON.stringify(reply).includes('PRIVATE_UNREQUESTED_BODY'));
          return reply;
        },
        async close() {
          assert((await client.call('close')).closed);
        },
      },
    });
    await session.open();
    if (lateInvalidation) await invalidateNextSemanticRead(rig);
    const projected = await session.inspect({ roles: ['heading'] });
    assert.equal(opens, 1);
    assert(attempts.length > 0 && attempts.length <= 3);
    assert.equal(session.stats().operations, 1 + attempts.length);
    if (lateInvalidation) {
      assert.equal(await rig.worker.evaluate(() => globalThis.invalidatedRead), true);
      assert(attempts.length > 1);
    }
    assert.deepEqual(
      projected.items.map((i) => i.name),
      ['Permitted heading'],
    );
    assert(!JSON.stringify(projected).includes('PRIVATE_UNREQUESTED_BODY'));
    for (const roles of [['textbox'], []]) {
      await assert.rejects(
        client.call('semantic', { roles }),
        (error) =>
          error.details?.code === 'CAPABILITY_DENIED' && error.details?.mayHaveExecuted === false,
      );
    }
  } finally {
    try {
      await session?.close();
    } finally {
      client?.close();
      grant?.revoke();
      await rig?.close();
    }
  }
}
try {
  await verifyPersonalProjection();
  const isolated = await launchFixture({ origin, useBundledChrome: true });
  const ctx = { check() {}, signal: new AbortController().signal, readRoles: ['heading'] };
  try {
    await isolated.open(origin + '/', ctx);
    const isolatedRead = await isolated.read(ctx);
    assert.deepEqual(
      isolatedRead.items.map((i) => i.name),
      ['Permitted heading'],
    );
    await assert.rejects(isolated.read({ ...ctx, readRoles: [] }), /Semantic read scope required/);
  } finally {
    await isolated.close();
  }
  console.log(
    JSON.stringify({
      result: 'passed',
      opens,
      attempts,
      lateInvalidation,
      projection: ['heading'],
      unrequestedBodyReturned: false,
      physicalInput: 'not measured',
    }),
  );
} finally {
  await new Promise((resolve) => server.close(resolve));
}
