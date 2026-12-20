import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { semanticDocument } from '../extension/semantic.js';
const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  await page.route('http://fixture.test/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<h1>Fixture</h1><label>Search<input aria-label="Search"></label><input type="password" aria-label="SECRET"><p hidden>HIDDEN</p><button onclick="this.textContent=\'Saved\'">Save</button><select aria-label="Category"><option>One</option><option>Two</option></select>',
    }),
  );
  await page.goto('http://fixture.test/');
  const session = await page.context().newCDPSession(page);
  const makeWorld = async () => {
    const { frameTree } = await session.send('Page.getFrameTree');
    return (
      await session.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'semantic-fixture',
      })
    ).executionContextId;
  };
  let world = await makeWorld();
  const call = async (request) => {
    const response = await session.send('Runtime.callFunctionOn', {
      executionContextId: world,
      functionDeclaration: semanticDocument.toString(),
      arguments: [{ value: { origin: 'http://fixture.test', ...request } }],
      returnByValue: true,
    });
    if (response.exceptionDetails) throw Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  };
  const read = await call({ mode: 'read' });
  assert(!JSON.stringify(read).includes('SECRET'));
  assert(!JSON.stringify(read).includes('HIDDEN'));
  assert.equal(await call({ mode: 'read', origin: 'http://other.test' }), null);
  const target = read.items.find((i) => i.name === 'Save');
  assert.deepEqual(await call({ mode: 'click', target: { ...target, x: target.x + 1 } }), {
    performed: false,
  });
  assert.deepEqual(
    await call({ mode: 'click', target, when: { role: 'heading', name: 'Unexpected' } }),
    { performed: false },
  );
  assert.deepEqual(
    await call({ mode: 'click', target, expect: { role: 'heading', name: 'Fixture' } }),
    { performed: false },
  );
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
  await page.evaluate(() => {
    document.body.innerHTML = '<button>Replace</button>';
  });
  const original = (await call({ mode: 'read' })).items[0];
  await page.evaluate(() =>
    document.querySelector('button').replaceWith(document.querySelector('button').cloneNode(true)),
  );
  assert.deepEqual(await call({ mode: 'click', target: original }), { performed: false });
  const newer = (await call({ mode: 'read' })).items[0];
  assert.notEqual(original.ref, newer.ref);
  await page.reload();
  world = await makeWorld();
  assert.deepEqual(await call({ mode: 'click', target: original }), { performed: false });
  await page.evaluate(() => {
    document.body.innerHTML =
      '<div style="opacity:0"><button>Invisible</button></div><p>Prefix<span hidden>SECRET_HIDDEN</span></p><p>Prefix<span contenteditable>SECRET_EDIT</span></p><input aria-label="CODE_SECRET" autocomplete="one-time-code"><button>' +
      'A'.repeat(161) +
      '</button>';
  });
  const privateRead = JSON.stringify(await call({ mode: 'read' }));
  for (const forbidden of [
    'Invisible',
    'SECRET_HIDDEN',
    'SECRET_EDIT',
    'CODE_SECRET',
    'A'.repeat(161),
  ])
    assert(!privateRead.includes(forbidden));
  await page.evaluate(() => {
    document.body.innerHTML = '<button>Cap</button>' + '<div></div>'.repeat(4097);
  });
  const capped = await call({ mode: 'read' });
  assert(capped.truncated);
  assert.deepEqual(await call({ mode: 'click', target: capped.items[0] }), { performed: false });
  await page.evaluate(() => {
    document.body.innerHTML =
      '<a href="/expected">Link</a><form action="/expected"><button>Confirm</button></form>';
    globalThis.effects = 0;
    document.addEventListener('click', (e) => {
      e.preventDefault();
      globalThis.effects++;
    });
  });
  const before = await call({ mode: 'read' });
  assert(!JSON.stringify(before).includes('/expected'));
  assert.deepEqual(await call({ mode: 'click', target: before.items[0] }), { performed: false });
  assert.deepEqual(
    await call({
      mode: 'click',
      target: before.items[0],
      destination: 'http://fixture.test/expected',
    }),
    { performed: true },
  );
  await page.evaluate(() => {
    document.querySelector('a').href = '/different';
    document.querySelector('form').action = '/different';
  });
  for (const target of before.items)
    assert.deepEqual(
      await call({ mode: 'click', target, destination: 'http://fixture.test/expected' }),
      { performed: false },
    );
  assert.equal(await page.evaluate(() => globalThis.effects), 1);
  await page.evaluate(() => {
    document.body.innerHTML =
      '<p>Visible <span style="opacity:0">OPACITY_SECRET</span><span style="position:absolute;left:-5000px">OFFSCREEN_SECRET</span></p><input autocomplete="one-time-code" role="status" aria-label="OTP_SECRET"><label style="position:absolute;left:-5000px" for="q">OFFSCREEN_LABEL</label><input id="q"><select aria-label="Choice"><option value="old">One</option><option value="two">Two</option></select>';
  });
  const privacy = await call({ mode: 'read' });
  for (const marker of ['OPACITY_SECRET', 'OFFSCREEN_SECRET', 'OTP_SECRET', 'OFFSCREEN_LABEL'])
    assert(!JSON.stringify(privacy).includes(marker));
  const oldSelect = privacy.items.find((i) => i.role === 'select');
  await page.evaluate(() => (document.querySelector('option').value = 'replacement'));
  assert.deepEqual(await call({ mode: 'select', target: oldSelect, value: 'One' }), {
    performed: false,
  });
  const newSelect = (await call({ mode: 'read' })).items.find((i) => i.role === 'select');
  assert.notEqual(oldSelect.ref, newSelect.ref);
  assert.deepEqual(await call({ mode: 'select', target: newSelect, value: 'One' }), {
    performed: true,
  });
  const limits = [];
  for (const kind of [
    'large-label',
    'large-option',
    'many-options',
    'deep-text',
    'clobbered-form',
  ]) {
    await page.evaluate((kind) => {
      if (kind === 'large-label')
        document.body.innerHTML = '<button aria-label="' + 'A'.repeat(1000000) + '">Huge</button>';
      if (kind === 'large-option')
        document.body.innerHTML =
          '<select aria-label="Huge"><option value="' +
          'X'.repeat(1000000) +
          '">One</option></select>';
      if (kind === 'many-options')
        document.body.innerHTML =
          '<select aria-label="Huge">' + '<option>One</option>'.repeat(257) + '</select>';
      if (kind === 'deep-text')
        document.body.innerHTML = '<span>'.repeat(150) + 'Visible' + '</span>'.repeat(150);
      if (kind === 'clobbered-form')
        document.body.innerHTML =
          '<form action="/expected"><input name="action" value="https://other.test/"><button>Confirm</button></form>';
    }, kind);
    const started = performance.now(),
      observed = await call({ mode: 'read' });
    const elapsedMs = performance.now() - started;
    assert(elapsedMs < 5000);
    if (['large-option', 'many-options'].includes(kind))
      assert(!observed.items.some((i) => i.role === 'select'));
    if (kind === 'large-label') assert(!JSON.stringify(observed).includes('A'.repeat(161)));
    if (kind === 'clobbered-form') {
      const target = observed.items.find((i) => i.role === 'button');
      assert.deepEqual(
        await call({ mode: 'click', target, destination: 'http://fixture.test/expected' }),
        { performed: true },
      );
    }
    limits.push({ kind, elapsedMs: Math.round(elapsedMs), truncated: observed.truncated });
  }
  await page.evaluate(() => {
    document.body.innerHTML =
      '<div style="position:relative">' +
      Array.from(
        { length: 120 },
        (_, i) =>
          '<p style="margin:0;font:8px sans-serif;position:absolute;top:' +
          Math.floor(i / 10) * 12 +
          'px;left:' +
          (i % 10) * 100 +
          'px">UNRELATED_' +
          i +
          '</p>',
      ).join('') +
      '</div><h1 style="position:absolute;top:400px;margin:0">Projected heading</h1>';
  });
  const broad = await call({ mode: 'read' });
  assert(broad.truncated);
  assert(!broad.items.some((i) => i.name === 'Projected heading'));
  const projected = await call({ mode: 'read', roles: ['heading'] });
  assert.deepEqual(
    projected.items.map((i) => i.name),
    ['Projected heading'],
  );
  assert(!JSON.stringify(projected).includes('UNRELATED'));
  assert.equal(await call({ mode: 'read', roles: [] }), null);
  assert.equal(await call({ mode: 'read', roles: ['invalid'] }), null);
  console.log(
    JSON.stringify({
      browser: browser.version(),
      assertions: 50,
      limits,
      isolatedWorld: true,
      result: 'passed',
    }),
  );
} finally {
  await browser.close();
}
