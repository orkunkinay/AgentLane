import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ channel: 'chromium', chromiumSandbox: true });
try {
  const page = await browser.newPage();
  const results = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(1100, 760);
    const context = canvas.getContext('2d');
    const rgba = context.createImageData(1100, 760);
    let seed = 73209;
    for (let offset = 0; offset < rgba.data.length; offset += 4) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      rgba.data[offset] = seed & 31;
      rgba.data[offset + 1] = (seed >>> 5) & 31;
      rgba.data[offset + 2] = (seed >>> 10) & 31;
      rgba.data[offset + 3] = 255;
    }
    context.putImageData(rgba, 0, 0);
    const png = await canvas.convertToBlob();
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(png);
    });

    const original = (data) => Uint8Array.from(atob(data), (value) => value.charCodeAt(0));
    const indexed = (data) => {
      const decoded = atob(data);
      const bytes = new Uint8Array(decoded.length);
      for (let index = 0; index < bytes.length; index++) bytes[index] = decoded.charCodeAt(index);
      return bytes;
    };
    const samples = [];
    for (let index = 0; index < 7; index++) {
      const sample = {};
      const output = [];
      for (const decode of index % 2 === 0 ? [original, indexed] : [indexed, original]) {
        const start = performance.now();
        output.push(decode(base64));
        sample[decode.name + 'Ms'] = performance.now() - start;
      }
      const [first, second] = output;
      if (first.length !== second.length || first.some((byte, offset) => byte !== second[offset]))
        throw Error('Decoded bytes differed');
      samples.push(sample);
    }
    return { encodedBytes: base64.length, samples };
  });
  assert.equal(results.samples.length, 7);
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}
