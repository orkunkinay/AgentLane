import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const direct = process.argv.includes('--direct');
const link = process.argv.includes('--link');
const requirePrompt = process.argv.includes('--require-prompt-takeover');
const startPath = direct ? '/pending' : '/redirect';
const documentPath = '/pending';
const held = [];
const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (request.url === '/redirect') {
    response.writeHead(302, { Location: documentPath }).end();
  } else if (request.url === documentPath) {
    const entry = { response, closed: false };
    held.push(entry);
    response.on('close', () => (entry.closed = true));
    server.emit('held-document');
  } else {
    response.end(
      '<input aria-label="Draft"><p>Original document</p>' +
        '<a style="position:absolute;left:120px;top:120px;padding:20px" href="' +
        startPath +
        '" target="_blank">Open fixture</a>',
    );
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const destination = origin + startPath;
const waitForDocument = () => once(server, 'held-document', { signal: AbortSignal.timeout(8000) });
let rig;

try {
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 16000 });
  await rig.human.locator('input').fill('synthetic human draft');
  await rig.call('open', { url: origin + '/agent' });
  const page = await rig.ready();
  await page.locator('input').fill('synthetic agent draft');
  await rig.worker.evaluate(
    async ({ origin, startPath, documentPath }) => {
      const lane = globalThis.benchLane;
      const [owner] = lane.sessions.values();
      const target = { tabId: owner.tabId };
      lane.documentConsent = true;
      const probe = { owner, starts: [], networks: [], intercepts: [], browserReply: null };
      globalThis.navigationStartProbe = probe;
      await chrome.debugger.sendCommand(target, 'Network.enable');
      const accepted = new Set([origin + startPath, origin + documentPath]);
      chrome.debugger.onEvent.addListener((source, method, event) => {
        if (source.tabId !== owner.tabId || source.sessionId) return;
        if (method === 'Page.frameStartedNavigating' && accepted.has(event.url)) {
          probe.starts.push({
            url: event.url,
            loader: event.loaderId,
            frame: event.frameId,
            kind: event.navigationType,
            time: performance.now(),
          });
        }
        if (
          method === 'Network.requestWillBeSent' &&
          event.type === 'Document' &&
          accepted.has(event.request.url)
        )
          probe.networks.push({
            url: event.request.url,
            id: event.requestId,
            frame: event.frameId,
            loader: event.loaderId,
            initiator: event.initiator?.type,
            time: performance.now(),
          });
        if (
          method === 'Fetch.requestPaused' &&
          event.resourceType === 'Document' &&
          accepted.has(event.request.url)
        )
          probe.intercepts.push({
            url: event.request.url,
            id: event.requestId,
            networkId: event.networkId,
            redirectFrom: event.redirectedRequestId,
            hasHeaders: event.responseStatusCode !== undefined,
            time: performance.now(),
          });
      });
      const sendCommand = lane.api.debugger.sendCommand;
      lane.api.debugger.sendCommand = function (target, method, params) {
        const result = sendCommand.call(this, target, method, params);
        if (
          target.tabId === owner.tabId &&
          method === 'Page.navigate' &&
          params.url === origin + startPath
        )
          result.then(
            (reply) => (probe.browserReply = { ...reply, time: performance.now() }),
            () => (probe.browserReply = { rejected: true, time: performance.now() }),
          );
        return result;
      };
    },
    { origin, startPath, documentPath },
  );
  const shot = link ? await rig.call('screenshot') : null;
  const first = waitForDocument();
  const request = shot
    ? rig.call('click', { frame: shot.frame, gesture: 'followHere', origin, x: 160, y: 147 })
    : rig.call('navigate', { url: destination });
  const operation = request.then(
    () => ({ accepted: true }),
    (error) => ({ accepted: false, code: error.name }),
  );
  await first;
  const before = await rig.worker.evaluate(() => {
    const { starts, networks, intercepts, browserReply } = globalThis.navigationStartProbe;
    return { starts, networks, intercepts, browserReply };
  });
  assert.equal(before.browserReply, null, 'navigation acknowledgement preceded held headers');
  assert.equal(held.length, 1);
  const committedUrlWhileHeld = await rig.worker.evaluate(async () => {
    const { owner } = globalThis.navigationStartProbe;
    return (await chrome.tabs.get(owner.tabId)).url;
  });
  assert.equal(committedUrlWhileHeld, origin + '/agent');

  const second = waitForDocument();
  const takeover = await rig.worker.evaluate(async (destination) => {
    const probe = globalThis.navigationStartProbe;
    const started = performance.now();
    probe.takeover = globalThis.benchLane.pause(probe.owner.session).then((receipt) => {
      probe.takeoverMs = performance.now() - started;
      return receipt;
    });
    let timer;
    const acknowledgedBeforeReplacement = await Promise.race([
      probe.takeover.then(() => true),
      new Promise((resolve) => (timer = setTimeout(() => resolve(false), 150))),
    ]);
    clearTimeout(timer);
    await chrome.tabs.update(probe.owner.tabId, { url: destination });
    return { acknowledgedBeforeReplacement };
  }, destination);
  await second;
  assert.equal(held.length, 2);
  const during = await rig.worker.evaluate(() => {
    const { starts, networks, intercepts, browserReply } = globalThis.navigationStartProbe;
    return { starts, networks, intercepts, browserReply };
  });
  held[1].response.end('<p>Human navigation finished</p>');
  await page.getByText('Human navigation finished').waitFor();
  const result = await operation;
  const takeoverReceipt = await rig.worker.evaluate(async () => {
    const probe = globalThis.navigationStartProbe;
    const receipt = await probe.takeover;
    return { ...receipt, elapsedMs: probe.takeoverMs };
  });
  if (requirePrompt) assert.equal(takeover.acknowledgedBeforeReplacement, true);
  assert.equal(result.accepted, false);
  assert(held[0].closed, 'the browser did not cancel the original document connection');
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');

  const requestStage = during.intercepts.filter(({ hasHeaders }) => !hasHeaders);
  const loadStarts = during.starts.filter(({ url }) => url === destination);
  const networkStarts = during.networks.filter(({ url }) => url === destination);
  assert.equal(networkStarts.length, 2);
  assert.notEqual(networkStarts[0].id, networkStarts[1].id);
  const stages = loadStarts.map((start) => {
    const network = networkStarts.find(({ loader }) => loader === start.loader);
    return {
      kind: start.kind,
      beforeNetwork: network ? start.time <= network.time : null,
      sameFrame: Boolean(network && network.frame === start.frame),
      joinsNetwork: Boolean(network),
      joinsInterception: Boolean(
        network && requestStage.some(({ networkId }) => networkId === network.id),
      ),
    };
  });
  const reply = during.browserReply;
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      direct,
      link,
      takeover: { ...takeover, ...takeoverReceipt },
      loaderEventsBeforeFirstHeaders: before.starts.length,
      browserReplyBeforeFirstHeaders: before.browserReply !== null,
      sameAddressStarts: loadStarts.length,
      distinctLoaders: new Set(loadStarts.map(({ loader }) => loader)).size,
      sameFrameForBoth: loadStarts.length === 2 && loadStarts[0].frame === loadStarts[1].frame,
      stages,
      sameInitiator: networkStarts[0].initiator === networkStarts[1].initiator,
      initiators: networkStarts.map(({ initiator }) => initiator),
      browserReplyWhenSuperseded: reply
        ? {
            abort: reply.errorText === 'net::ERR_ABORTED',
            joinsOriginalLoader: Boolean(loadStarts[0] && reply.loaderId === loadStarts[0].loader),
          }
        : null,
      result,
      originalWireRequestClosed: held[0].closed,
      replacementRendered: true,
      humanFieldPreserved: true,
    }),
  );
} finally {
  for (const { response } of held) response.end();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
