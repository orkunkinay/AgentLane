// Compare entire PNG frames, including a pixel-only mutation after observation.
// The disposable page itself decodes the synthetic screenshots. No screenshot
// or browser-session credential enters the report or a model request.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { startFixture } from './fixture.mjs';

const fixture = await startFixture();
const browser = await chromium.launch({
  headless: true,
  chromiumSandbox: true,
  executablePath: chromium.executablePath(),
});
const result = {
  browser: browser.version(),
  rounds: 15,
  metrics: [],
  identicalPixels: false,
  changeDetected: false,
};
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
    serviceWorkers: 'block',
  });
  const cdp = await page.context().newCDPSession(page);
  await page.goto(fixture.origin);
  const methods = {
    playwright: () => page.screenshot({ type: 'png', timeout: 10000 }),
    direct: async () =>
      Buffer.from(
        (
          await cdp.send('Page.captureScreenshot', {
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: false,
          })
        ).data,
        'base64',
      ),
    fast: async () =>
      Buffer.from(
        (
          await cdp.send('Page.captureScreenshot', {
            format: 'png',
            fromSurface: true,
            captureBeyondViewport: false,
            optimizeForSpeed: true,
          })
        ).data,
        'base64',
      ),
  };
  const pixels = async (bytes) =>
    page.evaluate(async (base64) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + base64;
      await img.decode();
      if (img.width !== 1100 || img.height !== 760) throw Error('Wrong viewport');
      const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
      c.drawImage(img, 0, 0);
      return Array.from(
        new Uint8Array(
          await crypto.subtle.digest('SHA-256', c.getImageData(0, 0, img.width, img.height).data),
        ),
      ).join(',');
    }, bytes.toString('base64'));
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const names = Object.keys(methods);
  for (const layout of ['form', 'busy']) {
    if (layout === 'busy')
      await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 960;
        canvas.height = 460;
        const c = canvas.getContext('2d');
        const image = c.createImageData(canvas.width, canvas.height);
        let n = 31;
        for (let i = 0; i < image.data.length; i += 4) {
          n = (Math.imul(1664525, n) + 1013904223) >>> 0;
          image.data[i] = n >>> 24;
          image.data[i + 1] = (n >>> 16) & 255;
          image.data[i + 2] = (n >>> 8) & 255;
          image.data[i + 3] = 255;
        }
        c.putImageData(image, 0, 0);
        document.body.appendChild(canvas);
      });
    const baseline = await methods.playwright();
    const expected = await pixels(baseline),
      digests = {};
    for (const name of names) {
      const bytes = await methods[name]();
      assert.equal(await pixels(bytes), expected);
      digests[name] = hash(bytes);
    }
    for (let i = 0; i < result.rounds; i++)
      for (let j = 0; j < names.length; j++) {
        const name = names[(i + j) % names.length];
        const start = performance.now();
        const bytes = await methods[name]();
        assert.equal(hash(bytes), digests[name]);
        result.metrics.push({ name, layout, ms: performance.now() - start, bytes: bytes.length });
      }
    await page.evaluate(() => {
      const mark = document.createElement('div');
      mark.setAttribute(
        'style',
        'position:fixed;right:1px;bottom:1px;background:red;width:3px;height:3px',
      );
      document.body.appendChild(mark);
    });
    for (const name of names) assert.notEqual(hash(await methods[name]()), digests[name]);
    await page.evaluate(() => document.body.lastElementChild.remove());
  }
  result.identicalPixels = true;
  result.changeDetected = true;
} finally {
  await browser.close();
  await fixture.close();
  await mkdir('artifacts/platform', { recursive: true });
  await writeFile(
    'artifacts/platform/capture-methods.json',
    JSON.stringify(result, null, 2) + '\n',
  );
  for (const layout of ['form', 'busy'])
    for (const name of ['playwright', 'direct', 'fast']) {
      const rows = result.metrics
        .filter((r) => r.name === name && r.layout === layout)
        .sort((a, b) => a.ms - b.ms);
      console.log({
        layout,
        name,
        medianMs: rows[Math.floor(rows.length / 2)]?.ms,
        bytes: rows[0]?.bytes,
      });
    }
}
