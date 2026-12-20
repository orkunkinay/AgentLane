import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const required = process.argv.includes('--require-preserved-access');
const restart = process.argv.includes('--restart');
const hold = process.argv.includes('--hold-offer-document');
const loading = Promise.withResolvers();
const finishLoad = Promise.withResolvers();
let freshOpenRequests = 0;
const server = createServer((request, reply) => {
  if (request.url === '/reopened') freshOpenRequests++;
  reply.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (hold && request.url === '/operator-prepared') {
    // Commit the main document but keep Chrome's tab status at loading.
    reply.write('<!doctype html><title>Preparing shared draft</title><p>Preparing</p>');
    loading.resolve();
    finishLoad.promise.then(() => reply.end('<input aria-label="Draft">'));
    return;
  }
  reply.end('<title>Shared draft fixture</title><input aria-label="Draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const clients = [];
let rig;

async function persistentOwner(name) {
  const key = join(rig.bridgeState, name + '.json');
  if (!clients.some((client) => client.key === key)) await createSessionKey(key);
  const client = new Client({ name: 'adoption-access-fixture', version: '1' });
  clients.push({ client, key });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(process.env.AGENTLANE_TEST_SOURCE ?? '.', 'src/mcp.js')],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    }),
  );
  return {
    client,
    call: (name, arguments_ = {}) =>
      client.callTool({ name: 'lane_' + name, arguments: arguments_ }),
  };
}

