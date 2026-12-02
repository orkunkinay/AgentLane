import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';
// Disposable profile only. Test Chrome's tab relationship independently of renderer identity.
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(
    '<title>Opener fixture</title><script>window.receipts=0;addEventListener("message",e=>{if (e.origin===location.origin && e.data==="synthetic") receipts++;})</script>',
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 20000 });
  const parent = await rig.ready();
  const childTab = await rig.worker.evaluate(
    async ({ origin, windowId }) => {
      const parent = [...globalThis.benchLane.sessions.values()][0].tabId;
      const child = await chrome.tabs.create({
        active: false,
        windowId,
        openerTabId: parent,
        url: origin + '/child',
      });
      return { tabId: child.id, metadataMatches: child.openerTabId === parent };
    },
    { origin, windowId: rig.metadata.windowId },
  );
  try {
    const end = Date.now() + 8000;
    let child;
    while (!child && Date.now() < end) {
      child = rig.context.pages().find((p) => p.url() === origin + '/child');
      if (!child) await new Promise((r) => setTimeout(r, 50));
    }
    if (!child) throw Error('Child navigation did not complete');
    const rendererOpener = await child.evaluate(() => {
      if (!window.opener) return false;
      window.opener.postMessage('synthetic', location.origin);
      return true;
    });
    if (rendererOpener) await parent.waitForFunction(() => window.receipts === 1);
    console.log(
      JSON.stringify({
        metadataOpener: childTab.metadataMatches,
        rendererOpener,
        received: await parent.evaluate(() => window.receipts),
      }),
    );
  } finally {
    await rig.worker.evaluate((id) => chrome.tabs.remove(id), childTab.tabId);
  }
} finally {
  await rig?.close();
  await new Promise((r) => server.close(r));
}
