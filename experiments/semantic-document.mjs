import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { semanticDocument } from '../extension/semantic.js';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  await page.route('http://fixture.test/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<h1>Fixture</h1><label>Search<input aria-label="Search"></label><input type="password" aria-label="SECRET"><p hidden>HIDDEN</p><button onclick="this.textContent=\'Saved\'">Save</button><select aria-label="Category"><option>One</option><option>Two</option></select>',
    }),
  );
  await page.goto('http://fixture.test/');
  const call = (request) =>
    page.evaluate(semanticDocument, { origin: 'http://fixture.test', ...request });
  const read = await call({ mode: 'read' });
  assert(!JSON.stringify(read).includes('SECRET'));
  assert(!JSON.stringify(read).includes('HIDDEN'));
  assert.equal(await call({ mode: 'read', origin: 'http://other.test' }), null);
  const target = read.items.find((i) => i.name === 'Save');
  assert.deepEqual(await call({ mode: 'click', target: { ...target, x: target.x + 1 } }), {
    performed: false,
  });
  assert.deepEqual(await call({ mode: 'click', target }), { performed: true });
  assert.deepEqual(await call({ mode: 'click', target }), { performed: false });
  const input = read.items.find((i) => i.role === 'textbox');
  assert.deepEqual(await call({ mode: 'fill', target: input, value: 'private entered value' }), {
    performed: true,
  });
  assert(!JSON.stringify(await call({ mode: 'read' })).includes('private entered value'));
  const select = (await call({ mode: 'read' })).items.find((i) => i.role === 'select');
  assert.deepEqual(await call({ mode: 'select', target: select, value: 'Two' }), {
    performed: true,
  });
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<button>Saved</button>');
  });
  const duplicate = (await call({ mode: 'read' })).items.find((i) => i.name === 'Saved');
  assert.deepEqual(await call({ mode: 'click', target: duplicate }), { performed: false });
  console.log(JSON.stringify({ browser: browser.version(), assertions: 10, result: 'passed' }));
} finally {
  await browser.close();
}
