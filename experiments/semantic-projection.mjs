// Synthetic disposable Chrome/native transport projection fixture.
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { launchFixture } from '../src/platform/isolated.js';
import { issueGrant } from '../src/platform/grants.js';
import { createRig } from './benchmark/rig.mjs';
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<h1>Permitted heading</h1><p>PRIVATE_UNREQUESTED_BODY</p>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
// Use independent browser lifetimes. Both transports see the same fixture,
// but the projection contract does not need two Chrome instances at once.
async function verifyPersonalProjection() {
  let rig, client, grant;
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
    await client.call('open', { url: origin + '/' });
    const projected = await client.call('semantic', { roles: ['heading'] });
    assert.deepEqual(
      projected.items.map((i) => i.name),
      ['Permitted heading'],
    );
    assert(!JSON.stringify(projected).includes('PRIVATE_UNREQUESTED_BODY'));
    await assert.rejects(client.call('semantic', { roles: ['textbox'] }));
    await assert.rejects(client.call('semantic', { roles: [] }));
    assert((await client.call('close')).closed);
  } finally {
    client?.close();
    grant?.revoke();
    await rig?.close();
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
    await assert.rejects(isolated.read({ ...ctx, readRoles: [] }));
  } finally {
    await isolated.close();
  }
  console.log(
    JSON.stringify({
      result: 'passed',
      projection: ['heading'],
      unrequestedBodyReturned: false,
      physicalInput: 'not measured',
    }),
  );
} finally {
  await new Promise((resolve) => server.close(resolve));
}
