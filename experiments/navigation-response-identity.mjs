import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';

const rejectLate = process.argv.includes('--reject-late');
let hold = true;
let pending;
const server = createServer((req, res) => {
  res.setHeader('cache-control', 'no-store');
  if (req.url === '/redirect' || req.url === '/redirect?human') {
    res.writeHead(302, { location: '/late-document' }).end();
    return;
  }
  if (req.url === '/late-document' && hold) {
    pending = res;
    server.emit('held');
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(
    '<input aria-label="draft"><p>' +
      (req.url === '/late-document' ? 'human retry' : 'original') +
      '</p>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
const client = new Client({ name: 'late-navigation-fixture', version: '1' });
const call = (name, args, signal) =>
  client.callTool({ name: 'lane_' + name, arguments: args }, undefined, { signal });
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 12000 });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState },
    }),
  );
  const opened = await call('open', { url: origin + '/agent' });
  assert(!opened.isError, opened.content[0].text);
  const surface = opened.structuredContent.id;
  const agent = await rig.ready();
  await agent.locator('input').fill('original draft');
  await rig.human2.locator('input').fill('human draft');
  await rig.worker.evaluate(
    async ({ origin, surface }) => {
      const lane = globalThis.benchLane;
      const owner = [...lane.sessions.values()].find((entry) => entry.surfaceId === surface);
      await chrome.debugger.sendCommand({ tabId: owner.tabId }, 'Network.enable');
      const trace = [];
      globalThis.navigationProbe = { owner, trace, origin };
      chrome.debugger.onEvent.addListener(({ tabId, sessionId }, method, p) => {
        if (tabId !== owner.tabId || sessionId || trace.length >= 32) return;
        if (!['Fetch.requestPaused', 'Network.requestWillBeSent'].includes(method)) return;
        const url = new URL(p.request.url);
        if (url.origin !== origin || !['/redirect', '/late-document'].includes(url.pathname))
          return;
        trace.push({
          method,
          path: url.pathname,
          response: p.responseStatusCode,
          requestId: p.requestId,
          networkId: p.networkId,
          redirectedRequestId: p.redirectedRequestId,
          initiator: p.initiator?.type,
        });
      });
    },
    { origin, surface },
  );
  const controller = new AbortController();
  const held = once(server, 'held', { signal: AbortSignal.timeout(10000) });
  const navigating = assert.rejects(
    call('navigate', { url: origin + '/redirect' }, controller.signal),
  );
  await held;
  controller.abort();
  await navigating;
  const armed = await rig.worker.evaluate(
    async ({ rejectLate }) => {
      const lane = globalThis.benchLane;
      const state = globalThis.navigationProbe;
      const until = performance.now() + 3000;
      while (state.owner.control !== 'DISCONNECTED' && performance.now() < until)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const requests = state.trace.filter(
        ({ method, response }) => method === 'Fetch.requestPaused' && response === undefined,
      );
      const [first, redirected] = requests;
      if (!first || !redirected || state.owner.control !== 'DISCONNECTED')
        throw Error('Missing cancelled redirect witness');
      const event = lane.safety.event;
      if (rejectLate) {
        lane.safety.event = async function (source, method, p) {
          if (
            method === 'Fetch.requestPaused' &&
            source.tabId === state.owner.tabId &&
            !source.sessionId &&
            p.responseStatusCode !== undefined &&
            p.requestId === redirected.requestId
          ) {
            state.rejected = true;
            return lane.api.debugger.sendCommand(source, 'Fetch.failRequest', {
              requestId: p.requestId,
              errorReason: 'Aborted',
            });
          }
          return event.call(this, source, method, p);
        };
      }
      return {
        redirectRelation: redirected.redirectedRequestId === first.requestId,
        stableNetworkId: Boolean(first.networkId && first.networkId === redirected.networkId),
        navigationStillActive: Boolean(state.owner.operation?.active),
        agentInitiator: state.trace.find(({ method }) => method === 'Network.requestWillBeSent')
          ?.initiator,
      };
    },
    { rejectLate },
  );
  hold = false;
  pending
    .writeHead(200, { 'content-type': 'text/html' })
    .end('<input aria-label="draft"><p>late</p>');
  let denied;
  if (rejectLate) {
    await rig.worker.evaluate(async () => {
      const state = globalThis.navigationProbe;
      const until = performance.now() + 4000;
      while ((!state.rejected || state.owner.operation?.active) && performance.now() < until)
        await new Promise((resolve) => setTimeout(resolve, 5));
      if (!state.rejected || state.owner.operation?.active)
        throw Error('Exact late response was not disposed');
    });
    denied = (await agent.locator('input').inputValue()) === 'original draft';
  } else {
    await rig.worker.evaluate(async () => {
      const { owner, origin } = globalThis.navigationProbe;
      const until = performance.now() + 4000;
      while (performance.now() < until) {
        const tab = await chrome.tabs.get(owner.tabId);
        if (tab.url === origin + '/late-document') return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw Error('Late response did not commit on the suspended browser tab');
    });
    denied = false;
  }

  await rig.worker.evaluate(async () => {
    const lane = globalThis.benchLane;
    const owner = globalThis.navigationProbe.owner;
    await lane.pause(owner.session);
    await chrome.tabs.update(owner.tabId, {
      url: globalThis.navigationProbe.origin + '/redirect?human',
    });
  });
  await rig.worker.evaluate(async () => {
    const { owner, trace } = globalThis.navigationProbe;
    const until = performance.now() + 4000;
    while (performance.now() < until) {
      const responseCount = trace.filter(
        ({ path, response }) => path === '/late-document' && response === 200,
      ).length;
      if (responseCount >= 2) {
        const content = await chrome.debugger.sendCommand(
          { tabId: owner.tabId },
          'Runtime.evaluate',
          {
            expression: 'document.querySelector("p")?.textContent',
            returnByValue: true,
          },
        );
        if (content.result.value === 'human retry') return;
        globalThis.navigationProbe.lastContent = content.result.value;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error(
      'Human retry did not render. Last observed content: ' +
        globalThis.navigationProbe.lastContent,
    );
  });
  const human = await rig.worker.evaluate(() => {
    const state = globalThis.navigationProbe;
    const first = state.trace.find(({ method }) => method === 'Network.requestWillBeSent');
    const last = state.trace.findLast(
      ({ method, path }) => method === 'Network.requestWillBeSent' && path === '/redirect',
    );
    return {
      newNetworkId: first.requestId !== last.requestId,
      humanInitiator: last.initiator,
      networkEvents: state.trace.filter(({ method }) => method === 'Network.requestWillBeSent')
        .length,
      surfacePreserved: globalThis.benchLane.sessions.get(state.owner.session) === state.owner,
    };
  });
  assert.equal(await rig.human2.locator('input').inputValue(), 'human draft');
  assert.equal(denied, rejectLate);
  assert(human.newNetworkId && human.surfacePreserved, JSON.stringify(human));
  console.log(
    JSON.stringify({
      rejectLate,
      ...armed,
      ...human,
      priorDraftPreserved: denied,
      humanLoadSucceeded: true,
    }),
  );
} finally {
  pending?.destroy();
  await client.close();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
// The fixture discards all request identifiers with the disposable profile.
