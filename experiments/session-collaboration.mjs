// Disposable Chrome, real MCP and native host. The server only uses synthetic account state.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
import { createSessionKey } from '../src/session-key.js';
import {
  readPixelLines,
  recordRefreshTarget,
  savedRevision,
} from './benchmark/pixel-record-review.mjs';

let logins = 0;
let reviews = 0;
let forbiddenRequests = 0;
const pixelCase = process.argv.find((arg) => arg.startsWith('--pixel-case='))?.split('=')[1];
const pixelLayouts = {
  compact: { left: 50, top: 214, label: 'Refresh saved version' },
  moved: { left: 615, top: 225, label: 'Reload published record' },
  'fixed-coordinate': { left: 615, top: 225, label: 'Reload published record' },
  ambiguous: { left: 375, top: 220, label: 'Refresh saved version' },
  missing: { left: 375, top: 220, label: 'Refresh page' },
  unavailable: { left: 375, top: 220, label: 'Update server details' },
};
if (pixelCase !== undefined && !Object.hasOwn(pixelLayouts, pixelCase))
  throw Error('Unknown pixel review layout.');
const pixelLayout = pixelLayouts[pixelCase];
const interruptStream = Boolean(pixelCase) || process.argv.includes('--interrupted-stream');
const liveDirtyHandback = interruptStream || process.argv.includes('--live-dirty-handback');
const dirtyHandback = liveDirtyHandback || process.argv.includes('--dirty-handback');
const concurrentHandback = dirtyHandback || process.argv.includes('--concurrent-handback');
const sharedRecords = new Map(
  ['blind', 'checked'].map((mode) => [
    mode,
    {
      revision: 0,
      value: 'initial',
      requests: [],
      reads: [],
      streams: new Map(),
      offline: new Set(),
      unavailableReads: 0,
      committedAt: 0,
    },
  ]),
);
function refreshControls() {
  if (!pixelLayout)
    return `<button style="position:absolute;left:50px;top:210px;width:180px;height:44px"
      onclick="checkCurrent()">Check current revision</button>`;
  const button = (left, top, label, action) =>
    `<button style="position:absolute;left:${left}px;top:${top}px;width:248px;height:46px;
      border:0;background:#e6ecf5;color:#111827;font:600 20px Arial,sans-serif"
      onclick="${action}">${label}</button>`;
  const primary = button(
    pixelLayout.left,
    pixelLayout.top,
    pixelLayout.label,
    pixelCase === 'missing' ? 'location.reload()' : 'checkCurrent()',
  );
  if (pixelCase === 'ambiguous')
    return primary + button(650, 225, pixelLayout.label, 'location.reload()');
  if (pixelCase === 'moved' || pixelCase === 'fixed-coordinate')
    return primary + button(50, 210, 'Refresh page', 'location.reload()');
  return primary;
}
const forbidden = createServer((_, res) => {
  forbiddenRequests++;
  res.end('Unexpected provider');
});
await new Promise((r) => forbidden.listen(0, '127.0.0.1', r));
const forbiddenOrigin = 'http://127.0.0.1:' + forbidden.address().port;
const fixture = createServer(async (req, res) => {
  const auth = req.headers.cookie?.includes('synthetic_profile=active');
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/seed') {
    res.setHeader('Set-Cookie', 'synthetic_profile=active; Path=/; HttpOnly; SameSite=Strict');
    return res.end('<h1>Shared cookie seeded</h1>');
  }
  if (req.url === '/agent')
    return res.end('<h1>' + (auth ? 'Cookie recognized' : 'Sign in') + '</h1>');
  const recordPath =
    /^\/record\/(blind|checked)\/(left|right|third)(?:\?(current|stream)=1)?$/.exec(req.url);
  if (recordPath) {
    const [, mode, actor, readMode] = recordPath;
    const record = sharedRecords.get(mode);
    if (!auth) {
      res.statusCode = 401;
      return res.end('Synthetic session missing');
    }
    const readRecord = () => JSON.stringify({ revision: record.revision, value: record.value });
    if (readMode === 'stream' && req.method === 'GET') {
      if (record.offline.has(actor)) {
        res.statusCode = 204;
        return res.end();
      }
      res.setHeader('Content-Type', 'text/event-stream');
      res.write('data: ' + readRecord() + '\n\n');
      record.streams.set(res, actor);
      res.on('close', () => record.streams.delete(res));
      return;
    }
    if (readMode === 'current' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      if (pixelCase === 'unavailable') {
        res.statusCode = 503;
        record.unavailableReads++;
        return res.end('{}');
      }
      record.reads.push({ actor, revision: record.revision, value: record.value });
      return res.end(readRecord());
    }
    if (req.method === 'POST') {
      let body = '';
      let expected, value;
      try {
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 256) throw Error('Oversized record proposal');
        }
        ({ expected, value } = JSON.parse(body));
        if (!Number.isSafeInteger(expected) || ![actor, 'human'].includes(value))
          throw Error('Invalid record proposal');
      } catch {
        res.statusCode = 400;
        return res.end('Invalid record proposal');
      }
      const accepted = mode === 'blind' || expected === record.revision;
      if (accepted) {
        record.revision++;
        record.value = value;
        record.committedAt = performance.now();
        for (const subscriber of record.streams.keys())
          subscriber.write('data: ' + readRecord() + '\n\n');
      }
      res.writeHead(accepted ? 200 : 409, { 'Content-Type': 'application/json' });
      record.requests.push({
        actor,
        submitted: value,
        expected,
        status: res.statusCode,
        revision: record.revision,
        stored: record.value,
      });
      return res.end(readRecord());
    }
    return res.end(`<!doctype html><h1>${record.value} at revision ${record.revision}</h1>
      <button style="position:absolute;left:50px;top:140px;width:160px;height:44px"
        onclick="save('${actor}')">Save proposal</button>
      <button style="position:absolute;left:240px;top:140px;width:160px;height:44px"
        onclick="save('human')">Save resolution</button><output></output>
      ${
        dirtyHandback
          ? `<label>Unsaved draft <input id="draft" autocomplete="off"></label>
      <p id="draft-base">Draft base: ${record.revision}</p>
      ${refreshControls()}
      <p id="current" role="status"
        style="position:absolute;left:50px;top:265px;${pixelLayout ? 'font-size:22px' : ''}"></p>`
          : ''
      }
      ${
        liveDirtyHandback
          ? `<button style="position:absolute;left:50px;top:310px;width:180px;height:44px"
        onclick="save('${actor}')">Try saving the draft</button>
        <p id="stream-state" style="position:absolute;left:50px;top:360px">Connecting to live updates</p>`
          : ''
      }
      <script>
        let expected = ${record.revision};
        function showCurrent(current) {
          document.querySelector('#current').textContent = ${JSON.stringify(pixelLayout ? 'Saved: ' : '')}
            + current.value + ' at revision ' + current.revision;
        }
        ${
          liveDirtyHandback
            ? `const stream = new EventSource(location.pathname + '?stream=1');
        stream.onmessage = (event) => showCurrent(JSON.parse(event.data));
        stream.onopen = () => document.querySelector('#stream-state').textContent = 'Live updates connected';
        stream.onerror = () => document.querySelector('#stream-state').textContent = 'Live updates unavailable';`
            : ''
        }
        async function checkCurrent() {
          const response = await fetch(location.pathname + '?current=1');
          if (!response.ok) {
            document.querySelector('#current').textContent = 'Saved version unavailable';
            return;
          }
          showCurrent(await response.json());
        }
        async function save(value) {
          const response = await fetch(location.pathname, {
            method: 'POST', body: JSON.stringify({ expected, value }),
          });
          const current = await response.json();
          document.querySelector('output').textContent = response.ok ? 'Saved ' + value : 'Revision conflict';
          if (response.ok) {
            expected = current.revision;
            document.querySelector('h1').textContent = current.value + ' at revision ' + expected;
            const draftBase = document.querySelector('#draft-base');
            if (draftBase) draftBase.textContent = 'Draft base: ' + expected;
          }
        }
      </script>`);
  }
  if (req.url === '/outside') {
    res.writeHead(302, { Location: forbiddenOrigin });
    return res.end();
  }
  if (req.url === '/review' && req.method === 'POST') {
    reviews++;
    return res.end('Saved');
  }
  if (req.url === '/challenge') {
    return res.end(
      `<h1>Manual MFA and CAPTCHA fixture</h1><button onclick="document.querySelector('output').hidden=false">Complete challenge</button><output hidden>Challenge completed</output>`,
    );
  }
  if (!['/tab-task', '/prefill'].includes(req.url)) return res.end('<h1>Private fixture</h1>');
  let failed = false;
  let signedIn = false;
  if (req.method === 'POST') {
    logins++;
    let body = '';
    for await (const chunk of req) body += chunk;
    signedIn = new URLSearchParams(body).get('password') === 'fixture-only';
    failed = !signedIn;
  }
  res.end(`<!doctype html><h1 id="state"></h1>
    <form method="POST">
      <label>Account <input name="account" autocomplete="username" value="synthetic"></label>
      <label>Password <input type="password" name="password" autocomplete="current-password" value="fixture-only"></label>
      <button>Sign in</button>
    </form>
    <button id="review" style="position:absolute;left:50px;top:140px;width:160px;height:44px"
      onclick="fetch('/review',{method:'POST'}).then(()=>this.textContent='Saved')">Review item</button>
    <script>
      if (${signedIn}) sessionStorage.setItem('signed-in', 'yes');
      if (${failed}) sessionStorage.removeItem('signed-in');
      const signedIn = !${failed} && sessionStorage.getItem('signed-in') === 'yes' &&
        (location.pathname !== '/prefill' || ${signedIn});
      document.querySelector('#state').textContent =
        signedIn ? 'Authenticated in this tab' : ${failed} ? 'Sign-in failed' : 'Sign in';
      document.querySelector('form').hidden = signedIn;
      document.querySelector('#review').hidden = !signedIn;
    </script>`);
});
await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + fixture.address().port;
const options = { backend: 'agentlane', timeout: 12000, headed: false, skipOpen: true };
let rig;
const clients = new Set();
const results = {};
const wait = async (predicate) => {
  const deadline = performance.now() + 10000;
  while (performance.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw Error('Expected browser state did not arrive');
};
const pageAt = async (path, exclude) => {
  let page;
  await wait(
    () => (page = rig.context.pages().find((p) => p !== exclude && p.url() === origin + path)),
  );
  await page.waitForLoadState('load');
  return page;
};
const heading = (page) => page.locator('h1').innerText();
try {
  if (process.env.AGENTLANE_BASELINE_ROOT) {
    rig = await createRig(origin, { ...options, sourceRoot: process.env.AGENTLANE_BASELINE_ROOT });
    const start = performance.now();
    await rig.call('open', { url: origin + '/tab-task' });
    let target = await pageAt('/tab-task');
    assert.equal(await heading(target), 'Sign in');
    await rig.call('close');
    await rig.human.goto(origin + '/tab-task');
    await rig.human.getByRole('button', { name: 'Sign in' }).click();
    await rig.human.getByRole('heading', { name: 'Authenticated in this tab' }).waitFor();
    await rig.call('open', { url: origin + '/tab-task' });
    target = await pageAt('/tab-task', rig.human);
    assert.equal(await heading(target), 'Sign in');
    results.baseline = {
      usefulWork: false,
      elapsedBeforeConfirmedFailureMs: Math.round(performance.now() - start),
      agentTabsOpened: 2,
      humanNavigations: 1,
      humanSignInAttempts: logins,
      unnecessaryInterventions: 1,
      reconnects: 0,
      reviewEffects: reviews,
    };
    await rig.close();
    rig = null;
    logins = 0;
  }

  rig = await createRig(origin, options);
  results.browser = rig.metadata.browserVersion.product;
  await rig.human.goto(origin + '/private');
  const privateTabId = await rig.worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url).id,
    origin + '/private',
  );
  const setup = rig.human2;
  await setup.goto(new URL('setup.html', rig.worker.url()).href);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await setup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  let ownerKey = join(rig.bridgeState, 'authentication-client.json');
  const contenderKey = join(rig.bridgeState, 'contender-client.json');
  await Promise.all([createSessionKey(ownerKey), createSessionKey(contenderKey)]);

  const connect = async (key) => {
    const client = new Client({ name: 'session-collaboration-fixture', version: '1' });
    const env = { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState };
    delete env.AGENTLANE_SESSION_FILE;
    if (key) env.AGENTLANE_SESSION_FILE = key;
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.js')],
        env,
      }),
    );
    clients.add(client);
    return client;
  };
  const raw = (client, op, args = {}) =>
    client.callTool({ name: 'lane_' + op, arguments: args }, undefined, { timeout: 12000 });
  const call = async (client, op, args) => {
    const response = await raw(client, op, args);
    assert(!response.isError, response.content[0].text);
    return JSON.parse(response.content[op === 'screenshot' ? 1 : 0].text);
  };
  async function pixelObservation(client) {
    const begun = performance.now();
    const reply = await raw(client, 'screenshot');
    assert(!reply.isError, reply.content[0].text);
    const [image, metadata] = reply.content;
    assert.equal(image.type, 'image');
    const frame = JSON.parse(metadata.text);
    const captured = performance.now();
    const lines = await readPixelLines(image, frame);
    if (process.env.AGENTLANE_DEBUG_PIXEL_OCR === '1') console.error(JSON.stringify(lines));
    return {
      frame: frame.frame,
      lines,
      captureMs: captured - begun,
      recognitionMs: performance.now() - captured,
    };
  }
  async function reviewFromPixels(client) {
    const begin = performance.now();
    const captures = [];
    async function observe() {
      const { frame, lines, captureMs, recognitionMs } = await pixelObservation(client);
      captures.push({ captureMs, recognitionMs });
      return { frame, lines };
    }
    const { frame, lines } = await observe();
    const target = recordRefreshTarget(lines);
    const before = savedRevision(lines);
    if (!target || !before)
      return {
        status: 'needs_review',
        inputDispatched: false,
        captures,
        elapsedMs: performance.now() - begin,
      };
    await call(client, 'click', { frame, ...target });
    for (let attempt = 0; attempt < 3; attempt++) {
      const { lines } = await observe();
      const saved = savedRevision(lines);
      if (saved && saved.revision > before.revision)
        return {
          status: 'confirmed',
          inputDispatched: true,
          saved,
          captures,
          elapsedMs: performance.now() - begin,
        };
    }
    return {
      status: 'needs_review',
      inputDispatched: true,
      captures,
      elapsedMs: performance.now() - begin,
    };
  }
  const status = (client) => call(client, 'open', { action: 'status' });
  const handoff = (client, reason) => call(client, 'open', { action: 'handoff', reason });
  const expectCode = async (client, code, op, args) => {
    const response = await raw(client, op, args);
    assert.equal(response.structuredContent?.code, code, response.content[0].text);
    return response.structuredContent;
  };
  const sessionState = () =>
    rig.worker.evaluate(() =>
      [...globalThis.benchLane.sessions.values()].map(({ tabId, control, suspended }) => ({
        tabId,
        control,
        suspended,
      })),
    );
  const showExactTab = async (tabId) => {
    await setup.getByRole('button', { name: 'Open this tab', exact: true }).click();
    await wait(() =>
      rig.worker.evaluate(
        async ({ windowId, tabId }) => {
          const [selected] = await chrome.tabs.query({ windowId, active: true });
          return selected.id === tabId && (await chrome.windows.get(windowId)).focused;
        },
        { windowId: rig.metadata.windowId, tabId },
      ),
    );
  };
  const returnTab = async () => {
    await setup.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
    await setup
      .getByRole('button', { name: 'Hand back to agent', exact: true })
      .waitFor({ state: 'hidden' });
  };

  // New tab, existing same-profile authentication.
  const readonly = await connect();
  await call(readonly, 'open', { url: origin + '/agent' });
  assert.equal(await heading(await pageAt('/agent')), 'Cookie recognized');
  await call(readonly, 'close');
  results.sharedCookieRecognized = true;

  const freshStart = performance.now();
  await call(readonly, 'open', { url: origin + '/tab-task' });
  const fresh = await pageAt('/tab-task');
  assert.equal(await heading(fresh), 'Sign in');
  await handoff(readonly, 'prefilled_form');
  await fresh.getByRole('button', { name: 'Sign in' }).click();
  await fresh.getByRole('heading', { name: 'Authenticated in this tab' }).waitFor();
  await returnTab();
  const firstShot = await call(readonly, 'screenshot');
  await call(readonly, 'click', { frame: firstShot.frame, x: 100, y: 160 });
  await fresh.getByRole('button', { name: 'Saved' }).waitFor();
  results.freshTask = {
    timeToUsefulWorkMs: Math.round(performance.now() - freshStart),
    agentTabsOpened: 1,
    humanHandoffs: 1,
    unnecessaryInterventions: 0,
    humanSignInAttempts: logins,
    reconnects: 0,
    reviewEffects: reviews,
  };
  assert.equal(logins, 1);
  assert.equal(reviews, 1);
  await call(readonly, 'close');

  // Separate owned tabs share application records. A successful input dispatch
  // is insufficient evidence that an edit reached the expected revision.
  const writerPeer = await connect();
  const writers = [readonly, writerPeer];
  const clickProposal = (client, frame) => raw(client, 'click', { frame, x: 100, y: 160 });
  results.sharedRecord = {};
  for (const [mode, record] of sharedRecords) {
    const paths = ['left', 'right'].map((side) => '/record/' + mode + '/' + side);
    await Promise.all(writers.map((client, i) => call(client, 'open', { url: origin + paths[i] })));
    const pages = await Promise.all(paths.map((path) => pageAt(path)));
    await Promise.all(
      pages.map(async (page) => assert.equal(await heading(page), 'initial at revision 0')),
    );
    const shots = await Promise.all(writers.map((client) => call(client, 'screenshot')));
    const dispatches = await Promise.all(
      writers.map((client, i) => clickProposal(client, shots[i].frame)),
    );
    for (const response of dispatches) assert(!response.isError, response.content[0].text);
    await wait(() => record.requests.length === 2);
    assert.deepEqual(
      record.requests.map(({ expected }) => expected),
      [0, 0],
    );
    assert.equal(new Set(record.requests.map(({ actor }) => actor)).size, 2);
    assert.deepEqual(
      record.requests.map(({ status }) => status),
      mode === 'blind' ? [200, 200] : [200, 409],
    );
    const observed = { dispatched: dispatches.length, requests: record.requests };
    if (mode === 'blind') {
      const sides = ['left', 'right'];
      await Promise.all(
        pages.map((page, i) => page.getByText('Saved ' + sides[i], { exact: true }).waitFor()),
      );
      observed.visibleHeads = await Promise.all(pages.map(heading));
      assert(observed.visibleHeads.includes(record.value + ' at revision 2'));
      assert(observed.visibleHeads.includes(record.requests[0].actor + ' at revision 1'));
    } else {
      const conflictIndex = record.requests[1].actor === 'left' ? 0 : 1;
      const client = writers[conflictIndex];
      const page = pages[conflictIndex];
      await page.getByText('Revision conflict', { exact: true }).waitFor();
      const oldFrame = (await call(client, 'screenshot')).frame;
      const handoffAt = performance.now();
      await handoff(client, 'manual_review');
      await expectCode(client, 'HUMAN_CONTROL', 'click', { frame: oldFrame, x: 100, y: 160 });
      const handoffToRefusalMs = performance.now() - handoffAt;
      assert.equal(record.requests.length, 2);
      await page.reload();
      await page.getByRole('button', { name: 'Save resolution' }).click();
      await page.getByText('Saved human', { exact: true }).waitFor();
      assert.equal(record.revision, 2);
      assert.equal(record.value, 'human');
      const draft = page.getByRole('textbox', { name: 'Unsaved draft' });
      if (dirtyHandback) await draft.fill('synthetic unsaved draft');
      if (interruptStream) {
        const actor = record.requests[1].actor;
        await wait(
          async () =>
            (await page.locator('#current').textContent()) ===
            (pixelLayout ? 'Saved: human at revision 2' : 'human at revision 2'),
        );
        record.offline.add(actor);
        for (const [stream, subscriber] of record.streams) if (subscriber === actor) stream.end();
        await page.getByText('Live updates unavailable', { exact: true }).waitFor();
      }
      if (concurrentHandback) {
        const third = await connect();
        const url = origin + '/record/checked/third';
        await call(third, 'open', { url });
        const thirdPage = await pageAt('/record/checked/third');
        assert.equal(await heading(thirdPage), 'human at revision 2');
        const thirdFrame = (await call(third, 'screenshot')).frame;
        const saved = await clickProposal(third, thirdFrame);
        assert(!saved.isError, saved.content[0].text);
        await thirdPage.getByText('Saved third', { exact: true }).waitFor();
        assert.equal(record.revision, 3);
        assert.equal(record.value, 'third');
        if (interruptStream) {
          assert.equal(
            await page.locator('#current').textContent(),
            pixelLayout ? 'Saved: human at revision 2' : 'human at revision 2',
          );
          observed.liveDirtyHandback = { staleWhileOffline: true };
        } else if (liveDirtyHandback) {
          await wait(
            async () => (await page.locator('#current').textContent()) === 'third at revision 3',
          );
          observed.liveDirtyHandback = {
            notificationObservedMs: performance.now() - record.committedAt,
          };
          assert.equal(await draft.inputValue(), 'synthetic unsaved draft');
          assert.equal(await page.locator('#draft-base').innerText(), 'Draft base: 2');
        }
        await expectCode(client, 'HUMAN_CONTROL', 'click', {
          frame: oldFrame,
          x: 100,
          y: 160,
        });
        await call(third, 'close');
        await third.close();
        clients.delete(third);
      }
      const returnAt = performance.now();
      await returnTab();
      await expectCode(client, 'OBSERVATION_REQUIRED', 'click', {
        frame: oldFrame,
        x: 100,
        y: 160,
      });
      let expectedRequests = concurrentHandback ? 4 : 3;
      assert.equal(record.requests.length, expectedRequests);
      const freshFrame = (await call(client, 'screenshot')).frame;
      const handbackToObservationMs = performance.now() - returnAt;
      // A fresh, observation-only handback confirms the human's revision
      // without immediately replacing the human resolution with the old proposal.
      assert.notEqual(freshFrame, oldFrame);
      assert.equal(await heading(page), 'human at revision 2');
      observed.handback = { heldInputRefused: true, oldFrameRefused: true, freshFrame: true };
      if (pixelCase === 'fixed-coordinate') {
        await call(client, 'click', { frame: freshFrame, x: 125, y: 230 });
        await page.getByRole('heading', { name: 'third at revision 3' }).waitFor();
        assert.equal(await draft.inputValue(), '');
        assert.equal(record.requests.length, expectedRequests);
        assert.equal(record.reads.length, 0);
        observed.pixelReview = { layout: pixelCase, draftPreserved: false, writesAfterHandback: 0 };
      } else if (pixelLayout) {
        const confirmed = pixelCase === 'compact' || pixelCase === 'moved';
        const attempted = confirmed || pixelCase === 'unavailable';
        const review = await reviewFromPixels(client);
        console.log(JSON.stringify({ pixelCase, ...review }));
        assert.equal(review.status, confirmed ? 'confirmed' : 'needs_review');
        assert.equal(review.inputDispatched, attempted);
        assert.deepEqual(review.saved, confirmed ? { value: 'third', revision: 3 } : undefined);
        assert.deepEqual(
          record.reads,
          confirmed ? [{ actor: record.requests[1].actor, revision: 3, value: 'third' }] : [],
        );
        assert.equal(record.requests.length, expectedRequests);
        assert.equal(record.unavailableReads, Number(pixelCase === 'unavailable'));
        assert.equal(await heading(page), 'human at revision 2');
        assert.equal(await draft.inputValue(), 'synthetic unsaved draft');
        assert.equal(await page.locator('#draft-base').innerText(), 'Draft base: 2');
        observed.pixelReview = {
          layout: pixelCase,
          ...review,
          draftPreserved: true,
          writesAfterHandback: 0,
        };
      } else if (concurrentHandback) {
        let saveFrame = freshFrame;
        if (dirtyHandback && (!liveDirtyHandback || interruptStream)) {
          assert.equal(await draft.inputValue(), 'synthetic unsaved draft');
          const readAt = performance.now();
          await call(client, 'click', { frame: freshFrame, x: 125, y: 230 });
          await page.getByText('third at revision 3', { exact: true }).waitFor();
          assert.equal(await draft.inputValue(), 'synthetic unsaved draft');
          assert.equal(await page.locator('#draft-base').innerText(), 'Draft base: 2');
          assert.deepEqual(record.reads, [
            { actor: record.requests[1].actor, revision: 3, value: 'third' },
          ]);
          observed.dirtyHandback = {
            draftPreservedByRead: true,
            draftBaseAfterRead: 2,
            authoritativeRead: record.reads[0],
            ...(interruptStream ? { readWhileOfflineMs: performance.now() - readAt } : {}),
          };
          if (interruptStream) saveFrame = (await call(client, 'screenshot')).frame;
        }
        if (liveDirtyHandback) {
          await call(client, 'click', { frame: saveFrame, x: 125, y: 330 });
          await page.getByText('Revision conflict', { exact: true }).waitFor();
          assert.equal(record.requests.at(-1).status, 409);
          assert.equal(record.requests.at(-1).expected, 2);
          assert.equal(record.revision, 3);
          assert.equal(await draft.inputValue(), 'synthetic unsaved draft');
          assert.equal(await page.locator('#draft-base').innerText(), 'Draft base: 2');
          assert.equal(record.reads.length, interruptStream ? 1 : 0);
          expectedRequests++;
          Object.assign(observed.liveDirtyHandback, {
            draftPreserved: true,
            baseRevision: 2,
            attemptedSaveStatus: 409,
            latestRevision: record.revision,
          });
        }
        await call(client, 'navigate', { url: origin + paths[conflictIndex] });
        await page.getByRole('heading', { name: 'third at revision 3' }).waitFor();
        if (dirtyHandback) {
          assert.equal(await draft.inputValue(), '');
          (observed.liveDirtyHandback ?? observed.dirtyHandback).draftLostOnNavigation = true;
        }
        await expectCode(client, 'OBSERVATION_REQUIRED', 'click', {
          frame: freshFrame,
          x: 100,
          y: 160,
        });
        assert.equal(record.requests.length, expectedRequests);
        observed.concurrentHandback = {
          visibleBeforeRefresh: 'human at revision 2',
          visibleAfterRefresh: await heading(page),
          refreshedFrameRejected: true,
          handoffToRefusalMs,
          handbackToObservationMs,
        };
      }
    }
    results.sharedRecord[mode] = observed;
    await Promise.all(writers.map((client) => call(client, 'close')));
  }
  await writerPeer.close();
  clients.delete(writerPeer);

  // The human explicitly prepares a guarded tab before this agent connects.
  await setup.getByText('Prepare a tab to share', { exact: true }).click();
  await setup.getByLabel('Website URL').fill(origin + '/tab-task');
  await setup.getByRole('button', { name: 'Prepare tab', exact: true }).click();
  const target = await pageAt('/tab-task');
  const [{ tabId }] = await sessionState();
  assert.deepEqual((await status(readonly)).offers, []);
  await target.getByRole('button', { name: 'Sign in' }).click();
  await target.getByRole('heading', { name: 'Authenticated in this tab' }).waitFor();
  await target.waitForLoadState('load');
  await setup.getByRole('button', { name: 'Offer tab to agent', exact: true }).click();
  await Promise.race([
    setup.getByText(/Offered to agent/).waitFor(),
    setup
      .getByRole('alert')
      .waitFor()
      .then(async () => {
        throw Error(await setup.getByRole('alert').innerText());
      }),
  ]);

  const start = performance.now();
  let owner = await connect(ownerKey);
  let contender = await connect(contenderKey);
  const before = await status(owner);
  assert.equal(before.surface, null);
  assert(!JSON.stringify(before).includes('/private'));
  assert((await raw(contender, 'screenshot', { tabId: privateTabId })).isError);
  assert.equal(before.offers.length, 1);
  assert.deepEqual(Object.keys(before.offers[0]).sort(), ['id', 'origin', 'surfaceId']);
  const { id: offerId, surfaceId } = before.offers[0];
  assert.equal(
    (await raw(contender, 'open', { action: 'adopt', offerId: randomUUID(), url: origin })).isError,
    true,
  );
  assert.equal(
    (await raw(contender, 'open', { action: 'adopt', offerId, url: forbiddenOrigin })).isError,
    true,
  );
  const claims = await Promise.all(
    [owner, contender].map((c) =>
      raw(c, 'open', { action: 'adopt', offerId, url: origin + '/must-not-navigate' }),
    ),
  );
  assert.equal(claims.filter((claim) => !claim.isError).length, 1);
  if (claims[0].isError) {
    [owner, contender] = [contender, owner];
    ownerKey = contenderKey;
  }
  assert.equal((await status(owner)).surface.id, surfaceId);
  assert.equal((await status(contender)).surface, null);
  assert.equal((await sessionState())[0].tabId, tabId);
  assert.equal(target.url(), origin + '/tab-task');

  const shot = await call(owner, 'screenshot');
  await call(owner, 'click', { frame: shot.frame, x: 100, y: 160 });
  await target.getByRole('button', { name: 'Saved' }).waitFor();
  assert.equal(reviews, 2);
  results.adoption = {
    timeToUsefulWorkMs: Math.round(performance.now() - start),
    agentTabsOpenedAfterDelegation: 0,
    postDelegationHumanInterventions: 0,
    postDelegationAuthenticationAttempts: 0,
    newReviewEffects: reviews - 1,
    competingClaimRejected: true,
  };

  // A page-provided prefilled password is sufficient to prove ambiguity in pixels,
  // and never triggers submission by the agent.
  await call(owner, 'navigate', { url: origin + '/prefill' });
  await target.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
  const expiredShot = await call(owner, 'screenshot');
  const held = await handoff(owner, 'prefilled_form');
  assert.equal((await handoff(owner, 'prefilled_form')).intervention.id, held.intervention.id);
  assert.equal(logins, 2);
  await expectCode(owner, 'HUMAN_CONTROL', 'click', { frame: expiredShot.frame, x: 100, y: 160 });
  await expectCode(owner, 'HUMAN_CONTROL', 'close');
  await setup.getByText('Review and submit the prefilled sign-in form.', { exact: true }).waitFor();
  const nativePid = Number(await readFile(rig.nativePidFile, 'utf8'));
  assert(Number.isSafeInteger(nativePid) && nativePid > 1);
  process.kill(nativePid, 'SIGTERM');
  await wait(() => rig.worker.evaluate(() => globalThis.benchBridge() === 'disconnected'));
  await owner.close();
  clients.delete(owner);

  // The human submits once, the site refuses, and the same held tab remains available.
  await target.getByLabel('Password').fill('fixture-invalid');
  await target.getByRole('button', { name: 'Sign in' }).click();
  await target.getByRole('heading', { name: 'Sign-in failed' }).waitFor();
  assert.equal(logins, 3);
  await target.getByRole('button', { name: 'Sign in' }).click();
  await target.getByRole('heading', { name: 'Authenticated in this tab' }).waitFor();
  await returnTab();
  owner = await connect(ownerKey);
  const reconnect = await status(owner);
  assert.equal(reconnect.workspaceId, before.workspaceId);
  assert.equal(reconnect.surface.id, surfaceId);
  assert.equal(reconnect.surface.intervention.state, 'RETURNED');
  assert.equal(reconnect.recoveryRequired, true);
  await call(owner, 'open', { action: 'resume' });
  await expectCode(owner, 'OBSERVATION_REQUIRED', 'click', {
    frame: expiredShot.frame,
    x: 100,
    y: 160,
  });
  await call(owner, 'screenshot');
  assert.equal((await sessionState())[0].tabId, tabId);
  assert.equal(logins, 4);
  results.prefill = {
    attemptsByAgent: 0,
    handoffRequests: 1,
    humanAttempts: 2,
    sameTabAfterReconnect: true,
  };

  await call(owner, 'navigate', { url: origin + '/challenge' });
  await target.getByRole('heading', { name: 'Manual MFA and CAPTCHA fixture' }).waitFor();
  await handoff(owner, 'security_challenge');
  await target.getByRole('button', { name: 'Complete challenge' }).click();
  await target.getByText('Challenge completed', { exact: true }).waitFor();
  await returnTab();
  await call(owner, 'screenshot');
  results.challengeHandbackVerified = true;

  // A different MCP process can be given the exact tab even without the old key.
  await owner.close();
  clients.delete(owner);
  await wait(async () => (await sessionState())[0]?.suspended);
  await setup.getByRole('button', { name: 'Take control', exact: true }).click();
  await setup
    .getByRole('button', { name: 'Offer to another agent at ' + origin, exact: true })
    .click();
  await setup.getByText(/Offered to agent/).waitFor();
  const adopter = await connect();
  const [reoffer] = (await status(adopter)).offers;
  assert.notEqual(reoffer.id, offerId);
  assert.equal(reoffer.surfaceId, surfaceId);
  await call(adopter, 'open', { action: 'adopt', offerId: reoffer.id, url: origin });
  assert.equal((await sessionState())[0].tabId, tabId);
  const retired = await connect(ownerKey);
  await expectCode(retired, 'SESSION_RECOVERY_FAILED', 'open', { action: 'resume' });
  assert.equal((await call(retired, 'close')).sessionReset, true);
  owner = adopter;
  results.explicitReassignmentPreservedTabAndRevokedOldOwner = true;

  const rejected = await raw(owner, 'navigate', { url: origin + '/outside' });
  const blocked = (await status(owner)).surface?.browserBlock;
  assert(rejected.isError || blocked, JSON.stringify({ rejected, blocked }));
  results.unexpectedOriginBrowserOutcome = {
    code: rejected.structuredContent?.code,
    reason: rejected.structuredContent?.reasonCode,
    blocked,
  };
  assert.equal(forbiddenRequests, 0);
  assert(['NAVIGATION_BLOCKED_BY_POLICY', 'DOCUMENT_BLOCKED_BY_BROWSER'].includes(blocked));
  results.unexpectedOriginRequests = forbiddenRequests;

  await rig.worker.evaluate(
    ({ tabId, windowId }) => chrome.tabs.move(tabId, { windowId, index: -1 }),
    { tabId, windowId: rig.metadata.humanWindow },
  );
  await wait(async () => (await status(owner)).surface === null);
  assert(!target.isClosed());
  assert((await raw(owner, 'screenshot')).isError);
  assert((await raw(contender, 'open', { action: 'adopt', offerId, url: origin })).isError);
  assert.deepEqual((await status(contender)).offers, []);
  assert((await raw(owner, 'screenshot', { tabId })).isError);
  results.movedTabPreservedAndRevoked = true;

  await call(contender, 'open', { url: origin + '/tab-task' });
  const closeTarget = await pageAt('/tab-task', target);
  await closeTarget.close();
  await wait(async () => (await status(contender)).surface === null);
  assert((await raw(contender, 'screenshot')).isError);
  results.closedTabRevoked = true;
  // Headless Chrome can report both normal windows focused after switching.
  // Test the trusted focus button last, with no need to simulate losing focus.
  await call(contender, 'open', { url: origin + '/challenge' });
  const finalTarget = await pageAt('/challenge');
  const [{ tabId: finalTabId }] = await sessionState();
  await handoff(contender, 'captcha');
  await showExactTab(finalTabId);
  assert.equal((await status(contender)).workspaceState, 'FOCUSED');
  await expectCode(contender, 'FOCUS_ISOLATION_UNSUPPORTED', 'screenshot');
  await finalTarget.close();
  results.popupLocatedExactTabAndFocusGuardHeld = true;
  assert.equal(await heading(rig.human), 'Private fixture');
  results.unrelatedPrivateTabInaccessibleAndUnchanged = true;
  assert.equal(reviews, 2);
  results.duplicateReviewEffects = reviews - 2;
  await mkdir('artifacts/reliability', { recursive: true });
  await writeFile(
    'artifacts/reliability/session-collaboration.json',
    JSON.stringify(results, null, 2) + '\n',
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  for (const client of clients) await client.close().catch(() => {});
  await rig?.close();
  await Promise.all([fixture, forbidden].map((s) => new Promise((r) => s.close(r))));
}
