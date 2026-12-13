// Compare the direct MCP handoff with a live receipt wait in disposable Chrome.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve } from 'node:path';
import { createRig } from './benchmark/rig.mjs';

const baseline = process.argv.includes('--baseline');
const capture = process.argv.includes('--capture');
const automatic = process.argv.includes('--automatic');
const missingProof = process.argv.includes('--missing-proof');
const automaticExpected = automatic && !missingProof;
const noLiveWait = process.argv.includes('--no-live-wait');
assert(!noLiveWait || automaticExpected);
const compareHandback = automatic || process.argv.includes('--manual-handback');
assert(!(baseline && automatic));
let submissions = 0;
let prefilledSubmissions = 0;
let taskEffects = 0;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://fixture').pathname;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (path === '/seed') res.setHeader('Set-Cookie', 'fixture=active; HttpOnly; Path=/');
  if (path === '/submit-prefilled' && req.method === 'POST') {
    prefilledSubmissions++;
    return res.end('<h1>Prefilled sign-in complete</h1>');
  }
  if (path === '/prefilled') {
    return res.end(`<h1>Authorized prefilled sign-in fixture</h1>
      <form method="post" action="/submit-prefilled">
        <input type="email" value="fixture@example.test" autocomplete="off">
        <input type="password" value="fixture-placeholder" autocomplete="off">
        <button style="position:absolute;left:50px;top:120px;width:160px;height:44px">Sign in</button>
      </form>`);
  }
  if (path === '/challenge' && req.method === 'POST') {
    submissions++;
    res.writeHead(303, { Location: '/complete' });
    return res.end();
  }
  if (path === '/complete') {
    if (submissions === 1 && !missingProof) res.setHeader('AgentLane-Authentication', 'complete');
    return res.end(`<h1>Challenge complete</h1>
      <form method="post" action="/task"><button style="position:absolute;left:50px;top:120px;width:160px;height:44px">Finish task</button></form>`);
  }
  if (path === '/task' && req.method === 'POST') {
    taskEffects++;
    return res.end('<h1>Task complete</h1>');
  }
  const html =
    path === '/auth'
      ? '<h1>Test security challenge</h1><form action="/challenge" method="post"><button>Complete challenge</button></form>'
      : path === '/agent'
        ? '<h1>' +
          (req.headers.cookie?.includes('fixture=active') ? 'Signed in' : 'Sign in') +
          '</h1>'
        : '<h1>Independent activity</h1>';
  res.end(html);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig, independent;
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    timeout: 15000,
    skipOpen: true,
    headed: compareHandback,
    sourceRoot: process.env.AGENTLANE_BENCH_SOURCE,
  });
  const popup = rig.human2;
  const popupUrl = new URL('setup.html', rig.worker.url()).href;
  await popup.goto(popupUrl);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await popup.getByText('Connected', { exact: true }).waitFor();
  if (capture) {
    await popup.setViewportSize({ width: 384, height: 640 });
    await popup.reload();
    await popup.getByText('Connected', { exact: true }).waitFor();
    await popup.locator('body').screenshot({ path: 'artifacts/autonomy-ready.png' });
  }
  await rig.call('open', { url: origin + '/agent' });
  const page = await rig.ready();
  const shot = await rig.call('screenshot');
  assert.ok(shot.frame);
  assert.equal(await page.locator('h1').innerText(), 'Signed in');
  // The fixture's task authorizes this single submit and independently supplies the account.
  // These are site-prefilled test controls, not Chrome Password Manager state.
  await rig.call('navigate', { url: origin + '/prefilled' });
  await page.waitForURL(origin + '/prefilled');
  const guardPoint = { x: 100, y: 140 };
  const signIn = await rig.call('screenshot', { guardPoint });
  await rig.call('click', { frame: signIn.frame, ...guardPoint });
  await page.getByText('Prefilled sign-in complete').waitFor();
  assert.equal(prefilledSubmissions, 1);
  assert.equal(await rig.worker.evaluate(() => chrome.action.getBadgeText({})), '');
  await rig.call('navigate', { url: origin + '/auth' });
  await page.waitForURL(origin + '/auth');
  const receipt = await rig.call('open', {
    action: 'handoff',
    reason: 'security_challenge',
    ...(automatic ? { returnOnSignIn: origin + '/complete' } : {}),
  });
  const wait = (waitSeconds) =>
    rig.call('open', {
      action: 'wait',
      surfaceId: receipt.id,
      interventionId: receipt.intervention.id,
      waitSeconds,
    });
  const badge = () => rig.worker.evaluate(() => chrome.action.getBadgeText({}));
  await popup.getByText(/Complete the passkey, MFA or security challenge/).waitFor();
  assert.equal(await badge(), '1');
  if (capture) await popup.locator('body').screenshot({ path: 'artifacts/autonomy-action.png' });
  if (!baseline) {
    assert.equal(
      (
        await rig.call('open', {
          action: 'wait',
          surfaceId: receipt.id,
          interventionId: randomUUID(),
        })
      ).state,
      'ended',
    );
    const waiting = wait(1);
    const status = await rig.call('open', { action: 'status' });
    assert.equal(status.surface.control, 'HUMAN_CONTROL');
    assert.equal((await waiting).state, 'waiting');
    assert.equal(submissions, 0);
    assert.equal(await badge(), '1');
  }
  // A second agent uses the same authenticated Chrome while the first is held.
  independent = new Client({ name: 'independent-friction-fixture', version: '1.0.0' });
  await independent.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve(process.env.AGENTLANE_BENCH_SOURCE ?? '.', 'src/mcp.js')],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState },
      stderr: 'pipe',
    }),
  );
  const pending = baseline || missingProof || noLiveWait ? undefined : wait(8);
  for (const [name, args] of [
    ['open', { url: origin + '/agent' }],
    ['screenshot', {}],
    ['close', {}],
  ]) {
    const res = await independent.callTool({ name: 'lane_' + name, arguments: args });
    assert.ok(!res.isError, res.content[0]?.text);
  }
  const start = performance.now();
  const show = popup.getByRole('button', {
    name: automatic ? 'Open for sign-in' : 'Open this tab',
    exact: true,
  });
  if (compareHandback) {
    await show.click();
    await popup.getByText('Paused', { exact: true }).waitFor();
  } else {
    assert.equal(await show.isVisible(), true);
  }
  await page.getByRole('button', { name: 'Complete challenge' }).click();
  await page.getByText('Challenge complete').waitFor();
  if (compareHandback) {
    assert.equal((await rig.call('open', { action: 'status' })).surface.control, 'HUMAN_CONTROL');
    await rig.worker.evaluate(
      (id) => chrome.windows.update(id, { focused: true }),
      rig.metadata.humanWindow,
    );
    await popup.getByText('In use', { exact: true }).waitFor();
  }
  if (noLiveWait) await popup.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  if (missingProof) assert.equal((await wait(1)).state, 'waiting');
  if (!automaticExpected) await popup.getByRole('button', { name: 'Hand back to agent' }).click();
  const attentionMs = performance.now() - start;
  const returned = baseline
    ? (await rig.call('open', { action: 'status' })).surface.intervention.state === 'RETURNED'
    : (await (pending ?? wait(2))).state === 'returned';
  assert.equal(returned, true);
  const fresh = await rig.call('screenshot');
  assert.equal(await page.locator('h1').innerText(), 'Challenge complete');
  await rig.call('click', { frame: fresh.frame, x: 100, y: 140 });
  await page.getByText('Task complete').waitFor();
  assert.equal(taskEffects, 1);
  assert.equal(submissions, 1);
  for (let i = 0; i < 20 && (await badge()); i++) await delay(50);
  assert.equal(await badge(), '');
  await rig.call('close');
  if (!baseline) assert.equal((await wait(1)).state, 'ended');
  console.log(
    JSON.stringify({
      mode: missingProof
        ? 'missing-proof'
        : automatic
          ? 'automatic-return'
          : compareHandback
            ? 'manual-return'
            : baseline
              ? 'status'
              : 'wait',
      browser: rig.metadata.browserVersion.product,
      sharedSessionInterventions: 0,
      authorizedSitePrefillInterventions: 0,
      prefilledSubmissions,
      challengeInterventions: 1,
      surrogateClicks: automaticExpected ? 2 : compareHandback ? 3 : 2,
      handbackClicks: automaticExpected ? 0 : 1,
      automaticReturn: automaticExpected,
      surrogateAttentionMs: Math.round(attentionMs),
      challengeSubmissions: submissions,
      taskEffects,
      completed: true,
      liveWaitReturnedReceipt: !baseline && !noLiveWait,
      browserReturnedWithoutLiveWait: noLiveWait,
      pendingUnchangedWhileUnavailable: baseline ? null : true,
      independentAgentCompletedDuringHold: true,
      externalCommunicationAdapters: 0,
    }),
  );
} finally {
  await independent?.close();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
