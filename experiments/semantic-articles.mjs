import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { semanticDocument } from '../extension/semantic.js';
const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  await page.route('http://fixture.test/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<body style="margin:0"></body>' }),
  );
  await page.goto('http://fixture.test/');
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
    worldName: 'article-fixture',
  });
  const read = async (records = { container: 'article', limit: 4 }) => {
    const result = await cdp.send('Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration: semanticDocument.toString(),
      arguments: [
        {
          value: {
            origin: 'http://fixture.test',
            mode: 'read',
            roles: ['heading', 'text'],
            records,
          },
        },
      ],
      returnByValue: true,
    });
    assert(!result.exceptionDetails);
    return result.result.value;
  };
  const set = (html) => page.evaluate((html) => (document.body.innerHTML = html), html);
  const card = (name, top) =>
    '<article style="position:absolute;left:20px;top:' +
    top +
    'px;width:500px;height:120px;background:white"><h2>' +
    name +
    '</h2><p>Venue ' +
    name +
    '</p></article>';
  await set('<p>UNRELATED_SECRET</p>' + card('First', 200) + card('Second', 20));
  const ordered = await read();
  assert.deepEqual(ordered.groupSizes, [2, 2]);
  assert.deepEqual(
    ordered.items.map((i) => i.name),
    ['First', 'Venue First', 'Second', 'Venue Second'],
  );
  assert(!JSON.stringify(ordered).includes('UNRELATED_SECRET'));
  await set(card('Offscreen', 900));
  assert.deepEqual((await read()).groupSizes, []);
  assert.equal((await read()).truncated, false);
  for (const html of [
    card('Partial', 700),
    '<article style="height:200px;width:500px"><h2>Outer</h2><article><h2>Nested</h2></article></article>',
    card('First', 20) + card('Second', 200) + card('Third', 380),
    card('A'.repeat(161), 20),
    card('Visible', 20) +
      '<div style="position:absolute;top:20px;left:20px;width:500px;height:120px;background:black"></div>',
    card('Visible', 20) + '<div></div>'.repeat(4097),
  ]) {
    await set(html);
    const result = await read({ container: 'article', limit: 2 });
    assert.deepEqual(result.items, []);
    assert.deepEqual(result.groupSizes, []);
    assert.equal(result.truncated, true);
  }
  const evidenceFailures = [
    [
      'aria heading',
      card('Visible', 20).replace('<h2>Visible', '<h2 aria-label="Different">Visible'),
    ],
    ['aria venue', card('Visible', 20).replace('<p>Venue', '<p aria-label="Venue Borrowed">Venue')],
    [
      'outside field',
      card('Visible', 20).replace('<p>', '<p style="position:absolute;top:180px">'),
    ],
    [
      'outside descendant',
      card('Visible', 20).replace(
        'Venue Visible',
        'Venue <span style="position:absolute;left:550px">Borrowed</span>',
      ),
    ],
    [
      'hidden suffix',
      card('Visible', 20).replace(
        'Venue Visible',
        'Venue <span style="opacity:0">Hidden suffix</span>',
      ),
    ],
    [
      'invisible non-black text',
      card('Visible', 20).replace(
        'Venue Visible',
        'Venue East<em style="color:rgba(190,120,80,0)"> or West</em>',
      ),
    ],
    ['masked text', card('Visible', 20).replace('<p>', '<p style="-webkit-text-security:disc">')],
    [
      'absent generated text boxes',
      card('Visible', 20).replace(
        'Venue Visible',
        'Venue East<em style="content-visibility:hidden"> or West</em>',
      ),
    ],
    [
      'clipped suffix',
      card('Visible', 20).replace(
        '<p>',
        '<p style="width:20px;white-space:nowrap;overflow:hidden">',
      ),
    ],
    [
      'adjacent borrowing',
      card('First', 20).replace('<p>', '<p style="position:absolute;top:180px">') +
        card('Second', 200),
    ],
    [
      'deep work bound',
      '<div>'.repeat(500) + card('Deep', 20) + '</div>'.repeat(500) + '<div></div>'.repeat(4000),
    ],
  ];
  for (const [name, html] of evidenceFailures) {
    await set(html);
    const result = await read();
    assert.deepEqual(result.items, [], name);
    assert.deepEqual(result.groupSizes, [], name);
    assert.equal(result.truncated, true, name);
  }
  await set(card('Valid', 20));
  assert.equal(await read({ container: 'section', limit: 2 }), null);
  console.log(
    JSON.stringify({
      result: 'passed',
      browser: browser.version(),
      cases: 9 + evidenceFailures.length,
      order: 'DOM preorder',
      physicalInput: 'not measured',
    }),
  );
} finally {
  await browser.close();
}
