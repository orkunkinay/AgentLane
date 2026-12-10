import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const fixture = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end(
    request.url === '/agent'
      ? `<!doctype html><style>
         body {margin:0;width:1700px;height:2700px;
           background:repeating-linear-gradient(37deg,#0e3d62 1px,#e8cc7d 27px)}
         header {position:fixed;inset:0 0 auto;height:55px;color:#fff;background:#881129}
         aside {position:absolute;top:307px;left:185px;padding:20px;background:#fff}
       </style><header>Fixed header</header><aside>Synthetic content</aside>`
      : '<input aria-label="Note">',
  );
});
await new Promise((done) => fixture.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + fixture.address().port;
let rig;
try {
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 20000 });
  await rig.human.locator('input').fill('synthetic human field');
  await rig.call('open', { url: origin + '/agent' });
  const page = await rig.ready();
  const results = [];
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const [owner] = lane.sessions.values();
    const capture = (clip) =>
      lane.command(owner, 'Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
        ...(clip ? { clip } : {}),
      });
    const viewport = async () =>
      (await lane.command(owner, 'Page.getLayoutMetrics')).cssVisualViewport;
    const pixels = async (data, x, y) => {
      const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      try {
        const context = new OffscreenCanvas(64, 64).getContext('2d');
        context.drawImage(bitmap, x, y, 64, 64, 0, 0, 64, 64);
        return {
          width: bitmap.width,
          height: bitmap.height,
          values: context.getImageData(0, 0, 64, 64).data,
        };
      } finally {
        bitmap.close();
      }
    };
    globalThis.clipProbe = { capture, viewport, pixels };
  });
  for (const [mode, scroll] of [
    ['top', { x: 0, y: 0 }],
    ['vertical', { x: 0, y: 498 }],
    ['two-axis', { x: 203, y: 809 }],
  ]) {
    await page.evaluate(({ x, y }) => scrollTo(x, y), scroll);
    const location = await page.evaluate(() => [scrollX, scrollY, innerWidth, innerHeight]);
    const checks = await rig.worker.evaluate(async () => {
      const { capture, viewport: currentViewport, pixels } = globalThis.clipProbe;
      const probes = [];
      for (const [region, x, y] of [
        ['fixed-header', 4, 0],
        ['body', 193, 324],
        ['bottom-right', 1036, 696],
      ]) {
        const fullStart = performance.now();
        const full = await capture();
        const fullMs = performance.now() - fullStart;
        const clipStart = performance.now();
        const viewport = await currentViewport();
        const clipped = await capture({
          x: viewport.pageX + x,
          y: viewport.pageY + y,
          width: 64,
          height: 64,
          scale: 1,
        });
        const clipMs = performance.now() - clipStart;
        const reference = await pixels(full.data, x, y);
        const sample = await pixels(clipped.data, 0, 0);
        const unequalChannels = reference.values.reduce(
          (count, channel, index) => count + Number(channel !== sample.values[index]),
          0,
        );
        probes.push({
          region,
          offset: [viewport.pageX, viewport.pageY],
          full: [reference.width, reference.height, full.data.length],
          clip: [sample.width, sample.height, clipped.data.length],
          fullMs,
          clipMs,
          unequalChannels,
        });
      }
      return probes;
    });
    assert.deepEqual(
      await page.evaluate(() => [scrollX, scrollY, innerWidth, innerHeight]),
      location,
    );
    results.push({ mode, location, checks });
  }
  // The two Chrome commands do not share a compositor snapshot.
  await page.evaluate(() => scrollTo(0, 498));
  const offset = await rig.worker.evaluate(async () => {
    const probe = globalThis.clipProbe;
    const { pageY } = await probe.viewport();
    probe.original = await probe.pixels((await probe.capture()).data, 193, 324);
    return pageY;
  });
  assert.equal(offset, 498);
  await page.evaluate(() => scrollTo(0, 526));
  const offsetRace = await rig.worker.evaluate(async (offset) => {
    const { capture, original, pixels, viewport } = globalThis.clipProbe;
    const { pageY } = await viewport();
    const clip = await capture({ x: 193, y: offset + 324, width: 64, height: 64, scale: 1 });
    const reference = await pixels((await capture()).data, 193, 324);
    const candidate = await pixels(clip.data, 0, 0);
    return {
      scrollBefore: offset,
      scrollAfter: pageY,
      clippedMatchesOriginalViewport: candidate.values.every(
        (channel, index) => channel === original.values[index],
      ),
      currentFullCaptureMatchesOriginalViewport: reference.values.every(
        (channel, index) => channel === original.values[index],
      ),
    };
  }, offset);
  assert.equal(offsetRace.scrollAfter, 526);
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human field');
  console.log(JSON.stringify({ results, offsetRace, humanFieldPreserved: true }));
} finally {
  await rig?.close();
  await new Promise((done) => fixture.close(done));
}
