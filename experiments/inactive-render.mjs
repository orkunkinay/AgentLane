// Compare Chrome's target-specific capture modes before staging a lane tab.
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';
const fixture = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<style>html,body{margin:0;width:100%;height:100%;background:rgb(220,10,20)}</style><body onclick="this.style.background=\'rgb(10,220,20)\'">Synthetic background</body>',
  );
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + fixture.address().port;
let rig;
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    headed: !!process.env.AGENTLANE_HEADED,
    timeout: 20000,
  });
  const results = await rig.worker.evaluate(async () => {
    const s = [...benchLane.sessions.values()][0];
    const target = { tabId: s.tabId };
    const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
    const row = async (options) => {
      const start = performance.now();
      let timer;
      try {
        const { data } = await Promise.race([
          send('Page.captureScreenshot', { format: 'png', ...options }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('deadline')), 2500);
          }),
        ]);
        const bitmap = await createImageBitmap(
          await (await fetch('data:image/png;base64,' + data)).blob(),
        );
        const canvas = new OffscreenCanvas(1, 1);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 200, 200, 1, 1, 0, 0, 1, 1);
        bitmap.close();
        return {
          pixel: Array.from(ctx.getImageData(0, 0, 1, 1).data),
          elapsed: performance.now() - start,
        };
      } catch (e) {
        return { error: e.message, elapsed: performance.now() - start };
      } finally {
        clearTimeout(timer);
      }
    };
    const results = [];
    for (const options of [
      { fromSurface: true, captureBeyondViewport: false },
      { fromSurface: false },
      { fromSurface: true, captureBeyondViewport: true },
    ]) {
      const active = (await chrome.tabs.get(s.tabId)).active;
      if (active) throw Error('Expected an inactive owned tab.');
      results.push({ options, active, before: await row(options) });
    }
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', {
        type,
        x: 200,
        y: 200,
        button: 'left',
        clickCount: 1,
      });
    for (const entry of results) entry.after = await row(entry.options);
    if ((await chrome.tabs.get(s.tabId)).active) throw Error('Capture selected the tab.');
    return results;
  });
  console.log(JSON.stringify({ browser: rig.metadata.browserVersion.product, results }));
} finally {
  await rig?.close();
  fixture.close();
}
