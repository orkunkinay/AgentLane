// Real Chrome setup, using only private native registrations and fixed
// startup replies. No real browser registration, account or site is used.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { fixtureBrowserEnvironment, registerFixtureNativeHost } from './native-host-fixture.mjs';

const profile = await mkdtemp(join(tmpdir(), 'al-bridge-'));
const extension = resolve(process.env.AGENTLANE_TEST_EXTENSION || 'extension');
const script = join(profile, 'reply.mjs');
const stateDir = join(profile, 'bridge');
const launcher = join(profile, 'launcher');
const modePath = join(profile, 'mode');
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    env: await fixtureBrowserEnvironment(profile),
    chromiumSandbox: true,
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  context.setDefaultTimeout(15000);
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const id = new URL(worker.url()).host;
  const setup = new URL('setup.html', worker.url()).href;
  const one = context.pages()[0],
    two = await context.newPage();
  await one.goto(setup);
  await two.goto(setup);
  const status = () => one.evaluate(() => chrome.runtime.sendMessage({ op: 'status' }));
  const windowCount = () => one.evaluate(async () => (await chrome.windows.getAll()).length);
  const original = await windowCount();
  await writeFile(
    launcher,
    `#!/bin/sh\nAGENTLANE_STATE_DIR=${quote(stateDir)} exec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
    { mode: 0o700 },
  );
  await writeFile(
    script,
    `
    import {readFileSync} from 'node:fs';
    import {nativeFrame} from ${JSON.stringify(pathToFileURL(resolve('src/framing.js')).href)};
    const mode=readFileSync(${JSON.stringify(modePath)},'utf8');
    if (mode==='actual') await import(${JSON.stringify(pathToFileURL(resolve('src/native-host.js')).href)});
    else if (mode!=='ended') {
      process.stdin.resume();
      if (mode==='unconfirmed') process.stdout.write(nativeFrame({event:'ready',disclosureProtocol:2}));
      else if(mode!=='silent') process.stdout.write(nativeFrame({event:'startupFailed',code:mode}));
    }
  `,
    { mode: 0o600 },
  );
  await registerFixtureNativeHost({ profile, extensionId: id, stateDir, launcher, script });
  await one.locator('#consent').check();
  const mismatches = [];
  const visible = async (page) =>
    page.locator('#form-error').evaluate((el) => (el.hidden ? '' : el.textContent));
  for (const [mode, expected] of [
    ['JOURNAL_STARTUP_FAILED', /browser journal/],
    ['BROKER_ALREADY_RUNNING', /another AgentLane host/i],
    ['ended', /could not connect/],
    ['silent', /did not respond within five seconds/],
    ['unconfirmed', /did not confirm setup within five seconds/],
  ]) {
    await writeFile(modePath, mode, { mode: 0o600 });
    const start = performance.now();
    await one.locator('#prepare').click();
    if (mode === 'silent' || mode === 'unconfirmed') {
      await two.locator('#connection-label').getByText('Connecting…', { exact: true }).waitFor();
      assert.equal(await two.locator('#ready-note').isVisible(), false);
      assert.equal(await visible(two), '');
    }
    await one.locator('#form-error').waitFor();
    const state = await status();
    const elapsedMs = Math.round(performance.now() - start);
    assert.equal(state.bridge, 'disconnected');
    assert.equal(state.activeSessions, 0);
    assert.equal(await windowCount(), original + 1);
    assert.equal(await one.locator('#ready-note').isVisible(), false);
    const fresh = await context.newPage();
    await fresh.goto(setup);
    await fresh.getByRole('button', { name: 'Connect browser', exact: true }).waitFor();
    const reason = await visible(one);
    await two
      .waitForFunction(
        (message) => {
          const el = document.querySelector('#form-error');
          return el && !el.hidden && el.textContent === message;
        },
        reason,
        { timeout: 2000 },
      )
      .catch((error) => {
        if (error.name !== 'TimeoutError') throw error;
      });
    const result = {
      mode,
      elapsedMs,
      classified: expected.test(reason),
      saved: state.bridgeStartupError === reason,
      peer: (await visible(two)) === reason,
      reopened: (await visible(fresh)) === reason,
    };
    console.log(JSON.stringify(result));
    for (const [k, v] of Object.entries(result)) if (v === false) mismatches.push(mode + ' ' + k);
    await fresh.close();
  }
  // Retrying elsewhere must leave an unrelated correction in the form visible.
  const draft = await context.newPage();
  await draft.goto(setup);
  await draft.getByRole('button', { name: 'Connect browser', exact: true }).waitFor();
  await draft.locator('#origins').fill('file:///invalid');
  await draft.locator('#prepare').click();
  assert.match(await visible(draft), /Use http/);
  await writeFile(modePath, 'actual', { mode: 0o600 });
  await one.locator('#prepare').click();
  for (const page of [one, two, draft])
    await page.locator('#connection-label').getByText('Connected', { exact: true }).waitFor();
  assert.equal((await status()).bridgeStartupError, undefined);
  assert.equal(await windowCount(), original + 1);
  for (const page of [one, two]) assert.equal(await visible(page), '');
  assert.match(await visible(draft), /Use http/);
  assert.equal(await draft.locator('#origins').inputValue(), 'file:///invalid');
  console.log(JSON.stringify({ connected: true, duplicateWindows: 0, validationPreserved: true }));
  assert.deepEqual(mismatches, []);
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
