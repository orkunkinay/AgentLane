// Two disposable setup views. Only the synthetic fixture ever sees a request.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const attempted = [];
const server = createServer((request, response) => {
  if (request.url === '/agent') attempted.push(1);
  response.setHeader('Content-Type', 'text/html');
  response.end('<title>Fixture</title><input value="Human draft">');
});
let rig;
async function bounded(operation) {
  let timeout;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('Settings fixture stalled')), 12000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 12000 });
  const { worker, human2: a } = rig;
  const b = await rig.context.newPage();
  const url = new URL('setup.html', worker.url()).href;
  const status = (page) => page.evaluate(() => chrome.runtime.sendMessage({ op: 'status' }));
  const save = async (page) => {
    await page.locator('#prepare').click();
    await page.locator('#button-label').getByText('Websites saved', { exact: true }).waitFor();
  };
  const sdk = (page) => page.locator('#semantic-consent');
  // Hold the initial response until a synthetic failure. Neither a draft
  // nor an approval should be possible before the actual policy arrives.
  await a.addInitScript(() => {
    if (location.protocol !== 'chrome-extension:' || !chrome.runtime) return;
    const send = chrome.runtime.sendMessage;
    globalThis.setupOperations = [];
    const wait = new Promise((resolve) => {
      globalThis.failFirstRead = resolve;
    });
    chrome.runtime.sendMessage = async function (message, ...args) {
      globalThis.setupOperations.push(message.op);
      if (message.op === 'status' && !globalThis.retryReady) {
        await wait;
        return { error: 'Synthetic startup failure' };
      }
      return send.call(this, message, ...args);
    };
  });
  await a.goto(url);
  await a.waitForFunction(() => globalThis.setupOperations?.includes('status'));
  const locked = async () => {
    for (const selector of [
      '#origins',
      '#consent',
      '#semantic-consent',
      '[value="selected"]',
      '[value="any"]',
    ])
      assert(await a.locator(selector).isDisabled());
    assert(!(await a.locator('#consent').isChecked()));
    assert(!(await sdk(a).isChecked()));
  };
  await locked();
  assert(await a.locator('#stop-access').isVisible());
  assert(await a.locator('#prepare').isDisabled());
  await a.evaluate(() => globalThis.failFirstRead());
  const retry = a.getByRole('button', { name: 'Retry loading settings', exact: true });
  await retry.waitFor();
  await locked();
  assert(await a.locator('#stop-access').isVisible());
  assert.equal(await a.locator('#form-error').textContent(), 'Synthetic startup failure');
  await a.evaluate(() => {
    globalThis.retryReady = true;
  });
  await retry.click();
  await a.waitForFunction(() => !document.querySelector('#origins').disabled);
  assert(await a.locator('#stop-access').isHidden());
  assert(await a.locator('#form-error').isHidden());
  assert(!(await sdk(a).isChecked()));
  assert(!(await a.locator('#consent').isChecked()));
  assert.deepEqual(await a.evaluate(() => [...new Set(globalThis.setupOperations)]), ['status']);
  await a.locator('#origins').fill(origin);
  await a.locator('#consent').check();
  await a.locator('#sdk-access > summary').click();
  await sdk(a).check();
  await save(a);
  await b.addInitScript(() => {
    if (!globalThis.chrome?.runtime) return;
    const send = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = async function (message, ...args) {
      const reply = await send.call(this, message, ...args);
      if (message.op === 'status') globalThis.lastReply = reply;
      return reply;
    };
  });
  await b.goto(url);
  await b.locator('#connection-label').getByText('Connected', { exact: true }).waitFor();
  await b.locator('#browser-settings > summary').click();
  const previous = await status(a);
  assert.equal(previous.semanticConsent, true);
  assert(await sdk(b).isChecked());
  await b.locator('#origins').fill(origin + '\nhttps://fixture.invalid');
  await sdk(a).uncheck();
  await save(a);
  await b.waitForFunction(() => globalThis.lastReply?.semanticConsent === false);
  // The other view got the revocation. Saving its draft must never restore
  // SDK access, even if the popup now has the newest unrelated setup revision.
  if (await b.locator('#prepare').isEnabled()) await save(b);
  assert.equal((await status(a)).semanticConsent, false, 'stale draft restored SDK access');
  assert.deepEqual((await status(a)).websites, [origin]);
  assert(await b.locator('#settings-conflict').isVisible());
  assert.equal(await b.locator('#origins').inputValue(), origin + '\nhttps://fixture.invalid');
  await b.locator('#load-settings').click();
  assert.equal(await b.locator('#origins').inputValue(), origin);
  assert.equal(await sdk(b).isChecked(), false);
  const submitOld = (old) =>
    b.evaluate(async (old) => {
      const current = await chrome.runtime.sendMessage({ op: 'status' });
      return chrome.runtime.sendMessage({
        op: 'prepare',
        origins: current.websites,
        mode: 'any',
        semanticConsent: true,
        setupVersion: current.setupVersion,
        settingsVersion: old,
      });
    }, old);
  assert.match((await submitOld(previous.settingsVersion)).error, /Settings changed/);
  assert.match((await submitOld(undefined)).error, /Settings changed/);
  await sdk(a).check();
  await save(a);
  await b.waitForFunction(() => document.querySelector('#semantic-consent').checked);
  assert.match((await submitOld(previous.settingsVersion)).error, /Settings changed/);
  assert.equal((await status(b)).mode, 'selected');
  assert.equal(await b.locator('#settings-conflict').isVisible(), false);

  // A failed write cannot install a wider in-memory policy.
  await worker.evaluate(() => {
    const original = chrome.storage.local.set;
    chrome.storage.local.set = function (data, ...rest) {
      if (!data.startingPolicy) return original.call(this, data, ...rest);
      chrome.storage.local.set = original;
      return Promise.reject(Error('Synthetic settings storage failure'));
    };
  });
  const any = a.getByRole('radio', { name: 'Any website', exact: true });
  await any.check();
  await a.locator('#prepare').click();
  await a.getByText(/Synthetic settings storage failure/).waitFor();
  assert.equal(await worker.evaluate(() => globalThis.benchLane.mode), 'selected');
  assert.equal((await status(a)).mode, 'selected');
  assert.equal((await status(a)).semanticConsent, true);

  // Hold a real storage write while an old-generation open arrives.
  await worker.evaluate(() => {
    const original = chrome.storage.local.set;
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    globalThis.entered = entered.promise;
    globalThis.release = gate.resolve;
    chrome.storage.local.set = async function (data, ...rest) {
      if (data.startingPolicy) {
        chrome.storage.local.set = original;
        entered.resolve();
        await gate.promise;
      }
      return original.call(this, data, ...rest);
    };
  });
  await a.locator('#prepare').click();
  await bounded(worker.evaluate(() => globalThis.entered));
  await worker.evaluate((url) => {
    globalThis.oldOpen = globalThis.benchLane
      .run({ op: 'open', session: 'stale-open-fixture', args: { url } })
      .then(
        () => false,
        (error) => error.details?.mayHaveExecuted === false,
      );
  }, origin + '/agent');
  await worker.evaluate(() => globalThis.release());
  assert.equal(await bounded(worker.evaluate(() => globalThis.oldOpen)), true);
  await a.locator('#button-label').getByText('Websites saved', { exact: true }).waitFor();
  assert.equal((await status(a)).mode, 'any');
  assert.equal((await status(a)).activeSessions, 0);
  assert.equal(attempted.length, 0);
  assert.equal(await rig.human.locator('input').inputValue(), 'Human draft');
  console.log(
    JSON.stringify({
      result: 'passed',
      initialControlsLocked: true,
      loadingRetryReadOnly: true,
      revocationPersisted: true,
      staleSettingsRefused: 3,
      failedWritePreservedPolicy: true,
      staleOpenRequests: 0,
      humanDraftPreserved: true,
    }),
  );
} finally {
  await rig?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