async function clickVerdict(owner) {
  const shot = await owner.call('screenshot');
  assert(!shot.isError, JSON.stringify(shot.structuredContent));
  const { frame } = JSON.parse(shot.content[1].text);
  const reply = await owner.call('click', { frame, x: 20, y: 15 });
  if (!reply.isError) return 'accepted';
  assert(reply.structuredContent?.code, 'Unclassified input refusal');
  return reply.structuredContent.code;
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 16000,
  });
  const setup = rig.human2;
  const button = (name) => setup.getByRole('button', { name, exact: true });
  const setupUrl = new URL('setup.html', rig.worker.url()).href;
  await rig.human.locator('input').fill('synthetic human draft');
  await setup.goto(setupUrl);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await button('Websites saved').waitFor();

  const source = await persistentOwner('source');
  const original = await source.call('open', { url: origin + '/agent' });
  assert(!original.isError, JSON.stringify(original.structuredContent));
  const originalSurface = original.structuredContent.id;
  const page = await rig.ready();
  await page.locator('input').fill('draft preserved across adoption');
  await button('Observe only').click();
  await button('Allow interaction').waitFor();
  const beforeOffer = await clickVerdict(source);
  assert.equal(beforeOffer, 'CAPABILITY_DENIED');
  await button('Take control').click();
  await button('Hand back to agent').waitFor();
  await source.client.close();
  await button('Offer to another agent at ' + origin).click();
  await setup.getByText(/Offered to agent/).waitFor();

  let receiver = await persistentOwner('receiver');
  const status = await receiver.call('open', { action: 'status' });
  const [offer] = status.structuredContent.offers;
  assert.equal(offer.surfaceId, originalSurface);
  const adopted = await receiver.call('open', {
    action: 'adopt',
    url: origin + '/agent',
    offerId: offer.id,
  });
  assert(!adopted.isError, JSON.stringify(adopted.structuredContent));
  assert.equal(adopted.structuredContent.id, originalSurface);
  assert.equal(await page.locator('input').inputValue(), 'draft preserved across adoption');
  const afterAdoption = {
    access: adopted.structuredContent.access,
    input: await clickVerdict(receiver),
  };
  if (required) assert.deepEqual(afterAdoption, { access: 'observe', input: 'CAPABILITY_DENIED' });

  let afterRestart = null;
  if (restart) {
    const internals = await rig.context.newPage();
    await internals.goto('chrome://serviceworker-internals');
    await rig.worker.evaluate(() => (globalThis.adoptionAccessWorker = true));
    await internals
      .locator('.serviceworker-registration')
      .filter({ hasText: new URL(setupUrl).host })
      .getByRole('button', { name: 'Stop', exact: true })
      .click();
    await receiver.client.close();
    await setup.reload();
    const worker = rig.context.serviceWorkers().find((worker) => worker.url() === rig.worker.url());
    assert(worker && !(await worker.evaluate(() => Boolean(globalThis.adoptionAccessWorker))));
    await button('Hand back to agent').waitFor();
    await worker.evaluate(() => globalThis.benchConnect());
    receiver = await persistentOwner('receiver');
    await button('Hand back to agent').click();
    await button('Take control').waitFor();
    const resumed = await receiver.call('open', { action: 'resume' });
    assert(!resumed.isError, JSON.stringify(resumed.structuredContent));
    assert.equal(resumed.structuredContent.id, originalSurface);
    assert.equal(await page.locator('input').inputValue(), 'draft preserved across adoption');
    afterRestart = {
      access: resumed.structuredContent.access,
      input: await clickVerdict(receiver),
    };
    if (required) assert.deepEqual(afterRestart, { access: 'observe', input: 'CAPABILITY_DENIED' });
  }

  const closed = await receiver.call('close');
  assert(!closed.isError, JSON.stringify(closed.structuredContent));
  const reopened = await receiver.call('open', { url: origin + '/reopened' });
  const freshOpen = reopened.structuredContent?.code ?? 'opened';
  let afterReopen = null;
  let operatorPreparedSurfaceAdopted = false;
  if (freshOpen === 'CAPABILITY_DENIED') {
    assert.equal(freshOpenRequests, 0);
    assert.equal(
      (await receiver.call('open', { action: 'status' })).structuredContent.surface,
      null,
    );
    await setup.getByText('Prepare a tab to share', { exact: true }).click();
    await setup.locator('#share-url').fill(origin + '/operator-prepared');
    await button('Prepare tab').click();
    if (hold) {
      await Promise.race([
        loading.promise,
        new Promise((_, reject) =>
          setTimeout(() => reject(Error('No staged request')), 6000).unref(),
        ),
      ]);
      await button('Offer tab to agent').waitFor();
      assert.equal(
        await button('Offer tab to agent').isDisabled(),
        true,
        'Premature offer while document loading',
      );
      assert.equal(
        (await receiver.call('open', { action: 'status' })).structuredContent.offers.length,
        0,
      );
      finishLoad.resolve();
    }
    await button('Offer tab to agent').click();
    await setup.getByText(/Offered to agent/).waitFor();
    const [replacement] = (await receiver.call('open', { action: 'status' })).structuredContent
      .offers;
    assert.notEqual(replacement.surfaceId, originalSurface);
    const replacementTab = await receiver.call('open', {
      action: 'adopt',
      offerId: replacement.id,
      url: origin + '/operator-prepared',
    });
    assert(!replacementTab.isError, JSON.stringify(replacementTab.structuredContent));
    assert.equal(replacementTab.structuredContent.id, replacement.surfaceId);
    operatorPreparedSurfaceAdopted = true;
    afterReopen = {
      access: replacementTab.structuredContent.access,
      input: await clickVerdict(receiver),
    };
  } else {
    assert(!reopened.isError, JSON.stringify(reopened.structuredContent));
    afterReopen = {
      access: reopened.structuredContent.access,
      input: await clickVerdict(receiver),
    };
  }
  let afterExplicitGrant = null;
  if (required) {
    assert.equal(freshOpen, 'CAPABILITY_DENIED');
    assert.deepEqual(afterReopen, { access: 'observe', input: 'CAPABILITY_DENIED' });
    await button('Allow interaction').click();
    await button('Observe only').waitFor();
    afterExplicitGrant = await clickVerdict(receiver);
    assert.equal(afterExplicitGrant, 'accepted');
  }

  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      beforeOffer,
      afterAdoption,
      afterRestart,
      freshOpen,
      freshOpenRequests,
      operatorPreparedSurfaceAdopted,
      heldLoadChecked: hold && operatorPreparedSurfaceAdopted,
      afterReopen,
      afterExplicitGrant,
      exactAdoptedSurface: true,
      adoptedDraftPreserved: true,
      humanFieldPreserved: true,
    }),
  );
} finally {
  finishLoad.resolve();
  await Promise.allSettled(clients.map(({ client }) => client.close()));
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
